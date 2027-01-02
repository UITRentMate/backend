import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import type { Prisma } from '@prisma/client';
import { ApiError } from '../../src/common/errors/api-error';
import {
  buildActiveGroupRentalRequestWhere,
  unlockGroupByRentalRequestId,
  unlockGroupIfNoActiveRentalRequests,
} from '../../src/common/utils/roommate-group-lock.util';
import { CONTRACT_STATUS, LIVE_CONTRACT_STATUSES } from '../../src/common/constants/phase3-status';
import {
  registerConversationEventHooks,
  resetConversationEventHooks,
} from '../../src/modules/conversations/conversation.events';
import type { ConversationRepository } from '../../src/modules/conversations/conversation.repository';
import { ConversationService } from '../../src/modules/conversations/conversation.service';
import type {
  ConversationDeletedEvent,
  ConversationUpdatedEvent,
} from '../../src/modules/conversations/conversation.types';
import { closeLiquidationContractAndRoom } from '../../src/modules/invoice-payments/invoice-payment.repository';
import { prisma } from '../../src/infrastructure/database/prisma';
import { RentalRequestRepository } from '../../src/modules/rental-requests/rental-request.repository';
import { RentalRequestService } from '../../src/modules/rental-requests/rental-request.service';
import { RoommateGroupRepository } from '../../src/modules/roommates/group.repository';
import { RoommateGroupService } from '../../src/modules/roommates/group.service';
import { RoommateRepository } from '../../src/modules/roommates/roommate.repository';

