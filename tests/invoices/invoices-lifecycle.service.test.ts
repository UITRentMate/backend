import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../src/common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
} from '../../src/common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import {
  createInvoiceService,
  type InvoiceServiceDeps,
} from '../../src/modules/invoices/invoice.service';
import type {
  ContractForMeterReading,
  InvoiceLifecycleRow,
} from '../../src/modules/invoices/invoice.types';
import { validateUpdateDraftInvoiceBody } from '../../src/modules/invoices/invoice.validation';

const landlordId = '550e8400-e29b-41d4-a716-446655443101';
const otherLandlordId = '550e8400-e29b-41d4-a716-446655443102';
const tenantId = '550e8400-e29b-41d4-a716-446655443103';
const coResidentId = '550e8400-e29b-41d4-a716-446655443104';
const strangerId = '550e8400-e29b-41d4-a716-446655443105';
const contractId = '550e8400-e29b-41d4-a716-446655443201';
const roomId = '550e8400-e29b-41d4-a716-446655443301';
const invoiceId = '550e8400-e29b-41d4-a716-446655443401';

function makeLifecycleInvoice(overrides: Partial<InvoiceLifecycleRow> = {}): InvoiceLifecycleRow {
  return {
    id: invoiceId,
    contractId,
    adjustsInvoiceId: null,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: new Date('2026-04-01T00:00:00.000Z'),
    status: INVOICE_STATUS.DRAFT,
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
      status: CONTRACT_STATUS.ACTIVE,
      room: {
        id: roomId,
        roomCode: 'P101',
        property: {
          id: '550e8400-e29b-41d4-a716-446655443601',
          landlordId,
        },
      },
      contractResidents: [{ userId: coResidentId }],
    },
    ...overrides,
  };
}

function makeContract(overrides: Partial<ContractForMeterReading> = {}): ContractForMeterReading {
  return {
    id: contractId,
    roomId,
    tenantId,
    status: CONTRACT_STATUS.ACTIVE,
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    activatedAt: new Date('2026-04-05T03:00:00.000Z'),
    room: {
      id: roomId,
      roomCode: 'P101',
      property: {
        id: '550e8400-e29b-41d4-a716-446655443601',
        landlordId,
      },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
    ...overrides,
  };
}

function makeDeps(overrides: Partial<InvoiceServiceDeps> = {}): InvoiceServiceDeps {
  return {
    runInTransaction: async (fn) => fn({} as Prisma.TransactionClient),
    lockHoldRoom: async () => {},
    lockHoldContract: async () => {},
    lockContractRow: async () => {},
    lockInvoiceRow: async () => {},
    findContractForMeterReading: async () => makeContract(),
    findRoomForMeterReadingAccess: async () => ({ id: roomId, activeContractId: null }),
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
  };
}

test('issueInvoice: DRAFT -> ISSUED, mặc định dueAt +7 ngày, gửi thông báo cho tenant + co-resident và ghi AuditLog', async () => {
  let state = makeLifecycleInvoice();
  const notifBatches: Array<Array<{ recipientId: string; eventType: string }>> = [];
  const auditLogs: Array<{ action: string; entityType: string }> = [];

  const service = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => state,
      markInvoiceIssued: async (_tx, _id, issuedAt, dueAt) => {
        state = {
          ...state,
          status: INVOICE_STATUS.ISSUED,
          issuedAt,
          dueAt,
        };
      },
      createNotificationsBatch: async (_tx, inputs) => {
        notifBatches.push(
          inputs.map((i) => ({ recipientId: i.recipientId, eventType: i.eventType })),
        );
        return { count: inputs.length };
      },
      recordAuditLog: async (_tx, input) => {
        auditLogs.push({ action: input.action, entityType: input.entityType });
        return {} as never;
      },
    }),
  );

  const issued = await service.issueInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {});
  assert.equal(issued.status, INVOICE_STATUS.ISSUED);
  assert.ok(issued.issuedAt);
  assert.ok(issued.dueAt);

  const diffDays = Math.round(
    (new Date(issued.dueAt).getTime() - new Date(issued.issuedAt).getTime()) / (24 * 60 * 60 * 1000),
  );
  assert.equal(diffDays, 7);

  assert.deepEqual(notifBatches[0], [
    { recipientId: tenantId, eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_ISSUED },
    { recipientId: coResidentId, eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_ISSUED },
  ]);
  assert.deepEqual(auditLogs, [
    { action: AUDIT_ACTION.INVOICE_ISSUED, entityType: AUDIT_ENTITY_TYPE.INVOICE },
  ]);
});

