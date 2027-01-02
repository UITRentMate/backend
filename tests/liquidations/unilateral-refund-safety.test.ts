import assert from 'node:assert/strict';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';

import { INVOICE_STATUS, INVOICE_TYPE } from '../../src/common/constants/billing.constants';
import { LIQUIDATION_STATUS, LIQUIDATION_TARGET_ROOM_STATUS } from '../../src/common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { closeContractAndReleaseRoom } from '../../src/modules/liquidations/liquidation.repository';
import {
  confirmLiquidationRefund,
  syncAutoConfirmRefunds,
  unilateralContractLiquidation,
  updateDisputedLiquidation,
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

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440501';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440502';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440503';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440504';
const LIQUIDATION_ID = '550e8400-e29b-41d4-a716-446655440505';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655440506';
const RENTAL_REQUEST_ID = '550e8400-e29b-41d4-a716-446655440507';

function makeMockTx(overrides: Record<string, any> = {}) {
  const calls = {
    contractFindUnique: [] as any[],
    contractUpdate: [] as any[],
    contractResidentUpdateMany: [] as any[],
    roomUpdate: [] as any[],
    terminationNoticeUpdateMany: [] as any[],
    rentalRequestFindUnique: [] as any[],
    roommateGroupUpdate: [] as any[],
    invoiceFindUnique: [] as any[],
    invoiceFindMany: [] as any[],
    invoiceCount: [] as any[],
    invoiceCreate: [] as any[],
    invoiceUpdate: [] as any[],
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
        return { count: 1 };
      },
    },
    rentalRequest: {
      findUnique: async (args: any) => {
        calls.rentalRequestFindUnique.push(args);
        return null;
      },
    },
    roommateGroup: {
      update: async (args: any) => {
        calls.roommateGroupUpdate.push(args);
        return {};
      },
    },
    complaint: {
      findFirst: async () => null,
      count: async () => 0,
    },
    invoice: {
      findUnique: async (args: any) => {
        calls.invoiceFindUnique.push(args);
        return { id: INVOICE_ID, status: INVOICE_STATUS.DRAFT };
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
        return { id: args.where.id, ...args.data };
      },
    },
    invoiceItem: {
      deleteMany: async () => ({ count: 0 }),
    },
    meterReading: {
      findMany: async () => [],
      deleteMany: async () => ({ count: 0 }),
      createMany: async () => ({ count: 2 }),
    },
    repairTicket: {
      findMany: async () => [],
      updateMany: async () => ({ count: 0 }),
    },
    liquidation: {
      findFirst: async () => null,
      findUnique: async () => null,
      create: async (args: any) => {
        calls.liquidationCreate.push(args);
        return {
          id: LIQUIDATION_ID,
          ...args.data,
          createdAt: new Date('2026-12-20T00:00:00Z'),
          updatedAt: new Date('2026-12-20T00:00:00Z'),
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
          actualMoveout: new Date('2026-12-10T00:00:00Z'),
          depositCredit: new Prisma.Decimal(5_000_000),
          finalBalance: new Prisma.Decimal(-2_000_000),
          responseDeadline: new Date('2026-12-01T00:00:00Z'),
          disputeReason: null,
          disputeEvidenceUrl: null,
          refundProofUrl: null,
          refundConfirmedAt: null,
          inspectionUrl: null,
          unilateralReason: null,
          finalizedAt: null,
          targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
          createdAt: new Date('2026-12-01T00:00:00Z'),
          updatedAt: new Date('2026-12-20T00:00:00Z'),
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

  return { tx, calls };
}

function makeContractForUnilateral(overrides: Record<string, any> = {}) {
  return {
    id: CONTRACT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    rentalRequestId: RENTAL_REQUEST_ID,
    renewedFromId: null,
    status: CONTRACT_STATUS.EXPIRED,
    startDate: new Date('2025-12-01T00:00:00Z'),
    activatedAt: new Date('2025-12-01T00:00:00Z'),
    endDate: new Date('2026-12-01T00:00:00Z'),
    rentSnapshot: new Prisma.Decimal(3_000_000),
    depositSnapshot: new Prisma.Decimal(5_000_000),
    depositCarried: new Prisma.Decimal(0),
    electricityRate: new Prisma.Decimal(3_500),
    waterRate: new Prisma.Decimal(15_000),
    room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
    handoverRecord: null,
    contractServiceFees: [],
    contractResidents: [],
    terminationNotices: [],
    invoices: [],
    liquidation: null,
    ...overrides,
  };
}

test('unilateralContractLiquidation (existing liq, balance < 0) sets AWAITING_REFUND, invoice ISSUED, releases room, notifies landlord', async () => {
  const existingContract = makeContractForUnilateral({
    status: CONTRACT_STATUS.LIQUIDATING,
    liquidation: {
      id: LIQUIDATION_ID,
      contractId: CONTRACT_ID,
      invoiceId: INVOICE_ID,
      finalBalance: new Prisma.Decimal(-2_000_000),
      depositCredit: new Prisma.Decimal(5_000_000),
      status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
      responseDeadline: new Date('2020-01-01T00:00:00Z'),
      targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    },
  });

  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    if (args.select?.status) {
      return { status: CONTRACT_STATUS.LIQUIDATING, tenantId: TENANT_ID, rentalRequestId: RENTAL_REQUEST_ID };
    }
    return existingContract;
  };

  stub(prisma.contract, 'findFirst', async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }));
  stub(prisma, '$transaction', async (work: any) => work(tx));
  stub(mediaService, 'uploadStream', async () => ({
    assetRef: `cloudinary-auth:v1:rentmate/unilateral-liquidations/${CONTRACT_ID}/insp.png`,
    publicId: `rentmate/unilateral-liquidations/${CONTRACT_ID}/insp`,
  }));
  stub(mediaService, 'deleteResource', async () => true);

  const result = await unilateralContractLiquidation(LANDLORD_ID, {
    contractId: CONTRACT_ID,
    unilateralReason: 'Người thuê không phản hồi quá 5 ngày',
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    inspectionPhoto: Buffer.from('img'),
  });

  assert.equal(result.status, LIQUIDATION_STATUS.AWAITING_REFUND);
  assert.equal(result.finalizedAt, null);

  assert.equal(calls.invoiceUpdate.length, 1);
  assert.equal(calls.invoiceUpdate[0].data.status, INVOICE_STATUS.ISSUED);
  assert.equal(calls.invoiceUpdate[0].data.dueAt, null);
  assert.equal(calls.invoiceUpdate[0].data.paidAt, null);
  assert.ok(calls.invoiceUpdate[0].data.issuedAt instanceof Date);

  assert.equal(calls.liquidationUpdate.length, 1);
  assert.equal(calls.liquidationUpdate[0].data.status, LIQUIDATION_STATUS.AWAITING_REFUND);
  assert.equal(calls.liquidationUpdate[0].data.finalizedAt, null);

  // Contract closed TERMINATED & room released
  assert.equal(calls.contractUpdate.length, 1);
  assert.equal(calls.contractUpdate[0].data.status, CONTRACT_STATUS.TERMINATED);
  assert.equal(calls.roomUpdate.length, 1);
  assert.equal(calls.roomUpdate[0].data.occupancyStatus, LIQUIDATION_TARGET_ROOM_STATUS.VACANT);

  // Refund-needed notification emitted to landlord
  const allNotifs = calls.notificationCreateMany.flatMap((c) => c.data);
  const landlordNotif = allNotifs.find((n: any) => n.recipientId === LANDLORD_ID);
  assert.ok(landlordNotif, 'Expected refund-needed notification to landlord');
  assert.match(`${landlordNotif.title} ${landlordNotif.payload?.content ?? ''}`, /hoàn/i);
});

