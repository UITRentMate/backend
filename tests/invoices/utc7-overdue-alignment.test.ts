import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import { INVOICE_STATUS, INVOICE_TYPE } from '../../src/common/constants/billing.constants';
import { ApiError } from '../../src/common/errors/api-error';
import { getStartOfVietnamDay } from '../../src/common/utils/billing.util';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  AssistantToolCollector,
  createTenantToolExecutor,
} from '../../src/modules/ai/assistant.tools';
import { findContractForRenewalTx } from '../../src/modules/contract-renewals/contract-renewal.repository';
import { LandlordDashboardRepository } from '../../src/modules/landlord-dashboard/landlord-dashboard.repository';
import { validateCreateRentalRequest } from '../../src/modules/rental-requests/rental-request.validation';

const TENANT_ID = '550e8400-e29b-41d4-a716-446655440010';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440020';
const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440030';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440040';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]): void {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

describe('BE-177 Task 3: AI get_my_invoices UTC+7 & DRAFT exclusion', () => {
  test('explicitly passing status: DRAFT returns zero invoices and never leaks DRAFT', async () => {
    let findManyCalled = false;
    const mockDb = {
      contract: {
        findMany: async () => [{ id: CONTRACT_ID }],
      },
      invoice: {
        findMany: async () => {
          findManyCalled = true;
          return [
            {
              id: 'inv-draft',
              invoiceType: INVOICE_TYPE.MONTHLY,
              billingMonth: new Date('2026-11-01T00:00:00.000Z'),
              status: INVOICE_STATUS.DRAFT,
              baseAmount: 3_000_000,
              oldDebt: 0,
              totalAmount: 3_000_000,
              paidAmount: 0,
              lateFee: 0,
              dueAt: new Date('2026-11-10T10:00:00+07:00'),
              paidAt: null,
              contract: { room: { roomCode: 'P101', property: { name: 'Nhà A' } } },
            },
          ];
        },
      },
    } as unknown as typeof prisma;

    const executeTool = createTenantToolExecutor({
      user: { id: TENANT_ID, role: 'TENANT', fullName: 'Tenant', accountStatus: 'ACTIVE' },
      collector: new AssistantToolCollector(),
      db: mockDb,
    });

    const result = await executeTool('get_my_invoices', { status: 'DRAFT' });
    assert.equal(result.ok, true);
    assert.equal(findManyCalled, false);
    assert.deepEqual(result.invoices, []);
    assert.equal((result.summary as Record<string, unknown>).totalCount, 0);
  });

  test('computes live effectiveLateFee (450_000) and overdueCount=1 for open past-due ISSUED invoice', async (t) => {
    const now = new Date('2026-11-20T15:00:00+07:00');
    t.mock.timers.enable({ apis: ['Date'], now });

    const mockDb = {
      contract: {
        findMany: async () => [{ id: CONTRACT_ID }],
      },
      invoice: {
        findMany: async () => [
          {
            id: 'inv-overdue',
            invoiceType: INVOICE_TYPE.MONTHLY,
            billingMonth: new Date('2026-11-01T00:00:00.000Z'),
            status: INVOICE_STATUS.ISSUED,
            baseAmount: 3_000_000,
            oldDebt: 0,
            totalAmount: 3_000_000,
            paidAmount: 0,
            lateFee: 200_000,
            dueAt: new Date('2026-11-11T10:00:00+07:00'), // 9 VN days earlier -> 450_000
            paidAt: null,
            contract: { room: { roomCode: 'P101', property: { name: 'Nhà A' } } },
          },
        ],
      },
    } as unknown as typeof prisma;

    const executeTool = createTenantToolExecutor({
      user: { id: TENANT_ID, role: 'TENANT', fullName: 'Tenant', accountStatus: 'ACTIVE' },
      collector: new AssistantToolCollector(),
      db: mockDb,
    });

    const result = await executeTool('get_my_invoices', {});
    assert.equal(result.ok, true);
    const summary = result.summary as Record<string, number>;
    const invoices = result.invoices as Array<Record<string, unknown>>;

    assert.equal(summary.overdueCount, 1);
    assert.equal(summary.totalLateFee, 450_000);
    assert.equal(summary.totalBilled, 3_450_000);
    assert.equal(summary.totalRemainingDebt, 3_450_000);
    assert.equal(invoices[0].lateFee, 450_000);
    assert.equal(invoices[0].remainingAmount, 3_450_000);
    assert.equal(invoices[0].status, INVOICE_STATUS.OVERDUE);
  });

  test('same-VN-day past-time dueAt returns overdueCount=0 and lateFee=0', async (t) => {
    const now = new Date('2026-11-20T15:00:00+07:00');
    t.mock.timers.enable({ apis: ['Date'], now });

    const mockDb = {
      contract: {
        findMany: async () => [{ id: CONTRACT_ID }],
      },
      invoice: {
        findMany: async () => [
          {
            id: 'inv-same-day',
            invoiceType: INVOICE_TYPE.MONTHLY,
            billingMonth: new Date('2026-11-01T00:00:00.000Z'),
            status: INVOICE_STATUS.ISSUED,
            baseAmount: 3_000_000,
            oldDebt: 0,
            totalAmount: 3_000_000,
            paidAmount: 0,
            lateFee: 0,
            dueAt: new Date('2026-11-20T10:00:00+07:00'),
            paidAt: null,
            contract: { room: { roomCode: 'P101', property: { name: 'Nhà A' } } },
          },
        ],
      },
    } as unknown as typeof prisma;

    const executeTool = createTenantToolExecutor({
      user: { id: TENANT_ID, role: 'TENANT', fullName: 'Tenant', accountStatus: 'ACTIVE' },
      collector: new AssistantToolCollector(),
      db: mockDb,
    });

    const result = await executeTool('get_my_invoices', {});
    assert.equal(result.ok, true);
    const summary = result.summary as Record<string, number>;
    const invoices = result.invoices as Array<Record<string, unknown>>;

    assert.equal(summary.overdueCount, 0);
    assert.equal(summary.totalLateFee, 0);
    assert.equal(invoices[0].lateFee, 0);
    assert.equal(invoices[0].status, INVOICE_STATUS.ISSUED);
  });

  test('null rawArgs returns ok: false instead of throwing TypeError', async () => {
    const mockDb = {
      contract: { findMany: async () => [] },
      invoice: { findMany: async () => [] },
    } as unknown as typeof prisma;

    const executeTool = createTenantToolExecutor({
      user: { id: TENANT_ID, role: 'TENANT', fullName: 'Tenant', accountStatus: 'ACTIVE' },
      collector: new AssistantToolCollector(),
      db: mockDb,
    });

    const result = await executeTool('get_my_invoices', null as unknown as Record<string, unknown>);
    assert.equal(result.ok, false);
  });
});

describe('BE-177 Task 3: rental-request.validation UTC+7 day boundary', () => {
  test('validates desiredMoveInDate against Vietnam start-of-day near UTC/VN midnight', (t) => {
    // 2026-11-19T18:00:00.000Z === 2026-11-20T01:00:00+07:00
    t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-11-19T18:00:00.000Z') });

    const acceptedIso = validateCreateRentalRequest({
      roomId: ROOM_ID,
      desiredMoveInDate: '2026-11-20T00:00:00+07:00',
    });
    assert.equal(acceptedIso.desiredMoveInDate, '2026-11-20T00:00:00+07:00');

    const acceptedDateOnly = validateCreateRentalRequest({
      roomId: ROOM_ID,
      desiredMoveInDate: '2026-11-20',
    });
    assert.equal(acceptedDateOnly.desiredMoveInDate, '2026-11-20');

    assert.throws(
      () =>
        validateCreateRentalRequest({
          roomId: ROOM_ID,
          desiredMoveInDate: '2026-11-19T23:59:59+07:00',
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () =>
        validateCreateRentalRequest({
          roomId: ROOM_ID,
          desiredMoveInDate: '2026-11-19',
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });
});

describe('BE-177 Task 3: landlord-dashboard UTC+7 & live effectiveLateFee', () => {
  test('sums live effectiveLateFee (450_000) and 0 for same-VN-day, and queries overdueInvoicesCount with getStartOfVietnamDay(now)', async () => {
    const now = new Date('2026-11-20T15:00:00+07:00');
    const expectedBoundary = getStartOfVietnamDay(now);

    let seenOverdueWhere: Record<string, unknown> | undefined;

    stub(prisma.room, 'groupBy', (async () => []) as unknown as typeof prisma.room.groupBy);
    stub(prisma.room, 'count', (async () => 0) as typeof prisma.room.count);
    stub(prisma.contract, 'count', (async () => 0) as typeof prisma.contract.count);
    stub(prisma.viewingAppointment, 'count', (async () => 0) as typeof prisma.viewingAppointment.count);
    stub(prisma.viewingAppointment, 'findMany', (async () => []) as typeof prisma.viewingAppointment.findMany);
    stub(prisma.rentalRequest, 'count', (async () => 0) as typeof prisma.rentalRequest.count);
    stub(prisma.repairTicket, 'count', (async () => 0) as typeof prisma.repairTicket.count);
    stub(prisma.depositReceipt, 'count', (async () => 0) as typeof prisma.depositReceipt.count);
    stub(prisma.depositReceipt, 'findMany', (async () => []) as typeof prisma.depositReceipt.findMany);
    stub(prisma.invoicePaymentProof, 'count', (async () => 0) as typeof prisma.invoicePaymentProof.count);
    stub(prisma.invoicePaymentProof, 'findMany', (async () => []) as typeof prisma.invoicePaymentProof.findMany);

    stub(prisma.invoice, 'findMany', (async () => [
      {
        status: INVOICE_STATUS.ISSUED,
        dueAt: new Date('2026-11-11T10:00:00+07:00'), // 9 VN days -> 450_000
        totalAmount: 3_000_000,
        lateFee: 200_000, // stale DB value
        paidAmount: 500_000,
      },
      {
        status: INVOICE_STATUS.ISSUED,
        dueAt: new Date('2026-11-20T10:00:00+07:00'), // same VN day -> 0
        totalAmount: 2_000_000,
        lateFee: 0,
        paidAmount: 1_000_000,
      },
    ]) as unknown as typeof prisma.invoice.findMany);

    stub(prisma.invoice, 'aggregate', (async () => {
      throw new Error('revenueAggregate should use findMany + computeEffectiveLateFee, not SQL aggregate');
    }) as unknown as typeof prisma.invoice.aggregate);

    stub(prisma.invoice, 'count', (async (args?: { where?: Record<string, unknown> }) => {
      seenOverdueWhere = args?.where;
      return 1;
    }) as unknown as typeof prisma.invoice.count);

    const raw = await LandlordDashboardRepository.getDashboardAggregates({
      landlordId: LANDLORD_ID,
      propertyId: null,
      targetBillingMonth: new Date('2026-11-01T00:00:00.000Z'),
      fromStartUtc: expectedBoundary,
      toEndExclusiveUtc: new Date('2026-11-20T17:00:00.000Z'),
      now,
    });

    assert.equal(Number(raw.revenueSum.totalAmount), 5_000_000);
    assert.equal(Number(raw.revenueSum.paidAmount), 1_500_000);
    assert.equal(Number(raw.revenueSum.lateFee), 450_000);

    const orClauses = seenOverdueWhere?.OR as Array<Record<string, unknown>>;
    assert.ok(Array.isArray(orClauses));
    const unsyncedClause = orClauses.find((c) => 'dueAt' in c);
    assert.deepEqual(unsyncedClause?.dueAt, { lt: expectedBoundary });
  });
});

describe('BE-176 Task 2: contract-renewal blocks all open unpaid invoices', () => {
  test('findContractForRenewalTx queries all open unpaid invoices (ISSUED, PARTIALLY_PAID, OVERDUE) without dueAt filter', async () => {
    const now = new Date('2026-11-20T15:00:00+07:00');

    let capturedArgs: Record<string, unknown> | undefined;
    const mockTx = {
      contract: {
        findUnique: async (args: Record<string, unknown>) => {
          capturedArgs = args;
          return null;
        },
      },
    } as unknown as Parameters<typeof findContractForRenewalTx>[0];

    await findContractForRenewalTx(mockTx, CONTRACT_ID, now);

    const include = capturedArgs?.include as Record<
      string,
      { where?: { status?: { in?: string[] }; OR?: unknown; dueAt?: unknown } }
    >;
    assert.deepEqual(include?.invoices?.where, {
      status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID, INVOICE_STATUS.OVERDUE] },
    });
    assert.equal(include?.invoices?.where?.OR, undefined);
    assert.equal(include?.invoices?.where?.dueAt, undefined);
  });
});
