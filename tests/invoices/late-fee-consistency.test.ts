import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { getStartOfVietnamDay } from '../../src/common/utils/billing.util';
import { prisma } from '../../src/infrastructure/database/prisma';
import { closeLiquidationContractAndRoom } from '../../src/modules/invoice-payments/invoice-payment.repository';
import { confirmPaymentProof } from '../../src/modules/invoice-payments/invoice-payment.service';
import { closeContractAndReleaseRoom } from '../../src/modules/liquidations/liquidation.repository';

test('closeContractAndReleaseRoom persists effective lateFee and paidAmount = totalAmount + effectiveLateFee', async () => {
  // dueAt: 2026-10-01 23:59:59+07:00, now: 2026-10-10 15:00:00+07:00 -> 9 overdue days * 50,000 = 450,000
  const dueAt = new Date('2026-10-01T23:59:59+07:00');
  const now = new Date('2026-10-10T15:00:00+07:00');
  const invoiceUpdates: Array<{ id: string; data: any }> = [];
  let userUpdateCalled = false;

  const tx: any = {
    $queryRaw: async () => [],
    contract: {
      findUnique: async () => ({ status: 'ACTIVE', tenantId: 'tenant-1', rentalRequestId: null }),
      update: async () => ({ tenantId: 'tenant-1', rentalRequestId: null }),
    },
    contractResident: { updateMany: async () => ({ count: 0 }) },
    room: { update: async () => ({}) },
    terminationNotice: { updateMany: async () => ({ count: 0 }) },
    invoice: {
      findMany: async () => [
        {
          id: 'inv-open-1',
          status: 'OVERDUE',
          dueAt,
          totalAmount: new Prisma.Decimal(3_000_000),
          lateFee: new Prisma.Decimal(200_000),
        },
      ],
      update: async ({ where, data }: any) => {
        invoiceUpdates.push({ id: where.id, data });
        return {};
      },
      count: async () => 0,
    },
    auditLog: { create: async () => ({}) },
    user: {
      update: async () => {
        userUpdateCalled = true;
        return {};
      },
    },
  };

  await closeContractAndReleaseRoom(tx, 'contract-1', 'room-1', 'VACANT', now, {
    closeOldInvoices: true,
    actorId: 'landlord-1',
  });

  assert.equal(invoiceUpdates.length, 1);
  assert.equal(invoiceUpdates[0]!.id, 'inv-open-1');
  assert.equal(invoiceUpdates[0]!.data.status, 'PAID');
  assert.equal(new Prisma.Decimal(invoiceUpdates[0]!.data.lateFee).toNumber(), 450_000);
  assert.equal(new Prisma.Decimal(invoiceUpdates[0]!.data.paidAmount).toNumber(), 3_450_000);
  assert.equal(userUpdateCalled, true);
});

test('closeLiquidationContractAndRoom persists effective lateFee and paidAmount = totalAmount + effectiveLateFee', async () => {
  const dueAt = new Date('2026-10-01T23:59:59+07:00');
  const now = new Date('2026-10-10T15:00:00+07:00');
  const invoiceUpdates: Array<{ id: string; data: any }> = [];

  const tx: any = {
    $queryRaw: async () => [],
    liquidation: {
      findUnique: async () => ({ id: 'liq-1', status: 'AWAITING_PAYMENT', targetRoomStatus: 'VACANT' }),
      update: async () => ({}),
    },
    contract: {
      update: async () => ({ roomId: 'room-1', rentalRequestId: null }),
    },
    contractResident: { updateMany: async () => ({ count: 0 }) },
    terminationNotice: { updateMany: async () => ({ count: 0 }) },
    room: { update: async () => ({}) },
    invoice: {
      findMany: async () => [
        {
          id: 'inv-old-1',
          status: 'ISSUED',
          dueAt,
          totalAmount: new Prisma.Decimal(3_000_000),
          lateFee: new Prisma.Decimal(200_000),
        },
      ],
      update: async ({ where, data }: any) => {
        invoiceUpdates.push({ id: where.id, data });
        return {};
      },
    },
  };

  await closeLiquidationContractAndRoom(tx, 'contract-1', now, 'inv-liq-1');

  assert.equal(invoiceUpdates.length, 1);
  assert.equal(invoiceUpdates[0]!.id, 'inv-old-1');
  assert.equal(invoiceUpdates[0]!.data.status, 'PAID');
  assert.equal(new Prisma.Decimal(invoiceUpdates[0]!.data.lateFee).toNumber(), 450_000);
  assert.equal(new Prisma.Decimal(invoiceUpdates[0]!.data.paidAmount).toNumber(), 3_450_000);
});

