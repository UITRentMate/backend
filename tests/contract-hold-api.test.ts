import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../src/app';
import { prisma } from '../src/infrastructure/database/prisma';
import { signAccessToken } from '../src/modules/auth/auth.security';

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

function authHeader(userId: string) {
  return {
    Authorization: `Bearer ${signAccessToken(userId)}`,
    'Content-Type': 'application/json',
  };
}

const userId = '550e8400-e29b-41d4-a716-446655440001';
const tenantId = '550e8400-e29b-41d4-a716-446655440009';
const roomId = '550e8400-e29b-41d4-a716-446655440010';
const requestId = '550e8400-e29b-41d4-a716-446655440002';
const contractId = '550e8400-e29b-41d4-a716-446655440003';

function makeMockContract(overrides: Record<string, unknown> = {}) {
  return {
    id: contractId,
    roomId,
    tenantId,
    rentalRequestId: requestId,
    startDate: new Date('2027-01-01T00:00:00.000Z'),
    endDate: new Date('2027-07-01T00:00:00.000Z'),
    status: 'DRAFT',
    rentSnapshot: new Prisma.Decimal(3000000),
    depositSnapshot: new Prisma.Decimal(3000000),
    electricityRate: new Prisma.Decimal(3500),
    waterRate: new Prisma.Decimal(20000),
    holdExpiresAt: new Date(Date.now() + 48 * 3600 * 1000),
    depositDeadlineAt: null,
    cancellationReason: null,
    contractServiceFees: [{ feeName: 'Rác', monthlyAmount: new Prisma.Decimal(50000) }],
    ...overrides,
  };
}

test('Các API giữ chỗ kiểm tra quyền và dữ liệu đầu vào (validation biên)', async () => {
  let role = 'TENANT';
  stub(prisma.user, 'findUnique', async () => ({
    id: userId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'Test',
  }));

  await withTestServer(async (base) => {
    const headers = authHeader(userId);

    const unauthorized = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH' });
    assert.equal(unauthorized.status, 401);

    const forbidden = await fetch(`${base}/rental-requests/${requestId}/approve`, { method: 'PATCH', headers });
    assert.equal(forbidden.status, 403);

    const invalidContractId = await fetch(`${base}/contracts/not-a-uuid/cancel-hold`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ reason: 'Lý do hợp lệ' }),
    });
    assert.equal(invalidContractId.status, 400);
    assert.equal((await invalidContractId.json()).code, 'VALIDATION_ERROR');

    const missingBody = await fetch(`${base}/contracts/${contractId}/cancel-hold`, {
      method: 'PATCH',
      headers,
    });
    assert.equal(missingBody.status, 400);
    assert.equal((await missingBody.json()).code, 'VALIDATION_ERROR');

    const invalidReason = await fetch(`${base}/contracts/${contractId}/cancel-hold`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ reason: '   ngắn   ' }),
    });
    assert.equal(invalidReason.status, 400);
    assert.equal((await invalidReason.json()).code, 'VALIDATION_ERROR');

    const tooLongReason = await fetch(`${base}/contracts/${contractId}/cancel-hold`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ reason: 'a'.repeat(501) }),
    });
    assert.equal(tooLongReason.status, 400);
    assert.equal((await tooLongReason.json()).code, 'VALIDATION_ERROR');

    const extraField = await fetch(`${base}/contracts/${contractId}/cancel-hold`, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ reason: 'Thay đổi kế hoạch thuê', extra: true }),
    });
    assert.equal(extraField.status, 400);
    assert.equal((await extraField.json()).code, 'VALIDATION_ERROR');

    role = 'LANDLORD';
    const invalidId = await fetch(`${base}/rental-requests/bad-id/approve`, { method: 'PATCH', headers });
    assert.equal(invalidId.status, 400);
    assert.equal((await invalidId.json()).code, 'VALIDATION_ERROR');
  });
});

test('PATCH /rental-requests/:requestId/approve xử lý 404, 409 (status & adminLocked), 200 và lazy-expire', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: userId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    const headers = authHeader(userId);

    // 404 NOT_FOUND khi không tìm thấy yêu cầu thuộc quyền chủ trọ
    stub(prisma.rentalRequest, 'findFirst', async () => null);
    const notFoundRes = await fetch(`${base}/rental-requests/${requestId}/approve`, { method: 'PATCH', headers });
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).code, 'NOT_FOUND');

    let expireChecked = 0;
    stub(prisma.rentalRequest, 'findFirst', async () => ({ roomId }));
    stub(prisma.contract, 'findMany', async () => {
      expireChecked += 1;
      return [];
    });

    // 409 INVALID_RENTAL_REQUEST_STATUS
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async () => ({ id: requestId, roomId, tenantId, status: 'REJECTED' }),
        },
      }),
    );
    const invalidStatusRes = await fetch(`${base}/rental-requests/${requestId}/approve`, { method: 'PATCH', headers });
    assert.equal(invalidStatusRes.status, 409);
    assert.equal((await invalidStatusRes.json()).code, 'INVALID_RENTAL_REQUEST_STATUS');
    assert.equal(expireChecked, 1);

    // 409 ROOM_ALREADY_HELD khi phòng bị adminLocked
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async () => ({
            id: requestId,
            roomId,
            tenantId,
            status: 'PENDING',
            desiredStartDate: new Date('2027-01-01'),
            durationMonths: 6,
            room: {
              occupancyStatus: 'VACANT',
              isArchived: false,
              adminLocked: true,
              property: { status: 'ACTIVE' },
              serviceFees: [],
            },
          }),
        },
      }),
    );
    const lockedRes = await fetch(`${base}/rental-requests/${requestId}/approve`, { method: 'PATCH', headers });
    assert.equal(lockedRes.status, 409);
    assert.equal((await lockedRes.json()).code, 'ROOM_ALREADY_HELD');

    // 200 OK
    const createdContract = makeMockContract();
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        rentalRequest: {
          findFirst: async () => ({
            id: requestId,
            roomId,
            tenantId,
            status: 'PENDING',
            desiredStartDate: new Date('2027-01-01'),
            durationMonths: 6,
            tenant: { id: tenantId, accountStatus: 'ACTIVE', hasBadDebt: false },
            room: {
              occupancyStatus: 'VACANT',
              isArchived: false,
              adminLocked: false,
              monthlyRent: new Prisma.Decimal(3000000),
              depositRequired: new Prisma.Decimal(3000000),
              electricityRate: new Prisma.Decimal(3500),
              waterRate: new Prisma.Decimal(20000),
              property: { status: 'ACTIVE' },
              serviceFees: [{ feeName: 'Rác', monthlyAmount: new Prisma.Decimal(50000) }],
            },
          }),
          updateMany: async () => ({ count: 1 }),
          updateManyAndReturn: async () => [],
        },
        contract: {
          findFirst: async () => null,
          create: async () => createdContract,
        },
        room: { update: async () => ({}) },
        notification: { create: async () => ({}), createMany: async () => ({ count: 0 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const okRes = await fetch(`${base}/rental-requests/${requestId}/approve`, { method: 'PATCH', headers });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.rentalRequestId, requestId);
    assert.equal(okBody.status, 'APPROVED');
    assert.equal(okBody.contract.id, contractId);
  });
});

