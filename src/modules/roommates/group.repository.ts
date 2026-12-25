import { Prisma } from '@prisma/client';
import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
} from '../../common/constants/chat.constants';
import {
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_NOTIFICATION_EVENT_TYPE,
  type RoommateGroupStatus,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  createNotification,
  createNotificationsBatch,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { buildActiveGroupRentalRequestWhere } from '../../common/utils/roommate-group-lock.util';
import { prisma } from '../../infrastructure/database/prisma';
import {
  GROUP_INVITATION_DIRECTION,
  type ListGroupInvitationsQuery,
  type RoommateGroupDetailRecord,
  type RoommateGroupInvitationRecord,
} from './group.types';

const GROUP_MEMBER_PROFILE_SELECT = {
  id: true,
  userId: true,
  gender: true,
  sleepSchedule: true,
  smoking: true,
  hasPets: true,
  university: true,
  major: true,
  hometown: true,
  status: true,
  user: {
    select: {
      id: true,
      fullName: true,
      phone: true,
      avatarUrl: true,
      role: true,
      accountStatus: true,
    },
  },
} as const;

const GROUP_DETAIL_SELECT = {
  id: true,
  name: true,
  description: true,
  groupCode: true,
  leaderProfileId: true,
  districtKeyword: true,
  budgetPerPerson: true,
  maxMembers: true,
  status: true,
  createdAt: true,
  updatedAt: true,
  members: {
    where: { leftAt: null },
    orderBy: [{ role: 'asc' }, { joinedAt: 'asc' }],
    select: {
      id: true,
      groupId: true,
      profileId: true,
      role: true,
      joinedAt: true,
      leftAt: true,
      profile: {
        select: GROUP_MEMBER_PROFILE_SELECT,
      },
    },
  },
  rentalRequests: {
    orderBy: [{ createdAt: 'desc' }],
    select: {
      id: true,
      roomId: true,
      status: true,
      desiredStartDate: true,
      durationMonths: true,
      createdAt: true,
      room: {
        select: {
          id: true,
          roomCode: true,
          maxOccupants: true,
          property: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      },
    },
  },
  conversations: {
    where: {
      relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
    },
    take: 1,
    select: {
      id: true,
    },
  },
} satisfies Prisma.RoommateGroupSelect;

const GROUP_INVITATION_SELECT = {
  id: true,
  groupId: true,
  invitedProfileId: true,
  invitedByProfileId: true,
  message: true,
  status: true,
  createdAt: true,
  respondedAt: true,
  group: {
    select: {
      id: true,
      name: true,
      groupCode: true,
      districtKeyword: true,
      budgetPerPerson: true,
      maxMembers: true,
      status: true,
      leaderProfileId: true,
    },
  },
  invitedProfile: {
    select: {
      id: true,
      userId: true,
      user: {
        select: {
          id: true,
          fullName: true,
          avatarUrl: true,
        },
      },
    },
  },
  invitedByProfile: {
    select: {
      id: true,
      userId: true,
      user: {
        select: {
          id: true,
          fullName: true,
          avatarUrl: true,
        },
      },
    },
  },
} as const;

interface LockedGroupRow {
  id: string;
  name: string;
  status: string;
  maxMembers: number;
  leaderProfileId: string;
  groupCode: string;
}

function getUniqueConstraintMeta(error: unknown): {
  modelName: string;
  target: string;
  message: string;
} | null {
  if (!(error instanceof Prisma.PrismaClientKnownRequestError) || error.code !== 'P2002') {
    return null;
  }
  const metaModel = typeof error.meta?.modelName === 'string' ? error.meta.modelName : '';
  const metaTarget = error.meta?.target;
  const targetStr = Array.isArray(metaTarget) ? metaTarget.join(',') : String(metaTarget ?? '');
  return {
    modelName: metaModel,
    target: targetStr.toLowerCase(),
    message: error.message.toLowerCase(),
  };
}

export function isGroupCodeConflict(error: unknown): boolean {
  const meta = getUniqueConstraintMeta(error);
  if (!meta) return false;
  return (
    meta.target.includes('group_code') ||
    meta.target.includes('groupcode') ||
    meta.message.includes('group_code') ||
    meta.message.includes('groupcode')
  );
}

export function isActiveProfileMemberConflict(error: unknown): boolean {
  const meta = getUniqueConstraintMeta(error);
  if (!meta) return false;
  if (
    meta.target.includes('uq_roommate_group_members_active_profile') ||
    meta.message.includes('uq_roommate_group_members_active_profile')
  ) {
    return true;
  }
  if (
    meta.modelName === 'RoommateGroupMember' &&
    (meta.target.includes('profile_id') || meta.target.includes('profileid'))
  ) {
    return true;
  }
  return (
    meta.message.includes('roommate_group_members') &&
    (meta.target.includes('profile_id') ||
      meta.target.includes('profileid') ||
      meta.message.includes('profile_id'))
  );
}

export function isPendingInvitationConflict(error: unknown): boolean {
  const meta = getUniqueConstraintMeta(error);
  if (!meta) return false;
  if (
    meta.target.includes('uq_roommate_group_invitations_pending') ||
    meta.message.includes('uq_roommate_group_invitations_pending')
  ) {
    return true;
  }
  const hasInvitationTargets =
    (meta.target.includes('group_id') && meta.target.includes('invited_profile_id')) ||
    (meta.target.includes('groupid') && meta.target.includes('invitedprofileid'));
  if (meta.modelName === 'RoommateGroupInvitation' && hasInvitationTargets) {
    return true;
  }
  return meta.message.includes('roommate_group_invitations') && hasInvitationTargets;
}

async function lockGroupById(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<LockedGroupRow | null> {
  const rows = await tx.$queryRaw<LockedGroupRow[]>`
    SELECT
      id,
      name,
      status,
      max_members AS "maxMembers",
      leader_profile_id AS "leaderProfileId",
      group_code AS "groupCode"
    FROM roommate_groups
    WHERE id = ${groupId}::uuid
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function lockGroupByCode(
  tx: Prisma.TransactionClient,
  groupCode: string,
): Promise<LockedGroupRow | null> {
  const rows = await tx.$queryRaw<LockedGroupRow[]>`
    SELECT
      id,
      name,
      status,
      max_members AS "maxMembers",
      leader_profile_id AS "leaderProfileId",
      group_code AS "groupCode"
    FROM roommate_groups
    WHERE group_code = ${groupCode}
    FOR UPDATE
  `;
  return rows[0] ?? null;
}

async function hasActiveRentalRequest(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<boolean> {
  const count = await tx.rentalRequest.count({
    where: buildActiveGroupRentalRequestWhere(groupId),
  });
  return count > 0;
}

export interface GroupConversationSyncRecord {
  id: string;
  lastMessagePreview: string | null;
  lastMessageAt: Date | null;
  participantUserIds: string[];
}

async function findGroupConversationForSync(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<GroupConversationSyncRecord | null> {
  const conversation = await tx.conversation.findFirst({
    where: {
      relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
      relatedId: groupId,
    },
    select: {
      id: true,
      lastMessagePreview: true,
      lastMessageAt: true,
      participants: {
        where: { deletedAt: null },
        select: { userId: true },
      },
    },
  });
  if (!conversation) {
    return null;
  }
  return {
    id: conversation.id,
    lastMessagePreview: conversation.lastMessagePreview,
    lastMessageAt: conversation.lastMessageAt,
    participantUserIds: conversation.participants.map((p) => p.userId),
  };
}

async function findGroupConversationId(
  tx: Prisma.TransactionClient,
  groupId: string,
): Promise<string | null> {
  const conversation = await tx.conversation.findFirst({
    where: {
      relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
      relatedId: groupId,
    },
    select: { id: true },
  });
  return conversation?.id ?? null;
}

async function addMemberAndSyncChat(
  tx: Prisma.TransactionClient,
  params: {
    group: LockedGroupRow;
    profileId: string;
    userId: string;
    fullName: string;
    invitationId?: string;
    now: Date;
  },
): Promise<RoommateGroupDetailRecord> {
  const { group, profileId, userId, fullName, invitationId, now } = params;

  if (group.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
    throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại hoặc đã giải tán');
  }

  if (group.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL) {
    throw new ApiError(
      409,
      'GROUP_LOCKED_BY_RENTAL_REQUEST',
      'Nhóm đang khóa do đã gửi yêu cầu thuê phòng',
    );
  }

  const activeCount = await tx.roommateGroupMember.count({
    where: { groupId: group.id, leftAt: null },
  });

  if (activeCount >= group.maxMembers) {
    throw new ApiError(409, 'GROUP_FULL', 'Nhóm ở ghép đã đủ số lượng thành viên tối đa');
  }

  const existingMembership = await tx.roommateGroupMember.findFirst({
    where: { profileId, leftAt: null },
    select: { id: true },
  });
  if (existingMembership) {
    throw new ApiError(
      409,
      'ALREADY_IN_ACTIVE_GROUP',
      'Bạn đang tham gia một nhóm ở ghép khác',
    );
  }

  await tx.roommateGroupMember.create({
    data: {
      groupId: group.id,
      profileId,
      role: ROOMMATE_GROUP_MEMBER_ROLE.MEMBER,
      joinedAt: now,
    },
  });

  const newActiveCount = activeCount + 1;
  if (newActiveCount >= group.maxMembers) {
    await tx.roommateGroup.update({
      where: { id: group.id },
      data: { status: ROOMMATE_GROUP_STATUS.FULL },
    });
  }

  if (invitationId) {
    const updatedInvite = await tx.roommateGroupInvitation.updateMany({
      where: {
        id: invitationId,
        status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
      },
      data: {
        status: ROOMMATE_GROUP_INVITATION_STATUS.ACCEPTED,
        respondedAt: now,
      },
    });
    if (updatedInvite.count === 0) {
      throw new ApiError(
        409,
        'INVITATION_INVALID_STATUS',
        'Lời mời vào nhóm không còn ở trạng thái chờ phản hồi',
      );
    }
  }

  const conversationId = await findGroupConversationId(tx, group.id);
  if (conversationId) {
    // leave/remove dùng deleteMany để gỡ quyền đọc/ghi chat nhóm ngay lập tức;
    // upsert reset deletedAt: null phòng trường hợp bản ghi participant từng bị ẩn mềm bởi module chat (BE-P5-04).
    await tx.conversationParticipant.upsert({
      where: {
        conversationId_userId: {
          conversationId,
          userId,
        },
      },
      create: {
        conversationId,
        userId,
        joinedAt: now,
      },
      update: {
        deletedAt: null,
        joinedAt: now,
      },
    });
  }

  const leaderProfile = await tx.roommateProfile.findUnique({
    where: { id: group.leaderProfileId },
    select: { userId: true },
  });
  if (leaderProfile) {
    await createNotification(tx, {
      recipientId: leaderProfile.userId,
      eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_JOINED,
      title: `${fullName} đã tham gia nhóm ${group.name}`,
      payload: {
        content: `${fullName} vừa gia nhập nhóm ở ghép "${group.name}".`,
        actionUrl: `/roommate-groups/${group.id}`,
        relatedEntityType: 'ROOMMATE_GROUP',
        relatedEntityId: group.id,
        metadata: {
          groupId: group.id,
          joinedProfileId: profileId,
          joinedUserName: fullName,
        },
      },
    });
  }

  const detail = await tx.roommateGroup.findUniqueOrThrow({
    where: { id: group.id },
    select: GROUP_DETAIL_SELECT,
  });

  return detail;
}

export class RoommateGroupRepository {
  public static async findActiveMembershipByProfileId(profileId: string) {
    return prisma.roommateGroupMember.findFirst({
      where: {
        profileId,
        leftAt: null,
        group: {
          status: { not: ROOMMATE_GROUP_STATUS.DISSOLVED },
        },
      },
      select: {
        id: true,
        groupId: true,
        role: true,
        profileId: true,
      },
    });
  }

  public static async findActiveGroupDetailByProfileId(
    profileId: string,
  ): Promise<RoommateGroupDetailRecord | null> {
    const membership = await prisma.roommateGroupMember.findFirst({
      where: {
        profileId,
        leftAt: null,
        group: {
          status: { not: ROOMMATE_GROUP_STATUS.DISSOLVED },
        },
      },
      select: { groupId: true },
    });

    if (!membership) {
      return null;
    }

    return prisma.roommateGroup.findUnique({
      where: { id: membership.groupId },
      select: GROUP_DETAIL_SELECT,
    });
  }

  public static async findGroupById(groupId: string): Promise<RoommateGroupDetailRecord | null> {
    return prisma.roommateGroup.findUnique({
      where: { id: groupId },
      select: GROUP_DETAIL_SELECT,
    });
  }

  public static async createGroupWithChat(input: {
    name: string;
    description: string | null;
    groupCode: string;
    leaderProfileId: string;
    leaderUserId: string;
    districtKeyword: string;
    budgetPerPerson: number;
    maxMembers: number;
  }): Promise<RoommateGroupDetailRecord> {
    return prisma.$transaction(async (tx) => {
      const now = new Date();
      const group = await tx.roommateGroup.create({
        data: {
          name: input.name,
          description: input.description,
          groupCode: input.groupCode,
          leaderProfileId: input.leaderProfileId,
          districtKeyword: input.districtKeyword,
          budgetPerPerson: input.budgetPerPerson,
          maxMembers: input.maxMembers,
          status: ROOMMATE_GROUP_STATUS.OPEN,
        },
        select: { id: true, name: true },
      });

      await tx.roommateGroupMember.create({
        data: {
          groupId: group.id,
          profileId: input.leaderProfileId,
          role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
          joinedAt: now,
        },
      });

      const conversation = await tx.conversation.create({
        data: {
          category: CONVERSATION_CATEGORY.ROOMMATE,
          relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
          relatedId: group.id,
          roommateGroupId: group.id,
          title: `Nhóm ở ghép: ${group.name}`,
        },
        select: { id: true },
      });

      await tx.conversationParticipant.create({
        data: {
          conversationId: conversation.id,
          userId: input.leaderUserId,
          joinedAt: now,
        },
      });

      return tx.roommateGroup.findUniqueOrThrow({
        where: { id: group.id },
        select: GROUP_DETAIL_SELECT,
      });
    });
  }

  public static async createInvitationWithNotification(
    input: {
      groupId: string;
      invitedProfileId: string;
      invitedByProfileId: string;
      message: string | null;
    },
    notification: CreateNotificationInput,
  ): Promise<RoommateGroupInvitationRecord> {
    try {
      return await prisma.$transaction(async (tx) => {
        const lockedGroup = await lockGroupById(tx, input.groupId);
        if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
          throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
        }

        const activeMembers = await tx.roommateGroupMember.findMany({
          where: { groupId: input.groupId, leftAt: null },
          select: { profileId: true, role: true },
        });
        const myMembership = activeMembers.find((m) => m.profileId === input.invitedByProfileId);
        if (!myMembership) {
          throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
        }

        if (myMembership.role !== ROOMMATE_GROUP_MEMBER_ROLE.LEADER) {
          throw new ApiError(
            403,
            'ROOMMATE_GROUP_FORBIDDEN',
            'Chỉ trưởng nhóm mới có quyền gửi lời mời vào nhóm',
          );
        }

        if (lockedGroup.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL) {
          throw new ApiError(
            409,
            'GROUP_LOCKED_BY_RENTAL_REQUEST',
            'Nhóm đang khóa do đã gửi yêu cầu thuê phòng',
          );
        }

        if (
          lockedGroup.status === ROOMMATE_GROUP_STATUS.FULL ||
          activeMembers.length >= lockedGroup.maxMembers
        ) {
          throw new ApiError(409, 'GROUP_FULL', 'Nhóm ở ghép đã đủ số lượng thành viên tối đa');
        }

        const targetMembership = await tx.roommateGroupMember.findFirst({
          where: {
            profileId: input.invitedProfileId,
            leftAt: null,
            group: { status: { not: ROOMMATE_GROUP_STATUS.DISSOLVED } },
          },
          select: { id: true },
        });
        if (targetMembership) {
          throw new ApiError(
            409,
            'ALREADY_IN_ACTIVE_GROUP',
            'Ứng viên hiện đang tham gia một nhóm ở ghép khác',
          );
        }

        const created = await tx.roommateGroupInvitation.create({
          data: {
            groupId: input.groupId,
            invitedProfileId: input.invitedProfileId,
            invitedByProfileId: input.invitedByProfileId,
            message: input.message,
            status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
          },
          select: GROUP_INVITATION_SELECT,
        });

        await createNotification(tx, notification);
        return created;
      });
    } catch (error) {
      if (isPendingInvitationConflict(error)) {
        throw new ApiError(
          409,
          'INVITATION_ALREADY_EXISTS',
          'Ứng viên này đã có lời mời đang chờ phản hồi cho nhóm',
        );
      }
      throw error;
    }
  }

  public static async listInvitations(
    myProfileId: string,
    query: ListGroupInvitationsQuery,
  ): Promise<{ items: RoommateGroupInvitationRecord[]; totalItems: number }> {
    const directionFilter: Prisma.RoommateGroupInvitationWhereInput =
      query.direction === GROUP_INVITATION_DIRECTION.RECEIVED
        ? { invitedProfileId: myProfileId }
        : query.direction === GROUP_INVITATION_DIRECTION.SENT
          ? { invitedByProfileId: myProfileId }
          : {
              OR: [
                { invitedProfileId: myProfileId },
                { invitedByProfileId: myProfileId },
              ],
            };

    const where: Prisma.RoommateGroupInvitationWhereInput = {
      ...directionFilter,
      ...(query.status ? { status: query.status } : {}),
    };

    const [items, totalItems] = await Promise.all([
      prisma.roommateGroupInvitation.findMany({
        where,
        select: GROUP_INVITATION_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.roommateGroupInvitation.count({ where }),
    ]);

    return { items, totalItems };
  }

  public static async findInvitationById(
    invitationId: string,
  ): Promise<RoommateGroupInvitationRecord | null> {
    return prisma.roommateGroupInvitation.findUnique({
      where: { id: invitationId },
      select: GROUP_INVITATION_SELECT,
    });
  }

  public static async findPendingInvitation(groupId: string, invitedProfileId: string) {
    return prisma.roommateGroupInvitation.findFirst({
      where: {
        groupId,
        invitedProfileId,
        status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
      },
      select: { id: true },
    });
  }

  public static async acceptInvitationWithLock(params: {
    invitationId: string;
    groupId: string;
    profileId: string;
    userId: string;
    fullName: string;
  }): Promise<{ invitation: RoommateGroupInvitationRecord; group: RoommateGroupDetailRecord }> {
    try {
      return await prisma.$transaction(async (tx) => {
        const lockedGroup = await lockGroupById(tx, params.groupId);
        if (!lockedGroup) {
          throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
        }

        const now = new Date();
        const group = await addMemberAndSyncChat(tx, {
          group: lockedGroup,
          profileId: params.profileId,
          userId: params.userId,
          fullName: params.fullName,
          invitationId: params.invitationId,
          now,
        });

        const invitation = await tx.roommateGroupInvitation.findUniqueOrThrow({
          where: { id: params.invitationId },
          select: GROUP_INVITATION_SELECT,
        });

        return { invitation, group };
      });
    } catch (error) {
      if (isActiveProfileMemberConflict(error)) {
        throw new ApiError(
          409,
          'ALREADY_IN_ACTIVE_GROUP',
          'Bạn đang tham gia một nhóm ở ghép khác',
        );
      }
      throw error;
    }
  }

  public static async updateInvitationStatus(params: {
    invitationId: string;
    groupId?: string;
    callerProfileId?: string;
    nextStatus: 'REJECTED' | 'CANCELLED';
    now: Date;
  }): Promise<RoommateGroupInvitationRecord> {
    return prisma.$transaction(async (tx) => {
      if (params.nextStatus === ROOMMATE_GROUP_INVITATION_STATUS.CANCELLED && params.groupId) {
        const lockedGroup = await lockGroupById(tx, params.groupId);
        if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
          throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
        }
        if (
          params.callerProfileId !== undefined &&
          lockedGroup.leaderProfileId !== params.callerProfileId
        ) {
          throw new ApiError(
            403,
            'ROOMMATE_GROUP_FORBIDDEN',
            'Chỉ trưởng nhóm mới có quyền hủy lời mời',
          );
        }
      }

      const updated = await tx.roommateGroupInvitation.updateMany({
        where: {
          id: params.invitationId,
          status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
        },
        data: {
          status: params.nextStatus,
          respondedAt: params.now,
        },
      });
      if (updated.count === 0) {
        throw new ApiError(
          409,
          'INVITATION_INVALID_STATUS',
          'Lời mời vào nhóm không còn ở trạng thái chờ phản hồi',
        );
      }

      return tx.roommateGroupInvitation.findUniqueOrThrow({
        where: { id: params.invitationId },
        select: GROUP_INVITATION_SELECT,
      });
    });
  }

  public static async joinByCodeWithLock(params: {
    groupCode: string;
    profileId: string;
    userId: string;
    fullName: string;
  }): Promise<RoommateGroupDetailRecord> {
    try {
      return await prisma.$transaction(async (tx) => {
        const lockedGroup = await lockGroupByCode(tx, params.groupCode);
        if (!lockedGroup) {
          throw new ApiError(
            404,
            'ROOMMATE_GROUP_NOT_FOUND',
            'Không tìm thấy nhóm ở ghép với mã mời này',
          );
        }

        return addMemberAndSyncChat(tx, {
          group: lockedGroup,
          profileId: params.profileId,
          userId: params.userId,
          fullName: params.fullName,
          now: new Date(),
        });
      });
    } catch (error) {
      if (isActiveProfileMemberConflict(error)) {
        throw new ApiError(
          409,
          'ALREADY_IN_ACTIVE_GROUP',
          'Bạn đang tham gia một nhóm ở ghép khác',
        );
      }
      throw error;
    }
  }

  public static async transferLeaderTransaction(params: {
    groupId: string;
    currentLeaderProfileId: string;
    targetProfileId: string;
    currentLeaderName: string;
  }): Promise<RoommateGroupDetailRecord> {
    return prisma.$transaction(async (tx) => {
      const lockedGroup = await lockGroupById(tx, params.groupId);
      if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      if (lockedGroup.leaderProfileId !== params.currentLeaderProfileId) {
        throw new ApiError(
          403,
          'ROOMMATE_GROUP_FORBIDDEN',
          'Chỉ trưởng nhóm hiện tại mới có quyền chuyển quyền trưởng nhóm',
        );
      }

      if (
        lockedGroup.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL ||
        (await hasActiveRentalRequest(tx, params.groupId))
      ) {
        throw new ApiError(
          409,
          'GROUP_LOCKED_BY_RENTAL_REQUEST',
          'Không thể chuyển quyền trưởng nhóm khi nhóm đang gắn yêu cầu thuê phòng đang chờ duyệt hoặc đã duyệt',
        );
      }

      const targetMember = await tx.roommateGroupMember.findFirst({
        where: {
          groupId: params.groupId,
          profileId: params.targetProfileId,
          leftAt: null,
        },
        select: {
          id: true,
          profile: {
            select: {
              userId: true,
              user: { select: { fullName: true } },
            },
          },
        },
      });

      if (!targetMember) {
        throw new ApiError(
          404,
          'GROUP_MEMBER_NOT_FOUND',
          'Thành viên nhận quyền không tồn tại trong nhóm',
        );
      }

      // Demote old leader FIRST so uq_roommate_group_members_active_leader is never violated.
      await tx.roommateGroupMember.updateMany({
        where: {
          groupId: params.groupId,
          profileId: params.currentLeaderProfileId,
          leftAt: null,
          role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
        },
        data: { role: ROOMMATE_GROUP_MEMBER_ROLE.MEMBER },
      });

      await tx.roommateGroupMember.update({
        where: { id: targetMember.id },
        data: { role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER },
      });

      await tx.roommateGroup.update({
        where: { id: params.groupId },
        data: { leaderProfileId: params.targetProfileId },
      });

      await createNotification(tx, {
        recipientId: targetMember.profile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_LEADER_CHANGED,
        title: `Bạn đã được chuyển quyền trưởng nhóm ${lockedGroup.name}`,
        payload: {
          content: `${params.currentLeaderName} đã chuyển quyền trưởng nhóm "${lockedGroup.name}" cho bạn.`,
          actionUrl: `/roommate-groups/${params.groupId}`,
          relatedEntityType: 'ROOMMATE_GROUP',
          relatedEntityId: params.groupId,
          metadata: {
            groupId: params.groupId,
            previousLeaderProfileId: params.currentLeaderProfileId,
            newLeaderProfileId: params.targetProfileId,
          },
        },
      });

      return tx.roommateGroup.findUniqueOrThrow({
        where: { id: params.groupId },
        select: GROUP_DETAIL_SELECT,
      });
    });
  }

  public static async leaveGroupTransaction(params: {
    groupId: string;
    profileId: string;
    userId: string;
    fullName: string;
  }): Promise<{
    leftAt: Date;
    dissolved: boolean;
    groupStatus: RoommateGroupStatus;
    removedConversationId: string | null;
    conversationSync: GroupConversationSyncRecord | null;
  }> {
    return prisma.$transaction(async (tx) => {
      const lockedGroup = await lockGroupById(tx, params.groupId);
      if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      const activeMembers = await tx.roommateGroupMember.findMany({
        where: { groupId: params.groupId, leftAt: null },
        select: {
          id: true,
          profileId: true,
          role: true,
          profile: {
            select: { userId: true },
          },
        },
      });

      const myMembership = activeMembers.find((member) => member.profileId === params.profileId);
      if (!myMembership) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Bạn không phải thành viên của nhóm này');
      }

      if (
        lockedGroup.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL ||
        (await hasActiveRentalRequest(tx, params.groupId))
      ) {
        throw new ApiError(
          409,
          'GROUP_LOCKED_BY_RENTAL_REQUEST',
          'Không thể rời nhóm khi nhóm đang gắn yêu cầu thuê phòng đang chờ duyệt hoặc đã duyệt',
        );
      }

      const now = new Date();
      const isLeader = myMembership.role === ROOMMATE_GROUP_MEMBER_ROLE.LEADER;

      if (isLeader && activeMembers.length > 1) {
        throw new ApiError(
          422,
          'LEADER_TRANSFER_REQUIRED',
          'Trưởng nhóm bắt buộc phải chuyển quyền đại diện cho thành viên khác trước khi rời nhóm',
        );
      }

      if (isLeader && activeMembers.length === 1) {
        await tx.roommateGroupMember.update({
          where: { id: myMembership.id },
          data: { leftAt: now },
        });

        // Khóa chỉ đọc của chat nhóm sau khi DISSOLVED được enforce bởi module chat (BE-P5-04/05)
        // dựa trên `roommateGroup.status === 'DISSOLVED'`.
        await tx.roommateGroup.update({
          where: { id: params.groupId },
          data: { status: ROOMMATE_GROUP_STATUS.DISSOLVED },
        });

        await tx.roommateGroupInvitation.updateMany({
          where: {
            groupId: params.groupId,
            status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
          },
          data: {
            status: ROOMMATE_GROUP_INVITATION_STATUS.CANCELLED,
            respondedAt: now,
          },
        });

        const conversationSync = await findGroupConversationForSync(tx, params.groupId);

        return {
          leftAt: now,
          dissolved: true,
          groupStatus: ROOMMATE_GROUP_STATUS.DISSOLVED,
          removedConversationId: null,
          conversationSync,
        };
      }

      await tx.roommateGroupMember.update({
        where: { id: myMembership.id },
        data: { leftAt: now },
      });

      const nextStatus: RoommateGroupStatus =
        lockedGroup.status === ROOMMATE_GROUP_STATUS.FULL
          ? ROOMMATE_GROUP_STATUS.OPEN
          : (lockedGroup.status as RoommateGroupStatus);

      if (lockedGroup.status === ROOMMATE_GROUP_STATUS.FULL) {
        await tx.roommateGroup.update({
          where: { id: params.groupId },
          data: { status: ROOMMATE_GROUP_STATUS.OPEN },
        });
      }

      const conversationId = await findGroupConversationId(tx, params.groupId);
      if (conversationId) {
        await tx.conversationParticipant.deleteMany({
          where: { conversationId, userId: params.userId },
        });
      }

      const remainingMembers = activeMembers.filter((m) => m.profileId !== params.profileId);
      await createNotificationsBatch(
        tx,
        remainingMembers.map((member) => ({
          recipientId: member.profile.userId,
          eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_MEMBER_LEFT,
          title: `${params.fullName} đã rời nhóm ${lockedGroup.name}`,
          payload: {
            content: `${params.fullName} đã rời khỏi nhóm ở ghép "${lockedGroup.name}".`,
            actionUrl: `/roommate-groups/${params.groupId}`,
            relatedEntityType: 'ROOMMATE_GROUP',
            relatedEntityId: params.groupId,
            metadata: {
              groupId: params.groupId,
              leftProfileId: params.profileId,
            },
          },
        })),
      );

      return {
        leftAt: now,
        dissolved: false,
        groupStatus: nextStatus,
        removedConversationId: conversationId,
        conversationSync: null,
      };
    });
  }

  public static async removeMemberTransaction(params: {
    groupId: string;
    leaderProfileId: string;
    memberId: string;
    leaderName: string;
  }): Promise<{
    memberId: string;
    removedProfileId: string;
    removedUserId: string;
    leftAt: Date;
    groupStatus: RoommateGroupStatus;
    removedConversationId: string | null;
  }> {
    return prisma.$transaction(async (tx) => {
      const lockedGroup = await lockGroupById(tx, params.groupId);
      if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      const leaderMembership = await tx.roommateGroupMember.findFirst({
        where: {
          groupId: params.groupId,
          profileId: params.leaderProfileId,
          leftAt: null,
        },
        select: { role: true },
      });

      if (!leaderMembership) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      if (leaderMembership.role !== ROOMMATE_GROUP_MEMBER_ROLE.LEADER) {
        throw new ApiError(
          403,
          'ROOMMATE_GROUP_FORBIDDEN',
          'Chỉ trưởng nhóm mới có quyền gỡ thành viên khỏi nhóm',
        );
      }

      if (
        lockedGroup.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL ||
        (await hasActiveRentalRequest(tx, params.groupId))
      ) {
        throw new ApiError(
          409,
          'GROUP_LOCKED_BY_RENTAL_REQUEST',
          'Không thể gỡ thành viên khi nhóm đang gắn yêu cầu thuê phòng đang chờ duyệt hoặc đã duyệt',
        );
      }

      const targetMember = await tx.roommateGroupMember.findFirst({
        where: {
          id: params.memberId,
          groupId: params.groupId,
          leftAt: null,
        },
        select: {
          id: true,
          profileId: true,
          role: true,
          profile: {
            select: { userId: true },
          },
        },
      });

      if (!targetMember) {
        throw new ApiError(404, 'GROUP_MEMBER_NOT_FOUND', 'Thành viên không tồn tại trong nhóm');
      }

      if (targetMember.profileId === params.leaderProfileId) {
        throw new ApiError(
          422,
          'CANNOT_REMOVE_LEADER',
          'Không thể tự gỡ trưởng nhóm. Vui lòng chuyển quyền trưởng nhóm hoặc giải tán nhóm',
        );
      }

      const now = new Date();
      await tx.roommateGroupMember.update({
        where: { id: targetMember.id },
        data: { leftAt: now },
      });

      const nextStatus: RoommateGroupStatus =
        lockedGroup.status === ROOMMATE_GROUP_STATUS.FULL
          ? ROOMMATE_GROUP_STATUS.OPEN
          : (lockedGroup.status as RoommateGroupStatus);

      if (lockedGroup.status === ROOMMATE_GROUP_STATUS.FULL) {
        await tx.roommateGroup.update({
          where: { id: params.groupId },
          data: { status: ROOMMATE_GROUP_STATUS.OPEN },
        });
      }

      const conversationId = await findGroupConversationId(tx, params.groupId);
      if (conversationId) {
        await tx.conversationParticipant.deleteMany({
          where: { conversationId, userId: targetMember.profile.userId },
        });
      }

      await createNotification(tx, {
        recipientId: targetMember.profile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_MEMBER_REMOVED,
        title: `Bạn đã bị gỡ khỏi nhóm ${lockedGroup.name}`,
        payload: {
          content: `${params.leaderName} đã gỡ bạn khỏi nhóm ở ghép "${lockedGroup.name}".`,
          actionUrl: `/roommate-groups`,
          relatedEntityType: 'ROOMMATE_GROUP',
          relatedEntityId: params.groupId,
          metadata: {
            groupId: params.groupId,
            removedMemberId: targetMember.id,
          },
        },
      });

      return {
        memberId: targetMember.id,
        removedProfileId: targetMember.profileId,
        removedUserId: targetMember.profile.userId,
        leftAt: now,
        groupStatus: nextStatus,
        removedConversationId: conversationId,
      };
    });
  }

  public static async dissolveGroupTransaction(params: {
    groupId: string;
    leaderProfileId: string;
    leaderName: string;
  }): Promise<{
    group: RoommateGroupDetailRecord;
    conversationSync: GroupConversationSyncRecord | null;
    dissolvedAt: Date;
  }> {
    return prisma.$transaction(async (tx) => {
      const lockedGroup = await lockGroupById(tx, params.groupId);
      if (!lockedGroup || lockedGroup.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      const activeMembers = await tx.roommateGroupMember.findMany({
        where: { groupId: params.groupId, leftAt: null },
        select: {
          id: true,
          profileId: true,
          role: true,
          profile: {
            select: { userId: true },
          },
        },
      });

      const leaderMembership = activeMembers.find((m) => m.profileId === params.leaderProfileId);
      if (!leaderMembership) {
        throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
      }

      if (leaderMembership.role !== ROOMMATE_GROUP_MEMBER_ROLE.LEADER) {
        throw new ApiError(
          403,
          'ROOMMATE_GROUP_FORBIDDEN',
          'Chỉ trưởng nhóm mới có quyền giải tán nhóm',
        );
      }

      if (
        lockedGroup.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL ||
        (await hasActiveRentalRequest(tx, params.groupId))
      ) {
        throw new ApiError(
          409,
          'GROUP_LOCKED_BY_RENTAL_REQUEST',
          'Không thể giải tán nhóm khi nhóm đang gắn yêu cầu thuê phòng đang chờ duyệt hoặc đã duyệt',
        );
      }

      const now = new Date();
      // Khóa chỉ đọc của chat nhóm sau khi DISSOLVED được enforce bởi module chat (BE-P5-04/05)
      // dựa trên `roommateGroup.status === 'DISSOLVED'`.
      await tx.roommateGroup.update({
        where: { id: params.groupId },
        data: { status: ROOMMATE_GROUP_STATUS.DISSOLVED },
      });

      await tx.roommateGroupMember.updateMany({
        where: { groupId: params.groupId, leftAt: null },
        data: { leftAt: now },
      });

      await tx.roommateGroupInvitation.updateMany({
        where: {
          groupId: params.groupId,
          status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
        },
        data: {
          status: ROOMMATE_GROUP_INVITATION_STATUS.CANCELLED,
          respondedAt: now,
        },
      });

      const otherMembers = activeMembers.filter((m) => m.profileId !== params.leaderProfileId);
      await createNotificationsBatch(
        tx,
        otherMembers.map((member) => ({
          recipientId: member.profile.userId,
          eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_DISSOLVED,
          title: `Nhóm ${lockedGroup.name} đã bị giải tán`,
          payload: {
            content: `${params.leaderName} đã giải tán nhóm ở ghép "${lockedGroup.name}".`,
            actionUrl: `/roommate-groups`,
            relatedEntityType: 'ROOMMATE_GROUP',
            relatedEntityId: params.groupId,
            metadata: {
              groupId: params.groupId,
            },
          },
        })),
      );

      const [group, conversationSync] = await Promise.all([
        tx.roommateGroup.findUniqueOrThrow({
          where: { id: params.groupId },
          select: GROUP_DETAIL_SELECT,
        }),
        findGroupConversationForSync(tx, params.groupId),
      ]);

      return {
        group,
        conversationSync,
        dissolvedAt: now,
      };
    });
  }
}
