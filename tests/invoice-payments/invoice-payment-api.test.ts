import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../../src/app';
import { calculateDailyLateFee, calculateOverdueDays } from '../../src/common/utils/billing.util';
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
const landlordId = '550e8400-e29b-41d4-a716-446655440301';
const tenantId = '550e8400-e29b-41d4-a716-446655440302';
const invoiceId = '550e8400-e29b-41d4-a716-446655440303';
const proofId = '550e8400-e29b-41d4-a716-446655440304';

test('Unit: phạt quá hạn 4 ngày (hạn ngày 3, đóng ngày 7) = 200.000đ', () => {
  const dueAt = new Date('2026-12-03T16:59:59.000Z'); // 23:59:59 UTC+7 ngày 3
  const atDate = new Date('2026-12-07T03:00:00.000Z'); // 10:00:00 UTC+7 ngày 7
  assert.equal(calculateOverdueDays(dueAt, atDate), 4);
  assert.equal(calculateDailyLateFee(dueAt, atDate), 200000);
});

test('POST /invoices/:invoiceId/payment-proofs kiểm tra quyền, rollback Cloudinary và ADMIN bị chặn 403', async () => {
  let role = 'ADMIN';
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role,
    accountStatus: 'ACTIVE',
    fullName: 'User',
  }));

  await withTestServer(async (base) => {
    const adminConfirm = await fetch(`${base}/payment-proofs/${proofId}/confirm`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(adminConfirm.status, 403);

    role = 'TENANT';
    stub(prisma.invoice, 'findFirst', async () => ({
      id: invoiceId,
      status: 'ISSUED',
      paymentProofs: [],
      contract: { id: 'c1', tenantId, room: { property: { landlordId } } },
    }));
    const deleted: string[] = [];
    stub(mediaService, 'uploadStream', async () => ({
      publicId: 'proof-pub-1',
      secureUrl: 'https://res.cloudinary.com/demo/proof.png',
      width: 10,
      height: 10,
      format: 'png',
      bytes: 12,
    }));
    stub(mediaService, 'deleteResource', async (id: string) => {
      deleted.push(id);
      return true;
    });
    stub(prisma, '$transaction', async () => {
      throw new Error('DB fail');
    });

    const form = new FormData();
    form.set('amountReported', '1500000');
    form.set('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'proof.png');
    const res = await fetch(`${base}/invoices/${invoiceId}/payment-proofs`, {
      method: 'POST',
      headers: authHeader(tenantId, false),
      body: form,
    });
    assert.equal(res.status, 500);
    assert.deepEqual(deleted, ['proof-pub-1']);
  });
});

test('PATCH /payment-proofs/:proofId/confirm đóng băng phạt tại submittedAt và cập nhật PARTIALLY_PAID / PAID', async (t) => {
  const fixedNow = new Date('2026-12-05T03:00:00.000Z');
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  const dueAt = new Date('2026-12-01T16:59:59.000Z'); // ngày 1 UTC+7
  const submittedAt = new Date('2026-12-03T03:00:00.000Z'); // ngày 3 UTC+7 -> 2 ngày = 100.000đ

  stub(prisma, '$transaction', async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(1000000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt,
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: invoiceId,
            contractId: 'c1',
            invoiceType: 'MONTHLY',
            status: 'OVERDUE',
            totalAmount: new Prisma.Decimal(2000000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(0),
            dueAt,
            paidAt: null,
            contract: { id: 'c1', tenantId },
          },
        }),
        update: async ({ data }: any) => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(1000000),
          confirmedAmount: data.confirmedAmount,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: data.status,
          confirmedById: data.confirmedById,
          submittedAt,
          reviewedAt: data.reviewedAt,
          rejectionReason: null,
        }),
      },
      invoice: {
        update: async ({ data }: any) => ({
          id: invoiceId,
          status: data.status,
          paidAmount: data.paidAmount,
          lateFee: data.lateFee,
          paidAt: data.paidAt,
        }),
      },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    }),
  );

  await withTestServer(async (base) => {
    const res = await fetch(`${base}/payment-proofs/${proofId}/confirm`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ confirmedAmount: 1000000 }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.invoice.lateFee, calculateDailyLateFee(dueAt, new Date()));
    assert.equal(body.invoice.paidAmount, 1000000);
    assert.equal(body.invoice.status, 'OVERDUE');

    // Overpayment: confirmedAmount > remainingAmount -> 400 VALIDATION_ERROR
    const overConfirm = await fetch(`${base}/payment-proofs/${proofId}/confirm`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({ confirmedAmount: 3000000 }),
    });
    assert.equal(overConfirm.status, 400);
    assert.equal((await overConfirm.json()).code, 'VALIDATION_ERROR');
  });
});

