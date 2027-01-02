import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';
import express from 'express';
import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { rentalRequestRouter } from '../../src/modules/rental-requests/rental-request.routes';
import { RentalRequestRepository } from '../../src/modules/rental-requests/rental-request.repository';
import { roommateRouter } from '../../src/modules/roommates';
import {
  isActiveProfileMemberConflict,
  isGroupCodeConflict,
  isPendingInvitationConflict,
  RoommateGroupRepository,
} from '../../src/modules/roommates/group.repository';
import {
  mapToGroupInvitationDTO,
  mapToGroupMemberDTO,
} from '../../src/modules/roommates/group.mapper';
import type {
  RoommateGroupDetailRecord,
  RoommateGroupInvitationRecord,
} from '../../src/modules/roommates/group.types';
import { RoommateRepository } from '../../src/modules/roommates/roommate.repository';
import type { RoommateProfileWithUserRecord } from '../../src/modules/roommates/roommate.types';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

const leaderUser = {
  id: '550e8400-e29b-41d4-a716-446655440001',
  fullName: 'Trưởng Nhóm An',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const memberUser = {
  id: '550e8400-e29b-41d4-a716-446655440002',
  fullName: 'Thành Viên Bình',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const outsiderUser = {
  id: '550e8400-e29b-41d4-a716-446655440003',
  fullName: 'Người Ngoài Chi',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const landlordUser = {
  id: '550e8400-e29b-41d4-a716-446655440004',
  fullName: 'Chủ Trọ',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
};

const leaderProfileId = '550e8400-e29b-41d4-a716-446655440101';
const memberProfileId = '550e8400-e29b-41d4-a716-446655440102';
const outsiderProfileId = '550e8400-e29b-41d4-a716-446655440103';
const groupId = '550e8400-e29b-41d4-a716-446655440201';
const invitationId = '550e8400-e29b-41d4-a716-446655440301';
const leaderMemberId = '550e8400-e29b-41d4-a716-446655440401';
const regularMemberId = '550e8400-e29b-41d4-a716-446655440402';
const conversationId = '550e8400-e29b-41d4-a716-446655440501';
const roomId = '550e8400-e29b-41d4-a716-446655440601';

const usersById = new Map(
  [leaderUser, memberUser, outsiderUser, landlordUser].map((u) => [u.id, u]),
);

function makeProfile(
  overrides: Partial<RoommateProfileWithUserRecord> = {},
): RoommateProfileWithUserRecord {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: leaderProfileId,
    userId: leaderUser.id,
    gender: 'MALE',
    preferredGender: 'ANY',
    districtKeyword: 'Thủ Đức',
    maxBudget: new Prisma.Decimal(3_500_000),
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    university: 'UIT',
    major: 'SE',
    hometown: 'Đà Nẵng',
    bio: 'Gọn gàng',
    status: 'SEARCHING',
    createdAt: now,
    updatedAt: now,
    user: {
      id: leaderUser.id,
      fullName: leaderUser.fullName,
      phone: '0901000001',
      avatarUrl: null,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  };
}

function makeGroupRecord(
  overrides: Partial<RoommateGroupDetailRecord> = {},
): RoommateGroupDetailRecord {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: groupId,
    name: 'Nhóm UIT',
    description: 'Tìm phòng Thủ Đức',
    groupCode: 'AB12CD34',
    leaderProfileId,
    districtKeyword: 'Thủ Đức',
    budgetPerPerson: new Prisma.Decimal(3_000_000),
    maxMembers: 3,
    status: 'OPEN',
    createdAt: now,
    updatedAt: now,
    members: [
      {
        id: leaderMemberId,
        groupId,
        profileId: leaderProfileId,
        role: 'LEADER',
        joinedAt: now,
        leftAt: null,
        profile: {
          id: leaderProfileId,
          userId: leaderUser.id,
          gender: 'MALE',
          sleepSchedule: 'EARLY',
          smoking: false,
          hasPets: false,
          university: 'UIT',
          major: 'SE',
          hometown: 'Đà Nẵng',
          status: 'SEARCHING',
          user: {
            id: leaderUser.id,
            fullName: leaderUser.fullName,
            phone: '0901000001',
            avatarUrl: null,
            role: 'TENANT',
            accountStatus: 'ACTIVE',
          },
        },
      },
      {
        id: regularMemberId,
        groupId,
        profileId: memberProfileId,
        role: 'MEMBER',
        joinedAt: now,
        leftAt: null,
        profile: {
          id: memberProfileId,
          userId: memberUser.id,
          gender: 'MALE',
          sleepSchedule: 'FLEXIBLE',
          smoking: false,
          hasPets: false,
          university: 'UIT',
          major: 'CS',
          hometown: 'Hà Nội',
          status: 'SEARCHING',
          user: {
            id: memberUser.id,
            fullName: memberUser.fullName,
            phone: '0901000002',
            avatarUrl: null,
            role: 'TENANT',
            accountStatus: 'ACTIVE',
          },
        },
      },
    ],
    rentalRequests: [],
    conversations: [{ id: conversationId }],
    ...overrides,
  };
}

function makeInvitationRecord(
  overrides: Partial<RoommateGroupInvitationRecord> = {},
): RoommateGroupInvitationRecord {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: invitationId,
    groupId,
    invitedProfileId: memberProfileId,
    invitedByProfileId: leaderProfileId,
    message: 'Vào nhóm nhé',
    status: 'PENDING',
    createdAt: now,
    respondedAt: null,
    group: {
      id: groupId,
      name: 'Nhóm UIT',
      groupCode: 'AB12CD34',
      districtKeyword: 'Thủ Đức',
      budgetPerPerson: new Prisma.Decimal(3_000_000),
      maxMembers: 3,
      status: 'OPEN',
      leaderProfileId,
    },
    invitedProfile: {
      id: memberProfileId,
      userId: memberUser.id,
      user: { id: memberUser.id, fullName: memberUser.fullName, avatarUrl: null },
    },
    invitedByProfile: {
      id: leaderProfileId,
      userId: leaderUser.id,
      user: { id: leaderUser.id, fullName: leaderUser.fullName, avatarUrl: null },
    },
    ...overrides,
  };
}

function setupAuthStub() {
  stub(prisma.user, 'findUnique', async ({ where }: any) => usersById.get(where.id) ?? null);
}

async function withServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(roommateRouter);
  app.use(rentalRequestRouter);
  app.use(errorHandler);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

async function requestJson(
  baseUrl: string,
  method: string,
  path: string,
  token: string,
  body?: unknown,
) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  return { status: res.status, json };
}

