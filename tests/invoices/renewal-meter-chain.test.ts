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
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { calculateMonthlyRent } from '../../src/modules/invoices/invoice.calculator';
import {
  findPreviousMeterReading,
  type InvoiceDbClient,
} from '../../src/modules/invoices/invoice.repository';
import {
  createInvoiceService,
  type InvoiceServiceDeps,
} from '../../src/modules/invoices/invoice.service';
import type { ContractForMeterReading } from '../../src/modules/invoices/invoice.types';
import { findLatestMeterReadings } from '../../src/modules/liquidations/liquidation.repository';
import { createContractLiquidation } from '../../src/modules/liquidations/liquidation.service';
import { prisma } from '../../src/infrastructure/database/prisma';
import { ResidenceReportRepository } from '../../src/modules/residence-reports/residence-report.repository';
import { ResidenceReportService } from '../../src/modules/residence-reports/residence-report.service';
import type { CurrentUser } from '../../src/common/middleware/require-role';

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655441001';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655441002';
const PROPERTY_ID = '550e8400-e29b-41d4-a716-446655441003';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655441004';
const C1_ID = '550e8400-e29b-41d4-a716-446655441101';
const C2_ID = '550e8400-e29b-41d4-a716-446655441102';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655441201';
const READING_ID = '550e8400-e29b-41d4-a716-446655441301';

const landlordActor = { id: LANDLORD_ID, role: 'LANDLORD' };

function makeContract(overrides: Partial<ContractForMeterReading> = {}): ContractForMeterReading {
  return {
    id: C2_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    status: CONTRACT_STATUS.ACTIVE,
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    startDate: new Date('2026-07-01T00:00:00.000Z'),
    endDate: new Date('2027-06-30T00:00:00.000Z'),
    renewedFromId: C1_ID,
    activatedAt: new Date('2026-07-01T00:00:00.000Z'),
    room: {
      id: ROOM_ID,
      roomCode: 'P101',
      property: {
        id: PROPERTY_ID,
        landlordId: LANDLORD_ID,
      },
    },
    handoverRecord: null,
    contractServiceFees: [],
    ...overrides,
  };
}

function makeDeps(overrides: Partial<InvoiceServiceDeps> = {}): InvoiceServiceDeps {
  return {
    runInTransaction: async (fn) => fn({} as Prisma.TransactionClient),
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
    findInvoiceByIdForContract: async () => null,
    findInvoiceWithDetailsById: async () => null,
    findInvoiceItemsByInvoiceId: async () => [],
    findInvoiceForLifecycle: async () => null,
    findInvoicesForActor: async () => ({ items: [], totalItems: 0 }),
    countBlockingPaymentProofs: async () => 0,
    markInvoiceIssued: async () => {},
    markInvoiceCancelled: async () => {},
    findBillableRepairTickets: async () => [],
    resolveTenancyStartedAt: async () => new Date('2026-01-01T00:00:00.000Z'),
    markRepairTicketsBilled: async () => {},
    releaseRepairTicketsForInvoice: async () => 0,
    replaceInvoiceItemsAndUpdateTotals: async () => {},
    upsertMeterReading: async (_tx, data) => ({
      id: READING_ID,
      invoiceId: data.invoiceId,
      recordedById: data.recordedById,
      meterType: data.meterType,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
      invoice: {
        contractId: C2_ID,
        billingMonth: new Date('2026-07-01T00:00:00.000Z'),
      },
    }),
    findRoomMeterReadings: async () => ({ items: [], totalItems: 0 }),
    uploadPhoto: async () => ({ assetRef: 'rentmate/meter-readings/x.png', publicId: 'x' }),
    rollbackPhoto: async () => {},
    recordAuditLog: async () => {},
    createNotification: async () => {},
    createNotificationsBatch: async () => {},
    ...overrides,
  };
}

const undoList: Array<() => void> = [];
afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

