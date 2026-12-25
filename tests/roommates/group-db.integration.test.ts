import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';

import {
  isActiveProfileMemberConflict,
  isPendingInvitationConflict,
} from '../../src/modules/roommates/group.repository';

process.env.JWT_SECRET =
  process.env.JWT_SECRET || 'test-secret-must-have-at-least-thirty-two-bytes';

function isIsolatedGroupTestDb(env: NodeJS.ProcessEnv = process.env): boolean {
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

test('Negative guard isIsolatedGroupTestDb blocks unset env, mismatched URLs, and rentmate_dev', () => {
  assert.equal(isIsolatedGroupTestDb({}), false);
  assert.equal(
    isIsolatedGroupTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_test',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/other_test',
    }),
    false,
  );
  assert.equal(
    isIsolatedGroupTestDb({
      DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
      RENTMATE_ROOMMATE_TEST_DATABASE_URL: 'postgresql://u:p@localhost:5432/rentmate_dev',
    }),
    false,
  );
  assert.equal(
    isIsolatedGroupTestDb({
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

      // 5. RentalRequest within maxOccupants locks group -> leave AND transfer-leader return 409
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

      const lockedTransfer = await fetch(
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
      assert.equal(lockedTransfer.status, 409);
      assert.equal((await lockedTransfer.json()).code, 'GROUP_LOCKED_BY_RENTAL_REQUEST');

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

test('Live PostgreSQL integration: P2002 helpers, invitation groupCode privacy, race ACCEPT last slot, race join A/B, dup invite, leave->rejoin, remove, dissolve, competing approve/reject auto-unlock', async (t) => {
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

  const suffix = `${Date.now().toString(36)}x`;
  const createdUserIds: string[] = [];
  const createdGroupIds: string[] = [];
  let propertyId: string | null = null;

  const createTenantWithProfile = async (label: string) => {
    const user = await prisma.user.create({
      data: {
        email: `grp2-${label}-${suffix}@test.rentmate.local`,
        fullName: `Tenant2 ${label}`,
        phone: `08${Math.floor(10000000 + Math.random() * 89999999)}`,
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
    const leaderA = await createTenantWithProfile('la');
    const leaderB = await createTenantWithProfile('lb');
    const leaderC = await createTenantWithProfile('lc');
    const cand1 = await createTenantWithProfile('c1');
    const cand2 = await createTenantWithProfile('c2');
    const racer = await createTenantWithProfile('racer');
    const invitee = await createTenantWithProfile('inv');

    const landlord = await prisma.user.create({
      data: {
        email: `grp2-landlord-${suffix}@test.rentmate.local`,
        fullName: 'Landlord Group2 Test',
        phone: `08${Math.floor(10000000 + Math.random() * 89999999)}`,
        passwordHash: 'hashed-password-placeholder',
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
      },
    });
    createdUserIds.push(landlord.id);
    const landlordToken = signAccessToken(landlord.id);

    const property = await prisma.property.create({
      data: {
        landlordId: landlord.id,
        name: `Property2 ${suffix}`,
        address: '456 Thủ Đức',
        status: 'ACTIVE',
      },
    });
    propertyId = property.id;

    const competeRoom = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `C${suffix.slice(-4)}`,
        monthlyRent: 6_000_000,
        depositRequired: 6_000_000,
        areaM2: 32,
        electricityRate: 3_500,
        waterRate: 15_000,
        maxOccupants: 3,
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
      },
    });

    await withAppServer(async (baseUrl) => {
      const authJson = (token: string) => ({
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      });

      // Create Group A (maxMembers = 2), Group B (maxMembers = 2), Group C (maxMembers = 3)
      const [resA, resB, resC] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-groups`, {
          method: 'POST',
          headers: authJson(leaderA.token),
          body: JSON.stringify({
            name: 'Nhóm A2',
            districtKeyword: 'Thủ Đức',
            budgetPerPerson: 3_000_000,
            maxMembers: 2,
          }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups`, {
          method: 'POST',
          headers: authJson(leaderB.token),
          body: JSON.stringify({
            name: 'Nhóm B2',
            districtKeyword: 'Thủ Đức',
            budgetPerPerson: 3_000_000,
            maxMembers: 2,
          }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups`, {
          method: 'POST',
          headers: authJson(leaderC.token),
          body: JSON.stringify({
            name: 'Nhóm C2',
            districtKeyword: 'Thủ Đức',
            budgetPerPerson: 3_000_000,
            maxMembers: 3,
          }),
        }),
      ]);
      assert.equal(resA.status, 201);
      assert.equal(resB.status, 201);
      assert.equal(resC.status, 201);
      const groupA = await resA.json();
      const groupB = await resB.json();
      const groupC = await resC.json();
      createdGroupIds.push(groupA.id, groupB.id, groupC.id);

      // 1. Direct real P2002 helper verification against Prisma 6.19.3 metadata
      await assert.rejects(
        () =>
          prisma.roommateGroupMember.create({
            data: {
              groupId: groupB.id,
              profileId: leaderA.profile.id,
              role: 'MEMBER',
              joinedAt: new Date(),
            },
          }),
        (err: unknown) => isActiveProfileMemberConflict(err),
      );

      // 2. Concurrent duplicate inviteMember -> 1x 201, 1x 409 INVITATION_ALREADY_EXISTS (real P2002)
      const [dupInv1, dupInv2] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-groups/${groupC.id}/invitations`, {
          method: 'POST',
          headers: authJson(leaderC.token),
          body: JSON.stringify({ invitedProfileId: invitee.profile.id, message: 'Mời 1' }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups/${groupC.id}/invitations`, {
          method: 'POST',
          headers: authJson(leaderC.token),
          body: JSON.stringify({ invitedProfileId: invitee.profile.id, message: 'Mời 2' }),
        }),
      ]);
      assert.deepEqual([dupInv1.status, dupInv2.status].sort(), [201, 409]);
      const createdInv = dupInv1.status === 201 ? await dupInv1.json() : await dupInv2.json();
      const dupInvErr = dupInv1.status === 409 ? await dupInv1.json() : await dupInv2.json();
      assert.equal(dupInvErr.code, 'INVITATION_ALREADY_EXISTS');
      assert.equal(createdInv.groupCode, groupC.groupCode);

      // Also verify direct real P2002 for pending invitation
      await assert.rejects(
        () =>
          prisma.roommateGroupInvitation.create({
            data: {
              groupId: groupC.id,
              invitedProfileId: invitee.profile.id,
              invitedByProfileId: leaderC.profile.id,
              status: 'PENDING',
            },
          }),
        (err: unknown) => isPendingInvitationConflict(err),
      );

      // 3. RECEIVED PENDING invitation hides groupCode (null)
      const recvPendingRes = await fetch(
        `${baseUrl}/api/v1/roommate-group-invitations?direction=RECEIVED`,
        { headers: { Authorization: `Bearer ${invitee.token}` } },
      );
      assert.equal(recvPendingRes.status, 200);
      const recvPending = await recvPendingRes.json();
      assert.equal(recvPending.items[0].groupCode, null);

      // Leader cancels -> RECEIVED CANCELLED hides groupCode (null)
      const cancelRes = await fetch(
        `${baseUrl}/api/v1/roommate-group-invitations/${createdInv.id}/respond`,
        {
          method: 'PATCH',
          headers: authJson(leaderC.token),
          body: JSON.stringify({ status: 'CANCELLED' }),
        },
      );
      assert.equal(cancelRes.status, 200);
      assert.equal((await cancelRes.json()).invitation.groupCode, groupC.groupCode);

      const recvCancelledRes = await fetch(
        `${baseUrl}/api/v1/roommate-group-invitations?direction=RECEIVED&status=CANCELLED`,
        { headers: { Authorization: `Bearer ${invitee.token}` } },
      );
      assert.equal(recvCancelledRes.status, 200);
      assert.equal((await recvCancelledRes.json()).items[0].groupCode, null);

      // Re-invite and invitee rejects -> RECEIVED REJECTED returns groupCode: null
      const reinvRes = await fetch(`${baseUrl}/api/v1/roommate-groups/${groupC.id}/invitations`, {
        method: 'POST',
        headers: authJson(leaderC.token),
        body: JSON.stringify({ invitedProfileId: invitee.profile.id }),
      });
      assert.equal(reinvRes.status, 201);
      const reinv = await reinvRes.json();

      const rejectInvRes = await fetch(
        `${baseUrl}/api/v1/roommate-group-invitations/${reinv.id}/respond`,
        {
          method: 'PATCH',
          headers: authJson(invitee.token),
          body: JSON.stringify({ status: 'REJECTED' }),
        },
      );
      assert.equal(rejectInvRes.status, 200);
      assert.equal((await rejectInvRes.json()).invitation.groupCode, null);

      // 4. Race respond ACCEPT on last slot of Group A (maxMembers = 2)
      const [inv1Res, inv2Res] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-groups/${groupA.id}/invitations`, {
          method: 'POST',
          headers: authJson(leaderA.token),
          body: JSON.stringify({ invitedProfileId: cand1.profile.id }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups/${groupA.id}/invitations`, {
          method: 'POST',
          headers: authJson(leaderA.token),
          body: JSON.stringify({ invitedProfileId: cand2.profile.id }),
        }),
      ]);
      assert.equal(inv1Res.status, 201);
      assert.equal(inv2Res.status, 201);
      const inv1 = await inv1Res.json();
      const inv2 = await inv2Res.json();

      const [acc1, acc2] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-group-invitations/${inv1.id}/respond`, {
          method: 'PATCH',
          headers: authJson(cand1.token),
          body: JSON.stringify({ status: 'ACCEPTED' }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-group-invitations/${inv2.id}/respond`, {
          method: 'PATCH',
          headers: authJson(cand2.token),
          body: JSON.stringify({ status: 'ACCEPTED' }),
        }),
      ]);
      assert.deepEqual([acc1.status, acc2.status].sort(), [200, 409]);
      const accWinnerData = acc1.status === 200 ? await acc1.json() : await acc2.json();
      const accLoserErr = acc1.status === 409 ? await acc1.json() : await acc2.json();
      assert.equal(accWinnerData.invitation.groupCode, groupA.groupCode);
      assert.equal(accLoserErr.code, 'GROUP_FULL');

      // 5. Race 1 user joining 2 groups B and C simultaneously -> 1x 200, 1x 409 ALREADY_IN_ACTIVE_GROUP
      const [raceB, raceC] = await Promise.all([
        fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
          method: 'POST',
          headers: authJson(racer.token),
          body: JSON.stringify({ groupCode: groupB.groupCode }),
        }),
        fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
          method: 'POST',
          headers: authJson(racer.token),
          body: JSON.stringify({ groupCode: groupC.groupCode }),
        }),
      ]);
      assert.deepEqual([raceB.status, raceC.status].sort(), [200, 409]);
      const raceLoserErr = raceB.status === 409 ? await raceB.json() : await raceC.json();
      assert.equal(raceLoserErr.code, 'ALREADY_IN_ACTIVE_GROUP');

      const racerGroup = raceB.status === 200 ? groupB : groupC;
      const racerLeader = raceB.status === 200 ? leaderB : leaderC;

      // 6. Leave -> rejoin verifies ConversationParticipant.deletedAt is reset to null
      const leaveRes = await fetch(`${baseUrl}/api/v1/roommate-groups/${racerGroup.id}/leave`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${racer.token}` },
      });
      assert.equal(leaveRes.status, 200);

      // Simulate soft-deleted participant row before rejoin
      await prisma.conversationParticipant.create({
        data: {
          conversationId: racerGroup.conversationId,
          userId: racer.user.id,
          deletedAt: new Date(),
        },
      });

      const rejoinRes = await fetch(`${baseUrl}/api/v1/roommate-groups/join-by-code`, {
        method: 'POST',
        headers: authJson(racer.token),
        body: JSON.stringify({ groupCode: racerGroup.groupCode }),
      });
      assert.equal(rejoinRes.status, 200);
      const participantAfterRejoin = await prisma.conversationParticipant.findUnique({
        where: {
          conversationId_userId: {
            conversationId: racerGroup.conversationId,
            userId: racer.user.id,
          },
        },
      });
      assert.ok(participantAfterRejoin);
      assert.equal(participantAfterRejoin.deletedAt, null);

      // 7. Remove member and dissolve group C/B cleanly
      const rejoinedData = await rejoinRes.json();
      const racerMember = rejoinedData.members.find(
        (m: { profileId: string }) => m.profileId === racer.profile.id,
      );
      assert.ok(racerMember);

      const removeRes = await fetch(
        `${baseUrl}/api/v1/roommate-groups/${racerGroup.id}/members/${racerMember.id}/remove`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${racerLeader.token}` },
        },
      );
      assert.equal(removeRes.status, 200);

      // 8. Competing approve/reject auto-unlocks losing group
      const futureDate = new Date();
      futureDate.setDate(futureDate.getDate() + 14);
      const dateStr = futureDate.toISOString().split('T')[0];

      // Ensure Group B has room to submit competing request
      const competingGroup = racerGroup.id === groupB.id ? groupC : groupB;
      const competingLeader = racerGroup.id === groupB.id ? leaderC : leaderB;

      const reqARes = await fetch(`${baseUrl}/api/v1/rental-requests`, {
        method: 'POST',
        headers: authJson(leaderA.token),
        body: JSON.stringify({
          roomId: competeRoom.id,
          desiredMoveInDate: dateStr,
          roommateGroupId: groupA.id,
        }),
      });
      assert.equal(reqARes.status, 201);
      const reqA = await reqARes.json();

      const reqCompRes = await fetch(`${baseUrl}/api/v1/rental-requests`, {
        method: 'POST',
        headers: authJson(competingLeader.token),
        body: JSON.stringify({
          roomId: competeRoom.id,
          desiredMoveInDate: dateStr,
          roommateGroupId: competingGroup.id,
        }),
      });
      assert.equal(reqCompRes.status, 201);

      const lockedCompBefore = await prisma.roommateGroup.findUnique({
        where: { id: competingGroup.id },
        select: { status: true },
      });
      assert.equal(lockedCompBefore?.status, 'LOCKED_IN_RENTAL');

      // Approve Group A's request -> competingGroup must auto-unlock back to OPEN
      const approveRes = await fetch(
        `${baseUrl}/api/v1/rental-requests/${reqA.rentalRequestId}/approve`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${landlordToken}` },
        },
      );
      assert.equal(approveRes.status, 200);

      const unlockedCompAfter = await prisma.roommateGroup.findUnique({
        where: { id: competingGroup.id },
        select: { status: true },
      });
      assert.equal(unlockedCompAfter?.status, 'OPEN');

      // Dissolve competing group cleanly
      const dissolveRes = await fetch(
        `${baseUrl}/api/v1/roommate-groups/${competingGroup.id}/dissolve`,
        {
          method: 'PATCH',
          headers: { Authorization: `Bearer ${competingLeader.token}` },
        },
      );
      assert.equal(dissolveRes.status, 200);
      assert.equal((await dissolveRes.json()).status, 'DISSOLVED');
    });
  } finally {
    if (createdGroupIds.length > 0) {
      await prisma.contract.deleteMany({
        where: { rentalRequest: { roommateGroupId: { in: createdGroupIds } } },
      });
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
