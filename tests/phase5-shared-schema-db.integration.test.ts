import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';

import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
} from '../src/common/constants/chat.constants';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_GENDER,
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
} from '../src/common/constants/roommate.constants';
import { prisma } from '../src/infrastructure/database/prisma';
import { skipUnlessIsolatedTestDb } from './helpers/db-test-guard';

async function checkPhase5SchemaReady(t: { skip: (message?: string) => void }): Promise<boolean> {
  if (skipUnlessIsolatedTestDb(t)) {
    return false;
  }
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    t.skip('PostgreSQL is not available');
    return false;
  }

  const indexRows = await prisma.$queryRaw<Array<{ indexname: string }>>`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname IN (
        'uq_roommate_connections_active_pair',
        'uq_roommate_group_members_active_profile',
        'uq_roommate_group_members_active_leader',
        'uq_roommate_group_invitations_pending',
        'uq_conversations_related_context',
        'conversation_participants_user_id_deleted_at_idx'
      )
  `;

  if (indexRows.length < 6) {
    t.skip('Phase 5 migration indexes are not applied yet');
    return false;
  }

  return true;
}

function isUniqueConstraintError(err: unknown): boolean {
  if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') {
    return true;
  }
  const msg = err instanceof Error ? err.message : String(err);
  return msg.includes('23505') || msg.includes('duplicate key value');
}

