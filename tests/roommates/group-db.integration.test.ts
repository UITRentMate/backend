import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-must-have-at-least-thirty-two-bytes';

function isIsolatedGroupTestDb(env: NodeJS.ProcessEnv = process.env): boolean {
  const dbUrl = env.DATABASE_URL?.trim();
  const isolatedUrl = env.RENTMATE_ROOMMATE_GROUP_TEST_DATABASE_URL?.trim();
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

test('Negative guard isIsolatedGroupTestDb blocks unset env, mismatched URLs, and rentmate_dev', () => {
  assert.equal(isIsolatedGroupTestDb({}), false);
  assert.equal(
    isIsolatedGroupTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
      RENTMATE_ROOMMATE_GROUP_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/other_test',
    }),
    false,
  );
  assert.equal(
    isIsolatedGroupTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
      RENTMATE_ROOMMATE_GROUP_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
    }),
    false,
  );
  assert.equal(
    isIsolatedGroupTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
      RENTMATE_ROOMMATE_GROUP_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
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

test('Live PostgreSQL integration: Roommate Groups race on last slot (409 GROUP_FULL), dual group (409), leader transfer & leave (422), RentalRequest BR-11 (422/409)', async (t) => {
  if (!isIsolatedGroupTestDb()) {
    t.skip('Isolated roommate group test DB is not configured or points to rentmate_dev');
    return;
  }

  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    t.skip('PostgreSQL test database is not reachable');
    return;
  }

  const suffix = Date.now().toString(36);
  const createdUserIds: string[] = [];
  const createdGroupIds: string[] = [];
  let propertyId: string | null = null;

  const createTenantWithProfile = async (label: string) => {
    const user = await prisma.user.create({
      data: {
        email: `group-${label}-${suffix}@test.rentmate.local`,
        fullName: `Tenant ${label}`,
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
        passwordHash: 'hashed-password-placeholder',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    createdUserIds.push(user.id);
    const profile = await prisma.roommateProfile.create({
      data: {
        userId: user.id,
        gender: 'MALE',
        preferredGender: 'ANY',
        districtKeyword: 'Thủ Đức',
        maxBudget: 3_500_000,
        sleepSchedule: 'EARLY',
        smoking: false,
        hasPets: false,
        cookingFrequency: 'OCCASIONALLY',
        noiseLevel: 'QUIET',
        status: 'SEARCHING',
      },
    });
    const token = signAccessToken(user.id);
    return { user, profile, token };
  };

  try {
    const leader = await createTenantWithProfile('leader');
    const cand1 = await createTenantWithProfile('cand1');
    const cand2 = await createTenantWithProfile('cand2');
    const otherLeader = await createTenantWithProfile('other');

    const landlord = await prisma.user.create({
      data: {
        email: `group-landlord-${suffix}@test.rentmate.local`,
        fullName: 'Landlord Group Test',
        phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
        passwordHash: 'hashed-password-placeholder',
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
      },
    });
    createdUserIds.push(landlord.id);

    const property = await prisma.property.create({
      data: {
        landlordId: landlord.id,
        name: `Property ${suffix}`,
        address: '123 Thủ Đức',
        status: 'ACTIVE',
      },
    });
    propertyId = property.id;

    const smallRoom = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `S${suffix.slice(-4)}`,
        monthlyRent: 4_000_000,
        depositRequired: 4_000_000,
        areaM2: 20,
        electricityRate: 3_500,
        waterRate: 15_000,
        maxOccupants: 1,
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
      },
    });

    const fitRoom = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `F${suffix.slice(-4)}`,
        monthlyRent: 6_000_000,
        depositRequired: 6_000_000,
        areaM2: 30,
        electricityRate: 3_500,
        waterRate: 15_000,
        maxOccupants: 2,
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
      },
    });

    await withAppServer(async (baseUrl) => {
      // 1. Create group A (maxMembers = 2)
      const createRes = await fetch(`${baseUrl}/api/v1/roommate-groups`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${leader.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Nhóm Race',
          districtKeyword: 'Thủ Đức',
          budgetPerPerson: 3_000_000,
          maxMembers: 2,
        }),
      });
      assert.equal(createRes.status, 201);
      const groupA = await createRes.json();
      createdGroupIds.push(groupA.id);
      assert.ok(groupA.conversationId);

      // 2. Concurrent join-by-code on last slot -> 1x 200, 1x 409 GROUP_FULL
      const [join1, join2] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cand1.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ groupCode: groupA.groupCode }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cand2.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ groupCode: groupA.groupCode }),
        }),
      ]);
      const statuses = [join1.status, join2.status].sort();
      assert.deepEqual(statuses, [200, 409]);
      const winner = join1.status === 200 ? cand1 : cand2;
      const loserRes = join1.status === 409 ? join1 : join2;
      assert.equal((await loserRes.json()).code, 'GROUP_FULL');

      // 3. Winner cannot join group B -> 409 ALREADY_IN_ACTIVE_GROUP
      const groupBRes = await fetch(`${baseUrl}/api/v1/roommate-groups`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${otherLeader.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          name: 'Nhóm B',
          districtKeyword: 'Thủ Đức',
          budgetPerPerson: 3_000_000,
          maxMembers: 3,
        }),
      });
      const groupB = await groupBRes.json();
      createdGroupIds.push(groupB.id);

      const dualJoin = await fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${winner.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ groupCode: groupB.groupCode }),
      });
      assert.equal(dualJoin.status, 409);
      assert.equal((await dualJoin.json()).code, 'ALREADY_IN_ACTIVE_GROUP');

      // 4. RentalRequest exceeding maxOccupants -> 422
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 14);
      const dateStr = futureDate.toISOString().split('T')[0];

      const overCap = await fetch(`${baseUrl}/api/v1/rental-requests`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${leader.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          roomId: smallRoom.id,
          desiredMoveInDate: dateStr,
          roommateGroupId: groupA.id,
        }),
      });
      assert.equal(overCap.status, 422);
      assert.equal((await overCap.json()).code, 'EXCEEDS_ROOM_MAX_OCCUPANTS');

      // 5. RentalRequest within maxOccupants locks group -> leave returns 409
      const okReq = await fetch(`${baseUrl}/api/v1/rental-requests`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${leader.token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          roomId: fitRoom.id,
          desiredMoveInDate: dateStr,
          roommateGroupId: groupA.id,
        }),
      });
      assert.equal(okReq.status, 201);
      const reqData = await okReq.json();

      const lockedLeave = await fetch(`${baseUrl}/api/v1/roommate-groups/${groupA.id}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${winner.token}` },
      });
      assert.equal(lockedLeave.status, 409);
      assert.equal((await lockedLeave.json()).code, 'GROUP_LOCKED_BY_RENTAL_REQUEST');

      // 6. Rejecting request unlocks group back to FULL
      const rejectRes = await fetch(
        `${baseUrl}/api/v1/rental-requests/${reqData.rentalRequestId}/reject`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${signAccessToken(landlord.id)}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ reason: 'Phòng tạm bảo trì' }),
        },
      );
      assert.equal(rejectRes.status, 200);

      // 7. Leader cannot leave while member remains -> 422 LEADER_TRANSFER_REQUIRED
      const leaderLeaveBlocked = await fetch(
        `${baseUrl}/api/v1/roommate-groups/${groupA.id}/leave`,
        {
          method: 'POST',
          headers: { Authorization: `Bearer ${leader.token}` },
        },
      );
      assert.equal(leaderLeaveBlocked.status, 422);
      assert.equal((await leaderLeaveBlocked.json()).code, 'LEADER_TRANSFER_REQUIRED');

      // 8. Transfer leader then old leader leaves cleanly
      const transferRes = await fetch(
        `${baseUrl}/api/v1/roommate-groups/${groupA.id}/transfer-leader`,
        {
          method: 'PATCH',
          headers: {
            Authorization: `Bearer ${leader.token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ targetProfileId: winner.profile.id }),
        },
      );
      assert.equal(transferRes.status, 200);

      const leaveOk = await fetch(`${baseUrl}/api/v1/roommate-groups/${groupA.id}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${leader.token}` },
      });
      assert.equal(leaveOk.status, 200);
      assert.equal((await leaveOk.json()).groupStatus, 'OPEN');
    });
  } finally {
    if (createdGroupIds.length > 0) {
      await prisma.conversation.deleteMany({
        where: { roommateGroupId: { in: createdGroupIds } },
      });
      await prisma.rentalRequest.deleteMany({
        where: { roommateGroupId: { in: createdGroupIds } },
      });
      await prisma.roommateGroup.deleteMany({ where: { id: { in: createdGroupIds } } });
    }
    if (propertyId) {
      await prisma.room.deleteMany({ where: { propertyId } });
      await prisma.property.delete({ where: { id: propertyId } }).catch(() => undefined);
    }
    if (createdUserIds.length > 0) {
      await prisma.roommateProfile.deleteMany({ where: { userId: { in: createdUserIds } } });
      await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
    }
  }
});
