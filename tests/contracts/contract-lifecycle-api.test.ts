import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { mediaService } from '../../src/modules/media/media.service';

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

async function withTestServer(work: (base: string) => Promise<void>) {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function authHeader(userId: string, json = true): Record<string, string> {
  return {
    Authorization: `Bearer ${signAccessToken(userId)}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const landlordId = '550e8400-e29b-41d4-a716-446655440101';
const tenantId = '550e8400-e29b-41d4-a716-446655440102';
const roomId = '550e8400-e29b-41d4-a716-446655440103';
const contractId = '550e8400-e29b-41d4-a716-446655440104';

function makeContract(overrides: Record<string, unknown> = {}) {
  return {
    id: contractId,
    roomId,
    tenantId,
    rentalRequestId: null,
    renewedFromId: null,
    startDate: new Date('2027-02-01T00:00:00.000Z'),
    endDate: new Date('2027-08-01T00:00:00.000Z'),
    status: 'DRAFT',
    pendingMoveout: false,
    rentSnapshot: new Prisma.Decimal(3500000),
    depositSnapshot: new Prisma.Decimal(3500000),
    electricityRate: new Prisma.Decimal(3500),
    waterRate: new Prisma.Decimal(20000),
    depositCarried: new Prisma.Decimal(0),
    holdExpiresAt: new Date(Date.now() + 24 * 3600 * 1000),
    tenantNote: null,
    cancellationReason: null,
    acceptedAt: null,
    depositDeadlineAt: null,
    activatedAt: null,
    contractServiceFees: [{ feeName: 'Rác', monthlyAmount: new Prisma.Decimal(50000) }],
    handoverRecord: null,
    depositReceipts: [],
    tenant: { accountStatus: 'ACTIVE' },
    room: {
      id: roomId,
      roomCode: 'P101',
      isArchived: false,
      adminLocked: false,
      property: {
        id: '550e8400-e29b-41d4-a716-446655440105',
        name: 'Nhà Trọ Test',
        landlordId,
        status: 'ACTIVE',
        landlord: { accountStatus: 'ACTIVE' },
      },
    },
    ...overrides,
  };
}

test('GET /contracts & GET /contracts/:contractId kiểm tra phân trang, Anti-IDOR 404 và trả detail', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    fullName: 'Tenant',
  }));
  stub(prisma.contract, 'findMany', async () => [makeContract()]);
  stub(prisma.contract, 'count', async () => 1);

  await withTestServer(async (base) => {
    const listRes = await fetch(`${base}/contracts?status=DRAFT&page=1&pageSize=10`, {
      headers: authHeader(tenantId),
    });
    assert.equal(listRes.status, 200);
    const listBody = await listRes.json();
    assert.equal(listBody.totalItems, 1);
    assert.equal(listBody.items[0].id, contractId);

    stub(prisma.contract, 'findFirst', async () => null);
    const notFoundRes = await fetch(`${base}/contracts/${contractId}`, { headers: authHeader(tenantId) });
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).code, 'NOT_FOUND');

    // GET /contracts?status=RENEWED được chấp nhận (200)
    const renewedList = await fetch(`${base}/contracts?status=RENEWED`, { headers: authHeader(tenantId) });
    assert.equal(renewedList.status, 200);

    stub(prisma.contract, 'findFirst', async () => makeContract({
      status: 'ACTIVE',
      activatedAt: new Date(),
      tenant: { id: tenantId, fullName: 'Primary Tenant', avatarUrl: null },
      contractResidents: [{ joinedAt: new Date(), user: { id: '550e8400-e29b-41d4-a716-446655440199', fullName: 'Co Res', avatarUrl: null } }],
      depositReceipts: [{
        id: 'rcpt-1',
        amount: new Prisma.Decimal(3500000),
        proofUrl: 'https://res.cloudinary.com/demo/r.png',
        status: 'CONFIRMED',
        submittedAt: new Date(),
        confirmedById: landlordId,
        confirmedAt: new Date(),
        rejectionReason: null,
      }],
    }));
    const detailRes = await fetch(`${base}/contracts/${contractId}`, { headers: authHeader(tenantId) });
    assert.equal(detailRes.status, 200);
    const detailBody = await detailRes.json();
    assert.equal(detailBody.status, 'ACTIVE');
    assert.equal(detailBody.room.roomCode, 'P101');
    assert.equal(detailBody.depositReceipts.length, 1);
    assert.equal(detailBody.depositReceipts[0].amount, '3500000.00');
    assert.equal(detailBody.residents.length, 2);
    assert.equal(detailBody.residents[0].role, 'PRIMARY_TENANT');
    assert.equal(detailBody.residents[1].role, 'CO_RESIDENT');
  });
});

test('PUT, send, request-revision, accept kiểm tra trạng thái BR-12 và deposit=0', async () => {
  let role = 'LANDLORD';
  stub(prisma.user, 'findUnique', async () => ({
    id: role === 'LANDLORD' ? landlordId : tenantId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'Actor',
  }));

  await withTestServer(async (base) => {
    // PUT validation: duration < 1 month -> 400
    const badDates = await fetch(`${base}/contracts/${contractId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        startDate: '2027-02-01',
        endDate: '2027-02-15',
        serviceFees: [],
      }),
    });
    assert.equal(badDates.status, 400);

    // PUT validation: trùng feeName (case-insensitive) -> 400
    const dupFee = await fetch(`${base}/contracts/${contractId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        startDate: '2027-02-01',
        endDate: '2027-08-01',
        serviceFees: [
          { feeName: 'Wifi', monthlyAmount: 100000 },
          { feeName: '  wifi ', monthlyAmount: 150000 },
        ],
      }),
    });
    assert.equal(dupFee.status, 400);

    // PUT khi PENDING_TENANT_CONFIRMATION -> 409
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeContract({ status: 'PENDING_TENANT_CONFIRMATION' }),
        },
      }),
    );
    const putLocked = await fetch(`${base}/contracts/${contractId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        startDate: '2027-02-01',
        endDate: '2027-08-01',
        serviceFees: [{ feeName: 'Wifi', monthlyAmount: 100000 }],
      }),
    });
    assert.equal(putLocked.status, 409);
    assert.equal((await putLocked.json()).code, 'INVALID_CONTRACT_STATUS');

    // PATCH /accept với depositSnapshot == 0 -> DEPOSIT_CONFIRMED
    role = 'TENANT';
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeContract({ status: 'PENDING_TENANT_CONFIRMATION', depositSnapshot: new Prisma.Decimal(0) }),
          update: async ({ data }: any) =>
            makeContract({
              status: data.status,
              depositSnapshot: new Prisma.Decimal(0),
              acceptedAt: data.acceptedAt,
              depositDeadlineAt: data.depositDeadlineAt,
            }),
        },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 2 }) },
      }),
    );
    const acceptZero = await fetch(`${base}/contracts/${contractId}/accept`, {
      method: 'PATCH',
      headers: authHeader(tenantId),
    });
    assert.equal(acceptZero.status, 200);
    const acceptBody = await acceptZero.json();
    assert.equal(acceptBody.status, 'DEPOSIT_CONFIRMED');
    assert.equal(acceptBody.depositDeadlineAt, null);
  });
});

