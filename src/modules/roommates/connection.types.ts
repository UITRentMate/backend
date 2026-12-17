import type { Prisma } from '@prisma/client';
import type {
  CookingFrequency,
  NoiseLevel,
  PreferredGender,
  RoommateConnectionStatus,
  RoommateGender,
  RoommateProfileStatus,
  SleepSchedule,
} from '../../common/constants/roommate.constants';
import type { RoommateProfileWithUserRecord } from './roommate.types';

export const ROOMMATE_CONNECTION_DIRECTION = {
  SENT: 'SENT',
  RECEIVED: 'RECEIVED',
  ALL: 'ALL',
} as const;

export type RoommateConnectionDirection =
  (typeof ROOMMATE_CONNECTION_DIRECTION)[keyof typeof ROOMMATE_CONNECTION_DIRECTION];

export type RoommateConnectionItemDirection = 'SENT' | 'RECEIVED';

export const MAX_CONNECTION_MESSAGE_LENGTH = 500;
export const MAX_CONNECTION_PAGE = 10_000;

export interface CreateRoommateConnectionInput {
  receiverProfileId: string;
  message: string | null;
}

export interface ListRoommateConnectionsQuery {
  direction: RoommateConnectionDirection;
  status?: RoommateConnectionStatus;
  page: number;
  pageSize: number;
}

export interface RoommateConnectionCounterpartDTO {
  profileId: string;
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
  profileStatus: RoommateProfileStatus;
  isPhoneUnlocked: boolean;
  phone: string | null;
  email: null;
}

export interface RoommateConnectionDTO {
  id: string;
  senderProfileId: string;
  receiverProfileId: string;
  direction: RoommateConnectionItemDirection;
  status: RoommateConnectionStatus;
  matchScore: number | null;
  message: string | null;
  counterpart: RoommateConnectionCounterpartDTO;
  createdAt: string;
  respondedAt: string | null;
  acceptedAt: string | null;
}

export interface PaginatedRoommateConnectionsDTO {
  items: RoommateConnectionDTO[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface RoommateConnectionWithProfilesRecord {
  id: string;
  senderProfileId: string;
  receiverProfileId: string;
  matchScore: Prisma.Decimal | number | null;
  message: string | null;
  status: string;
  createdAt: Date;
  respondedAt: Date | null;
  acceptedAt: Date | null;
  senderProfile: RoommateProfileWithUserRecord;
  receiverProfile: RoommateProfileWithUserRecord;
}
