import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';

import {
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
} from '../../src/common/constants/billing.constants';
import {
  CONTRACT_LIFECYCLE_RULES,
  LIQUIDATION_STATUS,
  LIQUIDATION_TARGET_ROOM_STATUS,
} from '../../src/common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { findLatestMeterReadings } from '../../src/modules/liquidations/liquidation.repository';
import {
  confirmLiquidation,
  createContractLiquidation,
  unilateralContractLiquidation,
} from '../../src/modules/liquidations/liquidation.service';
import { buildAuthenticatedAssetRef, mediaService } from '../../src/modules/media/media.service';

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

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440601';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440602';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440603';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440604';
const LIQUIDATION_ID = '550e8400-e29b-41d4-a716-446655440605';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655440606';
const DRAFT_INVOICE_ID = '550e8400-e29b-41d4-a716-446655440607';
const REPAIR_ID = '550e8400-e29b-41d4-a716-446655440608';
const RENTAL_REQUEST_ID = '550e8400-e29b-41d4-a716-446655440609';

const DRAFT_CANCEL_REASON = 'Đã hủy hóa đơn nháp để chuyển sang quyết toán thanh lý';

function makeMockTx(overrides: Record<string, any> = {}) {
  const events: string[] = [];
  const calls = {
    contractFindUnique: [] as any[],
    contractUpdate: [] as any[],
    contractResidentUpdateMany: [] as any[],
    roomUpdate: [] as any[],
    terminationNoticeUpdateMany: [] as any[],
    invoiceFindUnique: [] as any[],
    invoiceFindMany: [] as any[],
    invoiceCount: [] as any[],
    invoiceCreate: [] as any[],
    invoiceUpdate: [] as any[],
    meterReadingFindMany: [] as any[],
    meterReadingCreateMany: [] as any[],
    repairTicketFindMany: [] as any[],
    repairTicketUpdateMany: [] as any[],
    liquidationCreate: [] as any[],
    liquidationUpdate: [] as any[],
    auditLogCreate: [] as any[],
    notificationCreateMany: [] as any[],
    userUpdate: [] as any[],
  };

  const tx: any = {
    $queryRaw: async () => [],
    contract: {
      findFirst: async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }),
      findUnique: async (args: any) => {
        calls.contractFindUnique.push(args);
        return null;
      },
      update: async (args: any) => {
        calls.contractUpdate.push(args);
        return { id: CONTRACT_ID, tenantId: TENANT_ID, rentalRequestId: RENTAL_REQUEST_ID, ...args.data };
      },
    },
    contractResident: {
      updateMany: async (args: any) => {
        calls.contractResidentUpdateMany.push(args);
        return { count: 1 };
      },
    },
    room: {
      update: async (args: any) => {
        calls.roomUpdate.push(args);
        return { id: ROOM_ID, ...args.data };
      },
    },
    terminationNotice: {
      updateMany: async (args: any) => {
        calls.terminationNoticeUpdateMany.push(args);
        return { count: 0 };
      },
    },
    rentalRequest: {
      findUnique: async () => null,
    },
    roommateGroup: {
      update: async () => ({}),
    },
    complaint: {
      findFirst: async () => null,
      count: async () => 0,
    },
    invoice: {
      findUnique: async (args: any) => {
        calls.invoiceFindUnique.push(args);
        return { id: args.where.id, status: INVOICE_STATUS.DRAFT, dueAt: null };
      },
      findMany: async (args: any) => {
        calls.invoiceFindMany.push(args);
        return [];
      },
      count: async (args: any) => {
        calls.invoiceCount.push(args);
        return 0;
      },
      create: async (args: any) => {
        calls.invoiceCreate.push(args);
        return { id: INVOICE_ID, ...args.data };
      },
      update: async (args: any) => {
        calls.invoiceUpdate.push(args);
        if (args.data?.status === INVOICE_STATUS.CANCELLED) {
          events.push(`cancelInvoice:${args.where.id}`);
        }
        return { id: args.where.id, ...args.data };
      },
    },
    invoiceItem: {
      deleteMany: async () => ({ count: 0 }),
    },
    meterReading: {
      findMany: async (args: any) => {
        calls.meterReadingFindMany.push(args);
        return [];
      },
      deleteMany: async () => ({ count: 0 }),
      createMany: async (args: any) => {
        calls.meterReadingCreateMany.push(args);
        return { count: args.data.length };
      },
    },
    repairTicket: {
      findMany: async (args: any) => {
        calls.repairTicketFindMany.push(args);
        events.push('findUnbilledRepairs');
        return [];
      },
      updateMany: async (args: any) => {
        calls.repairTicketUpdateMany.push(args);
        if (args.data?.billedInvoiceId === null && args.where?.billedInvoiceId) {
          events.push(`releaseRepairs:${args.where.billedInvoiceId}`);
        }
        return { count: 1 };
      },
    },
    liquidation: {
      findFirst: async () => null,
      findUnique: async () => null,
      create: async (args: any) => {
        calls.liquidationCreate.push(args);
        return {
          id: LIQUIDATION_ID,
          ...args.data,
          createdAt: new Date('2026-12-15T00:00:00Z'),
          updatedAt: new Date('2026-12-15T00:00:00Z'),
          disputeReason: null,
          disputeEvidenceUrl: null,
          refundProofUrl: null,
          refundConfirmedAt: null,
        };
      },
      update: async (args: any) => {
        calls.liquidationUpdate.push(args);
        return {
          id: LIQUIDATION_ID,
          contractId: CONTRACT_ID,
          invoiceId: INVOICE_ID,
          actualMoveout: new Date('2026-12-15T00:00:00Z'),
          depositCredit: new Prisma.Decimal(3_000_000),
          finalBalance: new Prisma.Decimal(1_500_000),
          responseDeadline: new Date('2026-12-15T00:00:00Z'),
          disputeReason: null,
          disputeEvidenceUrl: null,
          refundProofUrl: null,
          refundConfirmedAt: null,
          inspectionUrl: null,
          unilateralReason: null,
          finalizedAt: null,
          targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
          createdAt: new Date('2026-12-10T00:00:00Z'),
          updatedAt: new Date('2026-12-15T00:00:00Z'),
          ...args.data,
        };
      },
    },
    auditLog: {
      create: async (args: any) => {
        calls.auditLogCreate.push(args);
        return { id: 'audit-1' };
      },
    },
    notification: {
      createMany: async (args: any) => {
        calls.notificationCreateMany.push(args);
        return { count: args.data.length };
      },
    },
    user: {
      update: async (args: any) => {
        calls.userUpdate.push(args);
        return {};
      },
    },
    ...overrides,
  };

  return { tx, calls, events };
}