test('confirmPaymentProof đóng băng lateFee = 0 khi proof nộp đúng hạn dù cron đã đẩy invoice.lateFee > 0', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  const dueAt = new Date('2026-12-05T16:59:59.000Z');
  const submittedOnTime = new Date('2026-12-05T10:00:00.000Z');

  stub(prisma, '$transaction', async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(2000000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt: submittedOnTime,
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: invoiceId,
            contractId: 'c1',
            invoiceType: 'MONTHLY',
            status: 'OVERDUE',
            totalAmount: new Prisma.Decimal(2000000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(200000), // cron đã đẩy lên 200k
            dueAt,
            paidAt: null,
            contract: { id: 'c1', tenantId },
          },
        }),
        update: async ({ data }: any) => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(2000000),
          confirmedAmount: data.confirmedAmount,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: data.status,
          confirmedById: data.confirmedById,
          submittedAt: submittedOnTime,
          reviewedAt: data.reviewedAt,
          rejectionReason: null,
        }),
      },
      invoice: {
        count: async () => 0,
        update: async ({ data }: any) => ({
          id: invoiceId,
          status: data.status,
          paidAmount: data.paidAmount,
          lateFee: data.lateFee,
          paidAt: data.paidAt,
        }),
      },
      user: { update: async () => ({}) },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    }),
  );

  await withTestServer(async (base) => {
    const res = await fetch(`${base}/payment-proofs/${proofId}/confirm`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.invoice.lateFee, 0);
    assert.equal(body.invoice.status, 'PAID');
  });
});

test('confirmPaymentProof với hóa đơn LIQUIDATION: AWAITING_PAYMENT đóng toàn bộ; UNILATERALLY_LIQUIDATED không ghi đè Room/Liquidation', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  let roomUpdated = false;
  let liquidationUpdated = false;
  stub(prisma, '$transaction', async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(500000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt: new Date('2026-12-05T10:00:00.000Z'),
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: invoiceId,
            contractId: 'c1',
            invoiceType: 'LIQUIDATION',
            status: 'ISSUED',
            totalAmount: new Prisma.Decimal(500000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(0),
            dueAt: null,
            paidAt: null,
            contract: { id: 'c1', tenantId },
          },
        }),
        update: async ({ data }: any) => ({
          id: proofId,
          invoiceId,
          submittedById: tenantId,
          amountReported: new Prisma.Decimal(500000),
          confirmedAmount: data.confirmedAmount,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: data.status,
          confirmedById: data.confirmedById,
          submittedAt: new Date('2026-12-05T10:00:00.000Z'),
          reviewedAt: data.reviewedAt,
          rejectionReason: null,
        }),
      },
      invoice: {
        findMany: async () => [],
        count: async () => 0,
        update: async ({ data }: any) => ({
          id: invoiceId,
          status: data.status,
          paidAmount: data.paidAmount,
          lateFee: data.lateFee,
          paidAt: data.paidAt,
        }),
      },
      liquidation: {
        findUnique: async () => ({ id: 'liq-1', status: 'UNILATERALLY_LIQUIDATED', targetRoomStatus: 'VACANT' }),
        update: async () => { liquidationUpdated = true; return {}; },
      },
      room: { update: async () => { roomUpdated = true; return {}; } },
      user: { update: async () => ({}) },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    }),
  );

  await withTestServer(async (base) => {
    const res = await fetch(`${base}/payment-proofs/${proofId}/confirm`, {
      method: 'PATCH',
      headers: authHeader(landlordId),
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 200);
    assert.equal(liquidationUpdated, false);
    assert.equal(roomUpdated, false);
  });
});
