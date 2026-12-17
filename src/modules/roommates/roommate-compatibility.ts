import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_RULES,
  SLEEP_SCHEDULE,
  type CookingFrequency,
  type NoiseLevel,
  type PreferredGender,
  type RoommateGender,
} from '../../common/constants/roommate.constants';
import type {
  CompatibilityFactor,
  CompatibilityProfileInput,
  CompatibilityResult,
} from './roommate.types';

const COOKING_ORDER: Record<CookingFrequency, number> = {
  [COOKING_FREQUENCY.RARELY]: 0,
  [COOKING_FREQUENCY.OCCASIONALLY]: 1,
  [COOKING_FREQUENCY.FREQUENTLY]: 2,
};

const NOISE_ORDER: Record<NoiseLevel, number> = {
  [NOISE_LEVEL.QUIET]: 0,
  [NOISE_LEVEL.MODERATE]: 1,
  [NOISE_LEVEL.LIVELY]: 2,
};

export function normalizeVietnameseText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

export function splitDistrictKeywords(raw: string): string[] {
  return raw
    .split(',')
    .map((part) => normalizeVietnameseText(part))
    .filter((token) => token.length >= 2);
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function tokenMatchesWithBoundary(haystack: string, needle: string): boolean {
  const pattern = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(needle)}(?:$|[^a-z0-9])`);
  return pattern.test(haystack);
}

export function matchDistrictKeywords(keywordA: string, keywordB: string): boolean {
  const tokensA = splitDistrictKeywords(keywordA);
  const tokensB = splitDistrictKeywords(keywordB);
  if (tokensA.length === 0 || tokensB.length === 0) {
    return false;
  }

  return tokensA.some((a) =>
    tokensB.some((b) => tokenMatchesWithBoundary(a, b) || tokenMatchesWithBoundary(b, a)),
  );
}

function genderMatches(preferred: PreferredGender, actual: RoommateGender): boolean {
  return preferred === PREFERRED_GENDER.ANY || preferred === actual;
}

export function passesTwoWayHardFilter(
  profileA: CompatibilityProfileInput,
  profileB: CompatibilityProfileInput,
): boolean {
  if (
    !genderMatches(profileA.preferredGender, profileB.gender) ||
    !genderMatches(profileB.preferredGender, profileA.gender)
  ) {
    return false;
  }

  const maxVal = Math.max(profileA.maxBudget, profileB.maxBudget);
  if (profileA.maxBudget <= 0 || profileB.maxBudget <= 0 || maxVal <= 0) {
    return false;
  }

  const diffRatio = Math.abs(profileA.maxBudget - profileB.maxBudget) / maxVal;
  return diffRatio <= ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO;
}

function scoreBudget(budgetA: number, budgetB: number): number {
  const maxVal = Math.max(budgetA, budgetB);
  if (budgetA <= 0 || budgetB <= 0 || maxVal <= 0) {
    return 0;
  }
  const diffRatio = Math.abs(budgetA - budgetB) / maxVal;
  if (diffRatio >= ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO) {
    return 0;
  }
  return Math.max(0, Math.round(20 * (1 - diffRatio / ROOMMATE_RULES.MAX_BUDGET_DIFF_RATIO)));
}

function scoreSleepSchedule(
  scheduleA: CompatibilityProfileInput['sleepSchedule'],
  scheduleB: CompatibilityProfileInput['sleepSchedule'],
): number {
  if (scheduleA === scheduleB) {
    return 15;
  }
  if (
    scheduleA === SLEEP_SCHEDULE.FLEXIBLE ||
    scheduleB === SLEEP_SCHEDULE.FLEXIBLE
  ) {
    return 10;
  }
  return 0;
}

function scoreThreeLevelOrder<T extends string>(
  orderMap: Record<T, number>,
  a: T,
  b: T,
): number {
  const diff = Math.abs(orderMap[a] - orderMap[b]);
  if (diff === 0) {
    return 10;
  }
  if (diff === 1) {
    return 5;
  }
  return 0;
}

export function calculateRoommateCompatibility(
  profileA: CompatibilityProfileInput,
  profileB: CompatibilityProfileInput,
): CompatibilityResult {
  const districtScore = matchDistrictKeywords(profileA.districtKeyword, profileB.districtKeyword)
    ? 20
    : 0;
  const budgetScore = scoreBudget(profileA.maxBudget, profileB.maxBudget);
  const smokingScore = profileA.smoking === profileB.smoking ? 15 : 0;
  const sleepScore = scoreSleepSchedule(profileA.sleepSchedule, profileB.sleepSchedule);
  const petsScore = profileA.hasPets === profileB.hasPets ? 10 : 0;
  const cookingScore = scoreThreeLevelOrder(
    COOKING_ORDER,
    profileA.cookingFrequency,
    profileB.cookingFrequency,
  );
  const noiseScore = scoreThreeLevelOrder(NOISE_ORDER, profileA.noiseLevel, profileB.noiseLevel);

  const factors: CompatibilityFactor[] = [
    {
      key: 'districtKeyword',
      label: 'Khu vực mong muốn',
      score: districtScore,
      maxScore: 20,
      matched: districtScore > 0,
    },
    {
      key: 'maxBudget',
      label: 'Ngân sách tối đa',
      score: budgetScore,
      maxScore: 20,
      matched: budgetScore > 0,
    },
    {
      key: 'smoking',
      label: 'Thói quen hút thuốc',
      score: smokingScore,
      maxScore: 15,
      matched: smokingScore > 0,
    },
    {
      key: 'sleepSchedule',
      label: 'Giờ giấc sinh hoạt',
      score: sleepScore,
      maxScore: 15,
      matched: sleepScore > 0,
    },
    {
      key: 'hasPets',
      label: 'Thú cưng',
      score: petsScore,
      maxScore: 10,
      matched: petsScore > 0,
    },
    {
      key: 'cookingFrequency',
      label: 'Tần suất nấu ăn',
      score: cookingScore,
      maxScore: 10,
      matched: cookingScore > 0,
    },
    {
      key: 'noiseLevel',
      label: 'Mức độ ồn ào',
      score: noiseScore,
      maxScore: 10,
      matched: noiseScore > 0,
    },
  ];

  const matchScore = factors.reduce((total, factor) => total + factor.score, 0);

  return {
    matchScore,
    factors,
  };
}