function makeContractWithDraftInvoice(overrides: Record<string, any> = {}) {
  return {
    id: CONTRACT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    rentalRequestId: RENTAL_REQUEST_ID,
    renewedFromId: null,
    status: CONTRACT_STATUS.ACTIVE,
    startDate: new Date('2026-12-01T00:00:00Z'),
    activatedAt: new Date('2026-12-01T00:00:00Z'),
    endDate: new Date('2027-12-01T00:00:00Z'),
    rentSnapshot: new Prisma.Decimal(3_100_000),
    depositSnapshot: new Prisma.Decimal(1_000_000),
    depositCarried: new Prisma.Decimal(0),
    electricityRate: new Prisma.Decimal(3_500),
    waterRate: new Prisma.Decimal(15_000),
    room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
    handoverRecord: null,
    contractServiceFees: [],
    contractResidents: [],
    terminationNotices: [],
    invoices: [
      {
        id: DRAFT_INVOICE_ID,
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth: new Date('2026-12-01T00:00:00Z'),
        status: INVOICE_STATUS.DRAFT,
        totalAmount: new Prisma.Decimal(0),
        paidAmount: new Prisma.Decimal(0),
        lateFee: new Prisma.Decimal(0),
        dueAt: null,
      },
    ],
    liquidation: null,
    ...overrides,
  };
}

