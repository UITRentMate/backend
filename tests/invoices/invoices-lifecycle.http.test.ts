import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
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

const landlordId = '550e8400-e29b-41d4-a716-446655444101';
const tenantId = '550e8400-e29b-41d4-a716-446655444102';
const contractId = '550e8400-e29b-41d4-a716-446655444201';
const roomId = '550e8400-e29b-41d4-a716-446655444301';
const invoiceId = '550e8400-e29b-41d4-a716-446655444401';

function makeDbLifecycleInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: invoiceId,
    contractId,
    adjustsInvoiceId: null,
    invoiceType: 'MONTHLY',
    billingMonth: new Date('2026-04-01T00:00:00.000Z'),
    status: 'DRAFT',
    baseAmount: new Prisma.Decimal('3175000.00'),
    oldDebt: new Prisma.Decimal('0.00'),
    totalAmount: new Prisma.Decimal('3175000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    lateFee: new Prisma.Decimal('0.00'),
    isWaterEstimated: false,
    cancelledReason: null,
    dueAt: null,
    issuedAt: null,
    paidAt: null,
    createdAt: new Date('2026-04-02T00:00:00.000Z'),
    updatedAt: new Date('2026-04-02T00:00:00.000Z'),
    items: [
      {
        id: 'item-1',
        invoiceId,
        itemType: 'RENT',
        description: 'Tiền phòng',
        quantity: new Prisma.Decimal('1.000'),
        unitPrice: new Prisma.Decimal('3000000.00'),
        amount: new Prisma.Decimal('3000000.00'),
        reason: null,
        evidenceUrl: null,
      },
    ],
    meterReadings: [
      {
        id: 'mr-1',
        invoiceId,
        recordedById: landlordId,
        meterType: 'ELECTRICITY',
        previousValue: new Prisma.Decimal('100.000'),
        currentValue: new Prisma.Decimal('150.000'),
        unitPrice: new Prisma.Decimal('3500.00'),
        photoUrl: 'https://res.cloudinary.com/demo/e.png',
        recordedAt: new Date('2026-04-01T10:00:00.000Z'),
        invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
      },
    ],
    paymentProofs: [],
    adjustmentInvoices: [],
    contract: {
      id: contractId,
      tenantId,
      status: 'ACTIVE',
      room: {
        id: roomId,
        roomCode: 'P101',
        property: { id: '550e8400-e29b-41d4-a716-446655444601', landlordId },
      },
      contractResidents: [],
    },
    ...overrides,
  };
}