test('PATCH /contracts/:contractId/cancel-hold xử lý 404, 409 (ACTIVE, pending receipt, invalid status) và 200', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: userId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    const headers = authHeader(userId);
    const body = JSON.stringify({ reason: 'Thay đổi kế hoạch thuê nhà' });

    // 404 NOT_FOUND
    stub(prisma, '$transaction', async (work: any) =>
      work({ contract: { findFirst: async () => null } }),
    );
    const notFoundRes = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH', headers, body });
    assert.equal(notFoundRes.status, 404);
    assert.equal((await notFoundRes.json()).code, 'NOT_FOUND');

    // Helper for contract in tx
    const stubHoldContract = (contractData: Record<string, unknown>) => {
      stub(prisma, '$transaction', async (work: any) =>
        work({
          $queryRaw: async () => [],
          contract: {
            findFirst: async (args: any) => {
              if (args?.select?.roomId) return { roomId };
              return null;
            },
            findUnique: async () => ({
              ...makeMockContract(),
              room: { property: { landlordId: userId } },
              depositReceipts: [],
              ...contractData,
            }),
            update: async () => makeMockContract({ status: 'CANCELLED', cancellationReason: 'Thay đổi kế hoạch thuê nhà' }),
          },
          room: { updateMany: async () => ({ count: 1 }) },
          rentalRequest: { findUnique: async () => null },
          auditLog: { create: async () => ({}) },
          notification: { createMany: async () => ({ count: 1 }) },
        }),
      );
    };

    // 409 CANNOT_CANCEL_AFTER_DEPOSIT_CONFIRMED (ACTIVE)
    stubHoldContract({ status: 'ACTIVE', holdExpiresAt: null });
    const activeRes = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH', headers, body });
    assert.equal(activeRes.status, 409);
    assert.equal((await activeRes.json()).code, 'CANNOT_CANCEL_AFTER_DEPOSIT_CONFIRMED');

    // 409 PENDING_DEPOSIT_RECEIPT_EXISTS
    stubHoldContract({
      status: 'AWAITING_DEPOSIT',
      holdExpiresAt: null,
      depositDeadlineAt: new Date(Date.now() + 3600 * 1000),
      depositReceipts: [{ id: 'receipt-1' }],
    });
    const pendingReceiptRes = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH', headers, body });
    assert.equal(pendingReceiptRes.status, 409);
    assert.equal((await pendingReceiptRes.json()).code, 'PENDING_DEPOSIT_RECEIPT_EXISTS');

    // 409 INVALID_CONTRACT_STATUS
    stubHoldContract({ status: 'EXPIRED', holdExpiresAt: null });
    const invalidStatusRes = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH', headers, body });
    assert.equal(invalidStatusRes.status, 409);
    assert.equal((await invalidStatusRes.json()).code, 'INVALID_CONTRACT_STATUS');

    // 200 OK
    stubHoldContract({ status: 'DRAFT' });
    const okRes = await fetch(`${base}/contracts/${contractId}/cancel-hold`, { method: 'PATCH', headers, body });
    assert.equal(okRes.status, 200);
    const okBody = await okRes.json();
    assert.equal(okBody.status, 'CANCELLED');
  });
});

test('POST /rental-requests kích hoạt lazy-expire trước khi kiểm tra phòng', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    fullName: 'Tenant',
  }));
  let expireChecked = 0;
  stub(prisma.contract, 'findMany', async () => {
    expireChecked += 1;
    return [];
  });
  stub(prisma, '$transaction', async (work: any) =>
    work({
      $queryRaw: async () => [],
      user: { findUnique: async () => ({ accountStatus: 'ACTIVE', hasBadDebt: false }) },
      room: { findFirst: async () => null },
    }),
  );

  await withTestServer(async (base) => {
    const res = await fetch(`${base}/rental-requests`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ roomId, desiredMoveInDate: '2027-02-01' }),
    });
    assert.equal(res.status, 404);
    assert.equal(expireChecked, 1);
  });
});