test('createContractLiquidation cancels leftover DRAFT monthly invoice, releases its repair ticket before scanning, and charges proratedRent + repair once', async () => {
  const repairTickets = [
    { id: REPAIR_ID, title: 'Sửa ổ khóa', repairCost: new Prisma.Decimal(500_000), billedInvoiceId: DRAFT_INVOICE_ID },
  ];
  const contract = makeContractWithDraftInvoice();

  const { tx, calls, events } = makeMockTx();
  tx.contract.findUnique = async () => contract;
  tx.invoice.findMany = async (args: any) => {
    calls.invoiceFindMany.push(args);
    if (args.where?.status === INVOICE_STATUS.DRAFT && args.where?.invoiceType === INVOICE_TYPE.MONTHLY) {
      return [{ id: DRAFT_INVOICE_ID, status: INVOICE_STATUS.DRAFT }];
    }
    return [];
  };
  tx.repairTicket.updateMany = async (args: any) => {
    calls.repairTicketUpdateMany.push(args);
    if (args.data?.billedInvoiceId === null && args.where?.billedInvoiceId === DRAFT_INVOICE_ID) {
      events.push(`releaseRepairs:${DRAFT_INVOICE_ID}`);
      for (const r of repairTickets) {
        if (r.billedInvoiceId === DRAFT_INVOICE_ID) r.billedInvoiceId = null as any;
      }
      return { count: 1 };
    }
    if (args.data?.billedInvoiceId && Array.isArray(args.where?.id?.in)) {
      events.push(`billRepairs:${args.data.billedInvoiceId}`);
      for (const r of repairTickets) {
        if (args.where.id.in.includes(r.id)) r.billedInvoiceId = args.data.billedInvoiceId;
      }
      return { count: args.where.id.in.length };
    }
    return { count: 0 };
  };
  tx.repairTicket.findMany = async (args: any) => {
    calls.repairTicketFindMany.push(args);
    events.push('findUnbilledRepairs');
    return repairTickets.filter((r) => r.billedInvoiceId === null);
  };

  stub(prisma, '$transaction', async (work: any) => work(tx));

  await createContractLiquidation(LANDLORD_ID, {
    id: CONTRACT_ID,
    actualMoveout: new Date('2026-12-10T00:00:00Z'),
    finalElectricity: new Prisma.Decimal(10),
    finalWater: new Prisma.Decimal(2),
    finalElectricPhotoUrl: buildAuthenticatedAssetRef(`rentmate/liquidations/${CONTRACT_ID}/elec`, 'png'),
    finalWaterPhotoUrl: buildAuthenticatedAssetRef(`rentmate/liquidations/${CONTRACT_ID}/water`, 'png'),
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    deductions: [],
  });

  // Draft was cancelled with exact reason
  const cancelCall = calls.invoiceUpdate.find(
    (c) => c.where.id === DRAFT_INVOICE_ID && c.data.status === INVOICE_STATUS.CANCELLED,
  );
  assert.ok(cancelCall, 'Expected leftover DRAFT monthly invoice to be cancelled');
  assert.equal(cancelCall.data.cancelledReason, DRAFT_CANCEL_REASON);

  // Release happened BEFORE findUnbilledTenantRepairTickets
  const releaseIdx = events.indexOf(`releaseRepairs:${DRAFT_INVOICE_ID}`);
  const findIdx = events.indexOf('findUnbilledRepairs');
  assert.ok(releaseIdx !== -1, 'Expected releaseRepairTicketsForInvoice to be called');
  assert.ok(findIdx !== -1, 'Expected findUnbilledTenantRepairTickets to be called');
  assert.ok(releaseIdx < findIdx, 'Expected releaseRepairTicketsForInvoice BEFORE findUnbilledTenantRepairTickets');

  // Created liquidation invoice charges full proratedRent (10/31 of 3,100,000 = 1,000,000) AND repair ONCE (500,000)
  assert.equal(calls.invoiceCreate.length, 1);
  const createdItems = calls.invoiceCreate[0].data.items.create;
  const rentItem = createdItems.find((it: any) => it.itemType === INVOICE_ITEM_TYPE.PRORATED_RENT);
  assert.ok(rentItem, 'Expected PRORATED_RENT item when only a DRAFT monthly invoice existed');
  assert.equal(rentItem.amount.toNumber(), 1_000_000);

  const repairItems = createdItems.filter((it: any) => it.itemType === INVOICE_ITEM_TYPE.REPAIR);
  assert.equal(repairItems.length, 1, 'Expected repair ticket to be billed exactly once');
  assert.equal(repairItems[0].amount.toNumber(), 500_000);
});

