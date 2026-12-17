import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_GENDER,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
} from '../../src/common/constants/roommate.constants';
import { prisma } from '../../src/infrastructure/database/prisma';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-must-have-at-least-thirty-two-bytes';

export function isIsolatedRoommateTestDb(env: NodeJS.ProcessEnv = process.env): boolean {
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

test('Negative guard blocks unset env, mismatched URLs, and rentmate_dev', () => {
  assert.equal(isIsolatedRoommateTestDb({}), false);
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://postgres:pw@localhost:5432/rentmate_dev?schema=public',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL:
        'postgresql://postgres:pw@localhost:5432/rentmate_dev?schema=public',
    }),
    false,
  );
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://postgres:pw@localhost:5432/rentmate_test?schema=public',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL:
        'postgresql://postgres:pw@localhost:5432/other_db?schema=public',
    }),
    false,
  );
  assert.equal(
    isIsolatedRoommateTestDb({
      DATABASE_URL: 'postgresql://postgres:pw@localhost:5432/rentmate_test?schema=public',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL:
        'postgresql://postgres:pw@localhost:5432/rentmate_test?schema=public',
    }),
    true,
  );
});

test('Live PostgreSQL integration: UC-30 profile upsert/visibility & UC-32 matching/privacy/Anti-IDOR', async (t) => {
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
  const createdConnectionIds: string[] = [];
  const createdGroupIds: string[] = [];

  const createTenantUser = async (
    fullName: string,
    phoneSeed: number,
    accountStatus = 'ACTIVE',
  ) => {
    const user = await prisma.user.create({
      data: {
        fullName,
        email: `rm-int-${suffix}-${phoneSeed}@rentmate.test`,
        phone: makePhone(phoneSeed),
        passwordHash: 'test-only-hash',
        role: 'TENANT',
        accountStatus,
      },
    });
    createdUserIds.push(user.id);
    return user;
  };

  try {
    const caller = await createTenantUser('Nguyễn Văn Caller', 1);
    const candBest = await createTenantUser('Trần Minh Best', 2);
    const candNullUni = await createTenantUser('Lê Null Uni', 3);
    const candFemale = await createTenantUser('Phạm Thị Nữ', 4);
    const candPaused = await createTenantUser('Hoàng Tạm Ẩn', 5);
    const candLocked = await createTenantUser('Đặng Bị Khóa', 6, 'LOCKED');
    const candBudgetOut = await createTenantUser('Vũ Lệch Ngân Sách', 7);
    const candGroupMate = await createTenantUser('Bùi Cùng Nhóm', 8);

    const callerHeaders = {
      Authorization: `Bearer ${signAccessToken(caller.id)}`,
      'Content-Type': 'application/json',
    };

    await withAppServer(async (baseUrl) => {
      // 1. PUT /me create without status -> defaults SEARCHING
      const createRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
        method: 'PUT',
        headers: callerHeaders,
        body: JSON.stringify({
          gender: ROOMMATE_GENDER.MALE,
          preferredGender: PREFERRED_GENDER.ANY,
          districtKeyword: 'Thủ Đức, Quận 9',
          maxBudget: 4_000_000,
          sleepSchedule: SLEEP_SCHEDULE.EARLY,
          smoking: false,
          hasPets: false,
          cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
          noiseLevel: NOISE_LEVEL.QUIET,
          university: 'Đại học Công nghệ Thông tin - ĐHQG TP.HCM',
        }),
      });
      assert.equal(createRes.status, 200);
      const callerProfile = (await createRes.json()) as any;
      createdProfileIds.push(callerProfile.id);
      assert.equal(callerProfile.status, ROOMMATE_PROFILE_STATUS.SEARCHING);
      assert.equal(callerProfile.displayName, caller.fullName);

      // 2. PATCH /me/visibility -> PAUSED
      const pauseRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me/visibility`, {
        method: 'PATCH',
        headers: callerHeaders,
        body: JSON.stringify({ status: ROOMMATE_PROFILE_STATUS.PAUSED }),
      });
      assert.equal(pauseRes.status, 200);
      assert.equal(((await pauseRes.json()) as any).status, ROOMMATE_PROFILE_STATUS.PAUSED);

      // 3. PUT /me update without status preserves PAUSED and allows changing gender
      const updateRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
        method: 'PUT',
        headers: callerHeaders,
        body: JSON.stringify({
          gender: ROOMMATE_GENDER.FEMALE,
          preferredGender: PREFERRED_GENDER.ANY,
          districtKeyword: 'Thủ Đức, Đống Đa',
          maxBudget: 4_000_000,
          sleepSchedule: SLEEP_SCHEDULE.EARLY,
          smoking: false,
          hasPets: false,
          cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
          noiseLevel: NOISE_LEVEL.QUIET,
          university: 'Đại học Công nghệ Thông tin - ĐHQG TP.HCM',
        }),
      });
      assert.equal(updateRes.status, 200);
      const updatedCaller = (await updateRes.json()) as any;
      assert.equal(updatedCaller.status, ROOMMATE_PROFILE_STATUS.PAUSED);
      assert.equal(updatedCaller.gender, ROOMMATE_GENDER.FEMALE);

      // Switch caller back to MALE for remaining matching scenarios
      const restoreGenderRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
        method: 'PUT',
        headers: callerHeaders,
        body: JSON.stringify({
          gender: ROOMMATE_GENDER.MALE,
          preferredGender: PREFERRED_GENDER.ANY,
          districtKeyword: 'Thủ Đức, Đống Đa',
          maxBudget: 4_000_000,
          sleepSchedule: SLEEP_SCHEDULE.EARLY,
          smoking: false,
          hasPets: false,
          cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
          noiseLevel: NOISE_LEVEL.QUIET,
          university: 'Đại học Công nghệ Thông tin - ĐHQG TP.HCM',
        }),
      });
      assert.equal(restoreGenderRes.status, 200);

      // Seed candidate profiles directly in DB
      const makeProfile = async (
        userId: string,
        overrides: Record<string, unknown> = {},
      ) => {
        const p = await prisma.roommateProfile.create({
          data: {
            userId,
            gender: ROOMMATE_GENDER.MALE,
            preferredGender: PREFERRED_GENDER.ANY,
            districtKeyword: 'TP. Thủ Đức',
            maxBudget: 4_000_000,
            sleepSchedule: SLEEP_SCHEDULE.EARLY,
            smoking: false,
            hasPets: false,
            cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
            noiseLevel: NOISE_LEVEL.QUIET,
            university: 'Đại học Công nghệ Thông tin',
            status: ROOMMATE_PROFILE_STATUS.SEARCHING,
            ...overrides,
          },
        });
        createdProfileIds.push(p.id);
        return p;
      };

      const pBest = await makeProfile(candBest.id);
      const pNullUni = await makeProfile(candNullUni.id, {
        university: null,
        districtKeyword: 'Bình Thạnh',
      });
      const pFemale = await makeProfile(candFemale.id, {
        gender: ROOMMATE_GENDER.FEMALE,
        preferredGender: PREFERRED_GENDER.MALE,
        maxBudget: 3_000_000,
      });
      const pPaused = await makeProfile(candPaused.id, {
        status: ROOMMATE_PROFILE_STATUS.PAUSED,
      });
      const pLocked = await makeProfile(candLocked.id);
      const pBudgetOut = await makeProfile(candBudgetOut.id, {
        maxBudget: 1_500_000,
      });
      const pGroupMate = await makeProfile(candGroupMate.id, {
        status: ROOMMATE_PROFILE_STATUS.PAUSED,
        maxBudget: 1_500_000,
      });

      // Accepted connection between caller and pBest (also test pBest still appears in /candidates with phone masked)
      const conn = await prisma.roommateConnection.create({
        data: {
          senderProfileId: callerProfile.id,
          receiverProfileId: pBest.id,
          status: ROOMMATE_CONNECTION_STATUS.ACCEPTED,
          acceptedAt: new Date(),
        },
      });
      createdConnectionIds.push(conn.id);

      // 4. Caller PAUSED still sees candidates, filtered & sorted
      const listRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/candidates?district=Thu%20Duc&university=cong%20nghe%20thong%20tin`,
        { headers: callerHeaders },
      );
      assert.equal(listRes.status, 200);
      const listBody = (await listRes.json()) as any;
      const returnedIds = listBody.items.map((item: any) => item.id);
      assert.equal(returnedIds.includes(pBest.id), true);
      assert.equal(returnedIds.includes(pFemale.id), true);
      assert.equal(returnedIds.includes(pNullUni.id), false);
      assert.equal(returnedIds.includes(pPaused.id), false);
      assert.equal(returnedIds.includes(pLocked.id), false);
      assert.equal(returnedIds.includes(pBudgetOut.id), false);

      // Accepted candidate on /candidates keeps phone masked
      const bestItem = listBody.items.find((item: any) => item.id === pBest.id);
      assert.equal(bestItem.displayName, candBest.fullName);
      assert.equal(bestItem.phone, null);
      assert.equal(bestItem.email, null);
      assert.equal(bestItem.isPhoneUnlocked, false);
      assert.equal(listBody.items[0].id, pBest.id);

      // ?preferredGender=FEMALE filters candidate.gender
      const femaleRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/candidates?preferredGender=FEMALE`,
        { headers: callerHeaders },
      );
      assert.equal(femaleRes.status, 200);
      const femaleBody = (await femaleRes.json()) as any;
      assert.deepEqual(
        femaleBody.items.map((item: any) => item.id),
        [pFemale.id],
      );

      // 5. Detail & compatibility: unconnected -> phone masked; ACCEPTED -> phone unlocked even if target PAUSED & budget > 50%
      const femaleDetailRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pFemale.id}`,
        { headers: callerHeaders },
      );
      assert.equal(femaleDetailRes.status, 200);
      const femaleDetail = (await femaleDetailRes.json()) as any;
      assert.equal(femaleDetail.isPhoneUnlocked, false);
      assert.equal(femaleDetail.phone, null);
      assert.equal(femaleDetail.email, null);

      // Update pBest to PAUSED & budget diff > 50%; ACCEPTED still unlocks
      await prisma.roommateProfile.update({
        where: { id: pBest.id },
        data: { status: ROOMMATE_PROFILE_STATUS.PAUSED, maxBudget: 1_500_000 },
      });
      const acceptedDetailRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pBest.id}`,
        { headers: callerHeaders },
      );
      assert.equal(acceptedDetailRes.status, 200);
      const acceptedDetail = (await acceptedDetailRes.json()) as any;
      assert.equal(acceptedDetail.isPhoneUnlocked, true);
      assert.equal(acceptedDetail.phone, candBest.phone);
      assert.equal(acceptedDetail.email, null);

      const acceptedCompatRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pBest.id}/compatibility`,
        { headers: callerHeaders },
      );
      assert.equal(acceptedCompatRes.status, 200);
      assert.equal(((await acceptedCompatRes.json()) as any).factors.length, 7);

      // 6. Active RoommateGroupMember unlocks phone and bypasses PAUSED/hard-filter
      const group = await prisma.roommateGroup.create({
        data: {
          name: `Test Group ${suffix}`,
          groupCode: `G${String(Date.now()).slice(-7)}`,
          leaderProfileId: callerProfile.id,
          districtKeyword: 'Thủ Đức',
          budgetPerPerson: 3_500_000,
          maxMembers: 4,
          status: ROOMMATE_GROUP_STATUS.OPEN,
        },
      });
      createdGroupIds.push(group.id);

      await prisma.roommateGroupMember.createMany({
        data: [
          {
            groupId: group.id,
            profileId: callerProfile.id,
            role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
          },
          {
            groupId: group.id,
            profileId: pGroupMate.id,
            role: ROOMMATE_GROUP_MEMBER_ROLE.MEMBER,
          },
        ],
      });

      const groupDetailRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pGroupMate.id}`,
        { headers: callerHeaders },
      );
      assert.equal(groupDetailRes.status, 200);
      const groupDetail = (await groupDetailRes.json()) as any;
      assert.equal(groupDetail.isPhoneUnlocked, true);
      assert.equal(groupDetail.phone, candGroupMate.phone);
      assert.equal(groupDetail.email, null);

      // When group is DISSOLVED (even with leftAt IS NULL), phone is NOT unlocked -> 404 for PAUSED/hard-filter fail
      await prisma.roommateGroup.update({
        where: { id: group.id },
        data: { status: ROOMMATE_GROUP_STATUS.DISSOLVED },
      });
      const dissolvedRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pGroupMate.id}`,
        { headers: callerHeaders },
      );
      assert.equal(dissolvedRes.status, 404);
      assert.equal(((await dissolvedRes.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');

      // Re-open group but set leftAt -> also 404
      await prisma.roommateGroup.update({
        where: { id: group.id },
        data: { status: ROOMMATE_GROUP_STATUS.OPEN },
      });
      await prisma.roommateGroupMember.updateMany({
        where: { groupId: group.id, profileId: pGroupMate.id },
        data: { leftAt: new Date() },
      });
      const leftRes = await fetch(
        `${baseUrl}/api/v1/roommate-matches/${pGroupMate.id}`,
        { headers: callerHeaders },
      );
      assert.equal(leftRes.status, 404);
      assert.equal(((await leftRes.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');
    });
  } finally {
    if (createdGroupIds.length > 0) {
      await prisma.roommateGroupMember.deleteMany({
        where: { groupId: { in: createdGroupIds } },
      });
      await prisma.roommateGroup.deleteMany({
        where: { id: { in: createdGroupIds } },
      });
    }
    if (createdConnectionIds.length > 0) {
      await prisma.roommateConnection.deleteMany({
        where: { id: { in: createdConnectionIds } },
      });
    }
    if (createdProfileIds.length > 0) {
      await prisma.roommateProfile.deleteMany({
        where: { id: { in: createdProfileIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }
  }
});