test('issueInvoice: chặn non-DRAFT (409), MONTHLY thiếu chỉ số điện (422), totalAmount <= 0 (422)', async () => {
  const nonDraft = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => makeLifecycleInvoice({ status: INVOICE_STATUS.ISSUED }),
    }),
  );
  await assert.rejects(
    () => nonDraft.issueInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {}),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVALID_INVOICE_STATUS',
  );

  const missingElec = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => makeLifecycleInvoice({ meterReadings: [] }),
    }),
  );
  await assert.rejects(
    () => missingElec.issueInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {}),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 422 &&
      err.code === 'ELECTRICITY_READING_REQUIRED',
  );

  const zeroTotal = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () =>
        makeLifecycleInvoice({ totalAmount: new Prisma.Decimal('0.00'), items: [] }),
    }),
  );
  await assert.rejects(
    () => zeroTotal.issueInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {}),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_INVOICE_TOTAL',
  );
});

test('cancelInvoice: DRAFT (không báo tenant, nhả repair ticket) & ISSUED chưa thanh toán (báo tenant + co-resident)', async () => {
  let draftState = makeLifecycleInvoice({ status: INVOICE_STATUS.DRAFT });
  const draftNotifs: unknown[] = [];
  let released = 0;

  const draftService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => draftState,
      markInvoiceCancelled: async (_tx, _id, reason) => {
        draftState = { ...draftState, status: INVOICE_STATUS.CANCELLED, cancelledReason: reason };
      },
      releaseRepairTicketsForInvoice: async () => {
        released = 2;
        return 2;
      },
      createNotificationsBatch: async (_tx, inputs) => {
        draftNotifs.push(...inputs);
        return { count: inputs.length };
      },
    }),
  );

  const cancelledDraft = await draftService.cancelInvoice(
    { id: landlordId, role: 'LANDLORD' },
    invoiceId,
    { cancelledReason: 'Nhập sai tháng' },
  );
  assert.equal(cancelledDraft.status, INVOICE_STATUS.CANCELLED);
  assert.equal(released, 2);
  assert.equal(draftNotifs.length, 0);

  let issuedState = makeLifecycleInvoice({ status: INVOICE_STATUS.ISSUED });
  const issuedNotifs: Array<{ recipientId: string; eventType: string }> = [];
  const issuedService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => issuedState,
      markInvoiceCancelled: async (_tx, _id, reason) => {
        issuedState = { ...issuedState, status: INVOICE_STATUS.CANCELLED, cancelledReason: reason };
      },
      createNotificationsBatch: async (_tx, inputs) => {
        issuedNotifs.push(
          ...inputs.map((i) => ({ recipientId: i.recipientId, eventType: i.eventType })),
        );
        return { count: inputs.length };
      },
    }),
  );

  const cancelledIssued = await issuedService.cancelInvoice(
    { id: landlordId, role: 'LANDLORD' },
    invoiceId,
    { cancelledReason: 'Sai đơn giá điện' },
  );
  assert.equal(cancelledIssued.status, INVOICE_STATUS.CANCELLED);
  assert.deepEqual(issuedNotifs, [
    { recipientId: tenantId, eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_CANCELLED },
    { recipientId: coResidentId, eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_CANCELLED },
  ]);
});

test('cancelInvoice: chặn khi paidAmount > 0, có proof PENDING/CONFIRMED, hoặc trạng thái PAID/OVERDUE/CANCELLED', async () => {
  const paidAmountService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () =>
        makeLifecycleInvoice({
          status: INVOICE_STATUS.ISSUED,
          paidAmount: new Prisma.Decimal('500000.00'),
        }),
    }),
  );
  await assert.rejects(
    () =>
      paidAmountService.cancelInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
        cancelledReason: 'Hủy',
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_HAS_PAYMENTS',
  );

  const blockingProofService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => makeLifecycleInvoice({ status: INVOICE_STATUS.ISSUED }),
      countBlockingPaymentProofs: async () => 1,
    }),
  );
  await assert.rejects(
    () =>
      blockingProofService.cancelInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
        cancelledReason: 'Hủy',
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_HAS_PAYMENTS',
  );

  for (const status of [
    INVOICE_STATUS.PARTIALLY_PAID,
    INVOICE_STATUS.PAID,
    INVOICE_STATUS.OVERDUE,
    INVOICE_STATUS.CANCELLED,
  ]) {
    const svc = createInvoiceService(
      makeDeps({
        findInvoiceForLifecycle: async () => makeLifecycleInvoice({ status }),
      }),
    );
    await assert.rejects(
      () =>
        svc.cancelInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
          cancelledReason: 'Hủy',
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_NOT_CANCELLABLE',
    );
  }
});

