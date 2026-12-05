import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { syncExpiredAndExpiringContracts } from '../../src/modules/contract-renewals/contract-renewal.service';

const isolatedDb = Boolean(process.env.RENTMATE_RENEWAL_TEST_DATABASE_URL)
  && process.env.DATABASE_URL === process.env.RENTMATE_RENEWAL_TEST_DATABASE_URL;

test('PostgreSQL: gia hạn hợp đồng (old -> RENEWED, new -> ACTIVE, depositCarried, copy fees/residents) & auto-expire', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_RENEWAL_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const [landlord, tenant, coResident] = await Promise.all(['LANDLORD', 'TENANT', 'TENANT'].map((role) =>
    prisma.user.create({
      data: {
        fullName: role,
        email: `${randomUUID()}@rentmate.test`,
        phone: randomUUID().slice(0, 8),
        passwordHash: 'test-only',
        role,
        accountStatus: 'ACTIVE',
      },
    }),
  ));
  const property = await prisma.property.create({
    data: { landlordId: landlord.id, name: 'Renewal House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `REN-${randomUUID().slice(0, 8)}`,
      areaM2: 20,
      maxOccupants: 2,
      monthlyRent: 3000000,
      depositRequired: 3000000,
      electricityRate: 3500,
      waterRate: 20000,
      occupancyStatus: 'RENTED',
      visibilityStatus: 'VISIBLE',
    },
  });

  const soonDate = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  const oldEnd = new Date(Date.UTC(soonDate.getUTCFullYear(), soonDate.getUTCMonth(), soonDate.getUTCDate()));
  const oldContract = await prisma.contract.create({
    data: {
      roomId: room.id,
      tenantId: tenant.id,
      startDate: new Date('2026-06-01T00:00:00.000Z'),
      endDate: oldEnd,
      status: 'ACTIVE',
      rentSnapshot: 3000000,
      depositSnapshot: 3000000,
      electricityRate: 3500,
      waterRate: 20000,
      acceptedAt: new Date(),
      activatedAt: new Date(),
      contractServiceFees: { create: [{ feeName: 'Rác', monthlyAmount: 50000 }] },
      contractResidents: { create: [{ userId: coResident.id }] },
    },
  });

  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await prisma.$disconnect();
  });
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const auth = (id: string) => ({
    Authorization: `Bearer ${signAccessToken(id)}`,
    'Content-Type': 'application/json',
  });

  let newContractId: string | undefined;
  try {
    const proposedEnd = new Date(oldEnd);
    proposedEnd.setUTCMonth(proposedEnd.getUTCMonth() + 6);
    const proposedEndStr = proposedEnd.toISOString().slice(0, 10);

    // 0. Kiểm tra CONTRACT_EXPIRING_SOON + expiryNotifiedAt chống spam (lần 2 không gửi lặp)
    const exp1 = await syncExpiredAndExpiringContracts(new Date(), { contractId: oldContract.id });
    assert.equal(exp1.notifiedCount, 1);
    const exp2 = await syncExpiredAndExpiringContracts(new Date(), { contractId: oldContract.id });
    assert.equal(exp2.notifiedCount, 0);

    // 1. Tenant gửi đề xuất gia hạn -> Landlord REJECTED -> Tenant gửi lại đề xuất mới
    const rejectCreate = await fetch(`${base}/contracts/${oldContract.id}/renewals`, {
      method: 'POST',
      headers: auth(tenant.id),
      body: JSON.stringify({ proposedEndDate: proposedEndStr, note: 'Đề xuất lần 1' }),
    });
    assert.equal(rejectCreate.status, 201);
    const rejectedRenewalId = (await rejectCreate.json()).id as string;
    const rejectRes = await fetch(`${base}/contracts/${oldContract.id}/renewals/${rejectedRenewalId}/respond`, {
      method: 'PATCH',
      headers: auth(landlord.id),
      body: JSON.stringify({ decision: 'REJECTED', responseNote: 'Cần điều chỉnh giá' }),
    });
    assert.equal(rejectRes.status, 200);
    assert.equal((await rejectRes.json()).renewal.status, 'REJECTED');

    // Tenant gửi lại đề xuất gia hạn lần 2
    const createRes = await fetch(`${base}/contracts/${oldContract.id}/renewals`, {
      method: 'POST',
      headers: auth(tenant.id),
      body: JSON.stringify({ proposedEndDate: proposedEndStr, proposedRent: 3200000, note: 'Xin gia hạn 6 tháng' }),
    });
    assert.equal(createRes.status, 201);
    const renewalId = (await createRes.json()).id as string;

    // 2. Chặn trùng PENDING (uq_renewal_requests_pending_contract)
    const dupRes = await fetch(`${base}/contracts/${oldContract.id}/renewals`, {
      method: 'POST',
      headers: auth(landlord.id),
      body: JSON.stringify({ proposedEndDate: proposedEndStr }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).code, 'PENDING_RENEWAL_EXISTS');

    // 3. Co-resident xem được GET /renewals nhưng không phản hồi được (404)
    const coList = await fetch(`${base}/contracts/${oldContract.id}/renewals`, { headers: auth(coResident.id) });
    assert.equal(coList.status, 200);
    assert.equal((await coList.json()).items.length, 2);

    const coRespond = await fetch(`${base}/contracts/${oldContract.id}/renewals/${renewalId}/respond`, {
      method: 'PATCH',
      headers: auth(coResident.id),
      body: JSON.stringify({ decision: 'ACCEPTED' }),
    });
    assert.equal(coRespond.status, 404);

    // 4. Concurrent Promise.all 2x PATCH /respond (ACCEPTED) -> 1 thành công (200), 1 bị chặn (409)
    const [r1, r2] = await Promise.all([
      fetch(`${base}/contracts/${oldContract.id}/renewals/${renewalId}/respond`, {
        method: 'PATCH',
        headers: auth(landlord.id),
        body: JSON.stringify({ decision: 'ACCEPTED', responseNote: 'Đồng ý gia hạn' }),
      }),
      fetch(`${base}/contracts/${oldContract.id}/renewals/${renewalId}/respond`, {
        method: 'PATCH',
        headers: auth(landlord.id),
        body: JSON.stringify({ decision: 'ACCEPTED', responseNote: 'Đồng ý gia hạn' }),
      }),
    ]);
    assert.deepEqual([r1.status, r2.status].sort(), [200, 409]);
    const acceptRes = r1.status === 200 ? r1 : r2;
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.renewal.status, 'ACCEPTED');

    const renewedAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'CONTRACT', entityId: oldContract.id, action: 'CONTRACT_RENEWED' },
    });
    assert.ok(renewedAudit);
    newContractId = acceptBody.newContract.id as string;
    assert.equal(acceptBody.newContract.status, 'ACTIVE');
    assert.equal(acceptBody.newContract.renewedFromId, oldContract.id);
    assert.equal(acceptBody.newContract.depositCarried, 3000000);
    assert.equal(acceptBody.newContract.rentSnapshot, 3200000);
    assert.equal(acceptBody.newContract.serviceFees.length, 1);

    const oldAfter = await prisma.contract.findUniqueOrThrow({ where: { id: oldContract.id } });
    assert.equal(oldAfter.status, 'RENEWED');
    const oldResAfter = await prisma.contractResident.findUniqueOrThrow({
      where: { contractId_userId: { contractId: oldContract.id, userId: coResident.id } },
    });
    assert.ok(oldResAfter.leftAt);
    const newResAfter = await prisma.contractResident.findUniqueOrThrow({
      where: { contractId_userId: { contractId: newContractId, userId: coResident.id } },
    });
    assert.equal(newResAfter.leftAt, null);

    // 5. Kiểm tra syncExpiredAndExpiringContracts chuyển hợp đồng quá hạn -> EXPIRED + pendingMoveout = true
    const pastFuture = new Date(proposedEnd.getTime() + 5 * 24 * 60 * 60 * 1000);
    const syncRes = await syncExpiredAndExpiringContracts(pastFuture, { contractId: newContractId });
    assert.equal(syncRes.expiredCount, 1);
    const expiredContract = await prisma.contract.findUniqueOrThrow({ where: { id: newContractId } });
    assert.equal(expiredContract.status, 'EXPIRED');
    assert.equal(expiredContract.pendingMoveout, true);
    const roomAfter = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    assert.equal(roomAfter.occupancyStatus, 'RENTED');
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id, coResident.id] } } });
    await prisma.auditLog.deleteMany({ where: { entityId: { in: [oldContract.id, ...(newContractId ? [newContractId] : [])] } } });
    await prisma.contractResident.deleteMany({ where: { userId: coResident.id } });
    await prisma.renewalRequest.deleteMany({ where: { contractId: oldContract.id } });
    await prisma.contractServiceFee.deleteMany({ where: { contract: { roomId: room.id } } });
    if (newContractId) await prisma.contract.deleteMany({ where: { id: newContractId } });
    await prisma.contract.deleteMany({ where: { id: oldContract.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id, coResident.id] } } });
  }
});