test('confirmPaymentProof partial confirmation preserves stored/live lateFee and never downgrades it', async (t) => {
  const dueAt = new Date('2026-10-01T23:59:59+07:00');
  const submittedAt = new Date('2026-10-03T10:00:00+07:00'); // 2 days overdue = 100,000
  const now = new Date('2026-10-10T15:00:00+07:00'); // 9 days overdue = 450,000
  t.mock.timers.enable({ apis: ['Date'], now });

  let savedInvoiceData: any = null;
  const origTx = prisma.$transaction;
  t.after(() => {
    prisma.$transaction = origTx;
  });

  (prisma as any).$transaction = async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: 'proof-1',
          invoiceId: 'inv-1',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(1_000_000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt,
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: 'inv-1',
            contractId: 'c-1',
            invoiceType: 'MONTHLY',
            status: 'OVERDUE',
            totalAmount: new Prisma.Decimal(3_000_000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(450_000),
            dueAt,
            paidAt: null,
            contract: { id: 'c-1', tenantId: 'tenant-1' },
          },
        }),
        update: async ({ data }: any) => ({
          id: 'proof-1',
          invoiceId: 'inv-1',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(1_000_000),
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
        update: async ({ data }: any) => {
          savedInvoiceData = data;
          return {
            id: 'inv-1',
            status: data.status,
            paidAmount: data.paidAmount,
            lateFee: data.lateFee,
            paidAt: data.paidAt,
          };
        },
      },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    });

  const result = await confirmPaymentProof('landlord-1', 'proof-1', new Prisma.Decimal(1_000_000));
  assert.equal(savedInvoiceData.lateFee.toNumber(), 450_000);
  assert.equal(result.invoice.lateFee, 450_000);
  assert.equal(result.invoice.status, 'OVERDUE');
});

test('confirmPaymentProof full settlement on time freezes lateFee to 0 and marks PAID', async (t) => {
  const dueAt = new Date('2026-10-05T23:59:59+07:00');
  const submittedAt = new Date('2026-10-05T10:00:00+07:00'); // on time -> fee 0
  const now = new Date('2026-10-14T15:00:00+07:00'); // 9 days later, stored 450,000
  t.mock.timers.enable({ apis: ['Date'], now });

  let savedInvoiceData: any = null;
  const origTx = prisma.$transaction;
  t.after(() => {
    prisma.$transaction = origTx;
  });

  (prisma as any).$transaction = async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: 'proof-2',
          invoiceId: 'inv-2',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(3_000_000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt,
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: 'inv-2',
            contractId: 'c-1',
            invoiceType: 'MONTHLY',
            status: 'OVERDUE',
            totalAmount: new Prisma.Decimal(3_000_000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(450_000),
            dueAt,
            paidAt: null,
            contract: { id: 'c-1', tenantId: 'tenant-1' },
          },
        }),
        update: async ({ data }: any) => ({
          id: 'proof-2',
          invoiceId: 'inv-2',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(3_000_000),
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
        count: async () => 0,
        update: async ({ data }: any) => {
          savedInvoiceData = data;
          return {
            id: 'inv-2',
            status: data.status,
            paidAmount: data.paidAmount,
            lateFee: data.lateFee,
            paidAt: data.paidAt,
          };
        },
      },
      user: { update: async () => ({}) },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    });

  const result = await confirmPaymentProof('landlord-1', 'proof-2', new Prisma.Decimal(3_000_000));
  assert.equal(savedInvoiceData.lateFee.toNumber(), 0);
  assert.equal(result.invoice.lateFee, 0);
  assert.equal(result.invoice.status, 'PAID');
});

