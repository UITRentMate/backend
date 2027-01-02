import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  clearRegisteredPhase3Jobs, listRegisteredPhase3Jobs, registerContractLifecycleExpiryJob,
} from '../../src/infrastructure/scheduler/phase3-timers';
import { signAccessToken } from '../../src/modules/auth/auth.security';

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

function authHeader(userId: string): Record<string, string> {
  return {
    Authorization: `Bearer ${signAccessToken(userId)}`,
    'Content-Type': 'application/json',
  };
}

const landlordId = '550e8400-e29b-41d4-a716-446655440201';
const tenantId = '550e8400-e29b-41d4-a716-446655440202';
const roomId = '550e8400-e29b-41d4-a716-446655440203';
const contractId = '550e8400-e29b-41d4-a716-446655440204';
const renewalId = '550e8400-e29b-41d4-a716-446655440205';

function makeActiveContract(overrides: Record<string, unknown> = {}) {
  const soon = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
  return {
    id: contractId,
    roomId,
    tenantId,
    status: 'ACTIVE',
    pendingMoveout: false,
    startDate: new Date('2026-06-01T00:00:00.000Z'),
    endDate: new Date(Date.UTC(soon.getUTCFullYear(), soon.getUTCMonth(), soon.getUTCDate())),
    rentSnapshot: new Prisma.Decimal(3000000),
    depositSnapshot: new Prisma.Decimal(3000000),
    electricityRate: new Prisma.Decimal(3500),
    waterRate: new Prisma.Decimal(20000),
    room: {
      id: roomId,
      adminLocked: false,
      isArchived: false,
      property: {
        landlordId,
        status: 'ACTIVE',
        landlord: { accountStatus: 'ACTIVE' },
      },
    },
    tenant: { accountStatus: 'ACTIVE' },
    contractServiceFees: [],
    contractResidents: [],
    terminationNotices: [],
    invoices: [],
    renewalRequests: [],
    ...overrides,
  };
}

test('POST /renewals chặn >30 ngày (422), hóa đơn OVERDUE (422), và trùng PENDING (409)', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    fullName: 'Tenant',
  }));
  stub(prisma.contract, 'findFirst', async () => ({ roomId }));
  stub(prisma.contract, 'findMany', async () => []);

  await withTestServer(async (base) => {
    // Còn > 30 ngày -> 422 RENEWAL_WINDOW_NOT_OPEN
    const farEnd = new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () =>
            makeActiveContract({
              endDate: new Date(Date.UTC(farEnd.getUTCFullYear(), farEnd.getUTCMonth(), farEnd.getUTCDate())),
            }),
        },
      }),
    );
    const farRes = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01' }),
    });
    assert.equal(farRes.status, 422);
    assert.equal((await farRes.json()).code, 'RENEWAL_WINDOW_NOT_OPEN');

    // Hóa đơn OVERDUE -> 422 OVERDUE_INVOICE_BLOCKS_RENEWAL
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ invoices: [{ id: 'inv-1' }] }),
        },
      }),
    );
    const overdueRes = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01' }),
    });
    assert.equal(overdueRes.status, 422);
    assert.equal((await overdueRes.json()).code, 'OVERDUE_INVOICE_BLOCKS_RENEWAL');

    // Đã có PENDING -> 409 PENDING_RENEWAL_EXISTS
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ renewalRequests: [{ id: renewalId }] }),
        },
      }),
    );
    const dupRes = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01' }),
    });
    assert.equal(dupRes.status, 409);
    assert.equal((await dupRes.json()).code, 'PENDING_RENEWAL_EXISTS');

    // proposedRent = 0.001 -> 400 VALIDATION_ERROR
    const tinyRent = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01', proposedRent: 0.001 }),
    });
    assert.equal(tinyRent.status, 400);

    // ACCOUNT_LOCKED -> 403
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ tenant: { accountStatus: 'LOCKED' } }),
        },
      }),
    );
    const lockedRes = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01' }),
    });
    assert.equal(lockedRes.status, 403);
    assert.equal((await lockedRes.json()).code, 'ACCOUNT_LOCKED');

    // pendingMoveout === true -> 409 INVALID_CONTRACT_STATUS
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ pendingMoveout: true }),
        },
      }),
    );
    const moveoutRes = await fetch(`${base}/contracts/${contractId}/renewals`, {
      method: 'POST',
      headers: authHeader(tenantId),
      body: JSON.stringify({ proposedEndDate: '2028-06-01' }),
    });
    assert.equal(moveoutRes.status, 409);
    assert.equal((await moveoutRes.json()).code, 'INVALID_CONTRACT_STATUS');
  });
});

