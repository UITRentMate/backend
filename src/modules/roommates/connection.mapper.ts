import {
  ROOMMATE_CONNECTION_STATUS,
  type CookingFrequency,
  type NoiseLevel,
  type PreferredGender,
  type RoommateConnectionStatus,
  type RoommateGender,
  type RoommateProfileStatus,
  type SleepSchedule,
} from '../../common/constants/roommate.constants';
import type {
  RoommateConnectionCounterpartDTO,
  RoommateConnectionDTO,
  RoommateConnectionItemDirection,
  RoommateConnectionWithProfilesRecord,
} from './connection.types';
import type { RoommateProfileWithUserRecord } from './roommate.types';

function mapCounterpartDTO(
  profile: RoommateProfileWithUserRecord,
  isPhoneUnlocked: boolean,
): RoommateConnectionCounterpartDTO {
  return {
    profileId: profile.id,
    userId: profile.userId,
    displayName: profile.user.fullName,
    avatarUrl: profile.user.avatarUrl,
    gender: profile.gender as RoommateGender,
    preferredGender: profile.preferredGender as PreferredGender,
    districtKeyword: profile.districtKeyword,
    maxBudget: Number(profile.maxBudget),
    sleepSchedule: profile.sleepSchedule as SleepSchedule,
    smoking: profile.smoking,
    hasPets: profile.hasPets,
    cookingFrequency: profile.cookingFrequency as CookingFrequency,
    noiseLevel: profile.noiseLevel as NoiseLevel,
    university: profile.university,
    major: profile.major,
    hometown: profile.hometown,
    bio: profile.bio,
    profileStatus: profile.status as RoommateProfileStatus,
    isPhoneUnlocked,
    phone: isPhoneUnlocked ? profile.user.phone : null,
    email: null,
  };
}

/**
 * Chuyển bản ghi RoommateConnection sang DTO theo góc nhìn của người xem (`viewerProfileId`).
 * Theo BR-22, chỉ mở khóa số điện thoại đối phương khi `status === 'ACCEPTED'`.
 */
export function mapToRoommateConnectionDTO(
  record: RoommateConnectionWithProfilesRecord,
  viewerProfileId: string,
): RoommateConnectionDTO {
  const isSender = record.senderProfileId === viewerProfileId;
  const direction: RoommateConnectionItemDirection = isSender ? 'SENT' : 'RECEIVED';
  const counterpartProfile = isSender ? record.receiverProfile : record.senderProfile;
  const isCounterpartActiveTenant =
    counterpartProfile.user.accountStatus === 'ACTIVE' &&
    counterpartProfile.user.role === 'TENANT';
  const isPhoneUnlocked =
    record.status === ROOMMATE_CONNECTION_STATUS.ACCEPTED && isCounterpartActiveTenant;

  return {
    id: record.id,
    senderProfileId: record.senderProfileId,
    receiverProfileId: record.receiverProfileId,
    direction,
    status: record.status as RoommateConnectionStatus,
    matchScore: record.matchScore === null ? null : Number(record.matchScore),
    message: record.message,
    counterpart: mapCounterpartDTO(counterpartProfile, isPhoneUnlocked),
    createdAt: record.createdAt.toISOString(),
    respondedAt: record.respondedAt ? record.respondedAt.toISOString() : null,
    acceptedAt: record.acceptedAt ? record.acceptedAt.toISOString() : null,
  };
}
