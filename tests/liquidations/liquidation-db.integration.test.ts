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

test('PostgreSQL E2E: unilateral !liquidation (RepairTicket, oldDebt, hasBadDebt, chống thu trùng MONTHLY, chặn RENEWED/TERMINATED)', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_LIQUIDATION_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const originalUpload = mediaService.uploadStream;
  mediaService.uploadStream = async (_buf, opts) => ({
    publicId: `${opts.folder}/${opts.publicId}`,
    secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/uni.png`,
    width: 100,
    height: 100,
    format: 'png',
    bytes: 12,
  });
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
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
    data: { landlordId: landlord.id, name: 'Uni House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `UNI-${randomUUID().slice(0, 8)}`,
      areaM2: 20,
      maxOccupants: 2,
      monthlyRent: 3000000,
      depositRequired: 1000000,
      electricityRate: 3500,
      waterRate: 20000,
      occupancyStatus: 'RENTED',
      visibilityStatus: 'VISIBLE',
    },
  });
  const now = new Date();
  const sixDaysAgo = new Date(now.getTime() - 6 * 24 * 60 * 60 * 1000);
  const contract = await prisma.contract.create({
    data: {
      roomId: room.id,
      tenantId: tenant.id,
      startDate: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
      endDate: sixDaysAgo,
      status: 'EXPIRED',
      rentSnapshot: 3000000,
      depositSnapshot: 1000000,
      electricityRate: 3500,
      waterRate: 20000,
      acceptedAt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
      activatedAt: new Date(now.getTime() - 60 * 24 * 60 * 60 * 1000),
    },
  });

  try {
    const billingMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
    await prisma.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: 'MONTHLY',
        billingMonth,
        baseAmount: 3000000,
        totalAmount: 3000000,
        paidAmount: 0,
        status: 'OVERDUE',
        dueAt: sixDaysAgo,
      },
    });
    await prisma.repairTicket.create({
      data: {
        propertyId: property.id,
        roomId: room.id,
        createdById: tenant.id,
        title: 'Hỏng khóa cửa',
        description: 'Cần thay khóa',
        costBearer: 'TENANT',
        status: 'CLOSED',
        repairCost: 500000,
      },
    });

    const server = createServer(app);
    server.listen(0);
    await once(server, 'listening');
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const landlordToken = signAccessToken(landlord.id);

    const form = new FormData();
    form.set('unilateralReason', 'Người thuê không phản hồi thanh lý quá 5 ngày');
    form.set('inspectionPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'uni.png');
    const res = await fetch(`${baseUrl}/api/v1/contracts/${contract.id}/unilateral-liquidation`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${landlordToken}` },
      body: form,
    });
    assert.equal(res.status, 200);
    const body = await res.json() as any;
    assert.equal(body.status, 'UNILATERALLY_LIQUIDATED');
    assert.equal(Number(body.finalBalance), 2800000);

    const updatedTenant = await prisma.user.findUnique({ where: { id: tenant.id } });
    assert.equal(updatedTenant?.hasBadDebt, true);

    for (const blockedStatus of ['RENEWED', 'TERMINATED'] as const) {
      const blockedContract = await prisma.contract.create({
        data: {
          roomId: room.id,
          tenantId: tenant.id,
          startDate: new Date(),
          endDate: sixDaysAgo,
          status: blockedStatus,
          rentSnapshot: 3000000,
          depositSnapshot: 1000000,
          electricityRate: 3500,
          waterRate: 20000,
        },
      });
      const form2 = new FormData();
      form2.set('unilateralReason', `Không thể thanh lý hợp đồng ${blockedStatus}`);
      form2.set('inspectionPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'uni2.png');
      const res2 = await fetch(`${baseUrl}/api/v1/contracts/${blockedContract.id}/unilateral-liquidation`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${landlordToken}` },
        body: form2,
      });
      assert.equal(res2.status, 409);
    }
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id] } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [landlord.id, tenant.id] } } });
    await prisma.invoicePaymentProof.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.meterReading.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.liquidation.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.invoice.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.repairTicket.deleteMany({ where: { roomId: room.id } });
    await prisma.handoverRecord.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.contract.deleteMany({ where: { roomId: room.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id] } } });
  }
});

test('PostgreSQL E2E: confirmLiquidation 3 nhánh (=== 0, > 0, < 0) & BE-P4-02 cancelMergedOldInvoices + payment-proofs', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_LIQUIDATION_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const originalUpload = mediaService.uploadStream;
  mediaService.uploadStream = async (_buf, opts) => ({
    publicId: `${opts.folder}/${opts.publicId}`,
    secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/proof.png`,
    width: 100,
    height: 100,
    format: 'png',
    bytes: 12,
  });
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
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
    data: { landlordId: landlord.id, name: 'Confirm House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `CFM-${randomUUID().slice(0, 8)}`,
      areaM2: 20,
      maxOccupants: 2,
      monthlyRent: 3000000,
      depositRequired: 1000000,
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
      depositSnapshot: 1000000,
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
  try {
    await prisma.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: 'MONTHLY',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 2000000,
        totalAmount: 2000000,
        paidAmount: 0,
        status: 'OVERDUE',
        dueAt: new Date('2026-11-10T00:00:00.000Z'),
      },
    });

    const server = createServer(app);
    server.listen(0);
    await once(server, 'listening');
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const landlordToken = signAccessToken(landlord.id);
    const tenantToken = signAccessToken(tenant.id);

    const createRes = await fetch(`${baseUrl}/api/v1/contracts/${contract.id}/liquidations`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${landlordToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        actualMoveout: new Date().toISOString().slice(0, 10),
        finalElectricity: 110,
        finalWater: 25,
        targetRoomStatus: 'VACANT',
        finalElectricPhotoUrl: 'https://res.cloudinary.com/demo/e1.png',
        finalWaterPhotoUrl: 'https://res.cloudinary.com/demo/w1.png',
      }),
    });
    assert.equal(createRes.status, 201);
    const liq = await createRes.json() as any;

    const confirmRes = await fetch(`${baseUrl}/api/v1/liquidations/${liq.id}/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(confirmRes.status, 200);
    const confirmed = await confirmRes.json() as any;
    assert.equal(confirmed.status, 'AWAITING_PAYMENT');
    assert.ok(confirmed.invoiceId);

    // Kiểm tra GET /api/v1/debts không double-count hóa đơn cũ đã CANCELLED
    const debtsRes = await fetch(`${baseUrl}/api/v1/debts`, {
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(debtsRes.status, 200);
    const debtsBody = await debtsRes.json() as any;
    const activeDebtIds = (debtsBody.items ?? []).map((i: any) => i.id);
    assert.ok(activeDebtIds.includes(confirmed.invoiceId));
    assert.equal(activeDebtIds.length, 1);

    // Nộp & duyệt payment-proofs cho hóa đơn LIQUIDATION
    const proofForm = new FormData();
    proofForm.set('amountReported', String(confirmed.finalBalance));
    proofForm.set('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'proof.png');
    const submitProofRes = await fetch(`${baseUrl}/api/v1/invoices/${confirmed.invoiceId}/payment-proofs`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantToken}` },
      body: proofForm,
    });
    assert.equal(submitProofRes.status, 201);
    const proof = await submitProofRes.json() as any;

    const approveRes = await fetch(`${baseUrl}/api/v1/payment-proofs/${proof.id}/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${landlordToken}` },
    });
    assert.equal(approveRes.status, 200);

    const finalLiq = await prisma.liquidation.findUnique({ where: { id: liq.id } });
    assert.equal(finalLiq?.status, 'CONFIRMED');

    // Nhánh === 0: tạo hợp đồng & thanh lý mới với finalBalance = 0 -> CONFIRMED ngay, đóng HĐ/phòng
    const roomZero = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `ZRO-${randomUUID().slice(0, 8)}`,
        areaM2: 20,
        maxOccupants: 2,
        monthlyRent: 3000000,
        depositRequired: 1000000,
        electricityRate: 3500,
        waterRate: 20000,
        occupancyStatus: 'RENTED',
        visibilityStatus: 'VISIBLE',
      },
    });
    const contractZero = await prisma.contract.create({
      data: {
        roomId: roomZero.id,
        tenantId: tenant.id,
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2027-04-01T00:00:00.000Z'),
        status: 'ACTIVE',
        pendingMoveout: true,
        rentSnapshot: 3000000,
        depositSnapshot: 0,
        electricityRate: 3500,
        waterRate: 20000,
        acceptedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    const invZero = await prisma.invoice.create({
      data: {
        contractId: contractZero.id,
        invoiceType: 'LIQUIDATION',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 0,
        totalAmount: 0,
        paidAmount: 0,
        status: 'DRAFT',
        dueAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    const liqZero = await prisma.liquidation.create({
      data: {
        contractId: contractZero.id,
        invoiceId: invZero.id,
        depositCredit: 0,
        finalBalance: 0,
        status: 'PENDING_TENANT_CONFIRMATION',
      },
    });
    const confirmZeroRes = await fetch(`${baseUrl}/api/v1/liquidations/${liqZero.id}/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(confirmZeroRes.status, 200);
    const confirmedZero = await confirmZeroRes.json() as any;
    assert.equal(confirmedZero.status, 'CONFIRMED');
    const closedContractZero = await prisma.contract.findUnique({ where: { id: contractZero.id } });
    const closedRoomZero = await prisma.room.findUnique({ where: { id: roomZero.id } });
    assert.equal(closedContractZero?.status, 'TERMINATED');
    assert.equal(closedRoomZero?.occupancyStatus, 'VACANT');

    // Nhánh < 0: finalBalance < 0 -> AWAITING_REFUND
    const contractNeg = await prisma.contract.create({
      data: {
        roomId: roomZero.id,
        tenantId: tenant.id,
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2027-04-01T00:00:00.000Z'),
        status: 'ACTIVE',
        pendingMoveout: true,
        rentSnapshot: 3000000,
        depositSnapshot: 2000000,
        electricityRate: 3500,
        waterRate: 20000,
        acceptedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    const invNeg = await prisma.invoice.create({
      data: {
        contractId: contractNeg.id,
        invoiceType: 'LIQUIDATION',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 0,
        totalAmount: 0,
        paidAmount: 0,
        status: 'DRAFT',
        dueAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    const liqNeg = await prisma.liquidation.create({
      data: {
        contractId: contractNeg.id,
        invoiceId: invNeg.id,
        depositCredit: 2000000,
        finalBalance: -2000000,
        status: 'PENDING_TENANT_CONFIRMATION',
      },
    });
    const confirmNegRes = await fetch(`${baseUrl}/api/v1/liquidations/${liqNeg.id}/confirm`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(confirmNegRes.status, 200);
    const confirmedNeg = await confirmNegRes.json() as any;
    assert.equal(confirmedNeg.status, 'AWAITING_REFUND');
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id] } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [landlord.id, tenant.id] } } });
    await prisma.invoicePaymentProof.deleteMany({ where: { invoice: { contract: { room: { propertyId: property.id } } } } });
    await prisma.meterReading.deleteMany({ where: { invoice: { contract: { room: { propertyId: property.id } } } } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { contract: { room: { propertyId: property.id } } } } });
    await prisma.liquidation.deleteMany({ where: { contract: { room: { propertyId: property.id } } } });
    await prisma.invoice.deleteMany({ where: { contract: { room: { propertyId: property.id } } } });
    await prisma.repairTicket.deleteMany({ where: { propertyId: property.id } });
    await prisma.handoverRecord.deleteMany({ where: { contract: { room: { propertyId: property.id } } } });
    await prisma.contract.deleteMany({ where: { room: { propertyId: property.id } } });
    await prisma.room.deleteMany({ where: { propertyId: property.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id] } } });
  }
});

test('PostgreSQL E2E: refund-proof + confirm-refund + syncAutoConfirmRefunds + GET /admin/bad-debts', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_LIQUIDATION_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const originalUpload = mediaService.uploadStream;
  mediaService.uploadStream = async (_buf, opts) => ({
    publicId: `${opts.folder}/${opts.publicId}`,
    secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/refund.png`,
    width: 100,
    height: 100,
    format: 'png',
    bytes: 12,
  });
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
  });

  const [landlord, tenant, admin] = await Promise.all(['LANDLORD', 'TENANT', 'ADMIN'].map((role) =>
    prisma.user.create({
      data: {
        fullName: role,
        email: `${randomUUID()}@rentmate.test`,
        phone: randomUUID().slice(0, 8),
        passwordHash: 'test-only',
        role,
        accountStatus: 'ACTIVE',
        hasBadDebt: role === 'TENANT',
      },
    }),
  ));
  const property = await prisma.property.create({
    data: { landlordId: landlord.id, name: 'Refund House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `REF-${randomUUID().slice(0, 8)}`,
      areaM2: 20,
      maxOccupants: 2,
      monthlyRent: 3000000,
      depositRequired: 5000000,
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
      depositSnapshot: 5000000,
      electricityRate: 3500,
      waterRate: 20000,
      acceptedAt: new Date(),
      activatedAt: new Date(),
    },
  });
  try {
    await prisma.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: 'MONTHLY',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 1500000,
        totalAmount: 1500000,
        paidAmount: 500000,
        status: 'PARTIALLY_PAID',
        dueAt: new Date('2026-11-10T00:00:00.000Z'),
      },
    });

    const server = createServer(app);
    server.listen(0);
    await once(server, 'listening');
    t.after(() => server.close());
    const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const landlordToken = signAccessToken(landlord.id);
    const tenantToken = signAccessToken(tenant.id);
    const adminToken = signAccessToken(admin.id);

    // 1. refund-proof + confirm-refund
    const invRefund = await prisma.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: 'LIQUIDATION',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 0,
        totalAmount: 0,
        paidAmount: 0,
        status: 'DRAFT',
        dueAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    const liqRefund = await prisma.liquidation.create({
      data: {
        contractId: contract.id,
        invoiceId: invRefund.id,
        depositCredit: 5000000,
        finalBalance: -5000000,
        status: 'AWAITING_REFUND',
      },
    });
    const refundForm = new FormData();
    refundForm.set('refundProof', new Blob([PNG_BYTES], { type: 'image/png' }), 'refund.png');
    const refundProofRes = await fetch(`${baseUrl}/api/v1/liquidations/${liqRefund.id}/refund-proof`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${landlordToken}` },
      body: refundForm,
    });
    assert.equal(refundProofRes.status, 200);

    const confirmRefundRes = await fetch(`${baseUrl}/api/v1/liquidations/${liqRefund.id}/confirm-refund`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(confirmRefundRes.status, 200);
    const confirmedRefund = await confirmRefundRes.json() as any;
    assert.equal(confirmedRefund.status, 'CONFIRMED');

    const refundAudit = await prisma.auditLog.findFirst({
      where: { entityType: 'LIQUIDATION', entityId: liqRefund.id },
    });
    assert.ok(refundAudit);
    const refundNotif = await prisma.notification.findFirst({
      where: { recipientId: landlord.id },
    });
    assert.ok(refundNotif);

    // 2. syncAutoConfirmRefunds cho liquidation quá 5 ngày chưa confirm-refund
    const sixDaysAgo = new Date(Date.now() - 6 * 24 * 60 * 60 * 1000);
    const contractAuto = await prisma.contract.create({
      data: {
        roomId: room.id,
        tenantId: tenant.id,
        startDate: new Date('2026-10-01T00:00:00.000Z'),
        endDate: new Date('2027-04-01T00:00:00.000Z'),
        status: 'ACTIVE',
        pendingMoveout: true,
        rentSnapshot: 3000000,
        depositSnapshot: 2000000,
        electricityRate: 3500,
        waterRate: 20000,
        acceptedAt: new Date(),
        activatedAt: new Date(),
      },
    });
    const invAuto = await prisma.invoice.create({
      data: {
        contractId: contractAuto.id,
        invoiceType: 'LIQUIDATION',
        billingMonth: new Date('2026-11-01T00:00:00.000Z'),
        baseAmount: 0,
        totalAmount: 0,
        paidAmount: 0,
        status: 'DRAFT',
        dueAt: new Date('2026-12-01T00:00:00.000Z'),
      },
    });
    const liqAuto = await prisma.liquidation.create({
      data: {
        contractId: contractAuto.id,
        invoiceId: invAuto.id,
        depositCredit: 2000000,
        finalBalance: -2000000,
        status: 'AWAITING_REFUND_CONFIRMATION',
        refundProofUrl: 'https://res.cloudinary.com/demo/image/upload/auto.png',
        responseDeadline: sixDaysAgo,
      },
    });
    await prisma.$executeRaw`UPDATE liquidations SET updated_at = ${sixDaysAgo} WHERE id = ${liqAuto.id}::uuid`;
    const { syncAutoConfirmRefunds } = await import('../../src/modules/liquidations/liquidation.service');
    await syncAutoConfirmRefunds();
    const autoConfirmed = await prisma.liquidation.findUnique({ where: { id: liqAuto.id } });
    assert.equal(autoConfirmed?.status, 'CONFIRMED');

    // 3. GET /admin/bad-debts?page=1&pageSize=10 và page=2
    await prisma.invoice.create({
      data: {
        contractId: contractAuto.id,
        invoiceType: 'MONTHLY',
        billingMonth: new Date('2026-10-01T00:00:00.000Z'),
        baseAmount: 1500000,
        totalAmount: 1500000,
        paidAmount: 500000,
        status: 'PARTIALLY_PAID',
        dueAt: new Date('2026-11-10T00:00:00.000Z'),
      },
    });
    await prisma.user.update({ where: { id: tenant.id }, data: { hasBadDebt: true } });
    const badDebtRes = await fetch(`${baseUrl}/api/v1/admin/bad-debts?page=1&pageSize=10&search=${encodeURIComponent(tenant.email)}`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badDebtRes.status, 200);
    const badDebtBody = await badDebtRes.json() as any;
    assert.ok(Array.isArray(badDebtBody.items));
    assert.ok(typeof badDebtBody.totalItems === 'number');
    assert.ok(typeof badDebtBody.totalPages === 'number');
    const foundTenant = badDebtBody.items.find((u: any) => u.id === tenant.id);
    assert.ok(foundTenant);
    assert.equal(foundTenant.totalOverdueDebt, 1000000);

    const badDebtPage2Res = await fetch(`${baseUrl}/api/v1/admin/bad-debts?page=2&pageSize=10`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badDebtPage2Res.status, 200);
    const badDebtPage2Body = await badDebtPage2Res.json() as any;
    assert.ok(Array.isArray(badDebtPage2Body.items));
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id, admin.id] } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [landlord.id, tenant.id, admin.id] } } });
    await prisma.invoicePaymentProof.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.meterReading.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.invoiceItem.deleteMany({ where: { invoice: { contract: { roomId: room.id } } } });
    await prisma.liquidation.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.invoice.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.repairTicket.deleteMany({ where: { roomId: room.id } });
    await prisma.handoverRecord.deleteMany({ where: { contract: { roomId: room.id } } });
    await prisma.contract.deleteMany({ where: { roomId: room.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id, admin.id] } } });
  }
});
