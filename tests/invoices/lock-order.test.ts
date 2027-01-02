import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';

import {
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  PAYMENT_PROOF_STATUS,
} from '../../src/common/constants/billing.constants';
import { LIQUIDATION_STATUS } from '../../src/common/constants/contract-lifecycle.constants';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { confirmPaymentProof } from '../../src/modules/invoice-payments/invoice-payment.service';
import {
  createInvoiceService,
  type InvoiceServiceDeps,
} from '../../src/modules/invoices/invoice.service';
import type { InvoiceLifecycleRow } from '../../src/modules/invoices/invoice.types';

const landlordId = '550e8400-e29b-41d4-a716-446655449101';
const tenantId = '550e8400-e29b-41d4-a716-446655449102';
const roomId = '550e8400-e29b-41d4-a716-446655449103';
const contractId = '550e8400-e29b-41d4-a716-446655449104';
const otherContractId = '550e8400-e29b-41d4-a716-446655449105';
const invoiceId = '550e8400-e29b-41d4-a716-446655449106';
const proofId = '550e8400-e29b-41d4-a716-446655449107';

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

function makeLifecycleInvoice(overrides: Partial<InvoiceLifecycleRow> = {}): InvoiceLifecycleRow {
  return {
    id: invoiceId,
    contractId,
    adjustsInvoiceId: null,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: new Date('2026-04-01T00:00:00.000Z'),
    status: INVOICE_STATUS.ISSUED,
    baseAmount: new Prisma.Decimal('3000000.00'),
    oldDebt: new Prisma.Decimal('0.00'),
    totalAmount: new Prisma.Decimal('3000000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    lateFee: new Prisma.Decimal('0.00'),
    isWaterEstimated: false,
    cancelledReason: null,
    dueAt: new Date('2026-04-10T00:00:00.000Z'),
    issuedAt: new Date('2026-04-02T00:00:00.000Z'),
    paidAt: null,
    createdAt: new Date('2026-04-02T00:00:00.000Z'),
    updatedAt: new Date('2026-04-02T00:00:00.000Z'),
    items: [
      {
        id: 'item-1',
        invoiceId,
        itemType: INVOICE_ITEM_TYPE.RENT,
        description: 'Tiền phòng tháng 2026-04',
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
        meterType: METER_TYPE.ELECTRICITY,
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
      room: {
        id: roomId,
        roomCode: 'P101',
        property: {
          id: '550e8400-e29b-41d4-a716-446655449108',
          landlordId,
        },
      },
      contractResidents: [],
    },
    ...overrides,
  };
}

function makeInvoiceDeps(overrides: Record<string, unknown> = {}): InvoiceServiceDeps {
  return {
    runInTransaction: async (fn: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      fn({} as Prisma.TransactionClient),
    lockContractRow: async () => {},
    lockInvoiceRow: async () => {},
    findContractForMeterReading: async () => null,
    findRoomForMeterReadingAccess: async () => null,
    findPreviousMeterReading: async () => null,
    findExistingMeterReadingOnInvoice: async () => null,
    findMeterReadingsOnInvoice: async () => [],
    findActiveMonthlyInvoiceForMonth: async () => null,
    createDraftMonthlyInvoice: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
    createAdjustmentDraftInvoice: async () => ({ id: invoiceId }),
    findInvoiceByIdForContract: async () => null,
    findInvoiceWithDetailsById: async () => null,
    findInvoiceItemsByInvoiceId: async () => [],
    findInvoiceForLifecycle: async () => makeLifecycleInvoice(),
    findInvoicesForActor: async () => ({ items: [], totalItems: 0 }),
    countBlockingPaymentProofs: async () => 0,
    markInvoiceIssued: async () => {},
    markInvoiceCancelled: async () => {},
    findBillableRepairTickets: async () => [],
    markRepairTicketsBilled: async () => {},
    releaseRepairTicketsForInvoice: async () => 0,
    replaceInvoiceItemsAndUpdateTotals: async () => {},
    upsertMeterReading: async () => ({}) as never,
    findRoomMeterReadings: async () => ({ items: [], totalItems: 0 }),
    uploadPhoto: async () => ({ secureUrl: 'https://x', publicId: 'x' }),
    rollbackPhoto: async () => {},
    recordAuditLog: async () => ({}) as never,
    createNotification: async () => ({}) as never,
    createNotificationsBatch: async () => ({ count: 0 }),
    ...overrides,
  } as InvoiceServiceDeps;
}

function makeProofRow(overrides: Record<string, unknown> = {}) {
  const invoiceOverrides = (overrides.invoice as Record<string, unknown> | undefined) ?? {};
  return {
    id: proofId,
    invoiceId,
    submittedById: tenantId,
    amountReported: new Prisma.Decimal('1000000.00'),
    confirmedAmount: null,
    proofUrl: 'https://res.cloudinary.com/demo/p.png',
    status: PAYMENT_PROOF_STATUS.PENDING,
    confirmedById: null,
    submittedAt: new Date('2026-04-05T03:00:00.000Z'),
    reviewedAt: null,
    rejectionReason: null,
    ...overrides,
    invoice: {
      id: invoiceId,
      contractId,
      invoiceType: INVOICE_TYPE.LIQUIDATION,
      status: INVOICE_STATUS.ISSUED,
      totalAmount: new Prisma.Decimal('1000000.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      lateFee: new Prisma.Decimal('0.00'),
      dueAt: new Date('2026-04-10T00:00:00.000Z'),
      paidAt: null,
      contract: { id: contractId, tenantId, roomId },
      ...invoiceOverrides,
    },
  };
}

function stubConfirmTransaction(
  proofSequence: Array<ReturnType<typeof makeProofRow>>,
  lockOrder: string[],
) {
  let readCount = 0;
  stub(prisma, '$transaction', async (work: (tx: any) => Promise<any>) =>
    work({
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM rooms')) lockOrder.push('room');
        else if (sql.includes('FROM contracts')) lockOrder.push('contract');
        else if (sql.includes('FROM invoices')) lockOrder.push('invoice');
        else lockOrder.push(`unknown:${sql.trim()}`);
        return [];
      },
      invoicePaymentProof: {
        findFirst: async () => {
          const row = proofSequence[Math.min(readCount, proofSequence.length - 1)];
          readCount += 1;
          return row;
        },
        update: async ({ data }: any) => ({
          ...proofSequence[0],
          status: data.status,
          confirmedAmount: data.confirmedAmount,
          confirmedById: data.confirmedById,
          reviewedAt: data.reviewedAt,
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
        findMany: async () => [],
        count: async () => 0,
      },
      liquidation: {
        findUnique: async () => ({
          id: 'liq-1',
          status: LIQUIDATION_STATUS.AWAITING_PAYMENT,
          targetRoomStatus: 'AVAILABLE',
        }),
        update: async () => ({}),
      },
      contract: {
        update: async () => ({ roomId, rentalRequestId: null }),
      },
      contractResident: {
        updateMany: async () => ({ count: 0 }),
      },
      terminationNotice: {
        updateMany: async () => ({ count: 0 }),
      },
      room: {
        update: async () => ({}),
      },
      user: {
        update: async () => ({}),
      },
      auditLog: {
        create: async () => ({}),
      },
      notification: {
        createMany: async () => ({ count: 1 }),
      },
    }),
  );
}

test('cancelInvoice acquires locks in exact order rooms -> contracts -> invoices', async () => {
  const lockOrder: string[] = [];
  let state = makeLifecycleInvoice({ status: INVOICE_STATUS.ISSUED });

  const service = createInvoiceService(
    makeInvoiceDeps({
      lockHoldRoom: async (_tx: Prisma.TransactionClient, id: string) => {
        assert.equal(id, roomId);
        lockOrder.push('room');
      },
      lockHoldContract: async (_tx: Prisma.TransactionClient, id: string) => {
        assert.equal(id, contractId);
        lockOrder.push('contract');
      },
      lockInvoiceRow: async (_tx: Prisma.TransactionClient, id: string) => {
        assert.equal(id, invoiceId);
        lockOrder.push('invoice');
      },
      findInvoiceForLifecycle: async () => state,
      markInvoiceCancelled: async (_tx: Prisma.TransactionClient, _id: string, reason: string) => {
        state = { ...state, status: INVOICE_STATUS.CANCELLED, cancelledReason: reason };
      },
    }),
  );

  const result = await service.cancelInvoice(
    { id: landlordId, role: 'LANDLORD' },
    invoiceId,
    { cancelledReason: 'Sai thông tin' },
  );

  assert.equal(result.status, INVOICE_STATUS.CANCELLED);
  assert.deepEqual(lockOrder, ['room', 'contract', 'invoice']);
});

test('cancelInvoice throws 409 when contractId changes after re-read inside transaction', async () => {
  const lockOrder: string[] = [];
  let reads = 0;

  const service = createInvoiceService(
    makeInvoiceDeps({
      lockHoldRoom: async () => {
        lockOrder.push('room');
      },
      lockHoldContract: async () => {
        lockOrder.push('contract');
      },
      lockInvoiceRow: async () => {
        lockOrder.push('invoice');
      },
      findInvoiceForLifecycle: async () => {
        reads += 1;
        if (reads === 1) {
          return makeLifecycleInvoice({ contractId });
        }
        return makeLifecycleInvoice({
          contractId: otherContractId,
          contract: {
            id: otherContractId,
            tenantId,
            room: {
              id: roomId,
              roomCode: 'P101',
              property: {
                id: '550e8400-e29b-41d4-a716-446655449108',
                landlordId,
              },
            },
            contractResidents: [],
          },
        });
      },
    }),
  );

  await assert.rejects(
    () =>
      service.cancelInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
        cancelledReason: 'Thử hủy khi contractId đổi',
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_CONFLICT',
  );
  assert.deepEqual(lockOrder, ['room', 'contract', 'invoice']);
});

test('confirmPaymentProof on LIQUIDATION invoice acquires locks in exact order rooms -> contracts -> invoices', async () => {
  const lockOrder: string[] = [];
  stubConfirmTransaction([makeProofRow()], lockOrder);

  const result = await confirmPaymentProof(landlordId, proofId, null);
  assert.equal(result.invoice.status, INVOICE_STATUS.PAID);
  assert.deepEqual(lockOrder, ['room', 'contract', 'invoice']);
});

test('confirmPaymentProof on MONTHLY invoice only acquires invoice lock', async () => {
  const lockOrder: string[] = [];
  stubConfirmTransaction(
    [
      makeProofRow({
        invoice: {
          id: invoiceId,
          contractId,
          invoiceType: INVOICE_TYPE.MONTHLY,
          status: INVOICE_STATUS.ISSUED,
          totalAmount: new Prisma.Decimal('1000000.00'),
          paidAmount: new Prisma.Decimal('0.00'),
          lateFee: new Prisma.Decimal('0.00'),
          dueAt: new Date('2026-04-10T00:00:00.000Z'),
          paidAt: null,
          contract: { id: contractId, tenantId, roomId },
        },
      }),
    ],
    lockOrder,
  );

  const result = await confirmPaymentProof(landlordId, proofId, null);
  assert.equal(result.invoice.status, INVOICE_STATUS.PAID);
  assert.deepEqual(lockOrder, ['invoice']);
});

test('confirmPaymentProof throws 409 if contractId changes after re-read inside transaction', async () => {
  const lockOrder: string[] = [];
  stubConfirmTransaction(
    [
      makeProofRow(),
      makeProofRow({
        invoice: {
          contractId: otherContractId,
          contract: { id: otherContractId, tenantId, roomId },
        },
      }),
    ],
    lockOrder,
  );

  await assert.rejects(
    () => confirmPaymentProof(landlordId, proofId, null),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'PAYMENT_PROOF_CONFLICT',
  );
  assert.deepEqual(lockOrder, ['room', 'contract', 'invoice']);
});

test('confirmPaymentProof throws 409 if invoiceType changes to LIQUIDATION after re-read inside transaction', async () => {
  const lockOrder: string[] = [];
  stubConfirmTransaction(
    [
      makeProofRow({
        invoice: {
          invoiceType: INVOICE_TYPE.MONTHLY,
        },
      }),
      makeProofRow({
        invoice: {
          invoiceType: INVOICE_TYPE.LIQUIDATION,
        },
      }),
    ],
    lockOrder,
  );

  await assert.rejects(
    () => confirmPaymentProof(landlordId, proofId, null),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'PAYMENT_PROOF_CONFLICT',
  );
  assert.deepEqual(lockOrder, ['invoice']);
});
