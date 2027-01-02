import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { AUDIT_ENTITY_TYPE } from '../../src/common/constants/admin-complaint.constants';
import {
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
  InvoiceItemRow,
  InvoiceWithDetailsRow,
  MeterReadingWithInvoiceRow,
} from '../../src/modules/invoices/invoice.types';

const landlordId = '550e8400-e29b-41d4-a716-446655441101';
const otherLandlordId = '550e8400-e29b-41d4-a716-446655441102';
const tenantId = '550e8400-e29b-41d4-a716-446655441103';
const contractId = '550e8400-e29b-41d4-a716-446655441201';
const roomId = '550e8400-e29b-41d4-a716-446655441301';
const invoiceId = '550e8400-e29b-41d4-a716-446655441401';
const targetInvoiceId = '550e8400-e29b-41d4-a716-446655441402';
const ticketId = '550e8400-e29b-41d4-a716-446655441501';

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
        id: '550e8400-e29b-41d4-a716-446655441601',
        landlordId,
      },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
    contractServiceFees: [
      { id: 'f1', feeName: 'Rác', monthlyAmount: new Prisma.Decimal('30000.00') },
      { id: 'f2', feeName: 'Wifi', monthlyAmount: new Prisma.Decimal('100000.00') },
    ],
    ...overrides,
  };
}

function makeDeps(overrides: Partial<InvoiceServiceDeps> = {}): InvoiceServiceDeps {
  let storedItems: InvoiceItemRow[] = [];
  let storedBase = new Prisma.Decimal('0.00');
  let storedTotal = new Prisma.Decimal('0.00');
  let storedWaterEst = false;
  let storedDueAt: Date | null = null;
  let storedType: string = INVOICE_TYPE.MONTHLY;
  let storedAdjustsId: string | null = null;

  return {
    runInTransaction: async (fn) => fn({} as Prisma.TransactionClient),
    lockContractRow: async () => {},
    lockInvoiceRow: async () => {},
    findContractForMeterReading: async () => makeContract(),
    findRoomForMeterReadingAccess: async (_id, actor) =>
      actor.role === 'TENANT'
        ? { id: roomId, activeContractId: contractId }
        : { id: roomId, activeContractId: null },
    findPreviousMeterReading: async () => null,
    findNextMeterReading: async () => null,
    findExistingMeterReadingOnInvoice: async () => null,
    findMeterReadingsOnInvoice: async () => [],
    findActiveMonthlyInvoiceForMonth: async () => null,
    createDraftMonthlyInvoice: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
    createAdjustmentDraftInvoice: async (_tx, data) => {
      storedType = INVOICE_TYPE.ADJUSTMENT;
      storedAdjustsId = data.adjustsInvoiceId;
      storedBase = data.baseAmount;
      storedTotal = data.totalAmount;
      storedDueAt = data.dueAt ?? null;
      return { id: invoiceId };
    },
    findInvoiceByIdForContract: async () => ({
      id: targetInvoiceId,
      contractId,
      invoiceType: INVOICE_TYPE.MONTHLY,
      status: INVOICE_STATUS.ISSUED,
      billingMonth: new Date('2026-04-01T00:00:00.000Z'),
    }),
    findInvoiceWithDetailsById: async (): Promise<InvoiceWithDetailsRow> => ({
      id: invoiceId,
      contractId,
      adjustsInvoiceId: storedAdjustsId,
      invoiceType: storedType,
      billingMonth: new Date('2026-04-01T00:00:00.000Z'),
      status: INVOICE_STATUS.DRAFT,
      baseAmount: storedBase,
      oldDebt: new Prisma.Decimal('0.00'),
      totalAmount: storedTotal,
      paidAmount: new Prisma.Decimal('0.00'),
      lateFee: new Prisma.Decimal('0.00'),
      isWaterEstimated: storedWaterEst,
      cancelledReason: null,
      dueAt: storedDueAt,
      issuedAt: null,
      paidAt: null,
      createdAt: new Date('2026-04-02T00:00:00.000Z'),
      updatedAt: new Date('2026-04-02T00:00:00.000Z'),
      items: storedItems,
      meterReadings: [],
      contract: { room: { property: { landlordId } } },
    }),
    findInvoiceItemsByInvoiceId: async () => [],
    findInvoiceForLifecycle: async () => null,
    findInvoicesForActor: async () => ({ items: [], totalItems: 0 }),
    countBlockingPaymentProofs: async () => 0,
    markInvoiceIssued: async () => {},
    markInvoiceCancelled: async () => {},
    findBillableRepairTickets: async () => [],
    markRepairTicketsBilled: async () => {},
    releaseRepairTicketsForInvoice: async () => 0,
    replaceInvoiceItemsAndUpdateTotals: async (_tx, _id, items, updates, replaceItems) => {
      if (replaceItems) {
        storedItems = items.map((item, idx) => ({
          id: `item-${idx + 1}`,
          invoiceId,
          itemType: item.itemType,
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          amount: item.amount,
          reason: item.reason ?? null,
          evidenceUrl: item.evidenceUrl ?? null,
        }));
      }
      if (updates.baseAmount !== undefined) storedBase = updates.baseAmount;
      if (updates.totalAmount !== undefined) storedTotal = updates.totalAmount;
      if (updates.isWaterEstimated !== undefined) storedWaterEst = updates.isWaterEstimated;
      if (updates.dueAt !== undefined) storedDueAt = updates.dueAt;
    },
    upsertMeterReading: async (_tx, data): Promise<MeterReadingWithInvoiceRow> => ({
      id: 'reading-1',
      invoiceId: data.invoiceId,
      recordedById: data.recordedById,
      meterType: data.meterType,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
      invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
    }),
    findRoomMeterReadings: async () => ({ items: [], totalItems: 0 }),
    uploadPhoto: async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/p.png',
      publicId: 'p',
    }),
    rollbackPhoto: async () => {},
    recordAuditLog: async () => ({}) as never,
    createNotification: async () => ({}) as never,
    createNotificationsBatch: async () => ({ count: 0 }),
    ...overrides,
  };
}