test('getInvoiceDetail: TENANT & co-resident xem được ISSUED, bị 404 với DRAFT hoặc người lạ', async () => {
  const draftService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => makeLifecycleInvoice({ status: INVOICE_STATUS.DRAFT }),
    }),
  );

  const landlordView = await draftService.getInvoiceDetail(
    { id: landlordId, role: 'LANDLORD' },
    invoiceId,
  );
  assert.equal(landlordView.status, INVOICE_STATUS.DRAFT);

  await assert.rejects(
    () => draftService.getInvoiceDetail({ id: tenantId, role: 'TENANT' }, invoiceId),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );

  const issuedService = createInvoiceService(
    makeDeps({
      findInvoiceForLifecycle: async () => makeLifecycleInvoice({ status: INVOICE_STATUS.ISSUED }),
    }),
  );

  const coResView = await issuedService.getInvoiceDetail(
    { id: coResidentId, role: 'TENANT' },
    invoiceId,
  );
  assert.equal(coResView.remainingAmount, 3175000);

  await assert.rejects(
    () => issuedService.getInvoiceDetail({ id: strangerId, role: 'TENANT' }, invoiceId),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );

  await assert.rejects(
    () => issuedService.getInvoiceDetail({ id: otherLandlordId, role: 'LANDLORD' }, invoiceId),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );
});

test('Phase 2 review fixes: PUT bỏ REPAIR nhả RepairTicket, recordMeterReading chặn trước activatedAt, PUT cấm OLD_DEBT', async () => {
  let releasedForInvoice: string | null = null;
  const service = createInvoiceService(
    makeDeps({
      findInvoiceWithDetailsById: async () => ({
        ...makeLifecycleInvoice(),
        contract: { room: { property: { landlordId } } },
      }),
      releaseRepairTicketsForInvoice: async (_tx, id) => {
        releasedForInvoice = id;
        return 1;
      },
    }),
  );

  await service.updateDraftInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
    items: [
      {
        itemType: INVOICE_ITEM_TYPE.RENT,
        description: 'Tiền phòng',
        quantity: 1,
        unitPrice: 3000000,
      },
    ],
  });
  assert.equal(releasedForInvoice, invoiceId);

  await assert.rejects(
    () =>
      service.recordMeterReading(
        { id: landlordId, role: 'LANDLORD' },
        contractId,
        { billingMonth: '2026-03', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      ),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_BILLING_MONTH',
  );

  assert.throws(
    () =>
      validateUpdateDraftInvoiceBody({
        items: [
          {
            itemType: INVOICE_ITEM_TYPE.OLD_DEBT,
            description: 'Nợ cũ',
            quantity: 1,
            unitPrice: 100000,
          },
        ],
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
});

test('LIQUIDATION guard: updateDraftInvoice, issueInvoice, cancelInvoice đều chặn hóa đơn LIQUIDATION với 409', async () => {
  const liqService = createInvoiceService(
    makeDeps({
      findInvoiceWithDetailsById: async () => ({
        ...makeLifecycleInvoice({ invoiceType: INVOICE_TYPE.LIQUIDATION }),
        contract: { room: { property: { landlordId } } },
      }),
      findInvoiceForLifecycle: async () =>
        makeLifecycleInvoice({ invoiceType: INVOICE_TYPE.LIQUIDATION }),
    }),
  );

  await assert.rejects(
    () => liqService.updateDraftInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, { dueAt: null }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'LIQUIDATION_INVOICE_MANAGED_SEPARATELY',
  );

  await assert.rejects(
    () => liqService.issueInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {}),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'LIQUIDATION_INVOICE_MANAGED_SEPARATELY',
  );

  await assert.rejects(
    () =>
      liqService.cancelInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
        cancelledReason: 'Thử hủy thanh lý',
      }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'LIQUIDATION_INVOICE_MANAGED_SEPARATELY',
  );
});