test('unilateralContractLiquidation (new liq, deposit 5M, charges 3M, balance -2M) sets AWAITING_REFUND, invoice ISSUED, releases room, notifies landlord', async () => {
  const now = new Date();
  const expiredDate = new Date(now.getTime() - 10 * 24 * 60 * 60 * 1000);
  const currentMonthBilling = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));

  const existingContract = makeContractForUnilateral({
    status: CONTRACT_STATUS.EXPIRED,
    endDate: expiredDate,
    depositSnapshot: new Prisma.Decimal(5_000_000),
    invoices: [
      // Prevent prorated rent so charges come strictly from the 3M repair ticket
      {
        id: 'inv-monthly-1',
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth: currentMonthBilling,
        status: INVOICE_STATUS.PAID,
        totalAmount: new Prisma.Decimal(3_000_000),
        paidAmount: new Prisma.Decimal(3_000_000),
        lateFee: new Prisma.Decimal(0),
        dueAt: null,
      },
    ],
  });

  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    if (args.select?.status) {
      return { status: CONTRACT_STATUS.EXPIRED, tenantId: TENANT_ID, rentalRequestId: RENTAL_REQUEST_ID };
    }
    return existingContract;
  };
  tx.repairTicket.findMany = async () => [
    { id: 'repair-1', title: 'Sửa cửa', repairCost: new Prisma.Decimal(3_000_000) },
  ];

  stub(prisma.contract, 'findFirst', async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }));
  stub(prisma, '$transaction', async (work: any) => work(tx));
  stub(mediaService, 'uploadStream', async () => ({
    assetRef: `cloudinary-auth:v1:rentmate/unilateral-liquidations/${CONTRACT_ID}/insp.png`,
    publicId: `rentmate/unilateral-liquidations/${CONTRACT_ID}/insp`,
  }));
  stub(mediaService, 'deleteResource', async () => true);

  const result = await unilateralContractLiquidation(LANDLORD_ID, {
    contractId: CONTRACT_ID,
    unilateralReason: 'Hợp đồng hết hạn quá 5 ngày không bàn giao',
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    inspectionPhoto: Buffer.from('img'),
  });

  assert.equal(result.finalBalance, -2_000_000);
  assert.equal(result.status, LIQUIDATION_STATUS.AWAITING_REFUND);
  assert.equal(result.finalizedAt, null);

  assert.equal(calls.invoiceCreate.length, 1);
  assert.equal(calls.invoiceCreate[0].data.status, INVOICE_STATUS.ISSUED);
  assert.equal(calls.invoiceCreate[0].data.paidAt, null);
  assert.equal(calls.invoiceCreate[0].data.dueAt, null);
  assert.ok(calls.invoiceCreate[0].data.issuedAt instanceof Date);

  assert.equal(calls.liquidationCreate.length, 1);
  assert.equal(calls.liquidationCreate[0].data.status, LIQUIDATION_STATUS.AWAITING_REFUND);
  assert.equal(calls.liquidationCreate[0].data.finalizedAt, null);

  // Contract closed TERMINATED & room released
  assert.equal(calls.contractUpdate.length, 1);
  assert.equal(calls.contractUpdate[0].data.status, CONTRACT_STATUS.TERMINATED);
  assert.equal(calls.roomUpdate.length, 1);
  assert.equal(calls.roomUpdate[0].data.occupancyStatus, LIQUIDATION_TARGET_ROOM_STATUS.VACANT);

  // Refund-needed notification emitted to landlord
  const allNotifs = calls.notificationCreateMany.flatMap((c) => c.data);
  const landlordNotif = allNotifs.find((n: any) => n.recipientId === LANDLORD_ID);
  assert.ok(landlordNotif, 'Expected refund-needed notification to landlord');
  assert.match(`${landlordNotif.title} ${landlordNotif.payload?.content ?? ''}`, /hoàn/i);
});