test('App mount: PATCH /invoices/:id/issue & /cancel trên src/app.ts hoạt động đúng (200, 400, 403, 409, 422)', async () => {
  let role = 'TENANT';
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'User',
  }));

  await withTestServer(async (base) => {
    const tenantIssue = await fetch(`${base}/invoices/${invoiceId}/issue`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(tenantIssue.status, 403);

    role = 'LANDLORD';

    // Missing electricity reading -> 422
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: { findUnique: async () => makeDbLifecycleInvoice({ meterReadings: [] }) },
      }),
    );
    const missingElec = await fetch(`${base}/invoices/${invoiceId}/issue`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(missingElec.status, 422);

    // Issue success -> 200
    let issuedState = makeDbLifecycleInvoice();
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: {
          findUnique: async () => issuedState,
          update: async ({ data }: { data: { status: string; issuedAt: Date; dueAt: Date } }) => {
            issuedState = makeDbLifecycleInvoice({
              status: data.status,
              issuedAt: data.issuedAt,
              dueAt: data.dueAt,
            });
            return issuedState;
          },
        },
        notification: { createMany: async () => ({ count: 1 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const okIssue = await fetch(`${base}/invoices/${invoiceId}/issue`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(okIssue.status, 200);
    const issuedBody = (await okIssue.json()) as { status: string; remainingAmount: number };
    assert.equal(issuedBody.status, 'ISSUED');
    assert.equal(issuedBody.remainingAmount, 3175000);

    // Cancel missing reason -> 400
    const badCancel = await fetch(`${base}/invoices/${invoiceId}/cancel`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ cancelledReason: '' }),
    });
    assert.equal(badCancel.status, 400);

    // Cancel with blocking proof -> 409
    stub(prisma.invoice, 'findUnique', async () => makeDbLifecycleInvoice({ status: 'ISSUED' }));
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: { findUnique: async () => makeDbLifecycleInvoice({ status: 'ISSUED' }) },
        invoicePaymentProof: { count: async () => 1 },
      }),
    );
    const blockedCancel = await fetch(`${base}/invoices/${invoiceId}/cancel`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ cancelledReason: 'Sai số liệu' }),
    });
    assert.equal(blockedCancel.status, 409);

    // Cancel success -> 200
    let cancelledState = makeDbLifecycleInvoice({ status: 'ISSUED' });
    stub(prisma.invoice, 'findUnique', async () => cancelledState);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: {
          findUnique: async () => cancelledState,
          update: async ({ data }: { data: { status: string; cancelledReason: string } }) => {
            cancelledState = makeDbLifecycleInvoice({
              status: data.status,
              cancelledReason: data.cancelledReason,
            });
            return cancelledState;
          },
        },
        invoicePaymentProof: { count: async () => 0 },
        repairTicket: { updateMany: async () => ({ count: 1 }) },
        notification: { createMany: async () => ({ count: 1 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const okCancel = await fetch(`${base}/invoices/${invoiceId}/cancel`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ cancelledReason: 'Lập nhầm kỳ' }),
    });
    assert.equal(okCancel.status, 200);
    const cancelBody = (await okCancel.json()) as { status: string; cancelledReason: string };
    assert.equal(cancelBody.status, 'CANCELLED');
    assert.equal(cancelBody.cancelledReason, 'Lập nhầm kỳ');
  });
});

test('App mount: GET /invoices & GET /invoices/:invoiceId phân quyền và lọc đúng chuẩn', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: tenantId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    fullName: 'Tenant',
  }));

  await withTestServer(async (base) => {
    stub(prisma.invoice, 'findMany', async () => [
      {
        id: invoiceId,
        contractId,
        adjustsInvoiceId: null,
        invoiceType: 'MONTHLY',
        billingMonth: new Date('2026-04-01T00:00:00.000Z'),
        status: 'ISSUED',
        baseAmount: new Prisma.Decimal('3175000.00'),
        oldDebt: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('3175000.00'),
        paidAmount: new Prisma.Decimal('0.00'),
        lateFee: new Prisma.Decimal('0.00'),
        isWaterEstimated: false,
        cancelledReason: null,
        dueAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        issuedAt: new Date('2026-04-02T00:00:00.000Z'),
        paidAt: null,
        createdAt: new Date('2026-04-02T00:00:00.000Z'),
        contract: { room: { id: roomId, roomCode: 'P101' } },
      },
    ]);
    stub(prisma.invoice, 'count', async () => 1);

    const listRes = await fetch(`${base}/invoices?page=1&limit=10`, {
      headers: authHeader(tenantId),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as {
      items: Array<{ id: string; remainingAmount: number }>;
      pagination: { totalItems: number };
    };
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].remainingAmount, 3175000);
    assert.equal(listBody.pagination.totalItems, 1);

    // Tenant requesting DRAFT detail -> 404
    stub(prisma.invoice, 'findUnique', async () => makeDbLifecycleInvoice({ status: 'DRAFT' }));
    const draftDetail = await fetch(`${base}/invoices/${invoiceId}`, {
      headers: authHeader(tenantId),
    });
    assert.equal(draftDetail.status, 404);

    // Tenant requesting ISSUED detail -> 200
    stub(prisma.invoice, 'findUnique', async () => makeDbLifecycleInvoice({ status: 'ISSUED' }));
    const okDetail = await fetch(`${base}/invoices/${invoiceId}`, {
      headers: authHeader(tenantId),
    });
    assert.equal(okDetail.status, 200);
  });
});