test('confirmPaymentProof same-Vietnam-day partial confirmation sets PARTIALLY_PAID, not OVERDUE', async (t) => {
  const dueAt = new Date('2026-10-10T10:00:00+07:00');
  const submittedAt = new Date('2026-10-10T12:00:00+07:00');
  const now = new Date('2026-10-10T15:00:00+07:00');
  t.mock.timers.enable({ apis: ['Date'], now });

  const origTx = prisma.$transaction;
  t.after(() => {
    prisma.$transaction = origTx;
  });

  (prisma as any).$transaction = async (work: any) =>
    work({
      $queryRaw: async () => [],
      invoicePaymentProof: {
        findFirst: async () => ({
          id: 'proof-3',
          invoiceId: 'inv-3',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(1_000_000),
          confirmedAmount: null,
          proofUrl: 'https://res.cloudinary.com/demo/p.png',
          status: 'PENDING',
          confirmedById: null,
          submittedAt,
          reviewedAt: null,
          rejectionReason: null,
          invoice: {
            id: 'inv-3',
            contractId: 'c-1',
            invoiceType: 'MONTHLY',
            status: 'ISSUED',
            totalAmount: new Prisma.Decimal(3_000_000),
            paidAmount: new Prisma.Decimal(0),
            lateFee: new Prisma.Decimal(0),
            dueAt,
            paidAt: null,
            contract: { id: 'c-1', tenantId: 'tenant-1' },
          },
        }),
        update: async ({ data }: any) => ({
          id: 'proof-3',
          invoiceId: 'inv-3',
          submittedById: 'tenant-1',
          amountReported: new Prisma.Decimal(1_000_000),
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
          id: 'inv-3',
          status: data.status,
          paidAmount: data.paidAmount,
          lateFee: data.lateFee,
          paidAt: data.paidAt,
        }),
      },
      auditLog: { create: async () => ({}) },
      notification: { createMany: async () => ({ count: 1 }) },
    });

  const result = await confirmPaymentProof('landlord-1', 'proof-3', new Prisma.Decimal(1_000_000));
  assert.equal(result.invoice.lateFee, 0);
  assert.equal(result.invoice.status, 'PARTIALLY_PAID');
});

test('closeContractAndReleaseRoom keeps hasBadDebt when another contract has unsynced past-due ISSUED invoice', async () => {
  const now = new Date('2026-10-10T15:00:00+07:00');
  const expectedStartOfVnDay = getStartOfVietnamDay(now);
  let capturedCountWhere: any = null;
  let userUpdateCalled = false;

  const tx: any = {
    $queryRaw: async () => [],
    contract: {
      findUnique: async () => ({ status: 'ACTIVE', tenantId: 'tenant-1', rentalRequestId: null }),
      update: async () => ({ tenantId: 'tenant-1', rentalRequestId: null }),
    },
    contractResident: { updateMany: async () => ({ count: 0 }) },
    room: { update: async () => ({}) },
    terminationNotice: { updateMany: async () => ({ count: 0 }) },
    invoice: {
      findMany: async () => [],
      update: async () => ({}),
      count: async ({ where }: any) => {
        capturedCountWhere = where;
        // Simulate another contract having an unsynced past-due ISSUED invoice (matches OR branch).
        const hasUnsyncedBranch =
          Array.isArray(where?.OR) &&
          where.OR.some(
            (clause: any) =>
              clause.status?.in?.includes('ISSUED') &&
              clause.status?.in?.includes('PARTIALLY_PAID') &&
              clause.dueAt?.lt instanceof Date &&
              clause.dueAt.lt.getTime() === expectedStartOfVnDay.getTime(),
          );
        return hasUnsyncedBranch ? 1 : 0;
      },
    },
    auditLog: { create: async () => ({}) },
    user: {
      update: async () => {
        userUpdateCalled = true;
        return {};
      },
    },
  };

  await closeContractAndReleaseRoom(tx, 'contract-1', 'room-1', 'VACANT', now, {
    closeOldInvoices: true,
    actorId: 'landlord-1',
  });

  assert.ok(capturedCountWhere?.OR, 'count query must check OR for OVERDUE and unsynced past-due open invoices');
  assert.equal(userUpdateCalled, false, 'hasBadDebt must not be cleared when unsynced past-due ISSUED invoice remains');
});
