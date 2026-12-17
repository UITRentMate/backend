import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';
import express from 'express';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { roommateRouter } from '../../src/modules/roommates';
import { ConnectionRepository } from '../../src/modules/roommates/connection.repository';
import type { RoommateConnectionWithProfilesRecord } from '../../src/modules/roommates/connection.types';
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

const senderUser = {
  id: '550e8400-e29b-41d4-a716-446655440001',
  fullName: 'Nguyễn Văn An',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const receiverUser = {
  id: '550e8400-e29b-41d4-a716-446655440002',
  fullName: 'Trần Văn Bình',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const outsiderUser = {
  id: '550e8400-e29b-41d4-a716-446655440003',
  fullName: 'Lê Người Ngoài',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};
const landlordUser = {
  id: '550e8400-e29b-41d4-a716-446655440004',
  fullName: 'Chủ Trọ',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
};
const lockedUser = {
  id: '550e8400-e29b-41d4-a716-446655440005',
  fullName: 'Bị Khóa',
  role: 'TENANT',
  accountStatus: 'LOCKED',
};

const senderProfileId = '550e8400-e29b-41d4-a716-446655440101';
const receiverProfileId = '550e8400-e29b-41d4-a716-446655440102';
const outsiderProfileId = '550e8400-e29b-41d4-a716-446655440103';
const connectionId = '550e8400-e29b-41d4-a716-446655440201';

function makeProfile(
  overrides: Partial<RoommateProfileWithUserRecord> = {},
): RoommateProfileWithUserRecord {
  const now = new Date('2026-12-15T06:00:00.000Z');
  return {
    id: senderProfileId,
    userId: senderUser.id,
    gender: 'MALE',
    preferredGender: 'ANY',
    districtKeyword: 'Thủ Đức, Quận 9',
    maxBudget: new Prisma.Decimal(4_000_000),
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
      id: senderUser.id,
      fullName: senderUser.fullName,
      phone: '0901111111',
      avatarUrl: null,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  };
}

function makeReceiverProfile(
  overrides: Partial<RoommateProfileWithUserRecord> = {},
): RoommateProfileWithUserRecord {
  return makeProfile({
    id: receiverProfileId,
    userId: receiverUser.id,
    preferredGender: 'MALE',
    maxBudget: new Prisma.Decimal(4_200_000),
    user: {
      id: receiverUser.id,
      fullName: receiverUser.fullName,
      phone: '0902222222',
      avatarUrl: null,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  });
}

function makeConnection(
  overrides: Partial<RoommateConnectionWithProfilesRecord> = {},
): RoommateConnectionWithProfilesRecord {
  const now = new Date('2026-12-15T07:00:00.000Z');
  return {
    id: connectionId,
    senderProfileId,
    receiverProfileId,
    matchScore: new Prisma.Decimal(90),
    message: 'Chào bạn!',
    status: 'PENDING',
    createdAt: now,
    respondedAt: null,
    acceptedAt: null,
    senderProfile: makeProfile(),
    receiverProfile: makeReceiverProfile(),
    ...overrides,
  };
}

function stubAuthUsers() {
  const map = new Map([
    [senderUser.id, senderUser],
    [receiverUser.id, receiverUser],
    [outsiderUser.id, outsiderUser],
    [landlordUser.id, landlordUser],
    [lockedUser.id, lockedUser],
  ]);
  stub(prisma.user, 'findUnique', async ({ where }: any) => map.get(where.id) ?? null);
}

async function withApi<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(roommateRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function auth(userId: string): Record<string, string> {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

test('All 5 roommate-connection endpoints enforce 401/403 RBAC & accountStatus', async () => {
  stubAuthUsers();
  const endpoints = [
    { method: 'POST', path: '/api/v1/roommate-connections' },
    { method: 'GET', path: '/api/v1/roommate-connections' },
    { method: 'PATCH', path: `/api/v1/roommate-connections/${connectionId}/accept` },
    { method: 'PATCH', path: `/api/v1/roommate-connections/${connectionId}/reject` },
    { method: 'PATCH', path: `/api/v1/roommate-connections/${connectionId}/cancel` },
  ];

  await withApi(async (baseUrl) => {
    for (const ep of endpoints) {
      const noToken = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      assert.equal(noToken.status, 401, `No token ${ep.method} ${ep.path}`);

      const asLandlord = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: auth(landlordUser.id),
      });
      assert.equal(asLandlord.status, 403, `Landlord ${ep.method} ${ep.path}`);

      const asLocked = await fetch(`${baseUrl}${ep.path}`, {
        method: ep.method,
        headers: auth(lockedUser.id),
      });
      assert.equal(asLocked.status, 403, `Locked ${ep.method} ${ep.path}`);
    }
  });
});

test('POST /api/v1/roommate-connections validates profile status, hard filter, active pair and masks phone', async () => {
  stubAuthUsers();
  let capturedNotif: any = null;

  stub(RoommateRepository, 'findProfileByUserId', async (uid: string) => {
    if (uid === senderUser.id) return makeProfile();
    return null;
  });
  stub(RoommateRepository, 'findProfileWithUserById', async (pid: string) => {
    if (pid === receiverProfileId) return makeReceiverProfile();
    return null;
  });
  stub(ConnectionRepository, 'findActivePair', async () => null);
  stub(
    ConnectionRepository,
    'createConnectionWithNotification',
    async (input: any, buildNotification: any) => {
      capturedNotif = buildNotification(connectionId);
      return makeConnection({
        matchScore: new Prisma.Decimal(input.matchScore),
        message: input.message,
      });
    },
  );

  await withApi(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId, message: 'Rất vui được kết nối' }),
    });
    assert.equal(res.status, 201);
    const body = (await res.json()) as any;
    assert.equal(body.status, 'PENDING');
    assert.equal(body.direction, 'SENT');
    assert.equal(body.counterpart.isPhoneUnlocked, false);
    assert.equal(body.counterpart.phone, null);
    assert.equal(body.counterpart.email, null);

    // Notification must go to receiver and MUST NOT contain sender phone
    assert.equal(capturedNotif.recipientId, receiverUser.id);
    assert.equal(capturedNotif.eventType, 'ROOMMATE_CONNECTION_RECEIVED');
    assert.equal(JSON.stringify(capturedNotif).includes('0901111111'), false);

    // Self-connection -> 404
    const selfRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId: senderProfileId }),
    });
    assert.equal(selfRes.status, 404);

    // Sender PAUSED -> 422 ROOMMATE_PROFILE_PAUSED
    stub(RoommateRepository, 'findProfileByUserId', async () =>
      makeProfile({ status: 'PAUSED' }),
    );
    const pausedRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(pausedRes.status, 422);
    assert.equal(((await pausedRes.json()) as any).code, 'ROOMMATE_PROFILE_PAUSED');

    // Hard filter mismatch -> 422 ROOMMATE_HARD_FILTER_MISMATCH
    stub(RoommateRepository, 'findProfileByUserId', async () => makeProfile());
    stub(RoommateRepository, 'findProfileWithUserById', async () =>
      makeReceiverProfile({ gender: 'FEMALE', preferredGender: 'FEMALE' }),
    );
    const mismatchRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(mismatchRes.status, 422);
    assert.equal(((await mismatchRes.json()) as any).code, 'ROOMMATE_HARD_FILTER_MISMATCH');

    // Active pair already exists -> 409 CONNECTION_ALREADY_EXISTS
    stub(RoommateRepository, 'findProfileWithUserById', async () => makeReceiverProfile());
    stub(ConnectionRepository, 'findActivePair', async () => ({
      id: connectionId,
      status: 'PENDING',
    }));
    const dupRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal(((await dupRes.json()) as any).code, 'CONNECTION_ALREADY_EXISTS');
  });
});

