import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  calculateRoommateCompatibility,
  matchDistrictKeywords,
  normalizeVietnameseText,
  passesTwoWayHardFilter,
  splitDistrictKeywords,
} from '../../src/modules/roommates/roommate-compatibility';
import { computeBudgetHardBounds } from '../../src/modules/roommates/roommate.repository';
import type { CompatibilityProfileInput } from '../../src/modules/roommates/roommate.types';

function makeProfile(overrides: Partial<CompatibilityProfileInput> = {}): CompatibilityProfileInput {
  return {
    gender: 'MALE',
    preferredGender: 'ANY',
    districtKeyword: 'Thủ Đức, Quận 9',
    maxBudget: 4_000_000,
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    ...overrides,
  };
}

test('normalizeVietnameseText removes diacritics, converts đ/Đ to d, and collapses whitespace', () => {
  assert.equal(normalizeVietnameseText('  Thủ   Đức,   Đống   Đa  '), 'thu duc, dong da');
  assert.equal(normalizeVietnameseText('Đại học Bách Khoa TP.HCM'), 'dai hoc bach khoa tp.hcm');
});

test('splitDistrictKeywords and matchDistrictKeywords ignore tokens shorter than 2 characters', () => {
  assert.deepEqual(splitDistrictKeywords('Thủ Đức, Quận 9 , q , Dĩ An'), [
    'thu duc',
    'quan 9',
    'di an',
  ]);
  assert.deepEqual(splitDistrictKeywords(', , a'), []);

  assert.equal(matchDistrictKeywords('Thủ Đức, Quận 9', 'TP. Thủ Đức'), true);
  assert.equal(matchDistrictKeywords('Quận 1', 'Bình Thạnh'), false);
  assert.equal(matchDistrictKeywords('Thủ Đức, q', 'Quận 1'), false);
  assert.equal(matchDistrictKeywords(', , a', 'Quận 1'), false);
});

test('matchDistrictKeywords enforces alphanumeric boundaries for numbered districts', () => {
  assert.equal(matchDistrictKeywords('Quận 1', 'Quận 10'), false);
  assert.equal(matchDistrictKeywords('Quận 1', 'Quận 11'), false);
  assert.equal(matchDistrictKeywords('Quận 1', 'Quận 12'), false);
  assert.equal(matchDistrictKeywords('Q1', 'Q10'), false);
  assert.equal(matchDistrictKeywords('Quận 1', 'Quận 1, TP.HCM'), true);
  assert.equal(matchDistrictKeywords('Quận 1', 'Quận 1 - TP.HCM'), true);
  assert.equal(matchDistrictKeywords('Thủ Đức', 'TP. Thủ Đức'), true);
  assert.equal(matchDistrictKeywords('Q1', 'Q1, TP.HCM'), true);
});

test('passesTwoWayHardFilter enforces two-way gender and 50% maxBudget ratio including boundary', () => {
  assert.equal(
    passesTwoWayHardFilter(
      makeProfile({ gender: 'MALE', preferredGender: 'ANY', maxBudget: 4_000_000 }),
      makeProfile({ gender: 'FEMALE', preferredGender: 'MALE', maxBudget: 2_000_000 }),
    ),
    true,
  );

  assert.equal(
    passesTwoWayHardFilter(
      makeProfile({ gender: 'MALE', preferredGender: 'MALE' }),
      makeProfile({ gender: 'FEMALE', preferredGender: 'ANY' }),
    ),
    false,
  );

  assert.equal(
    passesTwoWayHardFilter(
      makeProfile({ gender: 'MALE', preferredGender: 'FEMALE' }),
      makeProfile({ gender: 'FEMALE', preferredGender: 'FEMALE' }),
    ),
    false,
  );

  assert.equal(
    passesTwoWayHardFilter(
      makeProfile({ maxBudget: 4_000_000 }),
      makeProfile({ maxBudget: 1_999_999 }),
    ),
    false,
  );

  assert.equal(
    passesTwoWayHardFilter(
      makeProfile({ maxBudget: 0 }),
      makeProfile({ maxBudget: 2_000_000 }),
    ),
    false,
  );
});

