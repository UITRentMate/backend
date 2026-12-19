import type {
  CookingFrequency,
  NoiseLevel,
  PreferredGender,
  RoommateGender,
  RoommateProfileStatus,
  SleepSchedule,
} from '../../common/constants/roommate.constants';
import type {
  CompatibilityProfileInput,
  CompatibilityResult,
  MyRoommateProfileDTO,
  RoommateCandidateDetailDTO,
  RoommateCandidateListRecord,
  RoommateCandidateSummaryDTO,
  RoommateProfileWithUserRecord,
} from './roommate.types';

export function toCompatibilityProfileInput(
  record: RoommateCandidateListRecord,
): CompatibilityProfileInput {
  return {
    gender: record.gender as RoommateGender,
    preferredGender: record.preferredGender as PreferredGender,
    districtKeyword: record.districtKeyword,
    maxBudget: Number(record.maxBudget),
    sleepSchedule: record.sleepSchedule as SleepSchedule,
    smoking: record.smoking,
    hasPets: record.hasPets,
    cookingFrequency: record.cookingFrequency as CookingFrequency,
    noiseLevel: record.noiseLevel as NoiseLevel,
  };
}

export function mapToMyRoommateProfileDTO(
  record: RoommateProfileWithUserRecord,
): MyRoommateProfileDTO {
  return {
    id: record.id,
    userId: record.userId,
    displayName: record.user.fullName,
    avatarUrl: record.user.avatarUrl,
    gender: record.gender as RoommateGender,
    preferredGender: record.preferredGender as PreferredGender,
    districtKeyword: record.districtKeyword,
    maxBudget: Number(record.maxBudget),
    sleepSchedule: record.sleepSchedule as SleepSchedule,
    smoking: record.smoking,
    hasPets: record.hasPets,
    cookingFrequency: record.cookingFrequency as CookingFrequency,
    noiseLevel: record.noiseLevel as NoiseLevel,
    university: record.university,
    major: record.major,
    hometown: record.hometown,
    bio: record.bio,
    status: record.status as RoommateProfileStatus,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function mapToCandidateSummaryDTO(
  record: RoommateCandidateListRecord,
  matchScore: number,
): RoommateCandidateSummaryDTO {
  return {
    id: record.id,
    userId: record.userId,
    displayName: record.user.fullName,
    avatarUrl: record.user.avatarUrl,
    gender: record.gender as RoommateGender,
    preferredGender: record.preferredGender as PreferredGender,
    districtKeyword: record.districtKeyword,
    maxBudget: Number(record.maxBudget),
    sleepSchedule: record.sleepSchedule as SleepSchedule,
    smoking: record.smoking,
    hasPets: record.hasPets,
    cookingFrequency: record.cookingFrequency as CookingFrequency,
    noiseLevel: record.noiseLevel as NoiseLevel,
    university: record.university,
    major: record.major,
    hometown: record.hometown,
    bio: record.bio,
    status: record.status as RoommateProfileStatus,
    matchScore,
    isPhoneUnlocked: false,
    phone: null,
    email: null,
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function mapToCandidateDetailDTO(
  record: RoommateProfileWithUserRecord,
  compatibility: CompatibilityResult,
  isPhoneUnlocked: boolean,
): RoommateCandidateDetailDTO {
  return {
    id: record.id,
    userId: record.userId,
    displayName: record.user.fullName,
    avatarUrl: record.user.avatarUrl,
    gender: record.gender as RoommateGender,
    preferredGender: record.preferredGender as PreferredGender,
    districtKeyword: record.districtKeyword,
    maxBudget: Number(record.maxBudget),
    sleepSchedule: record.sleepSchedule as SleepSchedule,
    smoking: record.smoking,
    hasPets: record.hasPets,
    cookingFrequency: record.cookingFrequency as CookingFrequency,
    noiseLevel: record.noiseLevel as NoiseLevel,
    university: record.university,
    major: record.major,
    hometown: record.hometown,
    bio: record.bio,
    status: record.status as RoommateProfileStatus,
    matchScore: compatibility.matchScore,
    factors: compatibility.factors,
    isPhoneUnlocked,
    phone: isPhoneUnlocked ? record.user.phone : null,
    email: null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}