test('GET /api/v1/roommate-connections requires profile (422) and returns paginated masked/unlocked DTOs', async () => {
  stubAuthUsers();
  stub(RoommateRepository, 'findProfileByUserId', async (uid: string) =>
    uid === senderUser.id ? makeProfile() : null,
  );
  stub(ConnectionRepository, 'listConnectionsByProfileId', async () => ({
    items: [makeConnection({ status: 'PENDING' }), makeConnection({ id: '550e8400-e29b-41d4-a716-446655440202', status: 'ACCEPTED' })],
    totalItems: 2,
  }));

  await withApi(async (baseUrl) => {
    const noProfileRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      headers: auth(outsiderUser.id),
    });
    assert.equal(noProfileRes.status, 422);
    assert.equal(((await noProfileRes.json()) as any).code, 'ROOMMATE_PROFILE_REQUIRED');

    const res = await fetch(
      `${baseUrl}/api/v1/roommate-connections?direction=SENT&page=1&pageSize=10`,
      { headers: auth(senderUser.id) },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.totalItems, 2);
    assert.equal(body.items[0].counterpart.phone, null);
    assert.equal(body.items[0].counterpart.isPhoneUnlocked, false);
    assert.equal(body.items[1].counterpart.phone, '0902222222');
    assert.equal(body.items[1].counterpart.isPhoneUnlocked, true);
  });
});

