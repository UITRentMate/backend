import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_GENDER,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
} from '../../src/common/constants/roommate.constants';
import { prisma } from '../../src/infrastructure/database/prisma';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-must-have-at-least-thirty-two-bytes';

function isIsolatedRoommateTestDb(env: NodeJS.ProcessEnv = process.env): boolean {
  const dbUrl = env.DATABASE_URL?.trim();
  const isolatedUrl = env.RENTMATE_ROOMMATE_TEST_DATABASE_URL?.trim();
  if (!dbUrl || !isolatedUrl) {
    return false;
  }
  if (dbUrl !== isolatedUrl) {
    return false;
  }
  if (/rentmate_dev/i.test(dbUrl) || /rentmate_dev/i.test(isolatedUrl)) {
    return false;
  }
  return true;
}

test('Negative guard isIsolatedRoommateTestDb blocks unset env, mismatched URLs, and rentmate_dev', () => {
  assert.equal(isIsolatedRoommateTestDb({}), false);
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/other_test',
    }),
    false,
  );
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
    }),
    false,
  );
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
    }),
    true,
  );
});

async function withAppServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const { app } = await import('../../src/app');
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

test('Live PostgreSQL integration: RoommateConnection 1-1 lifecycle, concurrent uq_roommate_connections_active_pair, BR-22 phone unlock & Anti-IDOR', async (t) => {
  if (!isIsolatedRoommateTestDb()) {
    t.skip('Isolated roommate test DB is not configured or points to rentmate_dev');
    return;
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    t.skip('PostgreSQL test database is not reachable');
    return;
  }

  const { signAccessToken } = await import('../../src/modules/auth/auth.security');

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const makePhone = (seed: number) =>
    `09${String((Date.now() + seed) % 100_000_000).padStart(8, '0')}`;

  const createdUserIds: string[] = [];
  const createdProfileIds: string[] = [];

  const createTenantWithProfile = async (
    fullName: string,
    phoneSeed: number,
    overrides: Record<string, unknown> = {},
  ) => {
    const user = await prisma.user.create({
      data: {
        fullName,
        email: `rm-conn-${suffix}-${phoneSeed}@rentmate.test`,
        phone: makePhone(phoneSeed),
        passwordHash: 'test-only-hash',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    createdUserIds.push(user.id);

    const profile = await prisma.roommateProfile.create({
      data: {
        userId: user.id,
        gender: ROOMMATE_GENDER.MALE,
        preferredGender: PREFERRED_GENDER.ANY,
        districtKeyword: 'Thủ Đức, Quận 9',
        maxBudget: 4_000_000,
        sleepSchedule: SLEEP_SCHEDULE.EARLY,
        smoking: false,
        hasPets: false,
        cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
        noiseLevel: NOISE_LEVEL.QUIET,
        university: 'UIT',
        status: ROOMMATE_PROFILE_STATUS.SEARCHING,
        ...overrides,
      },
    });
    createdProfileIds.push(profile.id);
    return { user, profile };
  };

  try {
    const tenantA = await createTenantWithProfile('Nguyễn Văn A', 101);
    const tenantB = await createTenantWithProfile('Trần Văn B', 202);
    const tenantC = await createTenantWithProfile('Lê Văn C', 303);

    const tokenA = signAccessToken(tenantA.user.id);
    const tokenB = signAccessToken(tenantB.user.id);
    const tokenC = signAccessToken(tenantC.user.id);

    await withAppServer(async (baseUrl) => {
      // 1. Concurrent cross-direction POST A->B and B->A: uq_roommate_connections_active_pair must allow exactly 1
      const [resAB, resBA] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-connections`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenA}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            receiverProfileId: tenantB.profile.id,
            message: 'Chào B, mình muốn ở ghép',
          }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-connections`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tokenB}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            receiverProfileId: tenantA.profile.id,
            message: 'Chào A, mình cũng muốn ở ghép',
          }),
        }),
      ]);

      const statuses = [resAB.status, resBA.status].sort((a, b) => a - b);
      assert.deepEqual(statuses, [201, 409], 'Exactly one 201 and one 409 on concurrent cross-send');

      const winnerRes = resAB.status === 201 ? resAB : resBA;
      const loserRes = resAB.status === 409 ? resAB : resBA;
      const winnerBody = (await winnerRes.json()) as any;
      const loserBody = (await loserRes.json()) as any;
      assert.equal(loserBody.code, 'CONNECTION_ALREADY_EXISTS');
      assert.equal(winnerBody.status, 'PENDING');
      assert.equal(winnerBody.counterpart.isPhoneUnlocked, false);
      assert.equal(winnerBody.counterpart.phone, null);

      const sender = winnerBody.senderProfileId === tenantA.profile.id ? tenantA : tenantB;
      const receiver = winnerBody.receiverProfileId === tenantB.profile.id ? tenantB : tenantA;
      const senderToken = sender === tenantA ? tokenA : tokenB;
      const receiverToken = receiver === tenantB ? tokenB : tokenA;
      const connId = winnerBody.id as string;

      // Verify Notification ROOMMATE_CONNECTION_RECEIVED exists and does NOT contain sender phone
      const receivedNotifs = await prisma.notification.findMany({
        where: { recipientId: receiver.user.id, eventType: 'ROOMMATE_CONNECTION_RECEIVED' },
      });
      assert.equal(receivedNotifs.length, 1);
      assert.equal(JSON.stringify(receivedNotifs[0]).includes(sender.user.phone), false);

      // 2. Outsider C gets 404 Anti-IDOR on accept/reject/cancel
      for (const action of ['accept', 'reject', 'cancel']) {
        const res = await fetch(`${baseUrl}/api/v1/roommate-connections/${connId}/${action}`, {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${tokenC}` },
        });
        assert.equal(res.status, 404);
      }

      // 3. Before ACCEPTED: GET /roommate-matches/:profileId still hides phone
      const detailBefore = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${sender.profile.id}`,
        { headers: { Authorization: `Bearer ${receiverToken}` } },
      );
      assert.equal(detailBefore.status, 200);
      const detailBeforeBody = (await detailBefore.json()) as any;
      assert.equal(detailBeforeBody.isPhoneUnlocked, false);
      assert.equal(detailBeforeBody.phone, null);

      // 4. Receiver accepts -> ACCEPTED, unlocks phone for BOTH sides, does NOT create RoommateGroup
      const acceptRes = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${connId}/accept`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${receiverToken}` },
        },
      );
      assert.equal(acceptRes.status, 200);
      const acceptBody = (await acceptRes.json()) as any;
      assert.equal(acceptBody.status, 'ACCEPTED');
      assert.equal(acceptBody.counterpart.isPhoneUnlocked, true);
      assert.equal(acceptBody.counterpart.phone, sender.user.phone);

      // Both sides see real phone in GET /roommate-connections and GET /roommate-matches/:id
      const listSender = await fetch(`${baseUrl}/api/v1/roommate-connections?status=ACCEPTED`, {
        headers: { Authorization: `Bearer ${senderToken}` },
      });
      assert.equal(listSender.status, 200);
      const listSenderBody = (await listSender.json()) as any;
      assert.equal(listSenderBody.items[0].counterpart.phone, receiver.user.phone);

      const detailAfter = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${receiver.profile.id}`,
        { headers: { Authorization: `Bearer ${senderToken}` } },
      );
      assert.equal(detailAfter.status, 200);
      const detailAfterBody = (await detailAfter.json()) as any;
      assert.equal(detailAfterBody.isPhoneUnlocked, true);
      assert.equal(detailAfterBody.phone, receiver.user.phone);

      // No RoommateGroup created
      const groupMemberships = await prisma.roommateGroupMember.count({
        where: { profileId: { in: [sender.profile.id, receiver.profile.id] } },
      });
      assert.equal(groupMemberships, 0);

      // 5. Disconnect ACCEPTED -> CANCELLED revokes phone immediately
      const cancelRes = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${connId}/cancel`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${senderToken}` },
        },
      );
      assert.equal(cancelRes.status, 200);
      const cancelBody = (await cancelRes.json()) as any;
      assert.equal(cancelBody.status, 'CANCELLED');
      assert.equal(cancelBody.counterpart.isPhoneUnlocked, false);
      assert.equal(cancelBody.counterpart.phone, null);

      const detailRevoked = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${receiver.profile.id}`,
        { headers: { Authorization: `Bearer ${senderToken}` } },
      );
      assert.equal(detailRevoked.status, 200);
      const detailRevokedBody = (await detailRevoked.json()) as any;
      assert.equal(detailRevokedBody.isPhoneUnlocked, false);
      assert.equal(detailRevokedBody.phone, null);

      // 6. Re-send after CANCELLED succeeds (Partial Unique Index allows new PENDING)
      const resendRes = await fetch(`${baseUrl}/api/v1/roommate-connections`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${receiverToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ receiverProfileId: sender.profile.id }),
      });
      assert.equal(resendRes.status, 201);
      const resendBody = (await resendRes.json()) as any;

      // Reject the re-sent invite -> REJECTED, then verify re-send works again
      const rejectRes = await fetch(
        `${baseUrl}/api/v1/roommate-connections/${resendBody.id}/reject`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${senderToken}` },
        },
      );
      assert.equal(rejectRes.status, 200);
      assert.equal(((await rejectRes.json()) as any).status, 'REJECTED');
    });
  } finally {
    if (createdProfileIds.length > 0) {
      await prisma.roommateConnection.deleteMany({
        where: {
          OR: [
            { senderProfileId: { in: createdProfileIds } },
            { receiverProfileId: { in: createdProfileIds } },
          ],
        },
      });
      await prisma.roommateProfile.deleteMany({
        where: { id: { in: createdProfileIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { recipientId: { in: createdUserIds } },
      });
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
  }
});