test('Live DB: Phase 5 5 partial unique indexes, RentalRequest.roommateGroupId & Conversation deletedAt/cascade', async (t) => {
  if (!(await checkPhase5SchemaReady(t))) {
    return;
  }

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const created = {
    userIds: [] as string[],
    profileIds: [] as string[],
    connectionIds: [] as string[],
    groupIds: [] as string[],
    rentalRequestIds: [] as string[],
    conversationIds: [] as string[],
    roomId: undefined as string | undefined,
    propertyId: undefined as string | undefined,
  };

  const makePhone = (prefix: string) =>
    `${prefix}${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`;

  try {
    const landlord = await prisma.user.create({
      data: {
        fullName: 'P5 Landlord',
        email: `p5-ll-${suffix}@rentmate.test`,
        phone: makePhone('09'),
        passwordHash: 'test-only',
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
      },
    });
    const tenantA = await prisma.user.create({
      data: {
        fullName: 'P5 Tenant A',
        email: `p5-ta-${suffix}@rentmate.test`,
        phone: makePhone('08'),
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const tenantB = await prisma.user.create({
      data: {
        fullName: 'P5 Tenant B',
        email: `p5-tb-${suffix}@rentmate.test`,
        phone: makePhone('07'),
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const tenantC = await prisma.user.create({
      data: {
        fullName: 'P5 Tenant C',
        email: `p5-tc-${suffix}@rentmate.test`,
        phone: makePhone('03'),
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    created.userIds.push(landlord.id, tenantA.id, tenantB.id, tenantC.id);

    const property = await prisma.property.create({
      data: {
        landlordId: landlord.id,
        name: `P5 Property ${suffix}`,
        address: '100 Võ Văn Ngân, Thủ Đức, TP.HCM',
        status: 'ACTIVE',
      },
    });
    created.propertyId = property.id;

    const room = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `P5-${suffix.slice(-8)}`,
        areaM2: new Prisma.Decimal('28.00'),
        maxOccupants: 3,
        monthlyRent: new Prisma.Decimal('4500000.00'),
        depositRequired: new Prisma.Decimal('4500000.00'),
        electricityRate: new Prisma.Decimal('3500.00'),
        waterRate: new Prisma.Decimal('15000.00'),
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
      },
    });
    created.roomId = room.id;

    const buildProfileData = (userId: string) => ({
      userId,
      gender: ROOMMATE_GENDER.MALE,
      preferredGender: PREFERRED_GENDER.ANY,
      districtKeyword: 'Thủ Đức',
      maxBudget: new Prisma.Decimal('2500000.00'),
      sleepSchedule: SLEEP_SCHEDULE.FLEXIBLE,
      smoking: false,
      hasPets: false,
      cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
      noiseLevel: NOISE_LEVEL.MODERATE,
      university: 'ĐH CNTT - ĐHQG',
      major: 'Kỹ thuật phần mềm',
      hometown: 'TP.HCM',
      bio: 'Hòa đồng, sạch sẽ',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    });

    const profileA = await prisma.roommateProfile.create({ data: buildProfileData(tenantA.id) });
    const profileB = await prisma.roommateProfile.create({ data: buildProfileData(tenantB.id) });
    const profileC = await prisma.roommateProfile.create({ data: buildProfileData(tenantC.id) });
    created.profileIds.push(profileA.id, profileB.id, profileC.id);

    // 1. uq_roommate_connections_active_pair (both A->B and reversed B->A blocked when PENDING/ACCEPTED)
    const conn1 = await prisma.roommateConnection.create({
      data: {
        senderProfileId: profileA.id,
        receiverProfileId: profileB.id,
        matchScore: new Prisma.Decimal('88.50'),
        message: 'Mình muốn ở ghép cùng bạn',
        status: ROOMMATE_CONNECTION_STATUS.PENDING,
      },
    });
    created.connectionIds.push(conn1.id);

    await assert.rejects(
      () =>
        prisma.roommateConnection.create({
          data: {
            senderProfileId: profileB.id,
            receiverProfileId: profileA.id,
            status: ROOMMATE_CONNECTION_STATUS.PENDING,
          },
        }),
      isUniqueConstraintError,
      'uq_roommate_connections_active_pair phải chặn kết nối đảo chiều B->A khi đang PENDING',
    );

    await prisma.roommateConnection.update({
      where: { id: conn1.id },
      data: { status: ROOMMATE_CONNECTION_STATUS.REJECTED, respondedAt: new Date() },
    });

    const conn2 = await prisma.roommateConnection.create({
      data: {
        senderProfileId: profileB.id,
        receiverProfileId: profileA.id,
        status: ROOMMATE_CONNECTION_STATUS.ACCEPTED,
        acceptedAt: new Date(),
        respondedAt: new Date(),
      },
    });
    created.connectionIds.push(conn2.id);

    // 2. uq_roommate_group_members_active_profile & 3. uq_roommate_group_members_active_leader
    const group1 = await prisma.roommateGroup.create({
      data: {
        name: 'Nhóm tìm trọ ĐHQG',
        description: 'Tìm phòng 3 người gần Làng Đại học',
        groupCode: `G1${suffix.slice(-6)}`.toUpperCase(),
        leaderProfileId: profileA.id,
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: new Prisma.Decimal('2000000.00'),
        maxMembers: 4,
        status: ROOMMATE_GROUP_STATUS.OPEN,
      },
    });
    const group2 = await prisma.roommateGroup.create({
      data: {
        name: 'Nhóm Bình Thạnh',
        groupCode: `G2${suffix.slice(-6)}`.toUpperCase(),
        leaderProfileId: profileB.id,
        districtKeyword: 'Bình Thạnh',
        budgetPerPerson: new Prisma.Decimal('2500000.00'),
        maxMembers: 3,
        status: ROOMMATE_GROUP_STATUS.OPEN,
      },
    });
    created.groupIds.push(group1.id, group2.id);

    const memberALeader = await prisma.roommateGroupMember.create({
      data: {
        groupId: group1.id,
        profileId: profileA.id,
        role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
      },
    });

    await assert.rejects(
      () =>
        prisma.roommateGroupMember.create({
          data: {
            groupId: group2.id,
            profileId: profileA.id,
            role: ROOMMATE_GROUP_MEMBER_ROLE.MEMBER,
          },
        }),
      isUniqueConstraintError,
      'uq_roommate_group_members_active_profile phải chặn 1 profile tham gia 2 nhóm active cùng lúc',
    );

    await assert.rejects(
      () =>
        prisma.roommateGroupMember.create({
          data: {
            groupId: group1.id,
            profileId: profileB.id,
            role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
          },
        }),
      isUniqueConstraintError,
      'uq_roommate_group_members_active_leader phải chặn nhóm có 2 LEADER active cùng lúc',
    );

    // Sau khi A rời nhóm 1 (leftAt != null), A có thể tham gia nhóm 2 và B có thể lên LEADER nhóm 1
    await prisma.roommateGroupMember.update({
      where: { id: memberALeader.id },
      data: { leftAt: new Date() },
    });
    const memberBLeader = await prisma.roommateGroupMember.create({
      data: {
        groupId: group1.id,
        profileId: profileB.id,
        role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
      },
    });
    assert.equal(memberBLeader.role, ROOMMATE_GROUP_MEMBER_ROLE.LEADER);

    // 4. uq_roommate_group_invitations_pending
    const inv1 = await prisma.roommateGroupInvitation.create({
      data: {
        groupId: group1.id,
        invitedProfileId: profileC.id,
        invitedByProfileId: profileB.id,
        message: 'Vào nhóm mình nhé',
        status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
      },
    });

    await assert.rejects(
      () =>
        prisma.roommateGroupInvitation.create({
          data: {
            groupId: group1.id,
            invitedProfileId: profileC.id,
            invitedByProfileId: profileB.id,
            status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
          },
        }),
      isUniqueConstraintError,
      'uq_roommate_group_invitations_pending phải chặn lời mời PENDING trùng cho cùng ứng viên',
    );

    await prisma.roommateGroupInvitation.update({
      where: { id: inv1.id },
      data: { status: ROOMMATE_GROUP_INVITATION_STATUS.REJECTED, respondedAt: new Date() },
    });
    const inv2 = await prisma.roommateGroupInvitation.create({
      data: {
        groupId: group1.id,
        invitedProfileId: profileC.id,
        invitedByProfileId: profileB.id,
        status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
      },
    });
    assert.equal(inv2.status, ROOMMATE_GROUP_INVITATION_STATUS.PENDING);

    // RentalRequest.roommateGroupId round-trip
    const rentalReq = await prisma.rentalRequest.create({
      data: {
        roomId: room.id,
        tenantId: tenantB.id,
        roommateGroupId: group1.id,
        desiredStartDate: new Date('2026-12-20T00:00:00.000Z'),
        durationMonths: 12,
        status: 'PENDING',
      },
    });
    created.rentalRequestIds.push(rentalReq.id);
    assert.equal(rentalReq.roommateGroupId, group1.id);

    // 5. uq_conversations_related_context + ConversationParticipant.deletedAt + Message cascade
    const relatedId = randomUUID();
    const conv = await prisma.conversation.create({
      data: {
        category: CONVERSATION_CATEGORY.ROOMMATE,
        relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
        relatedId,
        roommateGroupId: group1.id,
        title: group1.name,
        participants: {
          create: [{ userId: tenantB.id }, { userId: tenantC.id }],
        },
      },
    });
    created.conversationIds.push(conv.id);

    await assert.rejects(
      () =>
        prisma.conversation.create({
          data: {
            category: CONVERSATION_CATEGORY.ROOMMATE,
            relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
            relatedId,
          },
        }),
      isUniqueConstraintError,
      'uq_conversations_related_context phải chặn 2 hội thoại trùng (related_type, related_id)',
    );

    // Xóa 1 chiều cho tenantB không làm mất deletedAt = null của tenantC
    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: { conversationId: conv.id, userId: tenantB.id },
      },
      data: { deletedAt: new Date() },
    });

    const participantC = await prisma.conversationParticipant.findUniqueOrThrow({
      where: {
        conversationId_userId: { conversationId: conv.id, userId: tenantC.id },
      },
    });
    assert.equal(participantC.deletedAt, null);

    await prisma.message.create({
      data: {
        conversationId: conv.id,
        senderId: tenantB.id,
        content: 'Chào cả nhóm!',
      },
    });

    // Hard delete Conversation phải cascade xóa Message & ConversationParticipant
    await prisma.conversation.delete({ where: { id: conv.id } });
    created.conversationIds = created.conversationIds.filter((id) => id !== conv.id);

    const remainingMessages = await prisma.message.count({ where: { conversationId: conv.id } });
    const remainingParticipants = await prisma.conversationParticipant.count({
      where: { conversationId: conv.id },
    });
    assert.equal(remainingMessages, 0);
    assert.equal(remainingParticipants, 0);
  } finally {
    if (created.conversationIds.length > 0) {
      await prisma.conversation
        .deleteMany({ where: { id: { in: created.conversationIds } } })
        .catch(() => {});
    }
    if (created.rentalRequestIds.length > 0) {
      await prisma.rentalRequest
        .deleteMany({ where: { id: { in: created.rentalRequestIds } } })
        .catch(() => {});
    }
    if (created.groupIds.length > 0) {
      await prisma.roommateGroup
        .deleteMany({ where: { id: { in: created.groupIds } } })
        .catch(() => {});
    }
    if (created.connectionIds.length > 0) {
      await prisma.roommateConnection
        .deleteMany({ where: { id: { in: created.connectionIds } } })
        .catch(() => {});
    }
    if (created.profileIds.length > 0) {
      await prisma.roommateProfile
        .deleteMany({ where: { id: { in: created.profileIds } } })
        .catch(() => {});
    }
    if (created.roomId) {
      await prisma.room.deleteMany({ where: { id: created.roomId } }).catch(() => {});
    }
    if (created.propertyId) {
      await prisma.property.deleteMany({ where: { id: created.propertyId } }).catch(() => {});
    }
    if (created.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: created.userIds } } }).catch(() => {});
    }
  }
});