test('PATCH /accept, /reject, /cancel enforce Anti-IDOR (404), role (403), status (409) and phone unlock (BR-22)', async () => {
  stubAuthUsers();
  stub(RoommateRepository, 'findProfileByUserId', async (uid: string) => {
    if (uid === senderUser.id) return makeProfile();
    if (uid === receiverUser.id) return makeReceiverProfile();
    if (uid === outsiderUser.id) return makeProfile({ id: outsiderProfileId, userId: outsiderUser.id });
    return null;
  });

  let currentConnection = makeConnection({ status: 'PENDING' });
  const notifications: any[] = [];

  stub(ConnectionRepository, 'findConnectionById', async () => currentConnection);
  stub(ConnectionRepository, 'transitionStatusWithNotification', async (input: any) => {
    notifications.push(input.notification);
    currentConnection = {
      ...currentConnection,
      status: input.nextStatus,
      respondedAt: input.respondedAt,
      acceptedAt: input.acceptedAt ?? currentConnection.acceptedAt,
      matchScore:
        input.matchScore !== undefined
          ? new Prisma.Decimal(input.matchScore)
          : currentConnection.matchScore,
    };
    return currentConnection;
  });

  await withApi(async (baseUrl) => {
    // Outsider -> 404 Anti-IDOR
    for (const action of ['accept', 'reject', 'cancel']) {
      const res = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${connectionId}/${action}`,
        { method: 'PATCH', headers: auth(outsiderUser.id) },
      );
      assert.equal(res.status, 404, `Outsider ${action}`);
      assert.equal(((await res.json()) as any).code, 'ROOMMATE_CONNECTION_NOT_FOUND');
    }

    // Sender self-accept / self-reject -> 403
    for (const action of ['accept', 'reject']) {
      const res = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${connectionId}/${action}`,
        { method: 'PATCH', headers: auth(senderUser.id) },
      );
      assert.equal(res.status, 403, `Sender ${action}`);
      assert.equal(((await res.json()) as any).code, 'ROOMMATE_CONNECTION_FORBIDDEN');
    }

    // Receiver cancel PENDING -> 403
    const receiverCancelPending = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/cancel`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(receiverCancelPending.status, 403);

    // Receiver accepts PENDING -> 200 & unlocks phone (even if sender profile is now PAUSED)
    currentConnection = makeConnection({
      status: 'PENDING',
      senderProfile: makeProfile({ status: 'PAUSED' }),
    });
    const acceptRes = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/accept`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(acceptRes.status, 200);
    const acceptedBody = (await acceptRes.json()) as any;
    assert.equal(acceptedBody.status, 'ACCEPTED');
    assert.equal(acceptedBody.counterpart.isPhoneUnlocked, true);
    assert.equal(acceptedBody.counterpart.phone, '0901111111');
    assert.equal(notifications.at(-1).eventType, 'ROOMMATE_CONNECTION_ACCEPTED');
    assert.equal(notifications.at(-1).recipientId, senderUser.id);

    // Accept again -> 409
    const doubleAccept = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/accept`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(doubleAccept.status, 409);
    assert.equal(((await doubleAccept.json()) as any).code, 'CONNECTION_INVALID_STATUS');

    // Receiver disconnects ACCEPTED -> 200 CANCELLED & revokes phone immediately
    const disconnectRes = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/cancel`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(disconnectRes.status, 200);
    const disconnectedBody = (await disconnectRes.json()) as any;
    assert.equal(disconnectedBody.status, 'CANCELLED');
    assert.equal(disconnectedBody.counterpart.isPhoneUnlocked, false);
    assert.equal(disconnectedBody.counterpart.phone, null);
    assert.equal(notifications.at(-1).eventType, 'ROOMMATE_CONNECTION_CANCELLED');
    assert.equal(notifications.at(-1).recipientId, senderUser.id);

    // Cancel already CANCELLED -> 409
    const cancelAgain = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/cancel`,
      { method: 'PATCH', headers: auth(senderUser.id) },
    );
    assert.equal(cancelAgain.status, 409);

    // Sender cancels PENDING -> 200 CANCELLED + notification to receiver
    currentConnection = makeConnection({ status: 'PENDING' });
    const senderCancelPending = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/cancel`,
      { method: 'PATCH', headers: auth(senderUser.id) },
    );
    assert.equal(senderCancelPending.status, 200);
    assert.equal(((await senderCancelPending.json()) as any).status, 'CANCELLED');
    assert.equal(notifications.at(-1).eventType, 'ROOMMATE_CONNECTION_CANCELLED');
    assert.equal(notifications.at(-1).recipientId, receiverUser.id);

    // Receiver rejects PENDING -> 200 REJECTED + notification to sender; second reject -> 409
    currentConnection = makeConnection({ status: 'PENDING' });
    const rejectRes = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/reject`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(rejectRes.status, 200);
    const rejectedBody = (await rejectRes.json()) as any;
    assert.equal(rejectedBody.status, 'REJECTED');
    assert.equal(rejectedBody.counterpart.phone, null);
    assert.equal(notifications.at(-1).eventType, 'ROOMMATE_CONNECTION_REJECTED');
    assert.equal(notifications.at(-1).recipientId, senderUser.id);

    const rejectAgain = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/reject`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(rejectAgain.status, 409);

    // Accept when sender account is locked -> 409 ROOMMATE_COUNTERPART_INACTIVE
    currentConnection = makeConnection({
      status: 'PENDING',
      senderProfile: makeProfile({
        user: {
          id: senderUser.id,
          fullName: senderUser.fullName,
          phone: '0901111111',
          avatarUrl: null,
          role: 'TENANT',
          accountStatus: 'LOCKED',
        },
      }),
    });
    const inactiveAccept = await fetch(
      `${baseUrl}/api/v1/roommate-connections/${connectionId}/accept`,
      { method: 'PATCH', headers: auth(receiverUser.id) },
    );
    assert.equal(inactiveAccept.status, 409);
    assert.equal(((await inactiveAccept.json()) as any).code, 'ROOMMATE_COUNTERPART_INACTIVE');
  });
});