test('POST /api/v1/roommate-groups creates group with chat and blocks LANDLORD / dual group', async () => {
  setupAuthStub();
  stub(RoommateRepository, 'findProfileByUserId', async () => makeProfile());
  stub(RoommateGroupRepository, 'findActiveMembershipByProfileId', async () => null);
  stub(RoommateGroupRepository, 'createGroupWithChat', async () => makeGroupRecord());

  await withServer(async (baseUrl) => {
    const landlordRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/roommate-groups',
      signAccessToken(landlordUser.id),
      {
        name: 'Nhóm UIT',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 3_000_000,
        maxMembers: 3,
      },
    );
    assert.equal(landlordRes.status, 403);

    const created = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/roommate-groups',
      signAccessToken(leaderUser.id),
      {
        name: 'Nhóm UIT',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 3_000_000,
        maxMembers: 3,
      },
    );
    assert.equal(created.status, 201);
    assert.equal(created.json.conversationId, conversationId);
    assert.equal(created.json.groupCode, 'AB12CD34');

    stub(RoommateGroupRepository, 'findActiveMembershipByProfileId', async () => ({
      id: leaderMemberId,
      groupId,
      role: 'LEADER',
      profileId: leaderProfileId,
    }));
    const conflict = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/roommate-groups',
      signAccessToken(leaderUser.id),
      {
        name: 'Nhóm 2',
        districtKeyword: 'Thủ Đức',
        budgetPerPerson: 3_000_000,
        maxMembers: 3,
      },
    );
    assert.equal(conflict.status, 409);
    assert.equal(conflict.json.code, 'ALREADY_IN_ACTIVE_GROUP');
  });
});

