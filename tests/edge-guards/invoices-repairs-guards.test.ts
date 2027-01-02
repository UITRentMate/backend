import { Prisma } from '@prisma/client';
import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import {
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
} from '../../src/common/constants/billing.constants';
import { CONTRACT_RENEWED_STATUS } from '../../src/common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  REPAIR_COST_BEARER,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  findBilledRepairTicketsForInvoice,
  findContractForMeterReading,
  findDescendantContractIds,
  findInvoiceForLifecycle,
  findNextMeterReading,
  findRoomForMeterReadingAccess,
  releaseRepairTicketsByIds,
  type InvoiceDbClient,
} from '../../src/modules/invoices/invoice.repository';
import {
  createInvoiceService,
  type InvoiceServiceDeps,
} from '../../src/modules/invoices/invoice.service';
import type {
  ContractForMeterReading,
  InvoiceLifecycleRow,
  InvoiceWithDetailsRow,
  MeterReadingWithInvoiceRow,
} from '../../src/modules/invoices/invoice.types';
import { RepairTicketRepository } from '../../src/modules/repair-tickets/repair-ticket.repository';
import { RepairTicketService } from '../../src/modules/repair-tickets/repair-ticket.service';
import type {
  RepairTicketDetailRow,
  RepairTicketMutationRow,
} from '../../src/modules/repair-tickets/repair-ticket.types';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub(target: any, key: string, implementation: (...args: any[]) => any) {
  const original = target[key];
  target[key] = implementation;
  undo.push(() => {
    target[key] = original;
  });
}

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655447101';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655447102';
const CO_RESIDENT_ID = '550e8400-e29b-41d4-a716-446655447103';
const STRANGER_ID = '550e8400-e29b-41d4-a716-446655447104';
const PROPERTY_ID = '550e8400-e29b-41d4-a716-446655447110';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655447120';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655447130';
const NEXT_CONTRACT_ID = '550e8400-e29b-41d4-a716-446655447131';
const THIRD_CONTRACT_ID = '550e8400-e29b-41d4-a716-446655447132';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655447140';
const TARGET_INVOICE_ID = '550e8400-e29b-41d4-a716-446655447141';
const TICKET_1_ID = '550e8400-e29b-41d4-a716-446655447151';
const TICKET_2_ID = '550e8400-e29b-41d4-a716-446655447152';
const TICKET_3_ID = '550e8400-e29b-41d4-a716-446655447153';
const READING_ID = '550e8400-e29b-41d4-a716-446655447160';

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const landlordActor = { id: LANDLORD_ID, role: 'LANDLORD' };
const tenantUser: CurrentUser = {
  id: TENANT_ID,
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Người thuê A',
};

