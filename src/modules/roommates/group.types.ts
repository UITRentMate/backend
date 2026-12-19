import type {
  RoommateGroupInvitationStatus,
  RoommateGroupMemberRole,
  RoommateGroupStatus,
} from '../../common/constants/roommate.constants';

export const MAX_GROUP_NAME_LENGTH = 150;
export const MAX_GROUP_DESCRIPTION_LENGTH = 1000;
export const MAX_GROUP_DISTRICT_LENGTH = 180;
export const MAX_GROUP_INVITATION_MESSAGE_LENGTH = 500;
export const GROUP_CODE_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
export const GROUP_CODE_MAX_RETRIES = 10;
export const MAX_GROUP_INVITATION_PAGE = 10000;

export const GROUP_INVITATION_DIRECTION = {
  RECEIVED: 'RECEIVED',
  SENT: 'SENT',
  ALL: 'ALL',
} as const;

export type GroupInvitationDirection =
  (typeof GROUP_INVITATION_DIRECTION)[keyof typeof GROUP_INVITATION_DIRECTION];

export const GROUP_INVITATION_RESPOND_STATUS = {
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  CANCELLED: 'CANCELLED',
} as const;

export type GroupInvitationRespondStatus =
  (typeof GROUP_INVITATION_RESPOND_STATUS)[keyof typeof GROUP_INVITATION_RESPOND_STATUS];

export interface CreateRoommateGroupInput {
  name: string;
  description: string | null;
  districtKeyword: string;
  budgetPerPerson: number;
  maxMembers: number;
}

export interface CreateGroupInvitationInput {
  invitedProfileId: string;
  message: string | null;
}

export interface ListGroupInvitationsQuery {
  direction: GroupInvitationDirection;
  status?: RoommateGroupInvitationStatus;
  page: number;
  pageSize: number;
}

export interface RespondGroupInvitationInput {
  status: GroupInvitationRespondStatus;
}

export interface JoinGroupByCodeInput {
  groupCode: string;
}

export interface TransferGroupLeaderInput {
  targetProfileId: string;
}

export interface RoommateGroupMemberProfileRecord {
  id: string;
  userId: string;
  gender: string;
  sleepSchedule: string;
  smoking: boolean;
  hasPets: boolean;
  university: string | null;
  major: string | null;
  hometown: string | null;
  status: string;
  user: {
    id: string;
    fullName: string;
    phone: string;
    avatarUrl: string | null;
    role: string;
    accountStatus: string;
  };
}

export interface RoommateGroupMemberRecord {
  id: string;
  groupId: string;
  profileId: string;
  role: string;
  joinedAt: Date;
  leftAt: Date | null;
  profile: RoommateGroupMemberProfileRecord;
}

export interface RoommateGroupRentalRequestRecord {
  id: string;
  roomId: string;
  status: string;
  desiredStartDate: Date;
  durationMonths: number | null;
  createdAt: Date;
  room: {
    id: string;
    roomCode: string;
    maxOccupants: number;
    property: {
      id: string;
      name: string;
    };
  };
}

export interface RoommateGroupDetailRecord {
  id: string;
  name: string;
  description: string | null;
  groupCode: string;
  leaderProfileId: string;
  districtKeyword: string;
  budgetPerPerson: { toNumber(): number } | number;
  maxMembers: number;
  status: string;
  createdAt: Date;
  updatedAt: Date;
  members: RoommateGroupMemberRecord[];
  rentalRequests: RoommateGroupRentalRequestRecord[];
  conversations: Array<{ id: string }>;
}

export interface RoommateGroupInvitationRecord {
  id: string;
  groupId: string;
  invitedProfileId: string;
  invitedByProfileId: string;
  message: string | null;
  status: string;
  createdAt: Date;
  respondedAt: Date | null;
  group: {
    id: string;
    name: string;
    groupCode: string;
    districtKeyword: string;
    budgetPerPerson: { toNumber(): number } | number;
    maxMembers: number;
    status: string;
    leaderProfileId: string;
  };
  invitedProfile: {
    id: string;
    userId: string;
    user: {
      id: string;
      fullName: string;
      avatarUrl: string | null;
    };
  };
  invitedByProfile: {
    id: string;
    userId: string;
    user: {
      id: string;
      fullName: string;
      avatarUrl: string | null;
    };
  };
}

export interface RoommateGroupMemberDTO {
  id: string;
  profileId: string;
  userId: string;
  fullName: string;
  phone: string | null;
  avatarUrl: string | null;
  gender: string;
  sleepSchedule: string;
  smoking: boolean;
  hasPets: boolean;
  university: string | null;
  major: string | null;
  hometown: string | null;
  role: RoommateGroupMemberRole;
  joinedAt: string;
}

export interface RoommateGroupRentalRequestDTO {
  id: string;
  roomId: string;
  roomCode: string;
  maxOccupants: number;
  propertyId: string;
  propertyName: string;
  status: string;
  desiredStartDate: string;
  durationMonths: number | null;
  createdAt: string;
}

export interface RoommateGroupDTO {
  id: string;
  name: string;
  description: string | null;
  groupCode: string;
  leaderProfileId: string;
  districtKeyword: string;
  budgetPerPerson: number;
  maxMembers: number;
  activeMemberCount: number;
  status: RoommateGroupStatus;
  conversationId: string | null;
  members: RoommateGroupMemberDTO[];
  rentalRequests: RoommateGroupRentalRequestDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface RoommateGroupInvitationDTO {
  id: string;
  groupId: string;
  groupName: string;
  groupCode: string | null;
  districtKeyword: string;
  budgetPerPerson: number;
  maxMembers: number;
  groupStatus: RoommateGroupStatus;
  invitedProfileId: string;
  invitedByProfileId: string;
  invitedUser: {
    id: string;
    fullName: string;
    avatarUrl: string | null;
  };
  invitedByUser: {
    id: string;
    fullName: string;
    avatarUrl: string | null;
  };
  message: string | null;
  status: RoommateGroupInvitationStatus;
  createdAt: string;
  respondedAt: string | null;
}

export interface PaginatedGroupInvitationsDTO {
  items: RoommateGroupInvitationDTO[];
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface LeaveGroupResultDTO {
  groupId: string;
  leftAt: string;
  dissolved: boolean;
  groupStatus: RoommateGroupStatus;
}

export interface RemoveGroupMemberResultDTO {
  groupId: string;
  memberId: string;
  removedProfileId: string;
  leftAt: string;
  groupStatus: RoommateGroupStatus;
}