test('unilateralContractLiquidation (new liq) cancels leftover DRAFT monthly invoice, releases its repair ticket before scanning, and charges proratedRent + repair once', async (t) => {
  const fixedNow = new Date('2026-12-10T03:00:00.000Z'); // 2026-12-10 10:00:00+07:00
  t.mock.timers.enable({ apis: ['Date'], now: fixedNow });
  t.after(() => t.mock.timers.reset());

  const now = new Date();
  const expiredDate = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const currentMonthBilling = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const repairTickets = [
    { id: REPAIR_ID, title: 'Sửa vòi nước', repairCost: new Prisma.Decimal(400_000), billedInvoiceId: DRAFT_INVOICE_ID },
  ];

  const contract = makeContractWithDraftInvoice({
    status: CONTRACT_STATUS.EXPIRED,
    startDate: new Date('2025-12-01T00:00:00Z'),
    activatedAt: new Date('2025-12-01T00:00:00Z'),
    endDate: expiredDate,
    invoices: [
      {
        id: DRAFT_INVOICE_ID,
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth: currentMonthBilling,
        status: INVOICE_STATUS.DRAFT,
        totalAmount: new Prisma.Decimal(0),
        paidAmount: new Prisma.Decimal(0),
        lateFee: new Prisma.Decimal(0),
        dueAt: null,
      },
    ],
  });

  const { tx, calls, events } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    if (args.select?.status) {
      return { status: CONTRACT_STATUS.EXPIRED, tenantId: TENANT_ID, rentalRequestId: RENTAL_REQUEST_ID };
    }
    return contract;
  };
  tx.invoice.findMany = async (args: any) => {
    calls.invoiceFindMany.push(args);
    if (args.where?.status === INVOICE_STATUS.DRAFT && args.where?.invoiceType === INVOICE_TYPE.MONTHLY) {
      return [{ id: DRAFT_INVOICE_ID, status: INVOICE_STATUS.DRAFT }];
    }
    return [];
  };
  tx.repairTicket.updateMany = async (args: any) => {
    calls.repairTicketUpdateMany.push(args);
    if (args.data?.billedInvoiceId === null && args.where?.billedInvoiceId === DRAFT_INVOICE_ID) {
      events.push(`releaseRepairs:${DRAFT_INVOICE_ID}`);
      for (const r of repairTickets) {
        if (r.billedInvoiceId === DRAFT_INVOICE_ID) r.billedInvoiceId = null as any;
      }
      return { count: 1 };
    }
    if (args.data?.billedInvoiceId && Array.isArray(args.where?.id?.in)) {
      events.push(`billRepairs:${args.data.billedInvoiceId}`);
      for (const r of repairTickets) {
        if (args.where.id.in.includes(r.id)) r.billedInvoiceId = args.data.billedInvoiceId;
      }
      return { count: args.where.id.in.length };
    }
    return { count: 0 };
  };
  tx.repairTicket.findMany = async (args: any) => {
    calls.repairTicketFindMany.push(args);
    events.push('findUnbilledRepairs');
    return repairTickets.filter((r) => r.billedInvoiceId === null);
  };

  stub(prisma.contract, 'findFirst', async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }));
  stub(prisma, '$transaction', async (work: any) => work(tx));
  stub(mediaService, 'uploadStream', async () => ({
    assetRef: `cloudinary-auth:v1:rentmate/unilateral-liquidations/${CONTRACT_ID}/insp.png`,
    publicId: `rentmate/unilateral-liquidations/${CONTRACT_ID}/insp`,
  }));
  stub(mediaService, 'deleteResource', async () => true);

  await unilateralContractLiquidation(LANDLORD_ID, {
    contractId: CONTRACT_ID,
    unilateralReason: 'Hợp đồng hết hạn quá 5 ngày',
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    inspectionPhoto: Buffer.from('img'),
  });

  const cancelCall = calls.invoiceUpdate.find(
    (c) => c.where.id === DRAFT_INVOICE_ID && c.data.status === INVOICE_STATUS.CANCELLED,
  );
  assert.ok(cancelCall, 'Expected leftover DRAFT monthly invoice to be cancelled');
  assert.equal(cancelCall.data.cancelledReason, DRAFT_CANCEL_REASON);

  const releaseIdx = events.indexOf(`releaseRepairs:${DRAFT_INVOICE_ID}`);
  const findIdx = events.indexOf('findUnbilledRepairs');
  assert.ok(releaseIdx !== -1 && findIdx !== -1 && releaseIdx < findIdx);

  const createdItems = calls.invoiceCreate[0].data.items.create;
  const rentItem = createdItems.find((it: any) => it.itemType === INVOICE_ITEM_TYPE.PRORATED_RENT);
  assert.ok(rentItem, 'Expected PRORATED_RENT item when only a DRAFT monthly invoice existed');
  assert.equal(rentItem.amount.toNumber(), 1_000_000); // 10/31 * 3,100,000 = 1,000,000

  const repairItems = createdItems.filter((it: any) => it.itemType === INVOICE_ITEM_TYPE.REPAIR);
  assert.equal(repairItems.length, 1, 'Expected repair ticket to be billed exactly once');
  assert.equal(repairItems[0].amount.toNumber(), 400_000);
});