test('ConnectionRepository maps P2002 to 409, atomic updateMany count===0 to 409, and builds direction/status filters', async () => {
  const p2002Error = new Prisma.PrismaClientKnownRequestError('Unique constraint failed', {
    code: 'P2002',
    clientVersion: '6.19.3',
  });

  stub(prisma, '$transaction', async (fn: any) =>
    fn({
      roommateConnection: {
        create: async () => {
          throw p2002Error;
        },
      },
      notification: { create: async () => ({}) },
    }),
  );

  await assert.rejects(
    () =>
      ConnectionRepository.createConnectionWithNotification(
        {
          senderProfileId,
          receiverProfileId,
          matchScore: 85,
          message: null,
        },
        (id) => ({
          recipientId: receiverUser.id,
          eventType: 'ROOMMATE_CONNECTION_RECEIVED',
          title: 'Test',
          payload: { relatedEntityId: id },
        }),
      ),
    (err: unknown) =>
      err instanceof Error &&
      'statusCode' in err &&
      (err as any).statusCode === 409 &&
      (err as any).code === 'CONNECTION_ALREADY_EXISTS',
  );

  stub(prisma, '$transaction', async (fn: any) =>
    fn({
      roommateConnection: {
        updateMany: async () => ({ count: 0 }),
      },
      notification: { create: async () => ({}) },
    }),
  );

  await assert.rejects(
    () =>
      ConnectionRepository.transitionStatusWithNotification({
        connectionId,
        expectedStatus: 'PENDING',
        nextStatus: 'ACCEPTED',
        respondedAt: new Date(),
        notification: {
          recipientId: senderUser.id,
          eventType: 'ROOMMATE_CONNECTION_ACCEPTED',
          title: 'Test',
        },
      }),
    (err: unknown) =>
      err instanceof Error &&
      'statusCode' in err &&
      (err as any).statusCode === 409 &&
      (err as any).code === 'CONNECTION_INVALID_STATUS',
  );

  const capturedWheres: any[] = [];
  stub(prisma.roommateConnection, 'findMany', async ({ where }: any) => {
    capturedWheres.push(where);
    return [];
  });
  stub(prisma.roommateConnection, 'count', async () => 0);

  await ConnectionRepository.listConnectionsByProfileId(senderProfileId, {
    direction: 'SENT',
    status: 'PENDING',
    page: 1,
    pageSize: 10,
  });
  await ConnectionRepository.listConnectionsByProfileId(senderProfileId, {
    direction: 'RECEIVED',
    page: 1,
    pageSize: 10,
  });
  await ConnectionRepository.listConnectionsByProfileId(senderProfileId, {
    direction: 'ALL',
    page: 2,
    pageSize: 5,
  });

  assert.deepEqual(capturedWheres[0], {
    senderProfileId,
    status: 'PENDING',
  });
  assert.deepEqual(capturedWheres[1], {
    receiverProfileId: senderProfileId,
  });
  assert.deepEqual(capturedWheres[2], {
    OR: [{ senderProfileId }, { receiverProfileId: senderProfileId }],
  });
});