test('MONTHLY: tính trọn tháng, phí dịch vụ, điện, nước khoán 5m3 (không tạo fake MeterReading), repair ticket & oldDebt = 0', async () => {
  const markedTickets: Array<{ ids: string[]; invoiceId: string }> = [];
  const auditLogs: unknown[] = [];

  const service = createInvoiceService(
    makeDeps({
      findMeterReadingsOnInvoice: async () => [
        {
          id: 'mr-elec',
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
      findBillableRepairTickets: async () => [
        {
          id: ticketId,
          title: 'Thay vòi sen',
          repairCost: new Prisma.Decimal('250000.00'),
          billedInvoiceId: null,
        },
      ],
      markRepairTicketsBilled: async (_tx, ids, invId) => {
        markedTickets.push({ ids, invoiceId: invId });
      },
      recordAuditLog: async (_tx, input) => {
        auditLogs.push(input);
        return {} as never;
      },
    }),
  );

  const invoice = await service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
    invoiceType: 'MONTHLY',
    billingMonth: '2026-04',
  });

  // 3,000,000 (rent) + 30,000 (rác) + 100,000 (wifi) + 175,000 (điện 50*3500) + 90,000 (nước khoán 5*18000) + 250,000 (repair) = 3,645,000
  assert.equal(invoice.status, INVOICE_STATUS.DRAFT);
  assert.equal(invoice.isWaterEstimated, true);
  assert.equal(invoice.oldDebt, 0);
  assert.equal(invoice.baseAmount, 3_645_000);
  assert.equal(invoice.totalAmount, 3_645_000);
  assert.deepEqual(
    invoice.items.map((i) => i.itemType),
    [
      INVOICE_ITEM_TYPE.RENT,
      INVOICE_ITEM_TYPE.SERVICE_FEE,
      INVOICE_ITEM_TYPE.SERVICE_FEE,
      INVOICE_ITEM_TYPE.ELECTRICITY,
      INVOICE_ITEM_TYPE.WATER_ESTIMATED,
      INVOICE_ITEM_TYPE.REPAIR,
    ],
  );
  assert.deepEqual(markedTickets, [{ ids: [ticketId], invoiceId }]);
  assert.equal(auditLogs.length, 1);
  assert.equal((auditLogs[0] as { entityType: string }).entityType, AUDIT_ENTITY_TYPE.INVOICE);
});