test('confirmLiquidation (balance > 0) at Day 5 23:59 extends both invoice.dueAt and liquidation.responseDeadline by 5 days', async () => {
  const before = Date.now();
  const soonDeadline = new Date(before + 60_000); // now + 60s

  const { tx, calls } = makeMockTx();
  tx.invoice.findUnique = async (args: any) => {
    calls.invoiceFindUnique.push(args);
    return { dueAt: soonDeadline };
  };
  tx.liquidation.findFirst = async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    invoiceId: INVOICE_ID,
    status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
    finalBalance: new Prisma.Decimal(1_500_000),
    responseDeadline: soonDeadline,
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    contract: {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      contractServiceFees: [],
    },
    invoice: { id: INVOICE_ID, status: INVOICE_STATUS.DRAFT, dueAt: soonDeadline },
  });

  stub(prisma.liquidation, 'findFirst', async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    contract: { roomId: ROOM_ID, tenantId: TENANT_ID },
  }));
  stub(prisma, '$transaction', async (work: any) => work(tx));

  await confirmLiquidation(TENANT_ID, LIQUIDATION_ID);
  const after = Date.now();

  const expectedMin = before + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS;
  const expectedMax = after + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS;

  const issuedUpdate = calls.invoiceUpdate.find((c) => c.where.id === INVOICE_ID);
  assert.ok(issuedUpdate, 'Expected invoice update');
  assert.equal(issuedUpdate.data.status, INVOICE_STATUS.ISSUED);
  assert.ok(issuedUpdate.data.dueAt instanceof Date, 'Expected invoice.dueAt to be extended');
  assert.ok(
    issuedUpdate.data.dueAt.getTime() >= expectedMin && issuedUpdate.data.dueAt.getTime() <= expectedMax,
    `Expected invoice.dueAt within [${expectedMin}, ${expectedMax}], got ${issuedUpdate.data.dueAt.getTime()}`,
  );

  assert.equal(calls.liquidationUpdate.length, 1);
  const nextDeadline: Date = calls.liquidationUpdate[0].data.responseDeadline;
  assert.ok(nextDeadline instanceof Date, 'Expected liquidation.responseDeadline to be extended');
  assert.ok(
    nextDeadline.getTime() >= expectedMin && nextDeadline.getTime() <= expectedMax,
    `Expected liquidation.responseDeadline within [${expectedMin}, ${expectedMax}], got ${nextDeadline.getTime()}`,
  );
  assert.equal(nextDeadline.getTime() <= before + 60_000, false, 'Must not be eligible for premature unilateral liquidation');
});

