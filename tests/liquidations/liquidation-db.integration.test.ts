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
  const testUrl = process.env.RENTMATE_LIQUIDATION_TEST_DATABASE_URL;
  if (!dbUrl || !testUrl || dbUrl !== testUrl) return false;
  try {
    const dbName = new URL(dbUrl).pathname.replace(/^\//, '');
    return /(_test|-test|^test)/i.test(dbName);
  } catch {
    return false;
  }
}

const isolatedDb = isIsolatedTestDb();
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('PostgreSQL E2E: termination-notice (<30d), liquidation (hoàn cọc < 0), dispute -> block unilateral (409), và unilateral sau 5 ngày', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_LIQUIDATION_TEST_DATABASE_URL',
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
  mediaService.deleteResource = async () => true;
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
    mediaService.deleteResource = originalDelete;
    await prisma.$disconnect();
  });

  const [landlord, tenant] = await Promise.all(['LANDLORD', 'TENANT'].map((role) =>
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
    data: { landlordId: landlord.id, name: 'Liq House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `LIQ-${randomUUID().slice(0, 8)}`,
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
  const contract = await prisma.contract.create({
    data: {
      roomId: room.id,
      tenantId: tenant.id,
      startDate: new Date('2026-10-01T00:00:00.000Z'),
      endDate: new Date('2027-04-01T00:00:00.000Z'),
      status: 'ACTIVE',
      rentSnapshot: 3000000,
      depositSnapshot: 3000000,
      electricityRate: 3500,
      waterRate: 20000,
      acceptedAt: new Date(),
      activatedAt: new Date(),
      handoverRecord: {
        create: {
          electricityE0: 100,
          waterW0: 20,
          electricPhotoUrl: 'https://res.cloudinary.com/demo/e0.png',
          waterPhotoUrl: 'https://res.cloudinary.com/demo/w0.png',
        },
      },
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
    // 1. TerminationNotice < 30 ngày -> isShortNotice = true
    const moveout = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
    const noticeRes = await fetch(`${base}/contracts/${contract.id}/termination-notices`, {
      method: 'POST',
      headers: auth(tenant.id),
      body: JSON.stringify({ plannedMoveout: moveout, reason: 'Chuyển công tác gấp' }),
    });
    assert.equal(noticeRes.status, 201);
    assert.equal((await noticeRes.json()).isShortNotice, true);

    // 2. Lập bảng thanh lý (finalBalance < 0 -> hoàn tiền cọc thừa)
    const liqRes = await fetch(`${base}/contracts/${contract.id}/liquidations`, {
      method: 'POST',
      headers: auth(landlord.id),
      body: JSON.stringify({
        actualMoveout: '2026-12-10',
        finalElectricity: 120,
        finalWater: 25,
        finalElectricPhotoUrl: 'https://res.cloudinary.com/demo/fe.png',
        finalWaterPhotoUrl: 'https://res.cloudinary.com/demo/fw.png',
        targetRoomStatus: 'VACANT',
        deductions: [{ description: 'Vệ sinh phòng', amount: 100000, evidenceUrl: 'https://res.cloudinary.com/demo/d.png' }],
      }),
    });
    assert.equal(liqRes.status, 201);
    const liqBody = await liqRes.json();
    const liquidationId = liqBody.id as string;
    assert.ok(liqBody.finalBalance < 0);

    // 3. Dispute -> chặn unilateral-liquidation (409 OPEN_COMPLAINT_BLOCKS_LIQUIDATION)
    const dispRes = await fetch(`${base}/liquidations/${liquidationId}/dispute`, {
      method: 'PATCH',
      headers: auth(tenant.id),
      body: JSON.stringify({ disputeReason: 'Phí vệ sinh không hợp lý cần kiểm tra lại' }),
    });
    assert.equal(dispRes.status, 200);

    const makeUniForm = () => {
      const f = new FormData();
      f.set('unilateralReason', 'Người thuê không phản hồi sau 5 ngày');
      f.set('targetRoomStatus', 'VACANT');
      f.set('inspectionPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'insp.png');
      return f;
    };
    const blockedUni = await fetch(`${base}/contracts/${contract.id}/unilateral-liquidation`, {
      method: 'POST',
      headers: auth(landlord.id, false),
      body: makeUniForm(),
    });
    assert.equal(blockedUni.status, 409);
    assert.equal((await blockedUni.json()).code, 'OPEN_COMPLAINT_BLOCKS_LIQUIDATION');

    // 4. Landlord PUT cập nhật lại -> quá hạn 5 ngày -> unilateral-liquidation thành công & phòng = VACANT
    const putRes = await fetch(`${base}/liquidations/${liquidationId}`, {
      method: 'PUT',
      headers: auth(landlord.id),
      body: JSON.stringify({
        actualMoveout: '2026-12-10',
        finalElectricity: 120,
        finalWater: 25,
        finalElectricPhotoUrl: 'https://res.cloudinary.com/demo/fe.png',
        finalWaterPhotoUrl: 'https://res.cloudinary.com/demo/fw.png',
        targetRoomStatus: 'VACANT',
        deductions: [],
      }),
    });
    assert.equal(putRes.status, 200);

    await prisma.liquidation.update({
      where: { id: liquidationId },
      data: { responseDeadline: new Date(Date.now() - 1000) },
    });
    const uniOk = await fetch(`${base}/contracts/${contract.id}/unilateral-liquidation`, {
      method: 'POST',
      headers: auth(landlord.id, false),
      body: makeUniForm(),
    });
    assert.equal(uniOk.status, 200);
    assert.equal((await uniOk.json()).status, 'UNILATERALLY_LIQUIDATED');

    // GET /liquidation trả kèm invoice + items
    const getLiq = await fetch(`${base}/contracts/${contract.id}/liquidation`, { headers: auth(landlord.id) });
    assert.equal(getLiq.status, 200);
    const getLiqBody = await getLiq.json();
    assert.ok(getLiqBody.invoice);
    assert.ok(Array.isArray(getLiqBody.invoice.items));

    const dbRoom = await prisma.room.findUniqueOrThrow({ where: { id: room.id } });
    assert.equal(dbRoom.occupancyStatus, 'VACANT');
    const dbContract = await prisma.contract.findUniqueOrThrow({ where: { id: contract.id } });
    assert.equal(dbContract.status, 'TERMINATED');
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id] } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [landlord.id, tenant.id] } } });
    await prisma.meterReading.deleteMany({ where: { invoice: { contractId: contract.id } } });
    await prisma.liquidation.deleteMany({ where: { contractId: contract.id } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { contractId: contract.id } } });
    await prisma.invoice.deleteMany({ where: { contractId: contract.id } });
    await prisma.terminationNotice.deleteMany({ where: { contractId: contract.id } });
    await prisma.handoverRecord.deleteMany({ where: { contractId: contract.id } });
    await prisma.contract.deleteMany({ where: { id: contract.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id] } } });
  }
});