test('unilateralContractLiquidation (balance === 0) keeps UNILATERALLY_LIQUIDATED, finalizedAt set, invoice PAID', async () => {
  const existingContract = makeContractForUnilateral({
    status: CONTRACT_STATUS.LIQUIDATING,
    liquidation: {
      id: LIQUIDATION_ID,
      contractId: CONTRACT_ID,
      invoiceId: INVOICE_ID,
      finalBalance: new Prisma.Decimal(0),
      depositCredit: new Prisma.Decimal(5_000_000),
      status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
      responseDeadline: new Date('2020-01-01T00:00:00Z'),
      targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    },
  });

  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    if (args.select?.status) {
      return { status: CONTRACT_STATUS.LIQUIDATING, tenantId: TENANT_ID, rentalRequestId: RENTAL_REQUEST_ID };
    }
    return existingContract;
  };

  stub(prisma.contract, 'findFirst', async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }));
  stub(prisma, '$transaction', async (work: any) => work(tx));
  stub(mediaService, 'uploadStream', async () => ({
    assetRef: `cloudinary-auth:v1:rentmate/unilateral-liquidations/${CONTRACT_ID}/insp.png`,
    publicId: `rentmate/unilateral-liquidations/${CONTRACT_ID}/insp`,
  }));
  stub(mediaService, 'deleteResource', async () => true);

  const result = await unilateralContractLiquidation(LANDLORD_ID, {
    contractId: CONTRACT_ID,
    unilateralReason: 'Không phản hồi',
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    inspectionPhoto: Buffer.from('img'),
  });

  assert.equal(result.status, LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED);
  assert.notEqual(result.finalizedAt, null);
  assert.equal(calls.invoiceUpdate[0].data.status, INVOICE_STATUS.PAID);
  assert.ok(calls.invoiceUpdate[0].data.paidAt instanceof Date);
});