function makeContract(overrides: Partial<ContractForMeterReading> = {}): ContractForMeterReading {
  return {
    id: CONTRACT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    status: CONTRACT_STATUS.ACTIVE,
    pendingMoveout: false,
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    startDate: new Date('2026-01-01T00:00:00.000Z'),
    endDate: new Date('2026-12-31T00:00:00.000Z'),
    renewedFromId: null,
    renewedContracts: [],
    activatedAt: new Date('2026-01-01T00:00:00.000Z'),
    room: {
      id: ROOM_ID,
      roomCode: 'P.201',
      property: {
        id: PROPERTY_ID,
        landlordId: LANDLORD_ID,
      },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
    contractServiceFees: [],
    ...overrides,
  };
}

function makeLifecycleInvoice(
  overrides: Partial<InvoiceLifecycleRow> = {},
  contractOverrides: Partial<InvoiceLifecycleRow['contract']> = {},
): InvoiceLifecycleRow {
  return {
    id: INVOICE_ID,
    contractId: CONTRACT_ID,
    adjustsInvoiceId: null,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: new Date('2026-06-01T00:00:00.000Z'),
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
    createdAt: new Date('2026-06-02T00:00:00.000Z'),
    updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    items: [
      {
        id: 'item-1',
        invoiceId: INVOICE_ID,
        itemType: INVOICE_ITEM_TYPE.RENT,
        description: 'Tiền phòng tháng 2026-06',
        quantity: new Prisma.Decimal('1.000'),
        unitPrice: new Prisma.Decimal('3000000.00'),
        amount: new Prisma.Decimal('3000000.00'),
        reason: null,
        evidenceUrl: null,
      },
    ],
    meterReadings: [
      {
        id: READING_ID,
        invoiceId: INVOICE_ID,
        recordedById: LANDLORD_ID,
        meterType: METER_TYPE.ELECTRICITY,
        previousValue: new Prisma.Decimal('100.000'),
        currentValue: new Prisma.Decimal('150.000'),
        unitPrice: new Prisma.Decimal('3500.00'),
        photoUrl: null,
        recordedAt: new Date('2026-06-01T10:00:00.000Z'),
        invoice: { contractId: CONTRACT_ID, billingMonth: new Date('2026-06-01T00:00:00.000Z') },
      },
    ],
    paymentProofs: [],
    adjustmentInvoices: [],
    ...overrides,
    contract: {
      id: CONTRACT_ID,
      tenantId: TENANT_ID,
      status: CONTRACT_STATUS.ACTIVE,
      pendingMoveout: false,
      renewedContracts: [],
      room: {
        id: ROOM_ID,
        roomCode: 'P.201',
        property: {
          id: PROPERTY_ID,
          landlordId: LANDLORD_ID,
        },
      },
      contractResidents: [],
      ...contractOverrides,
    },
  };
}

function makeDetailsInvoice(overrides: Partial<InvoiceWithDetailsRow> = {}): InvoiceWithDetailsRow {
  return {
    id: INVOICE_ID,
    contractId: CONTRACT_ID,
    adjustsInvoiceId: null,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: new Date('2026-06-01T00:00:00.000Z'),
    status: INVOICE_STATUS.DRAFT,
    baseAmount: new Prisma.Decimal('3500000.00'),
    oldDebt: new Prisma.Decimal('0.00'),
    totalAmount: new Prisma.Decimal('3500000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    lateFee: new Prisma.Decimal('0.00'),
    isWaterEstimated: false,
    cancelledReason: null,
    dueAt: null,
    issuedAt: null,
    paidAt: null,
    createdAt: new Date('2026-06-02T00:00:00.000Z'),
    updatedAt: new Date('2026-06-02T00:00:00.000Z'),
    items: [],
    meterReadings: [],
    contract: { room: { property: { landlordId: LANDLORD_ID } } },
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
    findRoomForMeterReadingAccess: async () => ({ id: ROOM_ID, activeContractId: null }),
    findPreviousMeterReading: async () => null,
    findNextMeterReading: async () => null,
    findDescendantContractIds: async () => [],
    findExistingMeterReadingOnInvoice: async () => null,
    findMeterReadingsOnInvoice: async () => [],
    findActiveMonthlyInvoiceForMonth: async () => null,
    createDraftMonthlyInvoice: async () => ({ id: INVOICE_ID, status: INVOICE_STATUS.DRAFT }),
    createAdjustmentDraftInvoice: async () => ({ id: INVOICE_ID }),
    findInvoiceByIdForContract: async () => ({
      id: TARGET_INVOICE_ID,
      contractId: CONTRACT_ID,
      invoiceType: INVOICE_TYPE.MONTHLY,
      status: INVOICE_STATUS.ISSUED,
      billingMonth: new Date('2026-05-01T00:00:00.000Z'),
    }),
    findInvoiceWithDetailsById: async () => makeDetailsInvoice(),
    findInvoiceItemsByInvoiceId: async () => [],
    findInvoiceForLifecycle: async () => makeLifecycleInvoice(),
    findInvoicesForActor: async () => ({ items: [], totalItems: 0 }),
    countBlockingPaymentProofs: async () => 0,
    markInvoiceIssued: async () => {},
    markInvoiceCancelled: async () => {},
    findBillableRepairTickets: async () => [],
    findBilledRepairTicketsForInvoice: async () => [],
    markRepairTicketsBilled: async () => {},
    releaseRepairTicketsForInvoice: async () => 0,
    releaseRepairTicketsByIds: async () => 0,
    replaceInvoiceItemsAndUpdateTotals: async () => {},
    upsertMeterReading: async (_tx, data): Promise<MeterReadingWithInvoiceRow> => ({
      id: READING_ID,
      invoiceId: data.invoiceId,
      recordedById: data.recordedById,
      meterType: data.meterType,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
      invoice: { contractId: CONTRACT_ID, billingMonth: new Date('2026-05-01T00:00:00.000Z') },
    }),
    findRoomMeterReadings: async () => ({ items: [], totalItems: 0 }),
    uploadPhoto: async () => ({ assetRef: 'rentmate/meter-readings/x.png', publicId: 'pub-x' }),
    rollbackPhoto: async () => {},
    recordAuditLog: async () => ({}) as never,
    createNotification: async () => ({}) as never,
    createNotificationsBatch: async () => ({ count: 0 }),
    ...overrides,
  };
}

describe('M5: contract.status guards in issueInvoice and createAdjustmentInvoice', () => {
  test('issueInvoice allows ACTIVE, LIQUIDATING, EXPIRED+pendingMoveout:true, and RENEWED within final month', async () => {
    const allowedCases: Array<{
      name: string;
      contractOverrides: Partial<InvoiceLifecycleRow['contract']>;
      billingMonth?: Date;
    }> = [
      { name: 'ACTIVE', contractOverrides: { status: CONTRACT_STATUS.ACTIVE } },
      { name: 'LIQUIDATING', contractOverrides: { status: CONTRACT_STATUS.LIQUIDATING } },
      {
        name: 'EXPIRED+pendingMoveout:true',
        contractOverrides: { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
      },
      {
        name: 'RENEWED final month before nextContract.startDate',
        contractOverrides: {
          status: CONTRACT_RENEWED_STATUS,
          renewedContracts: [{ id: NEXT_CONTRACT_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
        },
        billingMonth: new Date('2026-06-01T00:00:00.000Z'),
      },
    ];

    for (const tc of allowedCases) {
      let state = makeLifecycleInvoice(
        tc.billingMonth ? { billingMonth: tc.billingMonth } : {},
        tc.contractOverrides,
      );
      const service = createInvoiceService(
        makeDeps({
          findInvoiceForLifecycle: async () => state,
          markInvoiceIssued: async (_tx, _id, issuedAt, dueAt) => {
            state = { ...state, status: INVOICE_STATUS.ISSUED, issuedAt, dueAt };
          },
        }),
      );
      const result = await service.issueInvoice(landlordActor, INVOICE_ID, {});
      assert.equal(result.status, INVOICE_STATUS.ISSUED, `Expected ${tc.name} to be allowed`);
    }
  });

  test('issueInvoice rejects invalid contract statuses with 409 INVALID_CONTRACT_STATUS', async () => {
    const blockedCases: Array<{
      name: string;
      contractOverrides: Partial<InvoiceLifecycleRow['contract']>;
      billingMonth?: Date;
    }> = [
      { name: 'DRAFT', contractOverrides: { status: CONTRACT_STATUS.DRAFT } },
      {
        name: 'PENDING_TENANT_CONFIRMATION',
        contractOverrides: { status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION },
      },
      { name: 'AWAITING_DEPOSIT', contractOverrides: { status: CONTRACT_STATUS.AWAITING_DEPOSIT } },
      { name: 'DEPOSIT_CONFIRMED', contractOverrides: { status: CONTRACT_STATUS.DEPOSIT_CONFIRMED } },
      { name: 'CANCELLED', contractOverrides: { status: CONTRACT_STATUS.CANCELLED } },
      { name: 'TERMINATED', contractOverrides: { status: CONTRACT_STATUS.TERMINATED } },
      {
        name: 'EXPIRED+pendingMoveout:false',
        contractOverrides: { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: false },
      },
      {
        name: 'EXPIRED+pendingMoveout:undefined',
        contractOverrides: { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: undefined },
      },
      {
        name: 'RENEWED at nextContract.startDate',
        contractOverrides: {
          status: CONTRACT_RENEWED_STATUS,
          renewedContracts: [{ id: NEXT_CONTRACT_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
        },
        billingMonth: new Date('2026-07-01T00:00:00.000Z'),
      },
      {
        name: 'RENEWED after nextContract.startDate',
        contractOverrides: {
          status: CONTRACT_RENEWED_STATUS,
          renewedContracts: [{ id: NEXT_CONTRACT_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
        },
        billingMonth: new Date('2026-08-01T00:00:00.000Z'),
      },
      {
        name: 'RENEWED without nextContract',
        contractOverrides: { status: CONTRACT_RENEWED_STATUS, renewedContracts: [] },
        billingMonth: new Date('2026-06-01T00:00:00.000Z'),
      },
    ];

    for (const tc of blockedCases) {
      let issuedCalled = false;
      const service = createInvoiceService(
        makeDeps({
          findInvoiceForLifecycle: async () =>
            makeLifecycleInvoice(
              tc.billingMonth ? { billingMonth: tc.billingMonth } : {},
              tc.contractOverrides,
            ),
          markInvoiceIssued: async () => {
            issuedCalled = true;
          },
        }),
      );
      await assert.rejects(
        () => service.issueInvoice(landlordActor, INVOICE_ID, {}),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'INVALID_CONTRACT_STATUS' &&
          err.message === 'Trạng thái hợp đồng hiện tại không cho phép phát hành hóa đơn',
        `Expected ${tc.name} to be rejected`,
      );
      assert.equal(issuedCalled, false, `markInvoiceIssued should not run for ${tc.name}`);
    }
  });

  test('issueInvoice allows ADJUSTMENT draft on RENEWED contract even without renewedContracts or billingMonth', async () => {
    for (const tc of [
      { name: 'no renewedContracts', renewedContracts: [], billingMonth: new Date('2026-08-01T00:00:00.000Z') },
      { name: 'billingMonth null', renewedContracts: [], billingMonth: null },
      {
        name: 'billingMonth >= nextContract.startDate',
        renewedContracts: [{ id: NEXT_CONTRACT_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
        billingMonth: new Date('2026-07-01T00:00:00.000Z'),
      },
    ]) {
      let state = makeLifecycleInvoice(
        { invoiceType: INVOICE_TYPE.ADJUSTMENT, billingMonth: tc.billingMonth },
        { status: CONTRACT_RENEWED_STATUS, renewedContracts: tc.renewedContracts },
      );
      const service = createInvoiceService(
        makeDeps({
          findInvoiceForLifecycle: async () => state,
          markInvoiceIssued: async (_tx, _id, issuedAt, dueAt) => {
            state = { ...state, status: INVOICE_STATUS.ISSUED, issuedAt, dueAt };
          },
        }),
      );
      const result = await service.issueInvoice(landlordActor, INVOICE_ID, {});
      assert.equal(result.status, INVOICE_STATUS.ISSUED, `Expected ADJUSTMENT on RENEWED (${tc.name}) to succeed`);
    }
  });

  test('createAdjustmentInvoice allows ACTIVE, LIQUIDATING, EXPIRED+pendingMoveout:true, and RENEWED', async () => {
    const allowedCases: Array<Partial<ContractForMeterReading>> = [
      { status: CONTRACT_STATUS.ACTIVE },
      { status: CONTRACT_STATUS.LIQUIDATING },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
      { status: CONTRACT_RENEWED_STATUS },
    ];

    for (const override of allowedCases) {
      const service = createInvoiceService(
        makeDeps({
          findContractForMeterReading: async () => makeContract(override),
          findInvoiceWithDetailsById: async () =>
            makeDetailsInvoice({
              invoiceType: INVOICE_TYPE.ADJUSTMENT,
              adjustsInvoiceId: TARGET_INVOICE_ID,
            }),
        }),
      );
      const result = await service.createInvoice(landlordActor, CONTRACT_ID, {
        invoiceType: 'ADJUSTMENT',
        adjustsInvoiceId: TARGET_INVOICE_ID,
        reason: 'Điều chỉnh điện',
        items: [{ description: 'Bổ sung 10 kWh', quantity: 10, unitPrice: 3500 }],
      });
      assert.equal(result.invoiceType, INVOICE_TYPE.ADJUSTMENT);
    }
  });

  test('createAdjustmentInvoice rejects invalid contract statuses with 409 INVALID_CONTRACT_STATUS', async () => {
    const blockedCases: Array<Partial<ContractForMeterReading>> = [
      { status: CONTRACT_STATUS.DRAFT },
      { status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION },
      { status: CONTRACT_STATUS.AWAITING_DEPOSIT },
      { status: CONTRACT_STATUS.DEPOSIT_CONFIRMED },
      { status: CONTRACT_STATUS.CANCELLED },
      { status: CONTRACT_STATUS.TERMINATED },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: false },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: undefined },
    ];

    for (const override of blockedCases) {
      let created = false;
      const service = createInvoiceService(
        makeDeps({
          findContractForMeterReading: async () => makeContract(override),
          createAdjustmentDraftInvoice: async () => {
            created = true;
            return { id: INVOICE_ID };
          },
        }),
      );
      await assert.rejects(
        () =>
          service.createInvoice(landlordActor, CONTRACT_ID, {
            invoiceType: 'ADJUSTMENT',
            adjustsInvoiceId: TARGET_INVOICE_ID,
            reason: 'Điều chỉnh điện',
            items: [{ description: 'Bổ sung 10 kWh', quantity: 10, unitPrice: 3500 }],
          }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'INVALID_CONTRACT_STATUS' &&
          err.message === 'Trạng thái hợp đồng hiện tại không cho phép tạo hóa đơn điều chỉnh',
        `Expected status=${override.status} pendingMoveout=${override.pendingMoveout} to fail`,
      );
      assert.equal(created, false);
    }
  });

  test('repository selects status, pendingMoveout, and renewedContracts for M5 guards', async () => {
    let lifecycleSelect: any;
    let contractSelect: any;
    const fakeClient = {
      invoice: {
        findUnique: async (args: any) => {
          lifecycleSelect = args.include.contract.select;
          return null;
        },
      },
      contract: {
        findFirst: async (args: any) => {
          contractSelect = args.select;
          return null;
        },
      },
    } as unknown as InvoiceDbClient;

    await findInvoiceForLifecycle(INVOICE_ID, fakeClient);
    assert.equal(lifecycleSelect.status, true);
    assert.equal(lifecycleSelect.pendingMoveout, true);
    assert.deepEqual(lifecycleSelect.renewedContracts, {
      select: { id: true, startDate: true },
      take: 1,
    });

    await findContractForMeterReading(CONTRACT_ID, landlordActor, fakeClient);
    assert.equal(contractSelect.status, true);
    assert.equal(contractSelect.pendingMoveout, true);
  });
});

describe('M6: next-month meter monotonicity and anti-double-billing', () => {
  test('findNextMeterReading builds correct query with and without descendantContractIds', async () => {
    const capturedArgs: any[] = [];
    const fakeClient = {
      meterReading: {
        findFirst: async (args: any) => {
          capturedArgs.push(args);
          return null;
        },
      },
    } as unknown as InvoiceDbClient;
    const targetMonth = new Date('2026-05-01T00:00:00.000Z');

    await findNextMeterReading(CONTRACT_ID, METER_TYPE.ELECTRICITY, targetMonth, fakeClient);
    assert.deepEqual(capturedArgs[0], {
      where: {
        meterType: METER_TYPE.ELECTRICITY,
        invoice: {
          invoiceType: INVOICE_TYPE.MONTHLY,
          status: { not: INVOICE_STATUS.CANCELLED },
          OR: [{ contractId: CONTRACT_ID, billingMonth: { gt: targetMonth } }],
        },
      },
      orderBy: [{ invoice: { billingMonth: 'asc' } }, { recordedAt: 'asc' }],
      select: { currentValue: true, invoice: { select: { status: true } } },
    });

    await findNextMeterReading(CONTRACT_ID, METER_TYPE.WATER, targetMonth, fakeClient, [
      CONTRACT_ID,
      NEXT_CONTRACT_ID,
      NEXT_CONTRACT_ID,
      THIRD_CONTRACT_ID,
    ]);
    assert.deepEqual(capturedArgs[1].where.invoice.OR, [
      { contractId: CONTRACT_ID, billingMonth: { gt: targetMonth } },
      {
        contractId: { in: [NEXT_CONTRACT_ID, THIRD_CONTRACT_ID] },
        billingMonth: { gte: targetMonth },
      },
    ]);
  });

  test('findDescendantContractIds walks multi-hop renewals, scopes by tenantId, and stops on cycles', async () => {
    const edges = new Map<string, string[]>([
      [CONTRACT_ID, [NEXT_CONTRACT_ID]],
      [NEXT_CONTRACT_ID, [THIRD_CONTRACT_ID]],
      [THIRD_CONTRACT_ID, [CONTRACT_ID]],
    ]);
    const capturedWheres: any[] = [];
    const fakeClient = {
      contract: {
        findMany: async ({ where }: any) => {
          capturedWheres.push(where);
          const parents: string[] = where.renewedFromId.in;
          return parents.flatMap((p) => (edges.get(p) ?? []).map((id) => ({ id })));
        },
      },
    } as unknown as Pick<Prisma.TransactionClient, 'contract'>;

    const ids = await findDescendantContractIds(fakeClient, {
      id: CONTRACT_ID,
      tenantId: TENANT_ID,
    });
    assert.deepEqual(ids, [NEXT_CONTRACT_ID, THIRD_CONTRACT_ID]);
    assert.equal(capturedWheres[0].tenantId, TENANT_ID);
  });

  test('rejects backfill with 409 LATER_INVOICE_ALREADY_ISSUED when next month is ISSUED or PAID (no upload)', async () => {
    for (const status of [
      INVOICE_STATUS.ISSUED,
      INVOICE_STATUS.PAID,
      INVOICE_STATUS.OVERDUE,
      INVOICE_STATUS.PARTIALLY_PAID,
    ]) {
      let uploaded = false;
      const service = createInvoiceService(
        makeDeps({
          findNextMeterReading: async () => ({
            currentValue: new Prisma.Decimal('200.000'),
            invoice: { status },
          }),
          uploadPhoto: async () => {
            uploaded = true;
            return { assetRef: 'ref', publicId: 'pub' };
          },
        }),
      );

      await assert.rejects(
        () =>
          service.recordMeterReading(
            landlordActor,
            CONTRACT_ID,
            { billingMonth: '2026-05', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
            PNG_BYTES,
          ),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'LATER_INVOICE_ALREADY_ISSUED' &&
          err.message ===
            'Không thể ghi bù chỉ số kỳ trước khi hóa đơn kỳ tiếp theo đã được phát hành',
        `Expected ${status} to block backfill`,
      );
      assert.equal(uploaded, false);
    }
  });

  test('later month DRAFT: rejects M-1 > M with 422 INVALID_METER_READING, allows M-1 === M and M-1 < M', async () => {
    let uploaded = false;
    const serviceGreater = createInvoiceService(
      makeDeps({
        findNextMeterReading: async () => ({
          currentValue: new Prisma.Decimal('200.000'),
          invoice: { status: INVOICE_STATUS.DRAFT },
        }),
        uploadPhoto: async () => {
          uploaded = true;
          return { assetRef: 'ref', publicId: 'pub' };
        },
      }),
    );

    await assert.rejects(
      () =>
        serviceGreater.recordMeterReading(
          landlordActor,
          CONTRACT_ID,
          { billingMonth: '2026-05', meterType: METER_TYPE.ELECTRICITY, currentValue: 201 },
          PNG_BYTES,
        ),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 422 &&
        err.code === 'INVALID_METER_READING' &&
        err.message === 'Chỉ số mới không được lớn hơn chỉ số đã ghi nhận của kỳ tiếp theo',
    );
    assert.equal(uploaded, false);

    const equalRes = await serviceGreater.recordMeterReading(
      landlordActor,
      CONTRACT_ID,
      { billingMonth: '2026-05', meterType: METER_TYPE.ELECTRICITY, currentValue: 200 },
      PNG_BYTES,
    );
    assert.equal(equalRes.meterReading.currentValue, 200);
    assert.equal(uploaded, true);

    const lessRes = await serviceGreater.recordMeterReading(
      landlordActor,
      CONTRACT_ID,
      { billingMonth: '2026-05', meterType: METER_TYPE.ELECTRICITY, currentValue: 180 },
      PNG_BYTES,
    );
    assert.equal(lessRes.meterReading.currentValue, 180);
  });

  test('renewal chain successor is checked and TOCTOU inside transaction rolls back uploaded photo', async () => {
    let seenDescendants: string[] | undefined;
    let callCount = 0;
    let rolledBackPublicId: string | null = null;

    const c1 = makeContract({
      status: CONTRACT_RENEWED_STATUS,
      renewedContracts: [{ id: NEXT_CONTRACT_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
    });

    const service = createInvoiceService(
      makeDeps({
        findContractForMeterReading: async () => c1,
        findDescendantContractIds: async () => [NEXT_CONTRACT_ID],
        findNextMeterReading: async (_id, _type, _month, _client, descendantIds) => {
          seenDescendants = descendantIds;
          callCount += 1;
          if (callCount === 1) {
            return null;
          }
          return {
            currentValue: new Prisma.Decimal('180.000'),
            invoice: { status: INVOICE_STATUS.ISSUED },
          };
        },
        uploadPhoto: async () => ({
          assetRef: 'rentmate/meter-readings/toctou.png',
          publicId: 'pub-toctou',
        }),
        rollbackPhoto: async (publicId) => {
          rolledBackPublicId = publicId;
        },
      }),
    );

    await assert.rejects(
      () =>
        service.recordMeterReading(
          landlordActor,
          CONTRACT_ID,
          { billingMonth: '2026-06', meterType: METER_TYPE.ELECTRICITY, currentValue: 150 },
          PNG_BYTES,
        ),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'LATER_INVOICE_ALREADY_ISSUED',
    );
    assert.deepEqual(seenDescendants, [NEXT_CONTRACT_ID]);
    assert.equal(callCount, 2);
    assert.equal(rolledBackPublicId, 'pub-toctou');
  });
});

describe('Low #3: selective billedInvoiceId release in updateDraftInvoice', () => {
  test('repository helpers select linked tickets and release only requested IDs (no-op when empty)', async () => {
    let findArgs: any;
    let updateArgs: any;
    const tx = {
      repairTicket: {
        findMany: async (args: any) => {
          findArgs = args;
          return [];
        },
        updateMany: async (args: any) => {
          updateArgs = args;
          return { count: 1 };
        },
      },
    } as unknown as Prisma.TransactionClient;

    await findBilledRepairTicketsForInvoice(tx, INVOICE_ID);
    assert.deepEqual(findArgs, {
      where: { billedInvoiceId: INVOICE_ID },
      orderBy: { createdAt: 'asc' },
      select: { id: true, title: true, repairCost: true },
    });

    const noopCount = await releaseRepairTicketsByIds(tx, INVOICE_ID, []);
    assert.equal(noopCount, 0);
    assert.equal(updateArgs, undefined);

    const releasedCount = await releaseRepairTicketsByIds(tx, INVOICE_ID, [TICKET_2_ID]);
    assert.equal(releasedCount, 1);
    assert.deepEqual(updateArgs, {
      where: { id: { in: [TICKET_2_ID] }, billedInvoiceId: INVOICE_ID },
      data: { billedInvoiceId: null },
    });
  });

  test('removing 1 of 2 REPAIR items releases only the removed ticket', async () => {
    let fullReleaseCalled = false;
    let releasedIds: string[] = [];

    const service = createInvoiceService(
      makeDeps({
        findBilledRepairTicketsForInvoice: async () => [
          { id: TICKET_1_ID, title: 'Sửa ổ cắm', repairCost: new Prisma.Decimal('150000.00') },
          { id: TICKET_2_ID, title: 'Thay vòi sen ', repairCost: new Prisma.Decimal('250000.00') },
        ],
        releaseRepairTicketsForInvoice: async () => {
          fullReleaseCalled = true;
          return 2;
        },
        releaseRepairTicketsByIds: async (_tx, _invoiceId, ticketIds) => {
          releasedIds = ticketIds;
          return ticketIds.length;
        },
      }),
    );

    await service.updateDraftInvoice(landlordActor, INVOICE_ID, {
      items: [
        { itemType: INVOICE_ITEM_TYPE.RENT, description: 'Tiền phòng', quantity: 1, unitPrice: 3000000 },
        {
          itemType: INVOICE_ITEM_TYPE.REPAIR,
          description: ' Chi phí sửa chữa: Thay vòi sen ',
          quantity: 1,
          unitPrice: 250000,
        },
      ],
    });

    assert.equal(fullReleaseCalled, false);
    assert.deepEqual(releasedIds, [TICKET_1_ID]);
  });

  test('duplicate title+amount keeps exact remaining count and releases only surplus ticket', async () => {
    let releasedIds: string[] = [];
    let fullReleaseCalled = false;

    const service = createInvoiceService(
      makeDeps({
        findBilledRepairTicketsForInvoice: async () => [
          { id: TICKET_1_ID, title: 'Thay bóng đèn', repairCost: new Prisma.Decimal('100000.00') },
          { id: TICKET_2_ID, title: 'Thay bóng đèn', repairCost: new Prisma.Decimal('100000.00') },
          { id: TICKET_3_ID, title: 'Thay bóng đèn', repairCost: new Prisma.Decimal('100000.00') },
        ],
        releaseRepairTicketsForInvoice: async () => {
          fullReleaseCalled = true;
          return 3;
        },
        releaseRepairTicketsByIds: async (_tx, _invoiceId, ticketIds) => {
          releasedIds = ticketIds;
          return ticketIds.length;
        },
      }),
    );

    await service.updateDraftInvoice(landlordActor, INVOICE_ID, {
      items: [
        {
          itemType: INVOICE_ITEM_TYPE.REPAIR,
          description: 'Chi phí sửa chữa: Thay bóng đèn',
          quantity: 1,
          unitPrice: 100000,
        },
      ],
    });

    assert.equal(fullReleaseCalled, false);
    assert.deepEqual(releasedIds, [TICKET_2_ID, TICKET_3_ID]);
  });

  test('removing all REPAIR items calls full releaseRepairTicketsForInvoice', async () => {
    let fullReleaseInvoiceId: string | null = null;
    let findBilledCalled = false;
    let releaseByIdsCalled = false;

    const service = createInvoiceService(
      makeDeps({
        findBilledRepairTicketsForInvoice: async () => {
          findBilledCalled = true;
          return [];
        },
        releaseRepairTicketsForInvoice: async (_tx, invoiceId) => {
          fullReleaseInvoiceId = invoiceId;
          return 2;
        },
        releaseRepairTicketsByIds: async () => {
          releaseByIdsCalled = true;
          return 0;
        },
      }),
    );

    await service.updateDraftInvoice(landlordActor, INVOICE_ID, {
      items: [
        { itemType: INVOICE_ITEM_TYPE.RENT, description: 'Tiền phòng', quantity: 1, unitPrice: 3000000 },
      ],
    });

    assert.equal(fullReleaseInvoiceId, INVOICE_ID);
    assert.equal(findBilledCalled, false);
    assert.equal(releaseByIdsCalled, false);
  });
});

describe('findRoomForMeterReadingAccess status filter parity', () => {
  test('tenant access filter allows ACTIVE, LIQUIDATING, and EXPIRED+pendingMoveout:true without OR collision', async () => {
    let capturedArgs: any;
    const fakeClient = {
      room: {
        findFirst: async (args: any) => {
          capturedArgs = args;
          return { id: ROOM_ID, contracts: [{ id: CONTRACT_ID }] };
        },
      },
    } as unknown as InvoiceDbClient;

    const result = await findRoomForMeterReadingAccess(
      ROOM_ID,
      { id: TENANT_ID, role: 'TENANT' },
      fakeClient,
    );

    const expectedContractFilter = {
      AND: [
        {
          OR: [
            { status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] } },
            { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
          ],
        },
        {
          OR: [
            { tenantId: TENANT_ID },
            { contractResidents: { some: { userId: TENANT_ID, leftAt: null } } },
          ],
        },
      ],
    };

    assert.deepEqual(result, { id: ROOM_ID, activeContractId: CONTRACT_ID });
    assert.deepEqual(capturedArgs.where, {
      id: ROOM_ID,
      contracts: { some: expectedContractFilter },
    });
    assert.deepEqual(capturedArgs.select, {
      id: true,
      contracts: {
        where: expectedContractFilter,
        select: { id: true },
        take: 1,
      },
    });
  });
});

interface SimulatedContract {
  id: string;
  roomId: string;
  propertyId: string;
  status: string;
  pendingMoveout: boolean;
  tenantId: string;
  activeResidentIds: string[];
}

function matchesWhere(contract: SimulatedContract, where: any): boolean {
  if (!where) return true;
  if (where.roomId !== undefined && contract.roomId !== where.roomId) return false;
  if (where.room?.propertyId !== undefined && contract.propertyId !== where.room.propertyId) {
    return false;
  }
  if (where.status !== undefined) {
    if (typeof where.status === 'string') {
      if (contract.status !== where.status) return false;
    } else if (Array.isArray(where.status.in)) {
      if (!where.status.in.includes(contract.status)) return false;
    }
  }
  if (where.pendingMoveout !== undefined && contract.pendingMoveout !== where.pendingMoveout) {
    return false;
  }
  if (where.tenantId !== undefined && contract.tenantId !== where.tenantId) return false;
  if (where.contractResidents?.some) {
    const cond = where.contractResidents.some;
    if (cond.leftAt === null && !contract.activeResidentIds.includes(cond.userId)) {
      return false;
    }
  }
  if (Array.isArray(where.OR) && !where.OR.some((clause: any) => matchesWhere(contract, clause))) {
    return false;
  }
  if (Array.isArray(where.AND) && !where.AND.every((clause: any) => matchesWhere(contract, clause))) {
    return false;
  }
  return true;
}

function toContractRecord(c: SimulatedContract) {
  return {
    id: c.id,
    roomId: c.roomId,
    room: {
      propertyId: c.propertyId,
      property: { landlordId: LANDLORD_ID },
    },
  };
}

function makeTicketMutationRow(overrides: Partial<RepairTicketMutationRow> = {}): RepairTicketMutationRow {
  return {
    id: TICKET_1_ID,
    propertyId: PROPERTY_ID,
    roomId: ROOM_ID,
    createdById: TENANT_ID,
    title: 'Hỏng khóa cửa',
    status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
    resolutionPlan: 'Thay ổ khóa mới',
    repairCost: 200000,
    costBearer: REPAIR_COST_BEARER.LANDLORD,
    scheduledAt: new Date('2026-11-20T09:00:00.000Z'),
    completedAt: new Date(Date.now() - 60 * 60 * 1000),
    closedAt: null,
    createdAt: new Date('2026-11-19T09:00:00.000Z'),
    property: { id: PROPERTY_ID, landlordId: LANDLORD_ID },
    ...overrides,
  };
}

function makeTicketDetailRow(overrides: Partial<RepairTicketDetailRow> = {}): RepairTicketDetailRow {
  return {
    id: TICKET_1_ID,
    propertyId: PROPERTY_ID,
    roomId: ROOM_ID,
    createdById: TENANT_ID,
    billedInvoiceId: null,
    title: 'Hỏng khóa cửa',
    description: 'Khóa bị kẹt không mở được',
    priority: REPAIR_TICKET_PRIORITY.HIGH,
    status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
    resolutionPlan: 'Thay ổ khóa mới',
    repairCost: 200000,
    costBearer: REPAIR_COST_BEARER.LANDLORD,
    scheduledAt: new Date('2026-11-20T09:00:00.000Z'),
    completedAt: new Date(Date.now() - 60 * 60 * 1000),
    closedAt: null,
    createdAt: new Date('2026-11-19T09:00:00.000Z'),
    property: { id: PROPERTY_ID, name: 'Nhà trọ Hoa Mai', address: '123 Đường A' },
    room: { id: ROOM_ID, roomCode: 'P.201' },
    createdBy: { id: TENANT_ID, fullName: 'Người thuê A', avatarUrl: null },
    attachments: [],
    ...overrides,
  };
}

describe('Low #1: repair-ticket residency allows LIQUIDATING and EXPIRED+pendingMoveout:true', () => {
  test('findActiveResidencyForRoom and findActiveResidencyForProperty evaluate both status and residency conditions', async () => {
    let activeContract: SimulatedContract = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      propertyId: PROPERTY_ID,
      status: CONTRACT_STATUS.ACTIVE,
      pendingMoveout: false,
      tenantId: TENANT_ID,
      activeResidentIds: [CO_RESIDENT_ID],
    };

    const fakeDb = {
      contract: {
        findFirst: async ({ where }: any) =>
          matchesWhere(activeContract, where) ? toContractRecord(activeContract) : null,
      },
    } as unknown as Parameters<typeof RepairTicketRepository.findActiveResidencyForRoom>[0];

    const scenarios: Array<{
      name: string;
      status: string;
      pendingMoveout: boolean;
      userId: string;
      expected: boolean;
    }> = [
      { name: 'ACTIVE tenant', status: CONTRACT_STATUS.ACTIVE, pendingMoveout: false, userId: TENANT_ID, expected: true },
      { name: 'LIQUIDATING tenant', status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: false, userId: TENANT_ID, expected: true },
      { name: 'LIQUIDATING co-resident', status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: false, userId: CO_RESIDENT_ID, expected: true },
      { name: 'LIQUIDATING stranger', status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: false, userId: STRANGER_ID, expected: false },
      { name: 'EXPIRED pendingMoveout:true tenant', status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true, userId: TENANT_ID, expected: true },
      { name: 'EXPIRED pendingMoveout:true stranger', status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true, userId: STRANGER_ID, expected: false },
      { name: 'EXPIRED pendingMoveout:false tenant', status: CONTRACT_STATUS.EXPIRED, pendingMoveout: false, userId: TENANT_ID, expected: false },
      { name: 'TERMINATED tenant', status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false, userId: TENANT_ID, expected: false },
      { name: 'CANCELLED tenant', status: CONTRACT_STATUS.CANCELLED, pendingMoveout: false, userId: TENANT_ID, expected: false },
    ];

    for (const s of scenarios) {
      activeContract = { ...activeContract, status: s.status, pendingMoveout: s.pendingMoveout };
      const roomMatch = await RepairTicketRepository.findActiveResidencyForRoom(fakeDb, ROOM_ID, s.userId);
      const propMatch = await RepairTicketRepository.findActiveResidencyForProperty(fakeDb, PROPERTY_ID, s.userId);
      assert.equal(Boolean(roomMatch), s.expected, `Room check failed for ${s.name}`);
      assert.equal(Boolean(propMatch), s.expected, `Property check failed for ${s.name}`);
    }
  });

  test('findTenantActiveScope and findActiveResidentUserIdsForRoom allow LIQUIDATING and EXPIRED+pendingMoveout:true', async () => {
    let activeContract: SimulatedContract = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      propertyId: PROPERTY_ID,
      status: CONTRACT_STATUS.LIQUIDATING,
      pendingMoveout: false,
      tenantId: TENANT_ID,
      activeResidentIds: [CO_RESIDENT_ID],
    };

    const capturedFindManyWheres: any[] = [];
    const capturedFindFirstWheres: any[] = [];

    stub(prisma.contract, 'findMany', async ({ where }: any) => {
      capturedFindManyWheres.push(where);
      return matchesWhere(activeContract, where)
        ? [{ roomId: activeContract.roomId, room: { propertyId: activeContract.propertyId } }]
        : [];
    });

    const fakeDb = {
      contract: {
        findFirst: async ({ where }: any) => {
          capturedFindFirstWheres.push(where);
          return matchesWhere(activeContract, where)
            ? {
                tenantId: activeContract.tenantId,
                contractResidents: activeContract.activeResidentIds.map((userId) => ({ userId })),
              }
            : null;
        },
      },
    } as unknown as Parameters<typeof RepairTicketRepository.findActiveResidentUserIdsForRoom>[0];

    const scenarios = [
      { name: 'ACTIVE', status: CONTRACT_STATUS.ACTIVE, pendingMoveout: false, expected: true },
      { name: 'LIQUIDATING', status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: false, expected: true },
      { name: 'EXPIRED pendingMoveout:true', status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true, expected: true },
      { name: 'EXPIRED pendingMoveout:false', status: CONTRACT_STATUS.EXPIRED, pendingMoveout: false, expected: false },
      { name: 'TERMINATED', status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false, expected: false },
      { name: 'CANCELLED', status: CONTRACT_STATUS.CANCELLED, pendingMoveout: false, expected: false },
    ];

    const expectedStatusOr = [
      { status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] } },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
    ];

    for (const s of scenarios) {
      activeContract = { ...activeContract, status: s.status, pendingMoveout: s.pendingMoveout };

      const scope = await RepairTicketRepository.findTenantActiveScope(TENANT_ID);
      assert.deepEqual(
        scope,
        s.expected
          ? { activeRoomIds: [ROOM_ID], activePropertyIds: [PROPERTY_ID] }
          : { activeRoomIds: [], activePropertyIds: [] },
        `findTenantActiveScope mismatch for ${s.name}`,
      );

      const residentIds = await RepairTicketRepository.findActiveResidentUserIdsForRoom(fakeDb, ROOM_ID);
      assert.deepEqual(
        residentIds,
        s.expected ? [TENANT_ID, CO_RESIDENT_ID] : [],
        `findActiveResidentUserIdsForRoom mismatch for ${s.name}`,
      );
    }

    assert.deepEqual(capturedFindManyWheres[0].AND[0].OR, expectedStatusOr);
    assert.deepEqual(capturedFindFirstWheres[0].OR, expectedStatusOr);
  });

  test('service read, accept, reopen, and create allow LIQUIDATING and EXPIRED+pendingMoveout:true and block EXPIRED+pendingMoveout:false', async () => {
    let activeContract: SimulatedContract = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      propertyId: PROPERTY_ID,
      status: CONTRACT_STATUS.LIQUIDATING,
      pendingMoveout: false,
      tenantId: TENANT_ID,
      activeResidentIds: [],
    };
    let ticketRow = makeTicketMutationRow();
    let detailRow = makeTicketDetailRow();

    const tx = {
      $queryRaw: async () => [{ id: TICKET_1_ID }],
      contract: {
        findFirst: async ({ where }: any) =>
          matchesWhere(activeContract, where) ? toContractRecord(activeContract) : null,
      },
      repairTicket: {
        findUnique: async () => ticketRow,
        create: async ({ data }: any) => ({ id: TICKET_1_ID, ...data }),
        update: async ({ data }: any) => {
          ticketRow = { ...ticketRow, status: data.status ?? ticketRow.status, closedAt: data.closedAt ?? null };
          detailRow = { ...detailRow, status: ticketRow.status, closedAt: ticketRow.closedAt };
          return ticketRow;
        },
      },
      notification: { create: async () => ({}), createMany: async () => ({ count: 0 }) },
      auditLog: { create: async () => ({}), findMany: async () => [] },
    };

    stub(prisma.contract, 'findFirst', async ({ where }: any) =>
      matchesWhere(activeContract, where) ? toContractRecord(activeContract) : null,
    );
    stub(prisma, '$transaction', async (fn: any) => fn(tx));
    stub(RepairTicketRepository, 'findTicketForMutation', async () => ticketRow);
    stub(RepairTicketRepository, 'findTicketDetailById', async () => detailRow);
    stub(RepairTicketRepository, 'findReopenAuditLogs', async () => []);
    stub(RepairTicketRepository, 'findActiveResidentUserIdsForRoom', async () => [TENANT_ID]);
    stub(RepairTicketRepository, 'createTicketWithAttachments', async () => detailRow);

    for (const allowed of [
      { status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: false },
      { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
    ]) {
      activeContract = { ...activeContract, ...allowed };
      ticketRow = makeTicketMutationRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });
      detailRow = makeTicketDetailRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });

      const readRes = await RepairTicketService.getRepairTicketDetail(TICKET_1_ID, tenantUser);
      assert.equal(readRes.id, TICKET_1_ID);

      const createdRes = await RepairTicketService.createRepairTicket(
        {
          roomId: ROOM_ID,
          title: 'Hỏng khóa cửa',
          description: 'Khóa bị kẹt không mở được',
          priority: REPAIR_TICKET_PRIORITY.HIGH,
        },
        [],
        tenantUser,
      );
      assert.equal(createdRes.id, TICKET_1_ID);

      const acceptedRes = await RepairTicketService.confirmCompletion(TICKET_1_ID, tenantUser);
      assert.equal(acceptedRes.status, REPAIR_TICKET_STATUS.CLOSED);

      ticketRow = makeTicketMutationRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });
      detailRow = makeTicketDetailRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });
      const reopenedRes = await RepairTicketService.rejectCompletion(
        TICKET_1_ID,
        { reason: 'Vẫn còn bị kẹt ổ khóa' },
        [],
        tenantUser,
      );
      assert.equal(reopenedRes.status, REPAIR_TICKET_STATUS.IN_PROGRESS);
    }

    activeContract = { ...activeContract, status: CONTRACT_STATUS.EXPIRED, pendingMoveout: false };
    ticketRow = makeTicketMutationRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });
    detailRow = makeTicketDetailRow({ status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION });

    await assert.rejects(
      () => RepairTicketService.getRepairTicketDetail(TICKET_1_ID, tenantUser),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404,
    );
    await assert.rejects(
      () =>
        RepairTicketService.createRepairTicket(
          {
            roomId: ROOM_ID,
            title: 'Hỏng khóa cửa',
            description: 'Khóa bị kẹt không mở được',
            priority: REPAIR_TICKET_PRIORITY.HIGH,
          },
          [],
          tenantUser,
        ),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404,
    );
    await assert.rejects(
      () => RepairTicketService.confirmCompletion(TICKET_1_ID, tenantUser),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404,
    );
    await assert.rejects(
      () =>
        RepairTicketService.rejectCompletion(
          TICKET_1_ID,
          { reason: 'Vẫn còn bị kẹt ổ khóa' },
          [],
          tenantUser,
        ),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404,
    );
  });
});
