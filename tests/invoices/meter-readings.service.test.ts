import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../src/common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  METER_TYPE,
} from '../../src/common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import {
  createInvoiceService,
  type InvoiceServiceDeps,
} from '../../src/modules/invoices/invoice.service';
import type { ContractForMeterReading, MeterReadingWithInvoiceRow } from '../../src/modules/invoices/invoice.types';

const landlordId = '550e8400-e29b-41d4-a716-446655440101';
const tenantId = '550e8400-e29b-41d4-a716-446655440102';
const coResidentId = '550e8400-e29b-41d4-a716-446655440103';
const strangerId = '550e8400-e29b-41d4-a716-446655440104';
const contractId = '550e8400-e29b-41d4-a716-446655440201';
const roomId = '550e8400-e29b-41d4-a716-446655440301';
const invoiceId = '550e8400-e29b-41d4-a716-446655440401';
const readingId = '550e8400-e29b-41d4-a716-446655440501';

const fakePhoto = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function makeContract(overrides: Partial<ContractForMeterReading> = {}): ContractForMeterReading {
  return {
    id: contractId,
    roomId,
    tenantId,
    status: CONTRACT_STATUS.ACTIVE,
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    activatedAt: new Date('2026-03-01T00:00:00.000Z'),
    room: {
      id: roomId,
      roomCode: 'P101',
      property: {
        id: '550e8400-e29b-41d4-a716-446655440601',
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
    lockContractRow: async () => {},
    lockInvoiceRow: async () => {},
    findContractForMeterReading: async () => makeContract(),
    findRoomForMeterReadingAccess: async () => ({ id: roomId, activeContractId: null }),
    findPreviousMeterReading: async () => null,
    findNextMeterReading: async () => null,
    findExistingMeterReadingOnInvoice: async () => null,
    findMeterReadingsOnInvoice: async () => [],
    findActiveMonthlyInvoiceForMonth: async () => null,
    createDraftMonthlyInvoice: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
    createAdjustmentDraftInvoice: async () => ({ id: invoiceId }),
    findInvoiceByIdForContract: async () => null,
    findInvoiceWithDetailsById: async () => null,
    findInvoiceItemsByInvoiceId: async () => [],
    findInvoiceForLifecycle: async () => null,
    findInvoicesForActor: async () => ({ items: [], totalItems: 0 }),
    countBlockingPaymentProofs: async () => 0,
    markInvoiceIssued: async () => {},
    markInvoiceCancelled: async () => {},
    findBillableRepairTickets: async () => [],
    markRepairTicketsBilled: async () => {},
    releaseRepairTicketsForInvoice: async () => 0,
    replaceInvoiceItemsAndUpdateTotals: async () => {},
    upsertMeterReading: async (_tx, data): Promise<MeterReadingWithInvoiceRow> => ({
      id: readingId,
      invoiceId: data.invoiceId,
      recordedById: data.recordedById,
      meterType: data.meterType,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
      invoice: {
        contractId,
        billingMonth: new Date('2026-04-01T00:00:00.000Z'),
      },
    }),
    findRoomMeterReadings: async () => ({ items: [], totalItems: 0 }),
    uploadPhoto: async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/rentmate/meter-readings/c1/p1.png',
      publicId: 'rentmate/meter-readings/c1/p1',
    }),
    rollbackPhoto: async () => {},
    recordAuditLog: async () => ({}) as never,
    createNotification: async () => ({}) as never,
    createNotificationsBatch: async () => ({ count: 0 }),
    ...overrides,
  };
}

test('Chủ trọ, người thuê chính và người ở ghép đang ở đều ghi nhận được chỉ số; người không liên quan bị 404', async () => {
  const auditCalls: unknown[] = [];
  const notifCalls: unknown[] = [];

  const service = createInvoiceService(
    makeDeps({
      findContractForMeterReading: async (_id, actor) => {
        if (actor.id === strangerId) return null;
        return makeContract();
      },
      recordAuditLog: async (_tx, input) => {
        auditCalls.push(input);
        return {} as never;
      },
      createNotification: async (_tx, input) => {
        notifCalls.push(input);
        return {} as never;
      },
    }),
  );

  const landlordRes = await service.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
    fakePhoto,
  );
  assert.equal(landlordRes.usage, 50);
  assert.equal(landlordRes.amount, 175000);
  assert.equal(landlordRes.invoiceId, invoiceId);
  assert.equal(auditCalls.length, 1);
  assert.deepEqual(
    {
      entityType: (auditCalls[0] as { entityType: string }).entityType,
      action: (auditCalls[0] as { action: string }).action,
    },
    {
      entityType: AUDIT_ENTITY_TYPE.METER_READING,
      action: AUDIT_ACTION.METER_READING_RECORDED,
    },
  );
  assert.equal((notifCalls[0] as { recipientId: string }).recipientId, tenantId);

  const coResidentRes = await service.recordMeterReading(
    { id: coResidentId, role: 'TENANT' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.WATER, currentValue: 26 },
    fakePhoto,
  );
  assert.equal(coResidentRes.usage, 6);
  assert.equal(coResidentRes.amount, 108000);
  assert.equal((notifCalls[1] as { recipientId: string }).recipientId, landlordId);
  assert.equal(
    (notifCalls[1] as { eventType: string }).eventType,
    BILLING_NOTIFICATION_EVENT_TYPE.METER_READING_RECORDED,
  );

  await assert.rejects(
    () =>
      service.recordMeterReading(
        { id: strangerId, role: 'TENANT' },
        contractId,
        { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
        fakePhoto,
      ),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );
});