test('POST /handover validate 2 ảnh, rollback Cloudinary khi lỗi và PATCH /activate kiểm tra đủ BR-13', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    // Thiếu waterPhoto -> 400 FILE_REQUIRED
    const missingOne = new FormData();
    missingOne.set('electricityE0', '100');
    missingOne.set('waterW0', '20');
    missingOne.set('electricPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'e.png');
    const missingRes = await fetch(`${base}/contracts/${contractId}/handover`, {
      method: 'POST',
      headers: authHeader(landlordId, false),
      body: missingOne,
    });
    assert.equal(missingRes.status, 400);
    assert.equal((await missingRes.json()).code, 'FILE_REQUIRED');

    // Chỉ số âm -> 400 VALIDATION_ERROR
    const negForm = new FormData();
    negForm.set('electricityE0', '-5');
    negForm.set('waterW0', '10');
    negForm.set('electricPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'e.png');
    negForm.set('waterPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'w.png');
    const negRes = await fetch(`${base}/contracts/${contractId}/handover`, {
      method: 'POST',
      headers: authHeader(landlordId, false),
      body: negForm,
    });
    assert.equal(negRes.status, 400);

    // Upload thất bại ở ảnh thứ 2 -> 502 và xóa ảnh thứ 1
    stub(prisma.contract, 'findUnique', async () => makeContract({ status: 'DEPOSIT_CONFIRMED' }));
    const deletedPublicIds: string[] = [];
    let uploadCall = 0;
    stub(mediaService, 'uploadStream', async () => {
      uploadCall += 1;
      if (uploadCall === 2) throw Object.assign(new Error('Cloudinary down'), { http_code: 503 });
      return { publicId: 'pub-1', secureUrl: 'https://res.cloudinary.com/demo/e.png', width: 10, height: 10, format: 'png', bytes: 12 };
    });
    stub(mediaService, 'deleteResource', async (id: string) => {
      deletedPublicIds.push(id);
      return true;
    });

    const validForm = new FormData();
    validForm.set('electricityE0', '100.5');
    validForm.set('waterW0', '20.25');
    validForm.set('electricPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'e.png');
    validForm.set('waterPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'w.png');
    const failUploadRes = await fetch(`${base}/contracts/${contractId}/handover`, {
      method: 'POST',
      headers: authHeader(landlordId, false),
      body: validForm,
    });
    assert.equal(failUploadRes.status, 502);
    assert.deepEqual(deletedPublicIds, ['pub-1']);

    // PATCH /activate thiếu HandoverRecord -> 409 HANDOVER_RECORD_REQUIRED
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeContract({
              status: 'DEPOSIT_CONFIRMED',
              acceptedAt: new Date(),
              depositReceipts: [{ id: 'rcpt-1', status: 'CONFIRMED' }],
              handoverRecord: null,
            }),
        },
      }),
    );
    const missingHandoverRes = await fetch(`${base}/contracts/${contractId}/activate`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
    });
    assert.equal(missingHandoverRes.status, 409);
    assert.equal((await missingHandoverRes.json()).code, 'HANDOVER_RECORD_REQUIRED');

    // Upload cả 2 ảnh thành công (pub-1, pub-2) nhưng DB transaction fail -> xóa đủ CẢ 2 ảnh
    const deletedBoth: string[] = [];
    let seq = 0;
    stub(prisma.contract, 'findUnique', async () =>
      makeContract({ status: 'DEPOSIT_CONFIRMED', room: { occupancyStatus: 'HELD', isArchived: false, adminLocked: false, property: { landlordId, status: 'ACTIVE' } }, tenant: { accountStatus: 'ACTIVE' } }),
    );
    stub(mediaService, 'uploadStream', async () => {
      seq += 1;
      return { publicId: `pub-${seq}`, secureUrl: `https://res.cloudinary.com/demo/${seq}.png`, width: 10, height: 10, format: 'png', bytes: 12 };
    });
    stub(mediaService, 'deleteResource', async (id: string) => {
      deletedBoth.push(id);
      return true;
    });
    stub(prisma, '$transaction', async () => {
      throw new Error('DB connection lost');
    });
    const dbFailForm = new FormData();
    dbFailForm.set('electricityE0', '10');
    dbFailForm.set('waterW0', '5');
    dbFailForm.set('electricPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'e.png');
    dbFailForm.set('waterPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'w.png');
    const dbFailRes = await fetch(`${base}/contracts/${contractId}/handover`, {
      method: 'POST',
      headers: authHeader(landlordId, false),
      body: dbFailForm,
    });
    assert.equal(dbFailRes.status, 500);
    assert.deepEqual(deletedBoth, ['pub-1', 'pub-2']);

    // Magic bytes giả -> 400 INVALID_FILE_UPLOAD
    const fakeForm = new FormData();
    fakeForm.set('electricityE0', '10');
    fakeForm.set('waterW0', '5');
    fakeForm.set('electricPhoto', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'e.png');
    fakeForm.set('waterPhoto', new Blob([PNG_BYTES], { type: 'image/png' }), 'w.png');
    const fakeRes = await fetch(`${base}/contracts/${contractId}/handover`, {
      method: 'POST',
      headers: authHeader(landlordId, false),
      body: fakeForm,
    });
    assert.equal(fakeRes.status, 400);
    assert.equal((await fakeRes.json()).code, 'INVALID_FILE_UPLOAD');

    // /activate khi Room.adminLocked = true -> 409 ROOM_NOT_ELIGIBLE
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeContract({
              status: 'DEPOSIT_CONFIRMED',
              acceptedAt: new Date(),
              depositReceipts: [{ id: 'rcpt-1', status: 'CONFIRMED' }],
              handoverRecord: { id: 'ho-1' },
              room: { occupancyStatus: 'HELD', isArchived: false, adminLocked: true, property: { landlordId, status: 'ACTIVE' } },
              tenant: { accountStatus: 'ACTIVE' },
            }),
        },
      }),
    );
    const lockedRoomRes = await fetch(`${base}/contracts/${contractId}/activate`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
    });
    assert.equal(lockedRoomRes.status, 409);
    assert.equal((await lockedRoomRes.json()).code, 'ROOM_NOT_ELIGIBLE');

    // /activate khi Tenant LOCKED -> 403 ACCOUNT_LOCKED
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeContract({
              status: 'DEPOSIT_CONFIRMED',
              acceptedAt: new Date(),
              depositReceipts: [{ id: 'rcpt-1', status: 'CONFIRMED' }],
              handoverRecord: { id: 'ho-1' },
              room: { occupancyStatus: 'HELD', isArchived: false, adminLocked: false, property: { landlordId, status: 'ACTIVE' } },
              tenant: { accountStatus: 'LOCKED' },
            }),
        },
      }),
    );
    const lockedTenantRes = await fetch(`${base}/contracts/${contractId}/activate`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
    });
    assert.equal(lockedTenantRes.status, 403);
    assert.equal((await lockedTenantRes.json()).code, 'ACCOUNT_LOCKED');
  });
});