test('confirmLiquidation (balance > 0) keeps existing dueAt and responseDeadline when already longer than 5 days', async () => {
  const longDeadline = new Date(Date.now() + 10 * 24 * 60 * 60 * 1000); // now + 10 days

  const { tx, calls } = makeMockTx();
  tx.invoice.findUnique = async (args: any) => {
    calls.invoiceFindUnique.push(args);
    return { dueAt: longDeadline };
  };
  tx.liquidation.findFirst = async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    invoiceId: INVOICE_ID,
    status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
    finalBalance: new Prisma.Decimal(1_500_000),
    responseDeadline: longDeadline,
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    contract: {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      contractServiceFees: [],
    },
    invoice: { id: INVOICE_ID, status: INVOICE_STATUS.DRAFT, dueAt: longDeadline },
  });

  stub(prisma.liquidation, 'findFirst', async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    contract: { roomId: ROOM_ID, tenantId: TENANT_ID },
  }));
  stub(prisma, '$transaction', async (work: any) => work(tx));

  await confirmLiquidation(TENANT_ID, LIQUIDATION_ID);

  const issuedUpdate = calls.invoiceUpdate.find((c) => c.where.id === INVOICE_ID);
  assert.equal(issuedUpdate.data.dueAt.getTime(), longDeadline.getTime());
  assert.equal(calls.liquidationUpdate[0].data.responseDeadline.getTime(), longDeadline.getTime());
});

test('findLatestMeterReadings ignores CANCELLED 2,000 kWh reading and returns valid prior reading', async () => {
  const readings = [
    {
      id: 'reading-cancelled',
      meterType: 'ELECTRICITY',
      currentValue: new Prisma.Decimal(2000),
      recordedAt: new Date('2026-12-10T00:00:00Z'),
      invoice: { contractId: CONTRACT_ID, status: INVOICE_STATUS.CANCELLED, billingMonth: new Date('2026-12-01T00:00:00Z') },
    },
    {
      id: 'reading-valid-prior',
      meterType: 'ELECTRICITY',
      currentValue: new Prisma.Decimal(150),
      recordedAt: new Date('2026-11-30T00:00:00Z'),
      invoice: { contractId: CONTRACT_ID, status: INVOICE_STATUS.PAID, billingMonth: new Date('2026-11-01T00:00:00Z') },
    },
  ];

  const whereClauses: any[] = [];
  const tx: any = {
    meterReading: {
      findMany: async (args: any) => {
        whereClauses.push(args.where);
        return readings.filter((r) => {
          if (r.meterType !== args.where.meterType) return false;
          if (args.where.invoice?.status?.not && r.invoice.status === args.where.invoice.status.not) return false;
          return true;
        });
      },
    },
  };

  const latest = await findLatestMeterReadings(tx, CONTRACT_ID);
  assert.equal(latest.electricity, 150);
  assert.equal(latest.water, null);
  for (const w of whereClauses) {
    assert.deepEqual(w.invoice.status, { not: INVOICE_STATUS.CANCELLED });
  }
});
