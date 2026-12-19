import {
  ROOMMATE_GROUP_INVITATION_STATUS,
  type RoommateGroupInvitationStatus,
  type RoommateGroupMemberRole,
  type RoommateGroupStatus,
} from '../../common/constants/roommate.constants';
import type {
  RoommateGroupDetailRecord,
  RoommateGroupDTO,
  RoommateGroupInvitationDTO,
  RoommateGroupInvitationRecord,
  RoommateGroupMemberDTO,
  RoommateGroupMemberRecord,
  RoommateGroupRentalRequestDTO,
  RoommateGroupRentalRequestRecord,
} from './group.types';

function toNumber(value: { toNumber(): number } | number): number {
  if (typeof value === 'number') return value;
  if (typeof value.toNumber === 'function') return value.toNumber();
  return Number(value);
}

function formatDateOnly(date: Date): string {
  return date.toISOString().split('T')[0];
}

export function mapToGroupMemberDTO(record: RoommateGroupMemberRecord): RoommateGroupMemberDTO {
  const isAccountActive = record.profile.user.accountStatus === 'ACTIVE';

  return {
    id: record.id,
    profileId: record.profileId,
    userId: record.profile.userId,
    fullName: record.profile.user.fullName,
    phone: isAccountActive ? record.profile.user.phone : null,
    avatarUrl: record.profile.user.avatarUrl,
    gender: record.profile.gender,
    sleepSchedule: record.profile.sleepSchedule,
    smoking: record.profile.smoking,
    hasPets: record.profile.hasPets,
    university: record.profile.university,
    major: record.profile.major,
    hometown: record.profile.hometown,
    role: record.role as RoommateGroupMemberRole,
    joinedAt: record.joinedAt.toISOString(),
  };
}

export function mapToGroupRentalRequestDTO(
  record: RoommateGroupRentalRequestRecord,
): RoommateGroupRentalRequestDTO {
  return {
    id: record.id,
    roomId: record.roomId,
    roomCode: record.room.roomCode,
    maxOccupants: record.room.maxOccupants,
    propertyId: record.room.property.id,
    propertyName: record.room.property.name,
    status: record.status,
    desiredStartDate: formatDateOnly(record.desiredStartDate),
    durationMonths: record.durationMonths,
    createdAt: record.createdAt.toISOString(),
  };
}

export function mapToRoommateGroupDTO(record: RoommateGroupDetailRecord): RoommateGroupDTO {
  const activeMembers = record.members.filter((member) => member.leftAt === null);

  return {
    id: record.id,
    name: record.name,
    description: record.description,
    groupCode: record.groupCode,
    leaderProfileId: record.leaderProfileId,
    districtKeyword: record.districtKeyword,
    budgetPerPerson: toNumber(record.budgetPerPerson),
    maxMembers: record.maxMembers,
    activeMemberCount: activeMembers.length,
    status: record.status as RoommateGroupStatus,
    conversationId: record.conversations[0]?.id ?? null,
    members: activeMembers.map(mapToGroupMemberDTO),
    rentalRequests: record.rentalRequests.map(mapToGroupRentalRequestDTO),
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export interface GroupInvitationMapperContext {
  viewerProfileId?: string;
  viewerIsActiveMember?: boolean;
}

export function mapToGroupInvitationDTO(
  record: RoommateGroupInvitationRecord,
  context: GroupInvitationMapperContext = {},
): RoommateGroupInvitationDTO {
  const canViewGroupCode =
    record.status === ROOMMATE_GROUP_INVITATION_STATUS.ACCEPTED ||
    context.viewerIsActiveMember === true ||
    (context.viewerProfileId !== undefined &&
      record.group.leaderProfileId === context.viewerProfileId);

  return {
    id: record.id,
    groupId: record.groupId,
    groupName: record.group.name,
    groupCode: canViewGroupCode ? record.group.groupCode : null,
    districtKeyword: record.group.districtKeyword,
    budgetPerPerson: toNumber(record.group.budgetPerPerson),
    maxMembers: record.group.maxMembers,
    groupStatus: record.group.status as RoommateGroupStatus,
    invitedProfileId: record.invitedProfileId,
    invitedByProfileId: record.invitedByProfileId,
    invitedUser: {
      id: record.invitedProfile.user.id,
      fullName: record.invitedProfile.user.fullName,
      avatarUrl: record.invitedProfile.user.avatarUrl,
    },
    invitedByUser: {
      id: record.invitedByProfile.user.id,
      fullName: record.invitedByProfile.user.fullName,
      avatarUrl: record.invitedByProfile.user.avatarUrl,
    },
    message: record.message,
    status: record.status as RoommateGroupInvitationStatus,
    createdAt: record.createdAt.toISOString(),
    respondedAt: record.respondedAt ? record.respondedAt.toISOString() : null,
  };
}