test('closeContractAndReleaseRoom skips room/contract/resident/notice/group updates when contract is already TERMINATED', async () => {
  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    return {
      status: CONTRACT_STATUS.TERMINATED,
      tenantId: TENANT_ID,
      rentalRequestId: RENTAL_REQUEST_ID,
    };
  };

  await closeContractAndReleaseRoom(
    tx,
    CONTRACT_ID,
    ROOM_ID,
    LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    new Date('2026-12-20T00:00:00Z'),
    INVOICE_ID,
    true,
    TENANT_ID,
  );

  assert.equal(calls.contractUpdate.length, 0);
  assert.equal(calls.contractResidentUpdateMany.length, 0);
  assert.equal(calls.roomUpdate.length, 0);
  assert.equal(calls.terminationNoticeUpdateMany.length, 0);
  assert.equal(calls.rentalRequestFindUnique.length, 0);
  assert.equal(calls.roommateGroupUpdate.length, 0);
});

test('confirmLiquidationRefund leaves re-rented room untouched when contract is already TERMINATED', async () => {
  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    return {
      status: CONTRACT_STATUS.TERMINATED,
      tenantId: TENANT_ID,
      rentalRequestId: RENTAL_REQUEST_ID,
    };
  };
  tx.liquidation.findFirst = async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    invoiceId: INVOICE_ID,
    status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    finalBalance: new Prisma.Decimal(-2_000_000),
    contract: {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      contractServiceFees: [],
    },
    invoice: { id: INVOICE_ID, status: INVOICE_STATUS.ISSUED },
  });

  stub(prisma.liquidation, 'findFirst', async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    contract: { roomId: ROOM_ID, tenantId: TENANT_ID },
  }));
  stub(prisma, '$transaction', async (work: any) => work(tx));

  const result = await confirmLiquidationRefund(TENANT_ID, LIQUIDATION_ID);

  assert.equal(result.status, LIQUIDATION_STATUS.CONFIRMED);
  assert.equal(calls.invoiceUpdate[0].data.status, INVOICE_STATUS.PAID);
  assert.equal(calls.roomUpdate.length, 0);
  assert.equal(calls.contractUpdate.length, 0);
  assert.equal(calls.contractResidentUpdateMany.length, 0);
  assert.equal(calls.terminationNoticeUpdateMany.length, 0);
  assert.equal(calls.rentalRequestFindUnique.length, 0);
});

