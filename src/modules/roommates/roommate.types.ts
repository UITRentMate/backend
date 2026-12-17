import type { Prisma } from '@prisma/client';
import type {
  CookingFrequency,
  NoiseLevel,
  PreferredGender,
  RoommateGender,
  RoommateProfileStatus,
  SleepSchedule,
} from '../../common/constants/roommate.constants';

export const ROOMMATE_PAGINATION = {
  DEFAULT_PAGE: 1,
  MAX_PAGE: 10_000,
  DEFAULT_PAGE_SIZE: 10,
  MAX_PAGE_SIZE: 50,
} as const;

export const MAX_ROOMMATE_BUDGET = 999_999_999_999;

export interface CompatibilityProfileInput {
  gender: RoommateGender;
  preferredGender: PreferredGender;
  districtKeyword: string;
  maxBudget: number;
  sleepSchedule: SleepSchedule;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: CookingFrequency;
  noiseLevel: NoiseLevel;
}

export type CompatibilityFactorKey =
  | 'districtKeyword'
  | 'maxBudget'
  | 'smoking'
  | 'sleepSchedule'
  | 'hasPets'
  | 'cookingFrequency'
  | 'noiseLevel';

export interface CompatibilityFactor {
  key: CompatibilityFactorKey;
  label: string;
  score: number;
  maxScore: number;
  matched: boolean;
}

export interface CompatibilityResult {
  matchScore: number;
  factors: CompatibilityFactor[];
}

export interface UpsertRoommateProfileInput {
  gender: RoommateGender;
  preferredGender: PreferredGender;
  districtKeyword: string;
  maxBudget: number;
  sleepSchedule: SleepSchedule;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: CookingFrequency;
  noiseLevel: NoiseLevel;
  university?: string | null;
  major?: string | null;
  hometown?: string | null;
  bio?: string | null;
  status?: RoommateProfileStatus;
}

export interface UpdateRoommateVisibilityInput {
  status: RoommateProfileStatus;
}

export interface ListRoommateCandidatesQuery {
  page: number;
  pageSize: number;
  district?: string;
  university?: string;
  minBudget?: number;
  maxBudget?: number;
  preferredGender?: RoommateGender;
  sleepSchedule?: SleepSchedule;
  smoking?: boolean;
  hasPets?: boolean;
}

export interface MyRoommateProfileDTO {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  gender: RoommateGender;
  preferredGender: PreferredGender;
  districtKeyword: string;
  maxBudget: number;
  sleepSchedule: SleepSchedule;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: CookingFrequency;
  noiseLevel: NoiseLevel;
  university: string | null;
  major: string | null;
  hometown: string | null;
  bio: string | null;
  status: RoommateProfileStatus;
  createdAt: string;
  updatedAt: string;
}

export interface RoommateCandidateSummaryDTO {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  gender: RoommateGender;
  preferredGender: PreferredGender;
  districtKeyword: string;
  maxBudget: number;
  sleepSchedule: SleepSchedule;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: CookingFrequency;
  noiseLevel: NoiseLevel;
  university: string | null;
  major: string | null;
  hometown: string | null;
  bio: string | null;
  status: RoommateProfileStatus;
  matchScore: number;
  isPhoneUnlocked: false;
  phone: null;
  email: null;
  updatedAt: string;
}

export interface RoommateCandidateDetailDTO {
  id: string;
  userId: string;
  displayName: string;
  avatarUrl: string | null;
  gender: RoommateGender;
  preferredGender: PreferredGender;
  districtKeyword: string;
  maxBudget: number;
  sleepSchedule: SleepSchedule;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: CookingFrequency;
  noiseLevel: NoiseLevel;
  university: string | null;
  major: string | null;
  hometown: string | null;
  bio: string | null;
  status: RoommateProfileStatus;
  matchScore: number;
  factors: CompatibilityFactor[];
  isPhoneUnlocked: boolean;
  phone: string | null;
  email: null;
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedRoommateCandidatesDTO {
  items: RoommateCandidateSummaryDTO[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface RoommateCompatibilityResponseDTO {
  targetProfileId: string;
  matchScore: number;
  factors: CompatibilityFactor[];
}

export interface RoommateCandidateUserSelect {
  id: string;
  fullName: string;
  avatarUrl: string | null;
  role: string;
  accountStatus: string;
}

export interface RoommateProfileUserSelect extends RoommateCandidateUserSelect {
  phone: string;
}

export interface RoommateCandidateListRecord {
  id: string;
  userId: string;
  gender: string;
  preferredGender: string;
  districtKeyword: string;
  maxBudget: Prisma.Decimal | number;
  sleepSchedule: string;
  smoking: boolean;
  hasPets: boolean;
  cookingFrequency: string;
  noiseLevel: string;
  university: string | null;
  major: string | null;
  hometown: string | null;
  bio: string | null;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  user: RoommateCandidateUserSelect;
}

export interface RoommateProfileWithUserRecord extends RoommateCandidateListRecord {
  user: RoommateProfileUserSelect;
}