test('Lấy previousValue từ chỉ số kỳ trước (bỏ qua CANCELLED/tháng ước tính) và dùng HandoverRecord ở tháng đầu', async () => {
  const serviceWithPrior = createInvoiceService(
    makeDeps({
      findPreviousMeterReading: async () => ({
        currentValue: new Prisma.Decimal('210.500'),
      }),
    }),
  );

  const res = await serviceWithPrior.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-06', meterType: METER_TYPE.WATER, currentValue: 215.5 },
    fakePhoto,
  );
  assert.equal(res.meterReading.previousValue, 210.5);
  assert.equal(res.usage, 5);
  assert.equal(res.amount, 90000);
});

test('Chỉ số mới nhỏ hơn kỳ trước trả 422 và không upload ảnh lên Cloudinary', async () => {
  let uploaded = false;
  const service = createInvoiceService(
    makeDeps({
      uploadPhoto: async () => {
        uploaded = true;
        return { secureUrl: 'https://x', publicId: 'x' };
      },
    }),
  );

  await assert.rejects(
    () =>
      service.recordMeterReading(
        { id: landlordId, role: 'LANDLORD' },
        contractId,
        { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 99 },
        fakePhoto,
      ),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 422 &&
      err.code === 'METER_READING_REGRESSION',
  );
  assert.equal(uploaded, false);
});

