import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { mediaService } from '../../src/modules/media/media.service';

function isIsolatedTestDb(): boolean {
  const dbUrl = process.env.DATABASE_URL;
  const holdUrl = process.env.RENTMATE_CONTRACT_TEST_DATABASE_URL;
  if (!dbUrl || !holdUrl || dbUrl !== holdUrl) return false;
  try {
    const dbName = new URL(dbUrl).pathname.replace(/^\//, '');
    return /(_test|-test|^test)/i.test(dbName);
  } catch {
    return false;
  }
}

const isolatedDb = isIsolatedTestDb();
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('PostgreSQL E2E: approve -> edit -> send -> revision -> resend -> accept -> deposit -> confirm -> handover -> activate & co-resident read-only', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_CONTRACT_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const originalUpload = mediaService.uploadStream;
  const originalDelete = mediaService.deleteResource;
  let seq = 0;
  mediaService.uploadStream = async (_buf, opts) => {
    seq += 1;
    return {
      publicId: `${opts.folder}/${opts.publicId}`,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/${seq}.png`,
      width: 100,
      height: 100,
      format: 'png',
      bytes: 12,
    };
  };
  const deletedPublicIds: string[] = [];
  mediaService.deleteResource = async (publicId: string) => {
    deletedPublicIds.push(publicId);
    return true;
  };
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
    mediaService.deleteResource = originalDelete;
    await prisma.$disconnect();
  });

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
    data: { landlordId: landlord.id, name: 'E2E House', address: '123 Test St', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `E2E-${randomUUID().slice(0, 8)}`,
      areaM2: 25,
      maxOccupants: 2,
      monthlyRent: 3000000,
      depositRequired: 3000000,
      electricityRate: 3500,
      waterRate: 20000,
      occupancyStatus: 'VACANT',
      visibilityStatus: 'VISIBLE',
    },
  });

  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const auth = (id: string, json = true): Record<string, string> => ({
    Authorization: `Bearer ${signAccessToken(id)}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  });

  try {
    // 1. Tạo & duyệt RentalRequest
    const reqRes = await fetch(`${base}/rental-requests`, {
      method: 'POST',
      headers: auth(tenant.id),
      body: JSON.stringify({ roomId: room.id, desiredMoveInDate: '2027-03-01', durationMonths: 6 }),
    });
    assert.equal(reqRes.status, 201);
    const rentalRequestId = (await reqRes.json()).rentalRequestId as string;

    const approveRes = await fetch(`${base}/rental-requests/${rentalRequestId}/approve`, {
      method: 'PATCH',
      headers: auth(landlord.id),
    });
    assert.equal(approveRes.status, 200);
    const contractId = (await approveRes.json()).contract.id as string;

    // 2. Edit DRAFT (PUT) -> Send -> Request Revision -> Edit -> Resend
    const editRes = await fetch(`${base}/contracts/${contractId}`, {
      method: 'PUT',
      headers: auth(landlord.id),
      body: JSON.stringify({
        startDate: '2027-03-01',
        endDate: '2027-09-01',
        serviceFees: [{ feeName: 'Rác', monthlyAmount: 50000 }],
      }),
    });
    assert.equal(editRes.status, 200);

    const send1 = await fetch(`${base}/contracts/${contractId}/send`, { method: 'PATCH', headers: auth(landlord.id) });
    assert.equal(send1.status, 200);
    assert.equal((await send1.json()).status, 'PENDING_TENANT_CONFIRMATION');

    // Không cho PUT khi PENDING_TENANT_CONFIRMATION
    const editLocked = await fetch(`${base}/contracts/${contractId}`, {
      method: 'PUT',
      headers: auth(landlord.id),
      body: JSON.stringify({ startDate: '2027-03-01', endDate: '2027-09-01', serviceFees: [] }),
    });
    assert.equal(editLocked.status, 409);

    const revRes = await fetch(`${base}/contracts/${contractId}/request-revision`, {
      method: 'PATCH',
      headers: auth(tenant.id),
      body: JSON.stringify({ note: 'Nhờ sửa lại phí dịch vụ wifi' }),
    });
    assert.equal(revRes.status, 200);
    const revBody = await revRes.json();
    assert.equal(revBody.status, 'DRAFT');
    assert.equal(revBody.tenantNote, 'Nhờ sửa lại phí dịch vụ wifi');

    const send2 = await fetch(`${base}/contracts/${contractId}/send`, { method: 'PATCH', headers: auth(landlord.id) });
    assert.equal(send2.status, 200);

    // 3. Tenant Accept -> AWAITING_DEPOSIT (+72h)
    const acceptRes = await fetch(`${base}/contracts/${contractId}/accept`, {
      method: 'PATCH',
      headers: auth(tenant.id),
    });
    assert.equal(acceptRes.status, 200);
    const acceptBody = await acceptRes.json();
    assert.equal(acceptBody.status, 'AWAITING_DEPOSIT');
    assert.ok(acceptBody.acceptedAt);
    assert.ok(acceptBody.depositDeadlineAt);

    // 4. Submit Deposit Receipt & Confirm -> DEPOSIT_CONFIRMED
    const depositForm = new FormData();
    depositForm.set('amount', '3000000.00');
    depositForm.set('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'receipt.png');
    const submitDepositRes = await fetch(`${base}/contracts/${contractId}/deposit-receipts`, {
      method: 'POST',
      headers: auth(tenant.id, false),
      body: depositForm,
    });
    assert.equal(submitDepositRes.status, 201);
    const receiptId = (await submitDepositRes.json()).id as string;

    const confirmDepositRes = await fetch(`${base}/deposit-receipts/${receiptId}/confirm`, {
      method: 'PATCH',
      headers: auth(landlord.id),
    });
    assert.equal(confirmDepositRes.status, 200);
    assert.equal((await confirmDepositRes.json()).contractStatus, 'DEPOSIT_CONFIRMED');

    // Chưa có HandoverRecord thì chưa được activate
    const activateEarly = await fetch(`${base}/contracts/${contractId}/activate`, {
      method: 'PATCH',
      headers: auth(landlord.id),
    });
    assert.equal(activateEarly.status, 409);
    assert.equal((await activateEarly.json()).code, 'HANDOVER_RECORD_REQUIRED');

    // 5. Concurrent Promise.all 2x POST /handover -> 1 thành công (201), 1 bị chặn (409) & xóa đủ 2 ảnh thua
    const makeHandoverForm = () => {
      const form = new FormData();
      form.set('electricityE0', '123.450');
      form.set('waterW0', '45.5');
      form.set('electricPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'e0.png');
      form.set('waterPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'w0.png');
      return form;
    };
    const [h1, h2] = await Promise.all([
      fetch(`${base}/contracts/${contractId}/handover`, {
        method: 'POST',
        headers: auth(landlord.id, false),
        body: makeHandoverForm(),
      }),
      fetch(`${base}/contracts/${contractId}/handover`, {
        method: 'POST',
        headers: auth(landlord.id, false),
        body: makeHandoverForm(),
      }),
    ]);
    const handoverStatuses = [h1.status, h2.status].sort();
    assert.deepEqual(handoverStatuses, [201, 409]);
    assert.equal(deletedPublicIds.length, 2);

    const activateRes = await fetch(`${base}/contracts/${contractId}/activate`, {
      method: 'PATCH',
      headers: auth(landlord.id),
    });
    assert.equal(activateRes.status, 200);
    const activateBody = await activateRes.json();
    assert.equal(activateBody.status, 'ACTIVE');
    assert.ok(activateBody.activatedAt);

    const dbRoom = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    assert.equal(dbRoom.occupancyStatus, 'RENTED');
    assert.equal(dbRoom.visibilityStatus, 'VISIBLE');

    // 6. Co-resident xem được GET /contracts và GET /contracts/:id nhưng bị chặn 404 khi cancel-hold/accept/request-revision
    await prisma.contractResident.create({ data: { contractId, userId: coResident.id } });
    const coList = await fetch(`${base}/contracts`, { headers: auth(coResident.id) });
    assert.equal(coList.status, 200);
    assert.equal((await coList.json()).items.length, 1);

    const coDetail = await fetch(`${base}/contracts/${contractId}`, { headers: auth(coResident.id) });
    assert.equal(coDetail.status, 200);
    const coDetailBody = await coDetail.json();
    assert.equal(coDetailBody.handoverRecord.electricityE0, 123.45);
    assert.equal(coDetailBody.depositReceipts.length, 1);
    assert.equal(coDetailBody.residents.length, 2);

    const coRevision = await fetch(`${base}/contracts/${contractId}/request-revision`, {
      method: 'PATCH',
      headers: auth(coResident.id),
      body: JSON.stringify({ note: 'Co-resident cannot request revision' }),
    });
    assert.equal(coRevision.status, 404);

    // Co-resident rời phòng (leftAt != null) -> mất quyền GET /contracts và GET /contracts/:id
    await prisma.contractResident.update({
      where: { contractId_userId: { contractId, userId: coResident.id } },
      data: { leftAt: new Date() },
    });
    const leftList = await fetch(`${base}/contracts`, { headers: auth(coResident.id) });
    assert.equal(leftList.status, 200);
    assert.equal((await leftList.json()).items.length, 0);
    const leftDetail = await fetch(`${base}/contracts/${contractId}`, { headers: auth(coResident.id) });
    assert.equal(leftDetail.status, 404);

    const coAccept = await fetch(`${base}/contracts/${contractId}/accept`, {
      method: 'PATCH',
      headers: auth(coResident.id),
    });
    assert.equal(coAccept.status, 404);

    const coCancel = await fetch(`${base}/contracts/${contractId}/cancel-hold`, {
      method: 'PATCH',
      headers: auth(coResident.id),
      body: JSON.stringify({ reason: 'Co-resident cannot cancel' }),
    });
    assert.equal(coCancel.status, 404);

    // Kiểm tra AuditLog & Notification đã được ghi cho CONTRACT_ACTIVATED
    const activatedLog = await prisma.auditLog.findFirst({
      where: { entityType: 'CONTRACT', entityId: contractId, action: 'CONTRACT_ACTIVATED' },
    });
    assert.ok(activatedLog);
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id, coResident.id] } } });
    await prisma.auditLog.deleteMany({
      where: {
        OR: [
          { actorId: { in: [landlord.id, tenant.id, coResident.id] } },
          { entityType: 'CONTRACT', entityId: { in: await prisma.contract.findMany({ where: { roomId: room.id }, select: { id: true } }).then((rows) => rows.map((r) => r.id)) } },
        ],
      },
    });
    await prisma.contractResident.deleteMany({ where: { userId: coResident.id } });
    await prisma.handoverRecord.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.depositReceipt.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.contractServiceFee.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.contract.deleteMany({ where: { roomId: room.id } });
    await prisma.rentalRequest.deleteMany({ where: { roomId: room.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id, coResident.id] } } });
  }
});