test('ConnectionRepository.transitionStatusWithNotification enforces requireActiveTenants atomically inside $transaction', async () => {
  let capturedWhere: any;
  stub(prisma, '$transaction', async (fn: any) =>
    fn({
      roommateConnection: {
        updateMany: async ({ where }: any) => {
          capturedWhere = where;
          return { count: 0 };
        },
        findUnique: async () => ({
          status: 'PENDING',
          senderProfile: { user: { role: 'TENANT', accountStatus: 'LOCKED' } },
          receiverProfile: { user: { role: 'TENANT', accountStatus: 'ACTIVE' } },
        }),
      },
      notification: { create: async () => ({}) },
    }),
  );

  await assert.rejects(
    () =>
      ConnectionRepository.transitionStatusWithNotification({
        connectionId,
        expectedStatus: 'PENDING',
        nextStatus: 'ACCEPTED',
        respondedAt: new Date(),
        requireActiveTenants: true,
        notification: {
          recipientId: senderUser.id,
          eventType: 'ROOMMATE_CONNECTION_ACCEPTED',
          title: 'Test',
        },
      }),
    (err: unknown) =>
      err instanceof Error &&
      'statusCode' in err &&
      (err as any).statusCode === 409 &&
      (err as any).code === 'ROOMMATE_COUNTERPART_INACTIVE',
  );

  assert.deepEqual(capturedWhere.senderProfile, {
    user: { role: 'TENANT', accountStatus: 'ACTIVE' },
  });
  assert.deepEqual(capturedWhere.receiverProfile, {
    user: { role: 'TENANT', accountStatus: 'ACTIVE' },
  });
});

test('HTTP edge cases: missing caller profile (422), missing/PAUSED/LOCKED receiver (404), and invalid connectionId UUID (400)', async () => {
  const senderProfile = makeProfile();
  let receiverLookup: any = null;
  let callerHasProfile = false;

  stub(prisma.user, 'findUnique', async ({ where }: any) =>
    where.id === senderUser.id ? senderUser : null,
  );
  stub(RoommateRepository, 'findProfileByUserId', async () =>
    callerHasProfile ? senderProfile : null,
  );
  stub(RoommateRepository, 'findProfileWithUserById', async () => receiverLookup);

  await withApi(async (baseUrl) => {
    // Caller without profile on POST and PATCH -> 422 ROOMMATE_PROFILE_REQUIRED
    const postNoProfile = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(postNoProfile.status, 422);
    assert.equal(((await postNoProfile.json()) as any).code, 'ROOMMATE_PROFILE_REQUIRED');

    for (const action of ['accept', 'reject', 'cancel']) {
      const patchNoProfile = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${connectionId}/${action}`,
        { method: 'PATCH', headers: auth(senderUser.id) },
      );
      assert.equal(patchNoProfile.status, 422);
      assert.equal(((await patchNoProfile.json()) as any).code, 'ROOMMATE_PROFILE_REQUIRED');
    }

    // Invalid connectionId UUID -> 400 VALIDATION_ERROR
    callerHasProfile = true;
    for (const action of ['accept', 'reject', 'cancel']) {
      const badIdRes = await fetch(
        `${baseUrl}/api/v1/roommate-connections/not-a-valid-uuid/${action}`,
        { method: 'PATCH', headers: auth(senderUser.id) },
      );
      assert.equal(badIdRes.status, 400);
      assert.equal(((await badIdRes.json()) as any).code, 'VALIDATION_ERROR');
    }

    // Receiver missing -> 404 ROOMMATE_CANDIDATE_NOT_FOUND
    receiverLookup = null;
    const missingReceiver = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(missingReceiver.status, 404);
    assert.equal(((await missingReceiver.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');

    // Receiver PAUSED -> 404 ROOMMATE_CANDIDATE_NOT_FOUND
    receiverLookup = makeProfile({
      id: receiverProfileId,
      userId: receiverUser.id,
      status: 'PAUSED',
      user: { ...receiverUser, phone: '0902222222', avatarUrl: null },
    });
    const pausedReceiver = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(pausedReceiver.status, 404);
    assert.equal(((await pausedReceiver.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');

    // Receiver LOCKED -> 404 ROOMMATE_CANDIDATE_NOT_FOUND
    receiverLookup = makeProfile({
      id: receiverProfileId,
      userId: receiverUser.id,
      status: 'SEARCHING',
      user: { ...receiverUser, phone: '0902222222', avatarUrl: null, accountStatus: 'LOCKED' },
    });
    const lockedReceiver = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
      method: 'POST',
      headers: { ...auth(senderUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ receiverProfileId }),
    });
    assert.equal(lockedReceiver.status, 404);
    assert.equal(((await lockedReceiver.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');
  });
});