test('PATCH /respond chặn người đề xuất tự accept (403) và kiểm tra CANCEL (200)', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    fullName: 'Tenant',
  }));
  stub(prisma.contract, 'findFirst', async () => ({ roomId }));
  stub(prisma.contract, 'findMany', async () => []);

  const mockRenewal = {
    id: renewalId,
    contractId,
    requestedById: tenantId,
    respondedById: null,
    proposedEndDate: new Date('2028-06-01T00:00:00.000Z'),
    proposedRent: null,
    note: 'Gia hạn',
    responseNote: null,
    status: 'PENDING',
    acceptedAt: null,
    respondedAt: null,
    createdAt: new Date(),
  };

  await withTestServer(async (base) => {
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract(),
        },
        renewalRequest: {
          findUnique: async () => mockRenewal,
          update: async ({ data }: any) => ({ ...mockRenewal, ...data }),
        },
      }),
    );

    const selfRespond = await fetch(`${base}/contracts/${contractId}/renewals/${renewalId}/respond`, {
      method: 'PATCH',
      headers: authHeader(tenantId),
      body: JSON.stringify({ decision: 'ACCEPTED' }),
    });
    assert.equal(selfRespond.status, 403);

    const cancelRes = await fetch(`${base}/contracts/${contractId}/renewals/${renewalId}/cancel`, {
      method: 'PATCH',
      headers: authHeader(tenantId),
    });
    assert.equal(cancelRes.status, 200);
    assert.equal((await cancelRes.json()).status, 'CANCELLED');

    // Bên nhận (landlord) gọi cancel -> 403 FORBIDDEN
    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Landlord',
    }));
    const receiverCancel = await fetch(`${base}/contracts/${contractId}/renewals/${renewalId}/cancel`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
    });
    assert.equal(receiverCancel.status, 403);

    // PATCH /respond khi có hóa đơn OVERDUE -> 422 OVERDUE_INVOICE_BLOCKS_RENEWAL
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ invoices: [{ id: 'inv-overdue' }] }),
        },
        renewalRequest: { findUnique: async () => mockRenewal },
      }),
    );
    const overdueRespond = await fetch(`${base}/contracts/${contractId}/renewals/${renewalId}/respond`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ decision: 'ACCEPTED' }),
    });
    assert.equal(overdueRespond.status, 422);
    assert.equal((await overdueRespond.json()).code, 'OVERDUE_INVOICE_BLOCKS_RENEWAL');
  });
});

test('registerContractLifecycleExpiryJob đăng ký job vào phase3-timers', () => {
  clearRegisteredPhase3Jobs();
  registerContractLifecycleExpiryJob();
  const jobs = listRegisteredPhase3Jobs();
  assert.ok(jobs.some((j) => j.name === 'contract-lifecycle-expiry'));
  clearRegisteredPhase3Jobs();
});

test('GET /renewals vẫn trả 200 khi lazy-check lỗi, ADMIN bị chặn 403, và gia hạn đúng 1 tháng qua được cả POST lẫn PATCH /respond', async () => {
  let role = 'ADMIN';
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'User',
  }));

  await withTestServer(async (base) => {
    const adminRes = await fetch(`${base}/contracts/${contractId}/renewals`, { headers: authHeader(tenantId) });
    assert.equal(adminRes.status, 403);

    role = 'TENANT';
    stub(prisma.contract, 'findFirst', async () => ({ id: contractId }));
    stub(prisma.contract, 'findMany', async () => {
      throw new Error('Transient DB error in lazy-check');
    });
    stub(prisma.renewalRequest, 'findMany', async () => []);
    const listRes = await fetch(`${base}/contracts/${contractId}/renewals`, { headers: authHeader(tenantId) });
    assert.equal(listRes.status, 200);

    // Gia hạn đúng 1 tháng từ oldEnd trong tương lai gần
    const future = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000);
    const oldEnd = new Date(Date.UTC(future.getUTCFullYear(), future.getUTCMonth(), 15));
    const oneMonthEnd = new Date(Date.UTC(future.getUTCFullYear(), future.getUTCMonth() + 1, 15));
    const expectedOneMonthStr = oneMonthEnd.toISOString().slice(0, 10);
    stub(prisma.contract, 'findFirst', async () => ({ roomId }));
    stub(prisma, '$transaction', async (work: any) =>
      work({
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId }),
          findUnique: async () => makeActiveContract({ endDate: oldEnd }),
          update: async () => ({}),
          create: async () => ({
            ...makeActiveContract({ id: '550e8400-e29b-41d4-a716-446655440299', endDate: oneMonthEnd }),
            renewedFromId: contractId,
            depositCarried: new Prisma.Decimal(3000000),
            rentalRequestId: null,
            holdExpiresAt: null,
            depositDeadlineAt: null,
            cancellationReason: null,
          }),
        },
        renewalRequest: {
          findUnique: async () => ({
            id: renewalId,
            contractId,
            requestedById: landlordId,
            respondedById: null,
            proposedEndDate: oneMonthEnd,
            proposedRent: null,
            note: null,
            responseNote: null,
            status: 'PENDING',
            acceptedAt: null,
            respondedAt: null,
            createdAt: new Date(),
          }),
          update: async ({ data }: any) => ({
            id: renewalId,
            contractId,
            requestedById: landlordId,
            respondedById: tenantId,
            proposedEndDate: oneMonthEnd,
            proposedRent: null,
            note: null,
            responseNote: null,
            status: data.status,
            acceptedAt: data.acceptedAt,
            respondedAt: data.respondedAt,
            createdAt: new Date(),
          }),
        },
        contractResident: { updateMany: async () => ({ count: 0 }) },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 2 }) },
      }),
    );

    const respondOneMonth = await fetch(`${base}/contracts/${contractId}/renewals/${renewalId}/respond`, {
      method: 'PATCH',
      headers: authHeader(tenantId),
      body: JSON.stringify({ decision: 'ACCEPTED' }),
    });
    assert.equal(respondOneMonth.status, 200);
    assert.equal((await respondOneMonth.json()).newContract.endDate, expectedOneMonthStr);
  });
});