test('MONTHLY: prorated rent khi kích hoạt giữa tháng & dùng WATER thật khi có chỉ số nước', async () => {
  const service = createInvoiceService(
    makeDeps({
      findContractForMeterReading: async () =>
        makeContract({ activatedAt: new Date('2026-04-16T03:00:00.000Z'), contractServiceFees: [] }),
      findActiveMonthlyInvoiceForMonth: async () => ({ id: invoiceId, status: INVOICE_STATUS.DRAFT }),
      findMeterReadingsOnInvoice: async () => [
        {
          id: 'mr-water',
          invoiceId,
          recordedById: landlordId,
          meterType: METER_TYPE.WATER,
          previousValue: new Prisma.Decimal('20.000'),
          currentValue: new Prisma.Decimal('24.000'),
          unitPrice: new Prisma.Decimal('18000.00'),
          photoUrl: 'https://res.cloudinary.com/demo/w.png',
          recordedAt: new Date('2026-04-30T10:00:00.000Z'),
          invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
        },
      ],
    }),
  );

  const invoice = await service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
    invoiceType: 'MONTHLY',
    billingMonth: '2026-04',
  });

  assert.equal(invoice.isWaterEstimated, false);
  assert.equal(invoice.items[0].itemType, INVOICE_ITEM_TYPE.PRORATED_RENT);
  assert.equal(invoice.items[0].amount, 1_500_000);
  assert.equal(invoice.items[1].itemType, INVOICE_ITEM_TYPE.WATER);
  assert.equal(invoice.items[1].amount, 72_000);
  assert.equal(invoice.totalAmount, 1_572_000);
});

test('MONTHLY: chặn tháng trước activatedAt (422), hóa đơn đã phát hành (409), và P2002 (409)', async () => {
  const preActivationService = createInvoiceService(
    makeDeps({
      findContractForMeterReading: async () =>
        makeContract({ activatedAt: new Date('2026-04-05T03:00:00.000Z') }),
    }),
  );

  await assert.rejects(
    () =>
      preActivationService.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'MONTHLY',
        billingMonth: '2026-03',
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_BILLING_MONTH',
  );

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
      issuedService.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'MONTHLY',
        billingMonth: '2026-04',
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_ALREADY_ISSUED',
  );

  const p2002Service = createInvoiceService(
    makeDeps({
      createDraftMonthlyInvoice: async () => {
        throw new Prisma.PrismaClientKnownRequestError('Unique constraint', {
          code: 'P2002',
          clientVersion: '6.19.3',
        });
      },
    }),
  );

  await assert.rejects(
    () =>
      p2002Service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'MONTHLY',
        billingMonth: '2026-04',
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_ALREADY_EXISTS',
  );
});

test('ADJUSTMENT: cho phép tạo cho ISSUED/PARTIALLY_PAID/OVERDUE/PAID; chặn DRAFT/CANCELLED (409) và khác hợp đồng (404)', async () => {
  for (const status of [
    INVOICE_STATUS.ISSUED,
    INVOICE_STATUS.PARTIALLY_PAID,
    INVOICE_STATUS.OVERDUE,
    INVOICE_STATUS.PAID,
  ]) {
    const service = createInvoiceService(
      makeDeps({
        findInvoiceByIdForContract: async () => ({
          id: targetInvoiceId,
          contractId,
          invoiceType: INVOICE_TYPE.MONTHLY,
          status,
          billingMonth: new Date('2026-04-01T00:00:00.000Z'),
        }),
      }),
    );

    const adj = await service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
      invoiceType: 'ADJUSTMENT',
      adjustsInvoiceId: targetInvoiceId,
      reason: 'Truy thu tiền điện ghi nhầm',
      evidenceUrl: `cloudinary-auth:v1:png:rentmate/liquidations/${contractId}/evidence-1`,
      items: [{ description: 'Chênh lệch 20 kWh', quantity: 20, unitPrice: 3500 }],
    });

    assert.equal(adj.invoiceType, INVOICE_TYPE.ADJUSTMENT);
    assert.equal(adj.adjustsInvoiceId, targetInvoiceId);
    assert.equal(adj.totalAmount, 70_000);
    assert.equal(adj.items[0].reason, 'Truy thu tiền điện ghi nhầm');
  }

  for (const badStatus of [INVOICE_STATUS.DRAFT, INVOICE_STATUS.CANCELLED]) {
    const service = createInvoiceService(
      makeDeps({
        findInvoiceByIdForContract: async () => ({
          id: targetInvoiceId,
          contractId,
          invoiceType: INVOICE_TYPE.MONTHLY,
          status: badStatus,
          billingMonth: new Date('2026-04-01T00:00:00.000Z'),
        }),
      }),
    );

    await assert.rejects(
      () =>
        service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
          invoiceType: 'ADJUSTMENT',
          adjustsInvoiceId: targetInvoiceId,
          reason: 'Truy thu',
          items: [{ description: 'Phí', quantity: 1, unitPrice: 10000 }],
        }),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'INVALID_ADJUSTMENT_TARGET',
    );
  }

  const wrongContractService = createInvoiceService(
    makeDeps({ findInvoiceByIdForContract: async () => null }),
  );
  await assert.rejects(
    () =>
      wrongContractService.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'ADJUSTMENT',
        adjustsInvoiceId: targetInvoiceId,
        reason: 'Truy thu',
        items: [{ description: 'Phí', quantity: 1, unitPrice: 10000 }],
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );
});

