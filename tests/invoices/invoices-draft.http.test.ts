import { Prisma } from '@prisma/client';
import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { invoiceRouter } from '../../src/modules/invoices/invoice.routes';

const testApp = express();
testApp.use(express.json());
testApp.use(invoiceRouter);
testApp.use(errorHandler);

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
  const server = createServer(testApp).listen(0, '127.0.0.1');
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

const landlordId = '550e8400-e29b-41d4-a716-446655442101';
const contractId = '550e8400-e29b-41d4-a716-446655442201';
const roomId = '550e8400-e29b-41d4-a716-446655442301';
const invoiceId = '550e8400-e29b-41d4-a716-446655442401';
const targetInvoiceId = '550e8400-e29b-41d4-a716-446655442402';

function makeMockContract() {
  return {
    id: contractId,
    roomId,
    tenantId: '550e8400-e29b-41d4-a716-446655442199',
    status: 'ACTIVE',
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    activatedAt: new Date('2026-03-01T00:00:00.000Z'),
    room: {
      id: roomId,
      roomCode: 'P101',
      property: { id: '550e8400-e29b-41d4-a716-446655442601', landlordId },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
    contractServiceFees: [],
  };
}

function makeFullInvoice(overrides: Record<string, unknown> = {}) {
  return {
    id: invoiceId,
    contractId,
    adjustsInvoiceId: null,
    invoiceType: 'MONTHLY',
    billingMonth: new Date('2026-04-01T00:00:00.000Z'),
    status: 'DRAFT',
    baseAmount: new Prisma.Decimal('3090000.00'),
    oldDebt: new Prisma.Decimal('0.00'),
    totalAmount: new Prisma.Decimal('3090000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    lateFee: new Prisma.Decimal('0.00'),
    isWaterEstimated: true,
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
        description: 'Tiền phòng tháng 2026-04',
        quantity: new Prisma.Decimal('1.000'),
        unitPrice: new Prisma.Decimal('3000000.00'),
        amount: new Prisma.Decimal('3000000.00'),
        reason: null,
        evidenceUrl: null,
      },
      {
        id: 'item-2',
        invoiceId,
        itemType: 'WATER_ESTIMATED',
        description: 'Tiền nước khoán tháng 2026-04 (5m³)',
        quantity: new Prisma.Decimal('5.000'),
        unitPrice: new Prisma.Decimal('18000.00'),
        amount: new Prisma.Decimal('90000.00'),
        reason: null,
        evidenceUrl: null,
      },
    ],
    meterReadings: [],
    contract: { room: { property: { landlordId } } },
    ...overrides,
  };
}

test('HTTP POST /contracts/:contractId/invoices: 403 TENANT, 400 validation, 422 pre-activation, 409 issued, 201 MONTHLY & ADJUSTMENT', async () => {
  let role = 'TENANT';
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'User',
  }));

  await withTestServer(async (base) => {
    const tenantForbidden = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
    });
    assert.equal(tenantForbidden.status, 403);

    role = 'LANDLORD';

    const badBody = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-99' }),
    });
    assert.equal(badBody.status, 400);

    // Pre-activation month -> 422
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: { findFirst: async () => null },
      }),
    );
    const preAct = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-02' }),
    });
    assert.equal(preAct.status, 422);

    // Already ISSUED -> 409
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: { findFirst: async () => ({ id: invoiceId, status: 'ISSUED' }) },
      }),
    );
    const alreadyIssued = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
    });
    assert.equal(alreadyIssued.status, 409);

    // useWaterEstimate: false without water reading -> 422
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: {
          findFirst: async () => null,
          create: async () => ({ id: invoiceId, status: 'DRAFT' }),
        },
        meterReading: { findMany: async () => [] },
      }),
    );
    const missingWaterRes = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        invoiceType: 'MONTHLY',
        billingMonth: '2026-04',
        useWaterEstimate: false,
      }),
    });
    assert.equal(missingWaterRes.status, 422);

    // MONTHLY -> 201
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: {
          findFirst: async () => null,
          create: async () => ({ id: invoiceId, status: 'DRAFT' }),
          update: async () => ({}),
          findUnique: async () => makeFullInvoice(),
        },
        meterReading: { findMany: async () => [] },
        repairTicket: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
        invoiceItem: { deleteMany: async () => ({}), createMany: async () => ({}) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const createdMonthly = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
    });
    assert.equal(createdMonthly.status, 201);
    const monthlyBody = (await createdMonthly.json()) as {
      invoiceType: string;
      totalAmount: number;
      isWaterEstimated: boolean;
    };
    assert.equal(monthlyBody.invoiceType, 'MONTHLY');
    assert.equal(monthlyBody.totalAmount, 3_090_000);
    assert.equal(monthlyBody.isWaterEstimated, true);

    // ADJUSTMENT -> 201
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: {
          findFirst: async () => ({
            id: targetInvoiceId,
            contractId,
            invoiceType: 'MONTHLY',
            status: 'ISSUED',
            billingMonth: new Date('2026-04-01T00:00:00.000Z'),
          }),
          create: async () => ({ id: invoiceId }),
          update: async () => ({}),
          findUnique: async () =>
            makeFullInvoice({
              invoiceType: 'ADJUSTMENT',
              adjustsInvoiceId: targetInvoiceId,
              isWaterEstimated: false,
              baseAmount: new Prisma.Decimal('70000.00'),
              totalAmount: new Prisma.Decimal('70000.00'),
            }),
        },
        invoiceItem: { deleteMany: async () => ({}), createMany: async () => ({}) },
        repairTicket: { updateMany: async () => ({ count: 0 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const createdAdj = await fetch(`${base}/contracts/${contractId}/invoices`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        invoiceType: 'ADJUSTMENT',
        adjustsInvoiceId: targetInvoiceId,
        reason: 'Truy thu điện',
        items: [{ description: '20 kWh bổ sung', quantity: 20, unitPrice: 3500 }],
      }),
    });
    assert.equal(createdAdj.status, 201);
  });
});

test('HTTP PUT /invoices/:invoiceId: 404 non-owner, 409 non-DRAFT, 200 success', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: { findUnique: async () => null },
      }),
    );
    const notFound = await fetch(`${base}/invoices/${invoiceId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({ dueAt: null }),
    });
    assert.equal(notFound.status, 404);

    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: { findUnique: async () => makeFullInvoice({ status: 'ISSUED' }) },
      }),
    );
    const conflict = await fetch(`${base}/invoices/${invoiceId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({ dueAt: null }),
    });
    assert.equal(conflict.status, 409);

    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) =>
      fn({
        $queryRaw: async () => [],
        invoice: {
          findUnique: async () => makeFullInvoice(),
          update: async () => ({}),
        },
        invoiceItem: { deleteMany: async () => ({}), createMany: async () => ({}) },
        repairTicket: { updateMany: async () => ({ count: 0 }) },
        auditLog: { create: async () => ({}) },
      }),
    );
    const ok = await fetch(`${base}/invoices/${invoiceId}`, {
      method: 'PUT',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        items: [
          {
            itemType: 'RENT',
            description: 'Tiền phòng tháng 2026-04',
            quantity: 1,
            unitPrice: 3_000_000,
          },
        ],
      }),
    });
    assert.equal(ok.status, 200);
  });
});
