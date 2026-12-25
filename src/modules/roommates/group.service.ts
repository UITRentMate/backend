import crypto from 'node:crypto';
import {
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_NOTIFICATION_EVENT_TYPE,
  ROOMMATE_PROFILE_STATUS,
  ROOMMATE_RULES,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import { conversationEvents } from '../conversations/conversation.events';
import {
  mapToGroupInvitationDTO,
  mapToRoommateGroupDTO,
} from './group.mapper';
import {
  isActiveProfileMemberConflict,
  isGroupCodeConflict,
  RoommateGroupRepository,
} from './group.repository';
import {
  GROUP_CODE_ALPHABET,
  GROUP_CODE_MAX_RETRIES,
  GROUP_INVITATION_RESPOND_STATUS,
  type CreateGroupInvitationInput,
  type CreateRoommateGroupInput,
  type JoinGroupByCodeInput,
  type LeaveGroupResultDTO,
  type ListGroupInvitationsQuery,
  type PaginatedGroupInvitationsDTO,
  type RemoveGroupMemberResultDTO,
  type RespondGroupInvitationInput,
  type RoommateGroupDTO,
  type RoommateGroupInvitationDTO,
  type TransferGroupLeaderInput,
} from './group.types';
import { RoommateRepository } from './roommate.repository';
import type { RoommateProfileWithUserRecord } from './roommate.types';

function generateGroupCode(): string {
  let code = '';
  for (let i = 0; i < ROOMMATE_RULES.GROUP_CODE_LENGTH; i++) {
    code += GROUP_CODE_ALPHABET[crypto.randomInt(0, GROUP_CODE_ALPHABET.length)];
  }
  return code;
}

async function requireCallerProfile(userId: string): Promise<RoommateProfileWithUserRecord> {
  const myProfile = await RoommateRepository.findProfileByUserId(userId);
  if (!myProfile) {
    throw new ApiError(
      422,
      'ROOMMATE_PROFILE_REQUIRED',
      'Vui lòng tạo hồ sơ ở ghép trước khi thực hiện thao tác nhóm',
    );
  }
  return myProfile;
}

function isActiveTenantProfile(profile: RoommateProfileWithUserRecord): boolean {
  return profile.user.role === 'TENANT' && profile.user.accountStatus === 'ACTIVE';
}

export class RoommateGroupService {
  public static async createGroup(
    userId: string,
    input: CreateRoommateGroupInput,
  ): Promise<RoommateGroupDTO> {
    const myProfile = await requireCallerProfile(userId);

    const existingMembership = await RoommateGroupRepository.findActiveMembershipByProfileId(
      myProfile.id,
    );
    if (existingMembership) {
      throw new ApiError(
        409,
        'ALREADY_IN_ACTIVE_GROUP',
        'Bạn đang tham gia một nhóm ở ghép khác',
      );
    }

    for (let attempt = 0; attempt < GROUP_CODE_MAX_RETRIES; attempt++) {
      try {
        const created = await RoommateGroupRepository.createGroupWithChat({
          name: input.name,
          description: input.description,
          groupCode: generateGroupCode(),
          leaderProfileId: myProfile.id,
          leaderUserId: userId,
          districtKeyword: input.districtKeyword,
          budgetPerPerson: input.budgetPerPerson,
          maxMembers: input.maxMembers,
        });
        return mapToRoommateGroupDTO(created);
      } catch (error) {
        if (isActiveProfileMemberConflict(error)) {
          throw new ApiError(
            409,
            'ALREADY_IN_ACTIVE_GROUP',
            'Bạn đang tham gia một nhóm ở ghép khác',
          );
        }
        if (isGroupCodeConflict(error) && attempt < GROUP_CODE_MAX_RETRIES - 1) {
          continue;
        }
        throw error;
      }
    }

    throw new ApiError(500, 'INTERNAL_ERROR', 'Không thể sinh mã mời nhóm duy nhất');
  }

  public static async getMyGroup(userId: string): Promise<RoommateGroupDTO> {
    const myProfile = await requireCallerProfile(userId);
    const group = await RoommateGroupRepository.findActiveGroupDetailByProfileId(myProfile.id);
    if (!group) {
      throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Bạn hiện chưa tham gia nhóm ở ghép nào');
    }
    return mapToRoommateGroupDTO(group);
  }

  public static async inviteMember(
    userId: string,
    groupId: string,
    input: CreateGroupInvitationInput,
  ): Promise<RoommateGroupInvitationDTO> {
    const myProfile = await requireCallerProfile(userId);
    const group = await RoommateGroupRepository.findGroupById(groupId);
    if (!group || group.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
      throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
    }

    const activeMembers = group.members.filter((m) => m.leftAt === null);
    const myMembership = activeMembers.find((m) => m.profileId === myProfile.id);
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

    if (group.status === ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL) {
      throw new ApiError(
        409,
        'GROUP_LOCKED_BY_RENTAL_REQUEST',
        'Nhóm đang khóa do đã gửi yêu cầu thuê phòng',
      );
    }

    if (group.status === ROOMMATE_GROUP_STATUS.FULL || activeMembers.length >= group.maxMembers) {
      throw new ApiError(409, 'GROUP_FULL', 'Nhóm ở ghép đã đủ số lượng thành viên tối đa');
    }

    if (input.invitedProfileId === myProfile.id) {
      throw new ApiError(
        422,
        'INVALID_INVITATION_TARGET',
        'Bạn không thể tự mời chính mình vào nhóm',
      );
    }

    const targetProfile = await RoommateRepository.findProfileWithUserById(input.invitedProfileId);
    if (
      !targetProfile ||
      !isActiveTenantProfile(targetProfile) ||
      targetProfile.status !== ROOMMATE_PROFILE_STATUS.SEARCHING
    ) {
      throw new ApiError(
        404,
        'ROOMMATE_CANDIDATE_NOT_FOUND',
        'Hồ sơ ứng viên không tồn tại hoặc không khả dụng',
      );
    }

    const targetMembership = await RoommateGroupRepository.findActiveMembershipByProfileId(
      targetProfile.id,
    );
    if (targetMembership) {
      throw new ApiError(
        409,
        'ALREADY_IN_ACTIVE_GROUP',
        'Ứng viên hiện đang tham gia một nhóm ở ghép khác',
      );
    }

    const existingPending = await RoommateGroupRepository.findPendingInvitation(
      group.id,
      targetProfile.id,
    );
    if (existingPending) {
      throw new ApiError(
        409,
        'INVITATION_ALREADY_EXISTS',
        'Ứng viên này đã có lời mời đang chờ phản hồi cho nhóm',
      );
    }

    const created = await RoommateGroupRepository.createInvitationWithNotification(
      {
        groupId: group.id,
        invitedProfileId: targetProfile.id,
        invitedByProfileId: myProfile.id,
        message: input.message,
      },
      {
        recipientId: targetProfile.userId,
        eventType: ROOMMATE_NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_INVITED,
        title: `${myProfile.user.fullName} đã mời bạn tham gia nhóm ${group.name}`,
        payload: {
          content: input.message ?? `Bạn nhận được lời mời tham gia nhóm ở ghép "${group.name}".`,
          actionUrl: `/roommate-groups/invitations`,
          relatedEntityType: 'ROOMMATE_GROUP',
          relatedEntityId: group.id,
          metadata: {
            groupId: group.id,
            groupName: group.name,
            invitedByProfileId: myProfile.id,
          },
        },
      },
    );

    return mapToGroupInvitationDTO(created, {
      viewerProfileId: myProfile.id,
      viewerIsActiveMember: true,
    });
  }

  public static async listInvitations(
    userId: string,
    query: ListGroupInvitationsQuery,
  ): Promise<PaginatedGroupInvitationsDTO> {
    const myProfile = await requireCallerProfile(userId);
    const [{ items, totalItems }, myMembership] = await Promise.all([
      RoommateGroupRepository.listInvitations(myProfile.id, query),
      RoommateGroupRepository.findActiveMembershipByProfileId(myProfile.id),
    ]);

    return {
      items: items.map((item) =>
        mapToGroupInvitationDTO(item, {
          viewerProfileId: myProfile.id,
          viewerIsActiveMember: myMembership?.groupId === item.groupId,
        }),
      ),
      page: query.page,
      pageSize: query.pageSize,
      totalItems,
      totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.pageSize),
    };
  }

  public static async respondInvitation(
    userId: string,
    invitationId: string,
    input: RespondGroupInvitationInput,
  ): Promise<{ invitation: RoommateGroupInvitationDTO; group?: RoommateGroupDTO }> {
    const myProfile = await requireCallerProfile(userId);
    const invitation = await RoommateGroupRepository.findInvitationById(invitationId);

    if (!invitation) {
      throw new ApiError(404, 'INVITATION_NOT_FOUND', 'Lời mời vào nhóm không tồn tại');
    }

    const isInvitee = invitation.invitedProfileId === myProfile.id;
    const isLeader = invitation.group.leaderProfileId === myProfile.id;

    if (!isInvitee && !isLeader) {
      throw new ApiError(404, 'INVITATION_NOT_FOUND', 'Lời mời vào nhóm không tồn tại');
    }

    if (invitation.status !== ROOMMATE_GROUP_INVITATION_STATUS.PENDING) {
      throw new ApiError(
        409,
        'INVITATION_INVALID_STATUS',
        'Lời mời vào nhóm không còn ở trạng thái chờ phản hồi',
      );
    }

    if (input.status === GROUP_INVITATION_RESPOND_STATUS.CANCELLED) {
      if (!isLeader) {
        throw new ApiError(
          403,
          'ROOMMATE_GROUP_FORBIDDEN',
          'Chỉ trưởng nhóm mới có quyền hủy lời mời',
        );
      }

      const updated = await RoommateGroupRepository.updateInvitationStatus({
        invitationId: invitation.id,
        groupId: invitation.groupId,
        callerProfileId: myProfile.id,
        nextStatus: ROOMMATE_GROUP_INVITATION_STATUS.CANCELLED,
        now: new Date(),
      });
      return {
        invitation: mapToGroupInvitationDTO(updated, {
          viewerProfileId: myProfile.id,
          viewerIsActiveMember: true,
        }),
      };
    }

    if (!isInvitee) {
      throw new ApiError(
        403,
        'ROOMMATE_GROUP_FORBIDDEN',
        'Chỉ ứng viên được mời mới có quyền chấp nhận hoặc từ chối lời mời',
      );
    }

    if (input.status === GROUP_INVITATION_RESPOND_STATUS.REJECTED) {
      const updated = await RoommateGroupRepository.updateInvitationStatus({
        invitationId: invitation.id,
        nextStatus: ROOMMATE_GROUP_INVITATION_STATUS.REJECTED,
        now: new Date(),
      });
      return {
        invitation: mapToGroupInvitationDTO(updated, {
          viewerProfileId: myProfile.id,
          viewerIsActiveMember: false,
        }),
      };
    }

    const result = await RoommateGroupRepository.acceptInvitationWithLock({
      invitationId: invitation.id,
      groupId: invitation.groupId,
      profileId: myProfile.id,
      userId,
      fullName: myProfile.user.fullName,
    });

    return {
      invitation: mapToGroupInvitationDTO(result.invitation, {
        viewerProfileId: myProfile.id,
        viewerIsActiveMember: true,
      }),
      group: mapToRoommateGroupDTO(result.group),
    };
  }

  public static async joinByCode(
    userId: string,
    input: JoinGroupByCodeInput,
  ): Promise<RoommateGroupDTO> {
    const myProfile = await requireCallerProfile(userId);
    const group = await RoommateGroupRepository.joinByCodeWithLock({
      groupCode: input.groupCode,
      profileId: myProfile.id,
      userId,
      fullName: myProfile.user.fullName,
    });
    return mapToRoommateGroupDTO(group);
  }

  public static async transferLeader(
    userId: string,
    groupId: string,
    input: TransferGroupLeaderInput,
  ): Promise<RoommateGroupDTO> {
    const myProfile = await requireCallerProfile(userId);
    const group = await RoommateGroupRepository.findGroupById(groupId);
    if (!group || group.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
      throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
    }

    const activeMembers = group.members.filter((m) => m.leftAt === null);
    const myMembership = activeMembers.find((m) => m.profileId === myProfile.id);
    if (!myMembership) {
      throw new ApiError(404, 'ROOMMATE_GROUP_NOT_FOUND', 'Nhóm ở ghép không tồn tại');
    }

    if (myMembership.role !== ROOMMATE_GROUP_MEMBER_ROLE.LEADER) {
      throw new ApiError(
        403,
        'ROOMMATE_GROUP_FORBIDDEN',
        'Chỉ trưởng nhóm hiện tại mới có quyền chuyển quyền trưởng nhóm',
      );
    }

    if (input.targetProfileId === myProfile.id) {
      throw new ApiError(
        422,
        'INVALID_TRANSFER_TARGET',
        'Bạn đang là trưởng nhóm hiện tại',
      );
    }

    const updated = await RoommateGroupRepository.transferLeaderTransaction({
      groupId,
      currentLeaderProfileId: myProfile.id,
      targetProfileId: input.targetProfileId,
      currentLeaderName: myProfile.user.fullName,
    });

    return mapToRoommateGroupDTO(updated);
  }

  public static async leaveGroup(
    userId: string,
    groupId: string,
  ): Promise<LeaveGroupResultDTO> {
    const myProfile = await requireCallerProfile(userId);
    const result = await RoommateGroupRepository.leaveGroupTransaction({
      groupId,
      profileId: myProfile.id,
      userId,
      fullName: myProfile.user.fullName,
    });

    if (result.dissolved && result.conversationSync) {
      conversationEvents.emitConversationUpdated({
        conversationId: result.conversationSync.id,
        participantIds: result.conversationSync.participantUserIds,
        lastMessagePreview: result.conversationSync.lastMessagePreview,
        lastMessageAt: result.conversationSync.lastMessageAt?.toISOString() ?? null,
        isLocked: true,
        canSend: false,
        canDelete: true,
        updatedAt: result.leftAt.toISOString(),
      });
    } else if (!result.dissolved && result.removedConversationId) {
      conversationEvents.emitConversationDeleted({
        conversationId: result.removedConversationId,
        participantIds: [userId],
        removedUserId: userId,
        deletedAt: result.leftAt.toISOString(),
      });
    }

    return {
      groupId,
      leftAt: result.leftAt.toISOString(),
      dissolved: result.dissolved,
      groupStatus: result.groupStatus,
    };
  }

  public static async removeMember(
    userId: string,
    groupId: string,
    memberId: string,
  ): Promise<RemoveGroupMemberResultDTO> {
    const myProfile = await requireCallerProfile(userId);
    const result = await RoommateGroupRepository.removeMemberTransaction({
      groupId,
      leaderProfileId: myProfile.id,
      memberId,
      leaderName: myProfile.user.fullName,
    });

    if (result.removedConversationId) {
      conversationEvents.emitConversationDeleted({
        conversationId: result.removedConversationId,
        participantIds: [result.removedUserId],
        removedUserId: result.removedUserId,
        deletedAt: result.leftAt.toISOString(),
      });
    }

    return {
      groupId,
      memberId: result.memberId,
      removedProfileId: result.removedProfileId,
      leftAt: result.leftAt.toISOString(),
      groupStatus: result.groupStatus,
    };
  }

  public static async dissolveGroup(
    userId: string,
    groupId: string,
  ): Promise<RoommateGroupDTO> {
    const myProfile = await requireCallerProfile(userId);
    const { group: dissolved, conversationSync, dissolvedAt } =
      await RoommateGroupRepository.dissolveGroupTransaction({
        groupId,
        leaderProfileId: myProfile.id,
        leaderName: myProfile.user.fullName,
      });

    if (conversationSync) {
      conversationEvents.emitConversationUpdated({
        conversationId: conversationSync.id,
        participantIds: conversationSync.participantUserIds,
        lastMessagePreview: conversationSync.lastMessagePreview,
        lastMessageAt: conversationSync.lastMessageAt?.toISOString() ?? null,
        isLocked: true,
        canSend: false,
        canDelete: true,
        updatedAt: dissolvedAt.toISOString(),
      });
    }

    return mapToRoommateGroupDTO(dissolved);
  }
}