test('GET /api/v1/roommate-groups/me returns active group or 404', async () => {
  setupAuthStub();
  stub(RoommateRepository, 'findProfileByUserId', async () => makeProfile());
  stub(RoommateGroupRepository, 'findActiveGroupDetailByProfileId', async () =>
    makeGroupRecord(),
  );

  await withServer(async (baseUrl) => {
    const token = signAccessToken(leaderUser.id);
    const ok = await requestJson(baseUrl, 'GET', '/api/v1/roommate-groups/me', token);
    assert.equal(ok.status, 200);
    assert.equal(ok.json.activeMemberCount, 2);

    stub(RoommateGroupRepository, 'findActiveGroupDetailByProfileId', async () => null);
    const missing = await requestJson(baseUrl, 'GET', '/api/v1/roommate-groups/me', token);
    assert.equal(missing.status, 404);
    assert.equal(missing.json.code, 'ROOMMATE_GROUP_NOT_FOUND');
  });
});

test('POST invitations enforces LEADER only, Anti-IDOR 404, and duplicate invitation 409', async () => {
  setupAuthStub();
  stub(RoommateRepository, 'findProfileByUserId', async (uid: string) => {
    if (uid === leaderUser.id) return makeProfile();
    if (uid === memberUser.id) {
      return makeProfile({
        id: memberProfileId,
        userId: memberUser.id,
        user: { ...makeProfile().user, id: memberUser.id, fullName: memberUser.fullName },
      });
    }
    return makeProfile({
      id: outsiderProfileId,
      userId: outsiderUser.id,
      user: { ...makeProfile().user, id: outsiderUser.id, fullName: outsiderUser.fullName },
    });
  });
  stub(RoommateGroupRepository, 'findGroupById', async () => makeGroupRecord());
  stub(RoommateRepository, 'findProfileWithUserById', async () =>
    makeProfile({
      id: outsiderProfileId,
      userId: outsiderUser.id,
      user: { ...makeProfile().user, id: outsiderUser.id, fullName: outsiderUser.fullName },
    }),
  );
  stub(RoommateGroupRepository, 'findActiveMembershipByProfileId', async () => null);
  stub(RoommateGroupRepository, 'findPendingInvitation', async () => null);
  stub(RoommateGroupRepository, 'createInvitationWithNotification', async () =>
    makeInvitationRecord({ invitedProfileId: outsiderProfileId }),
  );

  await withServer(async (baseUrl) => {
    const memberForbidden = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/roommate-groups/${groupId}/invitations`,
      signAccessToken(memberUser.id),
      { invitedProfileId: outsiderProfileId },
    );
    assert.equal(memberForbidden.status, 403);
    assert.equal(memberForbidden.json.code, 'ROOMMATE_GROUP_FORBIDDEN');

    const outsiderNotFound = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/roommate-groups/${groupId}/invitations`,
      signAccessToken(outsiderUser.id),
      { invitedProfileId: outsiderProfileId },
    );
    assert.equal(outsiderNotFound.status, 404);

    const created = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/roommate-groups/${groupId}/invitations`,
      signAccessToken(leaderUser.id),
      { invitedProfileId: outsiderProfileId, message: 'Mời bạn' },
    );
    assert.equal(created.status, 201);

    stub(RoommateGroupRepository, 'findPendingInvitation', async () => ({ id: invitationId }));
    const dup = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/roommate-groups/${groupId}/invitations`,
      signAccessToken(leaderUser.id),
      { invitedProfileId: outsiderProfileId },
    );
    assert.equal(dup.status, 409);
    assert.equal(dup.json.code, 'INVITATION_ALREADY_EXISTS');
  });
});