test('PUT /invoices/:invoiceId: cập nhật DRAFT thành công, chặn ISSUED (409) và landlord khác (404)', async () => {
  const auditLogs: Array<{ oldData?: unknown; newData?: unknown }> = [];
  const service = createInvoiceService(
    makeDeps({
      recordAuditLog: async (_tx, input) => {
        auditLogs.push({ oldData: input.oldData, newData: input.newData });
        return {} as never;
      },
    }),
  );

  const updated = await service.updateDraftInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
    dueAt: new Date('2026-05-05T16:59:59.000Z'),
    items: [
      {
        itemType: INVOICE_ITEM_TYPE.RENT,
        description: 'Tiền phòng tháng 2026-04',
        quantity: 1,
        unitPrice: 3_000_000,
      },
      {
        itemType: INVOICE_ITEM_TYPE.WATER_ESTIMATED,
        description: 'Nước khoán',
        quantity: 5,
        unitPrice: 18_000,
      },
    ],
  });

  assert.equal(updated.baseAmount, 3_090_000);
  assert.equal(updated.totalAmount, 3_090_000);
  assert.equal(updated.isWaterEstimated, true);
  assert.equal(updated.dueAt, '2026-05-05T16:59:59.000Z');
  assert.equal(auditLogs.length, 1);
  assert.ok(auditLogs[0].oldData);

  await assert.rejects(
    () =>
      service.updateDraftInvoice({ id: otherLandlordId, role: 'LANDLORD' }, invoiceId, {
        dueAt: null,
      }),
    (err: unknown) => err instanceof ApiError && err.statusCode === 404,
  );

  const issuedService = createInvoiceService(
    makeDeps({
      findInvoiceWithDetailsById: async () => ({
        id: invoiceId,
        contractId,
        adjustsInvoiceId: null,
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth: new Date('2026-04-01T00:00:00.000Z'),
        status: INVOICE_STATUS.ISSUED,
        baseAmount: new Prisma.Decimal('1000.00'),
        oldDebt: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('1000.00'),
        paidAmount: new Prisma.Decimal('0.00'),
        lateFee: new Prisma.Decimal('0.00'),
        isWaterEstimated: false,
        cancelledReason: null,
        dueAt: null,
        issuedAt: new Date(),
        paidAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        items: [],
        meterReadings: [],
        contract: { room: { property: { landlordId } } },
      }),
    }),
  );

  await assert.rejects(
    () =>
      issuedService.updateDraftInvoice({ id: landlordId, role: 'LANDLORD' }, invoiceId, {
        dueAt: null,
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 409 && err.code === 'INVOICE_NOT_EDITABLE',
  );
});

test('Phase 1 review fixes: TENANT room history scoped theo activeContractId và ghi đè chỉ số DRAFT có oldData', async () => {
  let capturedContractScope: string | null | undefined;
  const auditLogs: Array<{ oldData?: unknown }> = [];

  const service = createInvoiceService(
    makeDeps({
      findActiveMonthlyInvoiceForMonth: async () => ({
        id: invoiceId,
        status: INVOICE_STATUS.DRAFT,
      }),
      findExistingMeterReadingOnInvoice: async () => ({
        id: 'mr-old',
        previousValue: new Prisma.Decimal('100.000'),
        currentValue: new Prisma.Decimal('140.000'),
        unitPrice: new Prisma.Decimal('3500.00'),
        photoUrl: 'https://res.cloudinary.com/demo/old.png',
        recordedById: landlordId,
      }),
      recordAuditLog: async (_tx, input) => {
        auditLogs.push({ oldData: input.oldData });
        return {} as never;
      },
      findRoomMeterReadings: async (_roomId, _filter, contractIdScope) => {
        capturedContractScope = contractIdScope;
        return { items: [], totalItems: 0 };
      },
    }),
  );

  await service.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-04', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  );
  assert.deepEqual(auditLogs[0].oldData, {
    previousValue: 100,
    currentValue: 140,
    unitPrice: 3500,
    hasPhoto: true,
    photoRef: null,
    recordedById: landlordId,
  });

  await service.listRoomMeterReadings({ id: tenantId, role: 'TENANT' }, roomId, {
    page: 1,
    limit: 20,
  });
  assert.equal(capturedContractScope, contractId);
});