describe('BE-176 Task 3: Renewal meter chain, final-month billing, liquidation & CT01', () => {
  test('1. Renewed C2 electricity bill uses C1 previous reading (1,500 -> 1,600 = 100 kWh, 350,000 VND)', async () => {
    let seenContractIds: string[] | undefined;
    const service = createInvoiceService(
      makeDeps({
        resolveTenancyContractChain: async () => ({
          ids: [C2_ID, C1_ID],
          rootHandover: {
            electricityE0: new Prisma.Decimal('1200.000'),
            waterW0: new Prisma.Decimal('50.000'),
          },
        }),
        findPreviousMeterReading: async (_contractId, _meterType, _targetMonth, _client, contractIds) => {
          seenContractIds = contractIds;
          return { currentValue: new Prisma.Decimal('1500.000') };
        },
      }),
    );

    const res = await service.recordMeterReading(landlordActor, C2_ID, {
      billingMonth: '2026-07',
      meterType: METER_TYPE.ELECTRICITY,
      currentValue: 1600,
    });

    assert.deepEqual(seenContractIds, [C2_ID, C1_ID]);
    assert.equal(res.meterReading.previousValue, 1500);
    assert.equal(res.meterReading.currentValue, 1600);
    assert.equal(res.usage, 100);
    assert.equal(res.amount, 350_000);
  });

  test('2. Root handover fallback when C2 has no handoverRecord and no monthly readings exist', async () => {
    const service = createInvoiceService(
      makeDeps({
        findContractForMeterReading: async () => makeContract({ handoverRecord: null }),
        resolveTenancyContractChain: async () => ({
          ids: [C2_ID, C1_ID],
          rootHandover: {
            electricityE0: new Prisma.Decimal('1200.000'),
            waterW0: new Prisma.Decimal('50.000'),
          },
        }),
        findPreviousMeterReading: async () => null,
      }),
    );

    const res = await service.recordMeterReading(landlordActor, C2_ID, {
      billingMonth: '2026-07',
      meterType: METER_TYPE.ELECTRICITY,
      currentValue: 1300,
    });

    assert.equal(res.meterReading.previousValue, 1200);
    assert.equal(res.usage, 100);
    assert.equal(res.amount, 350_000);
  });

  test('3. Early renewal: RENEWED C1 allows June 2026, blocks July 2026 (409); C2 blocks June 2026 (422)', async () => {
    const c1 = makeContract({
      id: C1_ID,
      status: CONTRACT_RENEWED_STATUS,
      renewedFromId: null,
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-06-30T00:00:00.000Z'),
      activatedAt: new Date('2026-01-01T00:00:00.000Z'),
      handoverRecord: {
        electricityE0: new Prisma.Decimal('1000.000'),
        waterW0: new Prisma.Decimal('10.000'),
      },
      renewedContracts: [{ id: C2_ID, startDate: new Date('2026-07-01T00:00:00.000Z') }],
    });

    const c1Service = createInvoiceService(
      makeDeps({
        findContractForMeterReading: async () => c1,
      }),
    );

    // June 2026 is before C2.startDate (2026-07-01) -> ALLOWED
    const juneReading = await c1Service.recordMeterReading(landlordActor, C1_ID, {
      billingMonth: '2026-06',
      meterType: METER_TYPE.ELECTRICITY,
      currentValue: 1100,
    });
    assert.equal(juneReading.usage, 100);

    // July 2026 is >= C2.startDate (2026-07-01) -> BLOCKED with 409 INVALID_CONTRACT_STATUS
    await assert.rejects(
      () =>
        c1Service.recordMeterReading(landlordActor, C1_ID, {
          billingMonth: '2026-07',
          meterType: METER_TYPE.ELECTRICITY,
          currentValue: 1200,
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'INVALID_CONTRACT_STATUS',
    );

    // C2 (activatedAt = 2026-07-01) blocks June 2026 with 422 INVALID_BILLING_MONTH
    const c2Service = createInvoiceService(
      makeDeps({
        findContractForMeterReading: async () =>
          makeContract({
            id: C2_ID,
            status: CONTRACT_STATUS.ACTIVE,
            activatedAt: new Date('2026-07-01T00:00:00.000Z'),
          }),
      }),
    );
    await assert.rejects(
      () =>
        c2Service.recordMeterReading(landlordActor, C2_ID, {
          billingMonth: '2026-06',
          meterType: METER_TYPE.ELECTRICITY,
          currentValue: 1200,
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_BILLING_MONTH',
    );
  });

  test('4. Mid-month renewal (C1 end 2026-06-15, C2 start 2026-06-16): 15/30 + 15/30 and ancestor lte query', async () => {
    const c1Rent = calculateMonthlyRent(
      3_000_000,
      '2026-06',
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-06-15T00:00:00.000Z'),
    );
    assert.equal(c1Rent.itemType, INVOICE_ITEM_TYPE.PRORATED_RENT);
    assert.equal(c1Rent.daysBilled, 15);
    assert.equal(c1Rent.daysInMonth, 30);
    assert.equal(c1Rent.amount, 1_500_000);

    const c2Rent = calculateMonthlyRent(
      3_000_000,
      '2026-06',
      new Date('2026-06-16T00:00:00.000Z'),
      new Date('2027-06-15T00:00:00.000Z'),
    );
    assert.equal(c2Rent.itemType, INVOICE_ITEM_TYPE.PRORATED_RENT);
    assert.equal(c2Rent.daysBilled, 15);
    assert.equal(c2Rent.daysInMonth, 30);
    assert.equal(c2Rent.amount, 1_500_000);

    let capturedQuery: Record<string, unknown> | undefined;
    const mockClient = {
      meterReading: {
        findFirst: async (args: Record<string, unknown>) => {
          capturedQuery = args;
          return { currentValue: new Prisma.Decimal('1500.000') };
        },
      },
    } as unknown as InvoiceDbClient;

    const juneMonth = new Date('2026-06-01T00:00:00.000Z');
    await findPreviousMeterReading(C2_ID, METER_TYPE.ELECTRICITY, juneMonth, mockClient, [C2_ID, C1_ID]);

    const where = capturedQuery?.where as {
      meterType: string;
      invoice: {
        invoiceType: string;
        status: { not: string };
        OR: Array<Record<string, unknown>>;
      };
    };
    assert.equal(where.meterType, METER_TYPE.ELECTRICITY);
    assert.equal(where.invoice.invoiceType, INVOICE_TYPE.MONTHLY);
    assert.equal(where.invoice.status.not, INVOICE_STATUS.CANCELLED);
    assert.deepEqual(where.invoice.OR, [
      { contractId: C2_ID, billingMonth: { lt: juneMonth } },
      { contractId: { in: [C1_ID] }, billingMonth: { lte: juneMonth } },
    ]);
  });

  test('5. Liquidation activeStart = max(activatedAt, startDate) rejects moveout before startDate on early-activated C2', async () => {
    const origTx = prisma.$transaction;
    undoList.push(() => {
      prisma.$transaction = origTx;
    });

    const mockTx = {
      $queryRaw: async () => [],
      contract: {
        findFirst: async () => ({ roomId: ROOM_ID }),
        findUnique: async () => ({
          id: C2_ID,
          roomId: ROOM_ID,
          tenantId: TENANT_ID,
          status: CONTRACT_STATUS.ACTIVE,
          renewedFromId: C1_ID,
          startDate: new Date('2026-07-01T00:00:00.000Z'),
          endDate: new Date('2027-06-30T00:00:00.000Z'),
          activatedAt: new Date('2026-06-15T00:00:00.000Z'),
          rentSnapshot: new Prisma.Decimal('3000000.00'),
          depositAmount: new Prisma.Decimal('3000000.00'),
          electricityRate: new Prisma.Decimal('3500.00'),
          waterRate: new Prisma.Decimal('18000.00'),
          room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
          handoverRecord: null,
          contractServiceFees: [],
          contractResidents: [],
          terminationNotices: [],
          invoices: [],
          liquidation: null,
        }),
      },
      invoice: { findMany: async () => [] },
      repairTicket: { findMany: async () => [] },
      meterReading: { findFirst: async () => null, findMany: async () => [] },
      complaint: { count: async () => 0 },
    };

    prisma.$transaction = (async (fn: (tx: typeof mockTx) => Promise<unknown>) =>
      fn(mockTx)) as unknown as typeof prisma.$transaction;

    await assert.rejects(
      () =>
        createContractLiquidation(LANDLORD_ID, {
          contractId: C2_ID,
          actualMoveout: new Date('2026-06-20T00:00:00.000Z'),
          finalElectricity: new Prisma.Decimal('1500'),
          finalWater: new Prisma.Decimal('50'),
          finalElectricPhotoUrl: `cloudinary-auth:v1:png:rentmate/liquidations/${C2_ID}/elec`,
          finalWaterPhotoUrl: `cloudinary-auth:v1:png:rentmate/liquidations/${C2_ID}/water`,
          targetRoomStatus: 'AVAILABLE',
          deductions: [],
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });

  test('6. findLatestMeterReadings excludes CANCELLED invoices, accepts chain ids, and sorts by billingMonth desc then recordedAt desc', async () => {
    let seenQueries: Array<Record<string, unknown>> = [];
    const mockTx = {
      meterReading: {
        findFirst: async (args: Record<string, unknown>) => {
          seenQueries.push(args);
          return null;
        },
        findMany: async (args: Record<string, unknown>) => {
          seenQueries.push(args);
          const where = args.where as { meterType: string };
          if (where.meterType === 'ELECTRICITY') {
            return [
              {
                id: 'r-older-late-recorded',
                currentValue: new Prisma.Decimal('1400.000'),
                recordedAt: new Date('2026-07-05T00:00:00.000Z'),
                invoice: { billingMonth: new Date('2026-05-01T00:00:00.000Z') },
              },
              {
                id: 'r-newer-month-early-recorded',
                currentValue: new Prisma.Decimal('1500.000'),
                recordedAt: new Date('2026-06-25T00:00:00.000Z'),
                invoice: { billingMonth: new Date('2026-06-01T00:00:00.000Z') },
              },
            ];
          }
          return [
            {
              id: 'w-1',
              currentValue: new Prisma.Decimal('42.000'),
              recordedAt: new Date('2026-06-25T00:00:00.000Z'),
              invoice: { billingMonth: new Date('2026-06-01T00:00:00.000Z') },
            },
          ];
        },
      },
    } as unknown as Prisma.TransactionClient;

    const result = await findLatestMeterReadings(mockTx, [C2_ID, C1_ID], 'exclude-inv');
    assert.equal(seenQueries.length, 2);

    for (const q of seenQueries) {
      const where = q.where as {
        invoiceId?: { not: string };
        invoice: { contractId: { in: string[] }; status: { not: string } };
      };
      assert.deepEqual(where.invoice.contractId, { in: [C2_ID, C1_ID] });
      assert.equal(where.invoice.status.not, INVOICE_STATUS.CANCELLED);
      assert.deepEqual(where.invoiceId, { not: 'exclude-inv' });
    }

    assert.equal(result.electricity, 1500);
    assert.equal(result.water, 42);

    // Verify billingMonth: null sorts last and equal (billingMonth, recordedAt) tie-breaks by id desc
    const tieBreakTx = {
      meterReading: {
        findMany: async (args: Record<string, unknown>) => {
          const where = args.where as { meterType: string };
          if (where.meterType === 'ELECTRICITY') {
            return [
              {
                id: 'r-null-month',
                currentValue: new Prisma.Decimal('9999.000'),
                recordedAt: new Date('2026-12-01T00:00:00.000Z'),
                invoice: { billingMonth: null },
              },
              {
                id: 'r-tie-a',
                currentValue: new Prisma.Decimal('1600.000'),
                recordedAt: new Date('2026-07-01T00:00:00.000Z'),
                invoice: { billingMonth: new Date('2026-07-01T00:00:00.000Z') },
              },
              {
                id: 'r-tie-b',
                currentValue: new Prisma.Decimal('1700.000'),
                recordedAt: new Date('2026-07-01T00:00:00.000Z'),
                invoice: { billingMonth: new Date('2026-07-01T00:00:00.000Z') },
              },
            ];
          }
          return [
            {
              id: 'w-null-month',
              currentValue: new Prisma.Decimal('99.000'),
              recordedAt: new Date('2026-12-01T00:00:00.000Z'),
              invoice: { billingMonth: null },
            },
            {
              id: 'w-dated',
              currentValue: new Prisma.Decimal('45.000'),
              recordedAt: new Date('2026-06-01T00:00:00.000Z'),
              invoice: { billingMonth: new Date('2026-06-01T00:00:00.000Z') },
            },
          ];
        },
      },
    } as unknown as Prisma.TransactionClient;

    const tieResult = await findLatestMeterReadings(tieBreakTx, [C2_ID, C1_ID]);
    assert.equal(tieResult.electricity, 1700);
    assert.equal(tieResult.water, 45);
  });

  test('7. CT01 residence-report resolves CONTRACT_HOLDER moveInDate to tenancy root (2026-01-01) and excludes from newResidentsWithinDays=30', async () => {
    const origFindProperty = ResidenceReportRepository.findOwnedProperty;
    const origFindContracts = ResidenceReportRepository.findActiveContractsWithResidents;
    const origResolve = (ResidenceReportRepository as { resolveTenancyStartedAt?: unknown }).resolveTenancyStartedAt;
    const origRecordViewAuditLog = ResidenceReportRepository.recordViewAuditLog;

    undoList.push(() => {
      ResidenceReportRepository.findOwnedProperty = origFindProperty;
      ResidenceReportRepository.findActiveContractsWithResidents = origFindContracts;
      ResidenceReportRepository.recordViewAuditLog = origRecordViewAuditLog;
      if (origResolve !== undefined) {
        (ResidenceReportRepository as { resolveTenancyStartedAt?: unknown }).resolveTenancyStartedAt = origResolve;
      } else {
        delete (ResidenceReportRepository as { resolveTenancyStartedAt?: unknown }).resolveTenancyStartedAt;
      }
    });

    ResidenceReportRepository.recordViewAuditLog = async () => {};

    ResidenceReportRepository.findOwnedProperty = async () => ({
      id: PROPERTY_ID,
      name: 'Nhà trọ Test',
      address: '123 Test',
    });
    ResidenceReportRepository.findActiveContractsWithResidents = async () => [
      {
        id: C2_ID,
        status: CONTRACT_STATUS.ACTIVE,
        renewedFromId: C1_ID,
        startDate: new Date('2026-07-01T00:00:00.000Z'),
        activatedAt: new Date('2026-07-01T00:00:00.000Z'),
        room: { id: ROOM_ID, roomCode: 'P101' },
        tenant: {
          id: TENANT_ID,
          fullName: 'Nguyễn Văn A',
          phone: '0901234567',
          dateOfBirth: new Date('2000-01-01T00:00:00.000Z'),
          address: 'HCM',
          idCardNumber: '079200001234',
          idCardIssuedDate: new Date('2022-01-01T00:00:00.000Z'),
          idCardIssuedPlace: 'CCS',
        },
        contractResidents: [],
      },
    ];
    (ResidenceReportRepository as { resolveTenancyStartedAt?: unknown }).resolveTenancyStartedAt = async () =>
      new Date('2026-01-01T00:00:00.000Z');

    const landlordUser: CurrentUser = {
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ',
    };

    const now = new Date('2026-07-10T00:00:00.000Z');
    const reportAll = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { onlyMissingData: false },
      landlordUser,
      now,
    );
    assert.equal(reportAll.residents.length, 1);
    assert.equal(reportAll.residents[0].residentRole, 'CONTRACT_HOLDER');
    assert.equal(reportAll.residents[0].moveInDate, '2026-01-01');

    const reportNew = await ResidenceReportService.getResidenceReport(
      PROPERTY_ID,
      { newResidentsWithinDays: 30, onlyMissingData: false },
      landlordUser,
      now,
    );
    assert.equal(reportNew.residents.length, 0);
  });
});