test('Hóa đơn tháng đã phát hành (ISSUED/PAID/OVERDUE) hoặc hợp đồng không ACTIVE trả 409', async () => {
  const issuedService = createInvoiceService(
    makeDeps({
      findActiveMonthlyInvoiceForMonth: async () => ({
        id: invoiceId,
        status: INVOICE_STATUS.ISSUED,
      }),
    }),
  );

  await assert.rejects(
    () =>
      issuedService.recordMeterReading(
        { id: landlordId, role: 'LANDLORD' },
        contractId,
        { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
        fakePhoto,
      ),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'INVOICE_ALREADY_ISSUED',
  );

  const inactiveContractService = createInvoiceService(
    makeDeps({
      findContractForMeterReading: async () =>
        makeContract({ status: CONTRACT_STATUS.TERMINATED }),
    }),
  );

  await assert.rejects(
    () =>
      inactiveContractService.recordMeterReading(
        { id: landlordId, role: 'LANDLORD' },
        contractId,
        { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
        fakePhoto,
      ),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'INVALID_CONTRACT_STATUS',
  );
});

test('Rollback ảnh Cloudinary khi giao dịch CSDL thất bại', async () => {
  const rolledBack: string[] = [];
  const service = createInvoiceService(
    makeDeps({
      upsertMeterReading: async () => {
        throw new Error('DB_FAILURE');
      },
      rollbackPhoto: async (publicId) => {
        rolledBack.push(publicId);
      },
    }),
  );

  await assert.rejects(
    () =>
      service.recordMeterReading(
        { id: landlordId, role: 'LANDLORD' },
        contractId,
        { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
        fakePhoto,
      ),
    /DB_FAILURE/,
  );

  assert.deepEqual(rolledBack, ['rentmate/meter-readings/c1/p1']);
});

test('listRoomMeterReadings kiểm tra Anti-IDOR 404 và trả phân trang đúng chuẩn', async () => {
  const service = createInvoiceService(
    makeDeps({
      findRoomForMeterReadingAccess: async (_roomId, actor) =>
        actor.id === strangerId ? null : { id: roomId, activeContractId: null },
      findRoomMeterReadings: async () => ({
        items: [
          {
            id: readingId,
            invoiceId,
            recordedById: landlordId,
            meterType: METER_TYPE.ELECTRICITY,
            previousValue: new Prisma.Decimal('100.000'),
            currentValue: new Prisma.Decimal('150.000'),
            unitPrice: new Prisma.Decimal('3500.00'),
            photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/p1.png',
            recordedAt: new Date('2026-04-02T10:00:00.000Z'),
            invoice: {
              contractId,
              billingMonth: new Date('2026-04-01T00:00:00.000Z'),
            },
          },
        ],
        totalItems: 1,
      }),
    }),
  );

  const list = await service.listRoomMeterReadings(
    { id: landlordId, role: 'LANDLORD' },
    roomId,
    { page: 1, limit: 20 },
  );
  assert.equal(list.items.length, 1);
  assert.equal(list.items[0].usage, 50);
  assert.deepEqual(list.pagination, {
    page: 1,
    limit: 20,
    totalItems: 1,
    totalPages: 1,
  });

  await assert.rejects(
    () =>
      service.listRoomMeterReadings(
        { id: strangerId, role: 'TENANT' },
        roomId,
        { page: 1, limit: 20 },
      ),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );
});

test('P1: ghi nhận WATER trên DRAFT đã có WATER_ESTIMATED thay bằng WATER thật, isWaterEstimated=false và tính lại totalAmount', async () => {
  let replacedItems: Array<{ itemType: string; amount: Prisma.Decimal }> = [];
  let updatedTotals: { baseAmount?: Prisma.Decimal; totalAmount?: Prisma.Decimal; isWaterEstimated?: boolean } = {};

  const service = createInvoiceService(
    makeDeps({
      findActiveMonthlyInvoiceForMonth: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
      findInvoiceItemsByInvoiceId: async () => [
        {
          id: 'i1',
          invoiceId,
          itemType: INVOICE_ITEM_TYPE.RENT,
          description: 'Tiền phòng',
          quantity: new Prisma.Decimal('1.000'),
          unitPrice: new Prisma.Decimal('3000000.00'),
          amount: new Prisma.Decimal('3000000.00'),
          reason: null,
          evidenceUrl: null,
        },
        {
          id: 'i2',
          invoiceId,
          itemType: INVOICE_ITEM_TYPE.WATER_ESTIMATED,
          description: 'Nước khoán',
          quantity: new Prisma.Decimal('5.000'),
          unitPrice: new Prisma.Decimal('18000.00'),
          amount: new Prisma.Decimal('90000.00'),
          reason: null,
          evidenceUrl: null,
        },
      ],
      replaceInvoiceItemsAndUpdateTotals: async (_tx, _id, items, updates) => {
        replacedItems = items;
        updatedTotals = updates;
      },
    }),
  );

  // Handover waterW0 = 20, currentValue = 28 -> usage = 8 * 18,000 = 144,000
  await service.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.WATER, currentValue: 28 },
    fakePhoto,
  );

  assert.deepEqual(
    replacedItems.map((i) => i.itemType),
    [INVOICE_ITEM_TYPE.RENT, INVOICE_ITEM_TYPE.WATER],
  );
  assert.equal(updatedTotals.isWaterEstimated, false);
  assert.equal(updatedTotals.baseAmount?.toNumber(), 3_144_000);
  assert.equal(updatedTotals.totalAmount?.toNumber(), 3_144_000);
});

test('P1: cập nhật ELECTRICITY trên DRAFT đã có items tính lại tiền điện & totalAmount; DRAFT rỗng không tự tạo items', async () => {
  let replacedItems: Array<{ itemType: string; amount: Prisma.Decimal }> = [];
  let updatedTotals: { baseAmount?: Prisma.Decimal; totalAmount?: Prisma.Decimal; isWaterEstimated?: boolean } = {};

  const populatedService = createInvoiceService(
    makeDeps({
      findActiveMonthlyInvoiceForMonth: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
      findInvoiceItemsByInvoiceId: async () => [
        {
          id: 'i1',
          invoiceId,
          itemType: INVOICE_ITEM_TYPE.RENT,
          description: 'Tiền phòng',
          quantity: new Prisma.Decimal('1.000'),
          unitPrice: new Prisma.Decimal('3000000.00'),
          amount: new Prisma.Decimal('3000000.00'),
          reason: null,
          evidenceUrl: null,
        },
        {
          id: 'i2',
          invoiceId,
          itemType: INVOICE_ITEM_TYPE.ELECTRICITY,
          description: 'Tiền điện cũ',
          quantity: new Prisma.Decimal('10.000'),
          unitPrice: new Prisma.Decimal('3500.00'),
          amount: new Prisma.Decimal('35000.00'),
          reason: null,
          evidenceUrl: null,
        },
      ],
      replaceInvoiceItemsAndUpdateTotals: async (_tx, _id, items, updates) => {
        replacedItems = items;
        updatedTotals = updates;
      },
    }),
  );

  // Handover electricityE0 = 100, currentValue = 160 -> usage = 60 * 3500 = 210,000
  await populatedService.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 160 },
    fakePhoto,
  );
  assert.deepEqual(
    replacedItems.map((i) => i.itemType),
    [INVOICE_ITEM_TYPE.RENT, INVOICE_ITEM_TYPE.ELECTRICITY],
  );
  assert.equal(updatedTotals.baseAmount?.toNumber(), 3_210_000);
  assert.equal(updatedTotals.totalAmount?.toNumber(), 3_210_000);

  let replaceCalledForEmpty = false;
  const emptyDraftService = createInvoiceService(
    makeDeps({
      findActiveMonthlyInvoiceForMonth: async () => null,
      findInvoiceItemsByInvoiceId: async () => [],
      replaceInvoiceItemsAndUpdateTotals: async () => {
        replaceCalledForEmpty = true;
      },
    }),
  );
  await emptyDraftService.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 160 },
    fakePhoto,
  );
  assert.equal(replaceCalledForEmpty, false);
});