test('calculateRoommateCompatibility matches spec test vectors (100, 65, 0) and clamps budget score >= 0', () => {
  // Vector 1: 100
  const v1 = calculateRoommateCompatibility(
    makeProfile({
      districtKeyword: 'Thủ Đức, Quận 9',
      maxBudget: 4_000_000,
      smoking: false,
      sleepSchedule: 'EARLY',
      hasPets: false,
      cookingFrequency: 'OCCASIONALLY',
      noiseLevel: 'QUIET',
    }),
    makeProfile({
      districtKeyword: 'TP. Thủ Đức',
      maxBudget: 4_000_000,
      smoking: false,
      sleepSchedule: 'EARLY',
      hasPets: false,
      cookingFrequency: 'OCCASIONALLY',
      noiseLevel: 'QUIET',
    }),
  );
  assert.equal(v1.matchScore, 100);
  assert.equal(v1.factors.length, 7);
  assert.equal(
    v1.factors.reduce((sum, f) => sum + f.score, 0),
    v1.matchScore,
  );

  // Vector 2: 65
  const v2 = calculateRoommateCompatibility(
    makeProfile({
      districtKeyword: 'Quận 1',
      maxBudget: 4_000_000,
      smoking: false,
      sleepSchedule: 'EARLY',
      hasPets: false,
      cookingFrequency: 'RARELY',
      noiseLevel: 'QUIET',
    }),
    makeProfile({
      districtKeyword: 'Quận 1, Quận 3',
      maxBudget: 3_000_000,
      smoking: false,
      sleepSchedule: 'FLEXIBLE',
      hasPets: true,
      cookingFrequency: 'OCCASIONALLY',
      noiseLevel: 'MODERATE',
    }),
  );
  assert.equal(v2.matchScore, 65);
  assert.equal(
    v2.factors.reduce((sum, f) => sum + f.score, 0),
    v2.matchScore,
  );

  // Vector 3: 0 (boundary diffRatio === 0.5 & opposite lifestyle)
  const v3 = calculateRoommateCompatibility(
    makeProfile({
      districtKeyword: 'Thủ Đức',
      maxBudget: 4_000_000,
      smoking: true,
      sleepSchedule: 'EARLY',
      hasPets: true,
      cookingFrequency: 'RARELY',
      noiseLevel: 'QUIET',
    }),
    makeProfile({
      districtKeyword: 'Bình Thạnh',
      maxBudget: 2_000_000,
      smoking: false,
      sleepSchedule: 'LATE',
      hasPets: false,
      cookingFrequency: 'FREQUENTLY',
      noiseLevel: 'LIVELY',
    }),
  );
  assert.equal(v3.matchScore, 0);
  assert.equal(
    v3.factors.reduce((sum, f) => sum + f.score, 0),
    0,
  );

  // Connected pair with diffRatio > 0.5: maxBudget score clamped to 0 (never negative)
  const extreme = calculateRoommateCompatibility(
    makeProfile({ maxBudget: 10_000_000 }),
    makeProfile({ maxBudget: 1_000_000 }),
  );
  const budgetFactor = extreme.factors.find((f) => f.key === 'maxBudget');
  assert.ok(budgetFactor);
  assert.equal(budgetFactor.score, 0);
  assert.equal(budgetFactor.matched, false);
});

test('computeBudgetHardBounds uses (1 - ratio) and rejects invalid ratios', () => {
  const defaultBounds = computeBudgetHardBounds(4_000_000);
  assert.equal(defaultBounds.minHardBudget, 2_000_000);
  assert.equal(defaultBounds.maxHardBudget, 8_000_000);

  const customBounds = computeBudgetHardBounds(4_000_000, 0.3);
  assert.equal(customBounds.minHardBudget, 2_800_000);
  assert.ok(Math.abs(customBounds.maxHardBudget - 4_000_000 / 0.7) < 1e-6);

  assert.throws(
    () => computeBudgetHardBounds(4_000_000, 0),
    /ROOMMATE_RULES\.MAX_BUDGET_DIFF_RATIO must be strictly between 0 and 1/,
  );
  assert.throws(
    () => computeBudgetHardBounds(4_000_000, 1),
    /ROOMMATE_RULES\.MAX_BUDGET_DIFF_RATIO must be strictly between 0 and 1/,
  );
});