test('P2: useWaterEstimate=false thiếu chỉ số nước trả 422 WATER_READING_REQUIRED; có WATER thật ưu tiên WATER thật', async () => {
  const noWaterService = createInvoiceService(makeDeps());

  await assert.rejects(
    () =>
      noWaterService.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'MONTHLY',
        billingMonth: '2026-04',
        useWaterEstimate: false,
      }),
    (err: unknown) =>
      err instanceof ApiError && err.statusCode === 422 && err.code === 'WATER_READING_REQUIRED',
  );

  const explicitEstimate = await noWaterService.createInvoice(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    {
      invoiceType: 'MONTHLY',
      billingMonth: '2026-04',
      useWaterEstimate: true,
    },
  );
  assert.equal(explicitEstimate.isWaterEstimated, true);

  const withWaterService = createInvoiceService(
    makeDeps({
      findMeterReadingsOnInvoice: async () => [
        {
          id: 'mr-w',
          invoiceId,
          recordedById: landlordId,
          meterType: METER_TYPE.WATER,
          previousValue: new Prisma.Decimal('20.000'),
          currentValue: new Prisma.Decimal('23.000'),
          unitPrice: new Prisma.Decimal('18000.00'),
          photoUrl: 'https://res.cloudinary.com/demo/w.png',
          recordedAt: new Date('2026-04-30T10:00:00.000Z'),
          invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
        },
      ],
    }),
  );
  const realWater = await withWaterService.createInvoice(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    {
      invoiceType: 'MONTHLY',
      billingMonth: '2026-04',
      useWaterEstimate: true,
    },
  );
  assert.equal(realWater.isWaterEstimated, false);
  assert.ok(realWater.items.some((i) => i.itemType === INVOICE_ITEM_TYPE.WATER));
});

test('P2: ADJUSTMENT nhắm vào hóa đơn LIQUIDATION bị chặn 409 LIQUIDATION_INVOICE_MANAGED_SEPARATELY', async () => {
  const service = createInvoiceService(
    makeDeps({
      findInvoiceByIdForContract: async () => ({
        id: targetInvoiceId,
        contractId,
        invoiceType: INVOICE_TYPE.LIQUIDATION,
        status: INVOICE_STATUS.ISSUED,
        billingMonth: null,
      }),
    }),
  );

  await assert.rejects(
    () =>
      service.createInvoice({ id: landlordId, role: 'LANDLORD' }, contractId, {
        invoiceType: 'ADJUSTMENT',
        adjustsInvoiceId: targetInvoiceId,
        reason: 'Điều chỉnh thanh lý',
        items: [{ description: 'Phí', quantity: 1, unitPrice: 10000 }],
      }),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 409 &&
      err.code === 'LIQUIDATION_INVOICE_MANAGED_SEPARATELY',
  );
});