const GROUP_ID = '550e8400-e29b-41d4-a716-446655440100';
const REQUEST_ID = '550e8400-e29b-41d4-a716-446655440101';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440102';
const CONV_ID = '550e8400-e29b-41d4-a716-446655440103';
const USER_LEADER = '550e8400-e29b-41d4-a716-446655440110';
const USER_MEMBER = '550e8400-e29b-41d4-a716-446655440111';
const PROFILE_LEADER = '550e8400-e29b-41d4-a716-446655440120';
const PROFILE_MEMBER = '550e8400-e29b-41d4-a716-446655440121';
const MEMBER_ROW_ID = '550e8400-e29b-41d4-a716-446655440130';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
  resetConversationEventHooks();
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function makeProfile(profileId: string, userId: string, fullName: string) {
  return {
    id: profileId,
    userId,
    user: {
      id: userId,
      fullName,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
  };
}

describe('RoommateGroup lock lifecycle & Socket.IO sync', () => {
  it('buildActiveGroupRentalRequestWhere matches PENDING or APPROVED with a LIVE contract or EXPIRED pendingMoveout', () => {
    assert.deepEqual(buildActiveGroupRentalRequestWhere(GROUP_ID), {
      roommateGroupId: GROUP_ID,
      OR: [
        { status: 'PENDING' },
        {
          status: 'APPROVED',
          contracts: {
            some: {
              OR: [
                { status: { in: [...LIVE_CONTRACT_STATUSES] } },
                { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
              ],
            },
          },
        },
      ],
    });
  });

  it('closeLiquidationContractAndRoom updates room before locking roommate_groups', async () => {
    const ops: string[] = [];
    const tx = {
      liquidation: {
        findUnique: async () => ({
          id: 'liq-1',
          status: 'AWAITING_PAYMENT',
          targetRoomStatus: 'VACANT',
        }),
        update: async () => {
          ops.push('liquidation.update');
        },
      },
      contract: {
        update: async () => {
          ops.push('contract.update');
          return { roomId: ROOM_ID, rentalRequestId: REQUEST_ID };
        },
      },
      contractResident: { updateMany: async () => ({ count: 0 }) },
      terminationNotice: { updateMany: async () => ({ count: 0 }) },
      room: {
        update: async () => {
          ops.push('room.update');
        },
      },
      rentalRequest: {
        findUnique: async () => {
          ops.push('rentalRequest.findUnique');
          return { roommateGroupId: GROUP_ID };
        },
        count: async () => 0,
      },
      $queryRaw: async () => {
        ops.push('roommate_groups.for_update');
        return [{ id: GROUP_ID, status: 'LOCKED_IN_RENTAL', maxMembers: 3 }];
      },
      roommateGroupMember: { count: async () => 2 },
      roommateGroup: {
        update: async () => {
          ops.push('roommateGroup.update');
        },
      },
      invoice: { findMany: async () => [] },
    } as unknown as Prisma.TransactionClient;

    await closeLiquidationContractAndRoom(tx, 'contract-1', new Date('2026-12-25T10:00:00.000Z'));
    assert.ok(ops.indexOf('room.update') < ops.indexOf('roommate_groups.for_update'));
    assert.ok(ops.includes('roommateGroup.update'));
  });

  it('openOrGetConversation rejects soft-deleted participant when locked and restores when reopened', async () => {
    const now = new Date('2026-12-25T10:00:00.000Z');
    const survivorOnly = {
      id: CONV_ID,
      category: 'ROOM_RENTAL',
      relatedType: 'CONTRACT',
      relatedId: 'contract-1',
      roomId: ROOM_ID,
      roommateGroupId: null,
      title: 'Hợp đồng P101',
      lastMessagePreview: null,
      lastMessageAt: null,
      createdAt: now,
      updatedAt: now,
      participants: [
        {
          conversationId: CONV_ID,
          userId: USER_MEMBER,
          lastReadAt: null,
          deletedAt: null,
          joinedAt: now,
          user: { id: USER_MEMBER, fullName: 'Landlord', role: 'LANDLORD', avatarUrl: null },
        },
      ],
    };
    const restoredConv = {
      ...survivorOnly,
      participants: [
        ...survivorOnly.participants,
        {
          conversationId: CONV_ID,
          userId: USER_LEADER,
          lastReadAt: null,
          deletedAt: null,
          joinedAt: now,
          user: { id: USER_LEADER, fullName: 'Tenant', role: 'TENANT', avatarUrl: null },
        },
      ],
    };
    let restoredCalled = false;
    const lockedService = new ConversationService({
      resolveContext: async () => ({
        exists: true,
        category: 'ROOM_RENTAL',
        relatedType: 'CONTRACT',
        relatedId: 'contract-1',
        relatedStatus: 'EXPIRED',
        eligibleToOpen: false,
        isLocked: true,
        lockReason: 'locked',
        participantIds: [USER_LEADER, USER_MEMBER],
        roomId: ROOM_ID,
        roomCode: '101',
        propertyName: 'Nhà A',
        roommateGroupId: null,
        roommateGroupName: null,
        defaultTitle: 'Hợp đồng P101',
      }),
      findByRelatedContext: async () => survivorOnly,
      restoreParticipant: async () => {
        restoredCalled = true;
        return restoredConv;
      },
      getUnreadCountsByConversation: async () => new Map([[CONV_ID, 0]]),
    } as unknown as ConversationRepository);

    await assert.rejects(
      () =>
        lockedService.openOrGetConversation(USER_LEADER, {
          relatedType: 'CONTRACT',
          relatedId: 'contract-1',
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404,
    );
    assert.equal(restoredCalled, false);

    const unlockedService = new ConversationService({
      resolveContext: async () => ({
        exists: true,
        category: 'ROOM_RENTAL',
        relatedType: 'CONTRACT',
        relatedId: 'contract-1',
        relatedStatus: 'LIQUIDATING',
        eligibleToOpen: true,
        isLocked: false,
        lockReason: null,
        participantIds: [USER_LEADER, USER_MEMBER],
        roomId: ROOM_ID,
        roomCode: '101',
        propertyName: 'Nhà A',
        roommateGroupId: null,
        roommateGroupName: null,
        defaultTitle: 'Hợp đồng P101',
      }),
      findByRelatedContext: async () => survivorOnly,
      restoreParticipant: async () => {
        restoredCalled = true;
        return restoredConv;
      },
      getUnreadCountsByConversation: async () => new Map([[CONV_ID, 0]]),
    } as unknown as ConversationRepository);

    const result = await unlockedService.openOrGetConversation(USER_LEADER, {
      relatedType: 'CONTRACT',
      relatedId: 'contract-1',
    });
    assert.equal(restoredCalled, true);
    assert.equal(result.created, false);
    assert.equal(result.conversation.participants.length, 2);
  });

  it('unlockGroupIfNoActiveRentalRequests unlocks LOCKED_IN_RENTAL group to OPEN or FULL only when no active requests remain', async () => {
    const updates: Array<{ status: string }> = [];
    const tx = {
      $queryRaw: async () => [{ id: GROUP_ID, status: 'LOCKED_IN_RENTAL', maxMembers: 3 }],
      rentalRequest: { count: async () => 0 },
      roommateGroupMember: { count: async () => 2 },
      roommateGroup: {
        update: async ({ data }: { data: { status: string } }) => {
          updates.push(data);
        },
      },
    } as unknown as Prisma.TransactionClient;

    await unlockGroupIfNoActiveRentalRequests(tx, GROUP_ID);
    assert.deepEqual(updates, [{ status: 'OPEN' }]);

    updates.length = 0;
    const fullTx = {
      ...tx,
      roommateGroupMember: { count: async () => 3 },
    } as unknown as Prisma.TransactionClient;
    await unlockGroupIfNoActiveRentalRequests(fullTx, GROUP_ID);
    assert.deepEqual(updates, [{ status: 'FULL' }]);

    updates.length = 0;
    const stillActiveTx = {
      ...tx,
      rentalRequest: { count: async () => 1 },
    } as unknown as Prisma.TransactionClient;
    await unlockGroupIfNoActiveRentalRequests(stillActiveTx, GROUP_ID);
    assert.deepEqual(updates, []);
  });

  it('unlockGroupByRentalRequestId skips null/unlinked requests and unlocks linked group', async () => {
    let calledLookup = false;
    const updates: Array<{ status: string }> = [];
    const noopTx = {
      rentalRequest: {
        findUnique: async () => {
          calledLookup = true;
          return null;
        },
      },
    } as unknown as Prisma.TransactionClient;

    await unlockGroupByRentalRequestId(noopTx, null);
    assert.equal(calledLookup, false);

    const linkedTx = {
      $queryRaw: async () => [{ id: GROUP_ID, status: 'LOCKED_IN_RENTAL', maxMembers: 4 }],
      rentalRequest: {
        findUnique: async () => ({ roommateGroupId: GROUP_ID }),
        count: async () => 0,
      },
      roommateGroupMember: { count: async () => 2 },
      roommateGroup: {
        update: async ({ data }: { data: { status: string } }) => {
          updates.push(data);
        },
      },
    } as unknown as Prisma.TransactionClient;

    await unlockGroupByRentalRequestId(linkedTx, REQUEST_ID);
    assert.deepEqual(updates, [{ status: 'OPEN' }]);
  });

  it('createRentalRequest rejects 2nd request with 409 GROUP_LOCKED_BY_RENTAL_REQUEST when group is LOCKED_IN_RENTAL', async () => {
    const fakeTx = {
      $queryRaw: async () => [],
      user: { findUnique: async () => ({ accountStatus: 'ACTIVE', hasBadDebt: false }) },
    };
    stub(prisma, '$transaction', async (work: any) => work(fakeTx));
    stub(prisma.contract, 'findMany', async () => []);
    stub(RentalRequestRepository, 'findEligiblePublicRoom', async () => ({
      id: ROOM_ID,
      roomCode: '101',
      maxOccupants: 4,
      property: { name: 'Nhà trọ A', landlordId: USER_MEMBER },
    }));
    stub(RentalRequestRepository, 'findPendingByTenantAndRoom', async () => null);
    stub(RentalRequestRepository, 'findGroupForRentalRequest', async () => ({
      id: GROUP_ID,
      status: 'LOCKED_IN_RENTAL',
      maxMembers: 4,
      leaderProfileId: PROFILE_LEADER,
      activeMemberCount: 2,
      callerMember: {
        role: 'LEADER',
        profileId: PROFILE_LEADER,
        profile: { userId: USER_LEADER },
      },
    }));

    await assert.rejects(
      () =>
        RentalRequestService.createRentalRequest(USER_LEADER, {
          roomId: ROOM_ID,
          roommateGroupId: GROUP_ID,
          desiredMoveInDate: '2027-01-15',
          durationMonths: 6,
          message: 'Xin thuê phòng cho nhóm',
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'GROUP_LOCKED_BY_RENTAL_REQUEST',
    );
  });

  it('RoommateGroupService emits targeted conversation:deleted on leave/remove and conversation:updated on dissolve/auto-dissolve', async () => {
    const deletedEvents: ConversationDeletedEvent[] = [];
    const updatedEvents: ConversationUpdatedEvent[] = [];
    registerConversationEventHooks({
      onConversationDeleted: (payload) => {
        deletedEvents.push(payload);
      },
      onConversationUpdated: (payload) => {
        updatedEvents.push(payload);
      },
    });

    stub(RoommateRepository, 'findProfileByUserId', async (uid: string) =>
      uid === USER_LEADER
        ? makeProfile(PROFILE_LEADER, USER_LEADER, 'Leader')
        : makeProfile(PROFILE_MEMBER, USER_MEMBER, 'Member'),
    );

    const ts = new Date('2026-12-25T10:00:00.000Z');

    // 1. Normal member leave -> evict only departed member
    stub(RoommateGroupRepository, 'leaveGroupTransaction', async () => ({
      leftAt: ts,
      dissolved: false,
      groupStatus: 'OPEN',
      removedConversationId: CONV_ID,
      conversationSync: null,
    }));
    await RoommateGroupService.leaveGroup(USER_MEMBER, GROUP_ID);
    assert.deepEqual(deletedEvents, [
      {
        conversationId: CONV_ID,
        participantIds: [USER_MEMBER],
        removedUserId: USER_MEMBER,
        deletedAt: ts.toISOString(),
      },
    ]);

    // 2. Remove member -> evict only removed member
    deletedEvents.length = 0;
    stub(RoommateGroupRepository, 'removeMemberTransaction', async () => ({
      memberId: MEMBER_ROW_ID,
      removedProfileId: PROFILE_MEMBER,
      removedUserId: USER_MEMBER,
      leftAt: ts,
      groupStatus: 'OPEN',
      removedConversationId: CONV_ID,
    }));
    await RoommateGroupService.removeMember(USER_LEADER, GROUP_ID, MEMBER_ROW_ID);
    assert.deepEqual(deletedEvents, [
      {
        conversationId: CONV_ID,
        participantIds: [USER_MEMBER],
        removedUserId: USER_MEMBER,
        deletedAt: ts.toISOString(),
      },
    ]);

    // 3. Last member leave (auto-dissolve) -> emit conversation:updated (locked)
    stub(RoommateGroupRepository, 'leaveGroupTransaction', async () => ({
      leftAt: ts,
      dissolved: true,
      groupStatus: 'DISSOLVED',
      removedConversationId: null,
      conversationSync: {
        id: CONV_ID,
        lastMessagePreview: 'Chào cả nhóm',
        lastMessageAt: ts,
        participantUserIds: [USER_LEADER],
      },
    }));
    await RoommateGroupService.leaveGroup(USER_LEADER, GROUP_ID);
    assert.deepEqual(updatedEvents, [
      {
        conversationId: CONV_ID,
        participantIds: [USER_LEADER],
        lastMessagePreview: 'Chào cả nhóm',
        lastMessageAt: ts.toISOString(),
        isLocked: true,
        canSend: false,
        canDelete: true,
        updatedAt: ts.toISOString(),
      },
    ]);

    // 4. Explicit dissolve -> emit conversation:updated (locked) to all active chat participants
    updatedEvents.length = 0;
    stub(RoommateGroupRepository, 'dissolveGroupTransaction', async () => ({
      group: {
        id: GROUP_ID,
        name: 'Nhóm test',
        description: null,
        groupCode: 'ABCD1234',
        leaderProfileId: PROFILE_LEADER,
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 3000000,
        maxMembers: 3,
        status: 'DISSOLVED',
        createdAt: ts,
        updatedAt: ts,
        members: [],
        rentalRequests: [],
        conversations: [{ id: CONV_ID }],
      },
      conversationSync: {
        id: CONV_ID,
        lastMessagePreview: null,
        lastMessageAt: null,
        participantUserIds: [USER_LEADER, USER_MEMBER],
      },
      dissolvedAt: ts,
    }));
    await RoommateGroupService.dissolveGroup(USER_LEADER, GROUP_ID);
    assert.deepEqual(updatedEvents, [
      {
        conversationId: CONV_ID,
        participantIds: [USER_LEADER, USER_MEMBER],
        lastMessagePreview: null,
        lastMessageAt: null,
        isLocked: true,
        canSend: false,
        canDelete: true,
        updatedAt: ts.toISOString(),
      },
    ]);
  });
});