test('syncAutoConfirmRefunds leaves re-rented room untouched when contract is already TERMINATED', async () => {
  const now = new Date('2026-12-20T00:00:00Z');
  const staleUpdatedAt = new Date('2026-12-10T00:00:00Z');

  const { tx, calls } = makeMockTx();
  tx.contract.findUnique = async (args: any) => {
    calls.contractFindUnique.push(args);
    return {
      status: CONTRACT_STATUS.TERMINATED,
      tenantId: TENANT_ID,
      rentalRequestId: RENTAL_REQUEST_ID,
    };
  };
  tx.liquidation.findUnique = async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    invoiceId: INVOICE_ID,
    status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    updatedAt: staleUpdatedAt,
  });

  stub(prisma.liquidation, 'findMany', async () => [
    {
      id: LIQUIDATION_ID,
      contractId: CONTRACT_ID,
      contract: { roomId: ROOM_ID, tenantId: TENANT_ID },
    },
  ]);
  stub(prisma, '$transaction', async (work: any) => work(tx));

  const res = await syncAutoConfirmRefunds(now, CONTRACT_ID);

  assert.equal(res.confirmedCount, 1);
  assert.equal(calls.liquidationUpdate[0].data.status, LIQUIDATION_STATUS.CONFIRMED);
  assert.equal(calls.invoiceUpdate[0].data.status, INVOICE_STATUS.PAID);
  assert.equal(calls.roomUpdate.length, 0);
  assert.equal(calls.contractUpdate.length, 0);
  assert.equal(calls.contractResidentUpdateMany.length, 0);
  assert.equal(calls.terminationNoticeUpdateMany.length, 0);
  assert.equal(calls.rentalRequestFindUnique.length, 0);
});

test('updateDisputedLiquidation clears disputeReason and disputeEvidenceUrl when returning to PENDING_TENANT_CONFIRMATION', async () => {
  const { tx, calls } = makeMockTx();
  const contract = makeContractForUnilateral({
    status: CONTRACT_STATUS.LIQUIDATING,
    startDate: new Date('2026-12-01T00:00:00Z'),
    activatedAt: new Date('2026-12-01T00:00:00Z'),
  });
  tx.contract.findUnique = async () => contract;
  tx.liquidation.findFirst = async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    invoiceId: INVOICE_ID,
    status: LIQUIDATION_STATUS.DISPUTED,
    disputeReason: 'Sai chỉ số điện',
    disputeEvidenceUrl: buildAuthenticatedAssetRef(`rentmate/liquidations/${CONTRACT_ID}/dispute`, 'png'),
    contract: {
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      contractServiceFees: [],
    },
    invoice: { id: INVOICE_ID, status: INVOICE_STATUS.DRAFT },
  });

  stub(prisma.liquidation, 'findFirst', async () => ({
    id: LIQUIDATION_ID,
    contractId: CONTRACT_ID,
    contract: { roomId: ROOM_ID, tenantId: TENANT_ID },
  }));
  stub(prisma, '$transaction', async (work: any) => work(tx));

  await updateDisputedLiquidation(LANDLORD_ID, {
    id: LIQUIDATION_ID,
    actualMoveout: new Date('2026-12-15T00:00:00Z'),
    finalElectricity: new Prisma.Decimal(100),
    finalWater: new Prisma.Decimal(20),
    finalElectricPhotoUrl: buildAuthenticatedAssetRef(`rentmate/liquidations/${CONTRACT_ID}/elec`, 'png'),
    finalWaterPhotoUrl: buildAuthenticatedAssetRef(`rentmate/liquidations/${CONTRACT_ID}/water`, 'png'),
    targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    deductions: [],
  });

  assert.equal(calls.liquidationUpdate.length, 1);
  assert.equal(calls.liquidationUpdate[0].data.status, LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION);
  assert.equal(calls.liquidationUpdate[0].data.disputeReason, null);
  assert.equal(calls.liquidationUpdate[0].data.disputeEvidenceUrl, null);
});