test('PR16: resolveTenancyStartedAt truy ngược chuỗi gia hạn cùng tenantId và dừng khi gặp tenant khác hoặc chu trình', async () => {
  const { resolveTenancyStartedAt } = await import(
    '../../src/modules/contracts/contract.repository'
  );
  const t0 = new Date('2025-01-15T00:00:00.000Z');
  const t1 = new Date('2026-01-15T00:00:00.000Z');
  const t2 = new Date('2027-01-15T00:00:00.000Z');
  const otherTenantStart = new Date('2024-01-01T00:00:00.000Z');

  const records = new Map([
    ['c-other', { id: 'c-other', tenantId: 'other-tenant', renewedFromId: null, activatedAt: otherTenantStart, startDate: otherTenantStart }],
    ['c-0', { id: 'c-0', tenantId, renewedFromId: 'c-other', activatedAt: null, startDate: t0 }],
    ['c-1', { id: 'c-1', tenantId, renewedFromId: 'c-0', activatedAt: t1, startDate: t1 }],
    ['c-cycle-a', { id: 'c-cycle-a', tenantId, renewedFromId: 'c-cycle-b', activatedAt: t1, startDate: t1 }],
    ['c-cycle-b', { id: 'c-cycle-b', tenantId, renewedFromId: 'c-cycle-a', activatedAt: t0, startDate: t0 }],
  ]);

  const fakeClient = {
    contract: {
      findUnique: async ({ where }: { where: { id: string } }) => records.get(where.id) ?? null,
    },
  } as unknown as Parameters<typeof resolveTenancyStartedAt>[0];

  const startedAt = await resolveTenancyStartedAt(fakeClient, {
    id: 'c-2',
    tenantId,
    renewedFromId: 'c-1',
    activatedAt: t2,
    startDate: t2,
  });
  assert.equal(startedAt?.toISOString(), t0.toISOString());

  const cycleStartedAt = await resolveTenancyStartedAt(fakeClient, {
    id: 'c-cycle-a',
    tenantId,
    renewedFromId: 'c-cycle-b',
    activatedAt: t1,
    startDate: t1,
  });
  assert.equal(cycleStartedAt?.toISOString(), t0.toISOString());

  let capturedStartedAt: Date | null | undefined;
  const service = createInvoiceService(
    makeDeps({
      findContractForMeterReading: async () =>
        makeContract({ id: 'c-2', renewedFromId: 'c-1', activatedAt: t2, startDate: t2 }),
      resolveTenancyStartedAt: async () => t0,
      findBillableRepairTickets: async (_roomId, _draftId, _tx, contractStartedAt) => {
        capturedStartedAt = contractStartedAt;
        return [];
      },
    }),
  );
  await service.createInvoice({ id: landlordId, role: 'LANDLORD' }, 'c-2', {
    invoiceType: 'MONTHLY',
    billingMonth: '2027-01',
    useWaterEstimate: true,
  });
  assert.equal(capturedStartedAt?.toISOString(), t0.toISOString());
});

test('PR16: listInvoices chiếu OVERDUE động và findInvoicesForActor khớp bộ lọc status theo ngày UTC+7', async () => {
  const { getStartOfVietnamDay } = await import('../../src/common/utils/billing.util');
  const { findInvoicesForActor } = await import('../../src/modules/invoices/invoice.repository');

  const pastDue = new Date(getStartOfVietnamDay().getTime() - 2 * 24 * 60 * 60 * 1000);
  const service = createInvoiceService(
    makeDeps({
      findInvoicesForActor: async () => ({
        items: [
          {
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
            dueAt: pastDue,
            issuedAt: new Date(pastDue.getTime() - 5 * 24 * 60 * 60 * 1000),
            paidAt: null,
            createdAt: new Date(pastDue.getTime() - 5 * 24 * 60 * 60 * 1000),
            contract: { room: { id: roomId, roomCode: 'P101' } },
          },
        ],
        totalItems: 1,
      }),
    }),
  );

  const listResult = await service.listInvoices(
    { id: tenantId, role: 'TENANT' },
    { status: 'OVERDUE', page: 1, limit: 10 },
  );
  assert.equal(listResult.items[0]?.status, INVOICE_STATUS.OVERDUE);
  assert.ok((listResult.items[0]?.lateFee ?? 0) >= 100_000);

  let capturedWhere: unknown;
  const fakePrisma = {
    invoice: {
      findMany: async ({ where }: { where: unknown }) => {
        capturedWhere = where;
        return [];
      },
      count: async () => 0,
    },
  } as unknown as Parameters<typeof findInvoicesForActor>[3];

  await findInvoicesForActor(
    { id: tenantId, role: 'TENANT' },
    { status: 'OVERDUE', page: 1, limit: 10 },
    undefined,
    fakePrisma,
  );
  const overdueJson = JSON.stringify(capturedWhere);
  assert.match(overdueJson, /"OVERDUE"/);
  assert.match(overdueJson, /"ISSUED"/);
  assert.match(overdueJson, /"PARTIALLY_PAID"/);
  assert.match(overdueJson, /"lt"/);

  await findInvoicesForActor(
    { id: tenantId, role: 'TENANT' },
    { status: 'ISSUED', page: 1, limit: 10 },
    undefined,
    fakePrisma,
  );
  const issuedJson = JSON.stringify(capturedWhere);
  assert.match(issuedJson, /"gte"/);
  assert.match(issuedJson, /"dueAt":null/);
});