test('Invitation respond, join-by-code, transfer-leader, leave, remove, dissolve endpoints', async () => {
  setupAuthStub();
  stub(RoommateRepository, 'findProfileByUserId', async (uid: string) => {
    if (uid === leaderUser.id) return makeProfile();
    return makeProfile({
      id: memberProfileId,
      userId: memberUser.id,
      user: { ...makeProfile().user, id: memberUser.id, fullName: memberUser.fullName },
    });
  });
  stub(RoommateGroupRepository, 'listInvitations', async () => ({
    items: [makeInvitationRecord()],
    totalItems: 1,
  }));
  stub(RoommateGroupRepository, 'findActiveMembershipByProfileId', async () => null);
  stub(RoommateGroupRepository, 'findInvitationById', async () => makeInvitationRecord());
  stub(RoommateGroupRepository, 'acceptInvitationWithLock', async () => ({
    invitation: makeInvitationRecord({ status: 'ACCEPTED', respondedAt: new Date() }),
    group: makeGroupRecord(),
  }));
  stub(RoommateGroupRepository, 'joinByCodeWithLock', async () => makeGroupRecord());
  stub(RoommateGroupRepository, 'findGroupById', async () => makeGroupRecord());
  stub(RoommateGroupRepository, 'transferLeaderTransaction', async () =>
    makeGroupRecord({ leaderProfileId: memberProfileId }),
  );
  stub(RoommateGroupRepository, 'leaveGroupTransaction', async () => {
    throw new ApiError(422, 'LEADER_TRANSFER_REQUIRED', 'Phải chuyển quyền trước');
  });
  stub(RoommateGroupRepository, 'removeMemberTransaction', async () => ({
    memberId: regularMemberId,
    removedProfileId: memberProfileId,
    removedUserId: memberUser.id,
    leftAt: new Date('2026-12-19T05:00:00.000Z'),
    groupStatus: 'OPEN',
    removedConversationId: null,
  }));
  stub(RoommateGroupRepository, 'dissolveGroupTransaction', async () => ({
    group: makeGroupRecord({ status: 'DISSOLVED', members: [] }),
    conversationSync: null,
    dissolvedAt: new Date('2026-12-19T05:05:00.000Z'),
  }));

  await withServer(async (baseUrl) => {
    const leaderToken = signAccessToken(leaderUser.id);
    const memberToken = signAccessToken(memberUser.id);

    const listRes = await requestJson(
      baseUrl,
      'GET',
      '/api/v1/roommate-group-invitations?direction=RECEIVED',
      memberToken,
    );
    assert.equal(listRes.status, 200);
    assert.equal(listRes.json.totalItems, 1);
    assert.equal(listRes.json.items[0].groupCode, null);

    const acceptRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/roommate-group-invitations/${invitationId}/respond`,
      memberToken,
      { status: 'ACCEPTED' },
    );
    assert.equal(acceptRes.status, 200);
    assert.equal(acceptRes.json.invitation.status, 'ACCEPTED');
    assert.equal(acceptRes.json.invitation.groupCode, 'AB12CD34');

    const joinRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/roommate-groups/join-by-code',
      memberToken,
      { groupCode: 'ab12cd34' },
    );
    assert.equal(joinRes.status, 200);

    const transferRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/roommate-groups/${groupId}/transfer-leader`,
      leaderToken,
      { targetProfileId: memberProfileId },
    );
    assert.equal(transferRes.status, 200);
    assert.equal(transferRes.json.leaderProfileId, memberProfileId);

    const leaveBlocked = await requestJson(
      baseUrl,
      'POST',
      `/api/v1/roommate-groups/${groupId}/leave`,
      leaderToken,
    );
    assert.equal(leaveBlocked.status, 422);
    assert.equal(leaveBlocked.json.code, 'LEADER_TRANSFER_REQUIRED');

    const removeRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/roommate-groups/${groupId}/members/${regularMemberId}/remove`,
      leaderToken,
    );
    assert.equal(removeRes.status, 200);
    assert.equal(removeRes.json.removedProfileId, memberProfileId);

    const dissolveRes = await requestJson(
      baseUrl,
      'PATCH',
      `/api/v1/roommate-groups/${groupId}/dissolve`,
      leaderToken,
    );
    assert.equal(dissolveRes.status, 200);
    assert.equal(dissolveRes.json.status, 'DISSOLVED');
  });
});

test('POST /api/v1/rental-requests with roommateGroupId checks LEADER role (403) and maxOccupants (422)', async () => {
  setupAuthStub();
  const futureDate = new Date();
  futureDate.setDate(futureDate.getDate() + 10);
  const dateStr = futureDate.toISOString().split('T')[0];

  const fakeTx: any = {
    $queryRaw: async () => [],
    user: { findUnique: async () => ({ accountStatus: 'ACTIVE', hasBadDebt: false }) },
    room: {
      findFirst: async () => ({
        id: roomId,
        roomCode: 'P101',
        maxOccupants: 2,
        property: { name: 'Khu trọ A', landlordId: landlordUser.id },
      }),
    },
    rentalRequest: {
      findFirst: async () => null,
    },
  };

  stub(prisma, '$transaction', async (fn: any) => fn(fakeTx));
  stub(prisma.contract, 'findMany', async () => []);
  stub(prisma.contract, 'findFirst', async () => null);
  stub(RentalRequestRepository, 'findGroupForRentalRequest', async () => ({
    id: groupId,
    status: 'OPEN',
    maxMembers: 4,
    leaderProfileId,
    activeMemberCount: 3,
    callerMember: {
      role: 'MEMBER',
      profileId: memberProfileId,
      profile: { userId: memberUser.id },
    },
  }));

  await withServer(async (baseUrl) => {
    const memberRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/rental-requests',
      signAccessToken(memberUser.id),
      { roomId, desiredMoveInDate: dateStr, roommateGroupId: groupId },
    );
    assert.equal(memberRes.status, 403, JSON.stringify(memberRes.json));
    assert.equal(memberRes.json.code, 'ROOMMATE_GROUP_FORBIDDEN');

    stub(RentalRequestRepository, 'findGroupForRentalRequest', async () => ({
      id: groupId,
      status: 'OPEN',
      maxMembers: 4,
      leaderProfileId,
      activeMemberCount: 3,
      callerMember: {
        role: 'LEADER',
        profileId: leaderProfileId,
        profile: { userId: leaderUser.id },
      },
    }));

    const exceedsRes = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/rental-requests',
      signAccessToken(leaderUser.id),
      { roomId, desiredMoveInDate: dateStr, roommateGroupId: groupId },
    );
    assert.equal(exceedsRes.status, 422);
    assert.equal(exceedsRes.json.code, 'EXCEEDS_ROOM_MAX_OCCUPANTS');
  });
});

test('P2002 helpers match real Prisma 6.19.3 metadata shapes', () => {
  const memberConflict = new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`profile_id`)',
    {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { modelName: 'RoommateGroupMember', target: ['profile_id'] },
    },
  );
  assert.equal(isActiveProfileMemberConflict(memberConflict), true);
  assert.equal(isPendingInvitationConflict(memberConflict), false);
  assert.equal(isGroupCodeConflict(memberConflict), false);

  const invitationConflict = new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`group_id`,`invited_profile_id`)',
    {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: {
        modelName: 'RoommateGroupInvitation',
        target: ['group_id', 'invited_profile_id'],
      },
    },
  );
  assert.equal(isPendingInvitationConflict(invitationConflict), true);
  assert.equal(isActiveProfileMemberConflict(invitationConflict), false);

  const groupCodeConflict = new Prisma.PrismaClientKnownRequestError(
    'Unique constraint failed on the fields: (`group_code`)',
    {
      code: 'P2002',
      clientVersion: '6.19.3',
      meta: { modelName: 'RoommateGroup', target: ['group_code'] },
    },
  );
  assert.equal(isGroupCodeConflict(groupCodeConflict), true);
  assert.equal(isActiveProfileMemberConflict(groupCodeConflict), false);
});

test('Mappers hide groupCode for non-member non-accepted invitations and mask phone for inactive users', () => {
  const pendingInvite = makeInvitationRecord({ status: 'PENDING' });
  assert.equal(
    mapToGroupInvitationDTO(pendingInvite, {
      viewerProfileId: memberProfileId,
      viewerIsActiveMember: false,
    }).groupCode,
    null,
  );
  assert.equal(
    mapToGroupInvitationDTO(pendingInvite, {
      viewerProfileId: leaderProfileId,
      viewerIsActiveMember: true,
    }).groupCode,
    'AB12CD34',
  );
  assert.equal(
    mapToGroupInvitationDTO(makeInvitationRecord({ status: 'REJECTED' }), {
      viewerProfileId: memberProfileId,
      viewerIsActiveMember: false,
    }).groupCode,
    null,
  );
  assert.equal(
    mapToGroupInvitationDTO(makeInvitationRecord({ status: 'CANCELLED' }), {
      viewerProfileId: memberProfileId,
      viewerIsActiveMember: false,
    }).groupCode,
    null,
  );
  assert.equal(
    mapToGroupInvitationDTO(makeInvitationRecord({ status: 'ACCEPTED' }), {
      viewerProfileId: memberProfileId,
      viewerIsActiveMember: false,
    }).groupCode,
    'AB12CD34',
  );

  const activeMember = makeGroupRecord().members[1];
  assert.equal(mapToGroupMemberDTO(activeMember).phone, '0901000002');
  const suspendedMember = {
    ...activeMember,
    profile: {
      ...activeMember.profile,
      user: { ...activeMember.profile.user, accountStatus: 'SUSPENDED' },
    },
  };
  assert.equal(mapToGroupMemberDTO(suspendedMember).phone, null);
});

test('POST /api/v1/roommate-groups/join-by-code enforces per-user rate limit (429)', async () => {
  const rateLimitedUser = {
    id: '550e8400-e29b-41d4-a716-446655440099',
    fullName: 'Rate Limited Tenant',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  };
  stub(prisma.user, 'findUnique', async ({ where }: any) =>
    where.id === rateLimitedUser.id ? rateLimitedUser : null,
  );
  stub(RoommateRepository, 'findProfileByUserId', async () =>
    makeProfile({ id: '550e8400-e29b-41d4-a716-446655440199', userId: rateLimitedUser.id }),
  );
  stub(RoommateGroupRepository, 'joinByCodeWithLock', async () => makeGroupRecord());

  await withServer(async (baseUrl) => {
    const token = signAccessToken(rateLimitedUser.id);
    for (let i = 0; i < 10; i++) {
      const res = await requestJson(
        baseUrl,
        'POST',
        '/api/v1/roommate-groups/join-by-code',
        token,
        { groupCode: 'AB12CD34' },
      );
      assert.equal(res.status, 200);
    }
    const blocked = await requestJson(
      baseUrl,
      'POST',
      '/api/v1/roommate-groups/join-by-code',
      token,
      { groupCode: 'AB12CD34' },
    );
    assert.equal(blocked.status, 429);
    assert.equal(blocked.json.code, 'RATE_LIMIT_EXCEEDED');
  });
});
