import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';

import {
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  PAYMENT_PROOF_STATUS,
} from '../src/common/constants/billing.constants';
import {
  CONTRACT_RENEWED_STATUS,
  LIQUIDATION_STATUS,
  RENEWAL_STATUS,
  TERMINATION_NOTICE_STATUS,
} from '../src/common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../src/common/constants/phase3-status';
import { prisma } from '../src/infrastructure/database/prisma';
import { PUBLIC_ROOM_VISIBILITY_WHERE } from '../src/modules/rooms/room.repository';
import { skipUnlessIsolatedTestDb } from './helpers/db-test-guard';

async function checkPhase4SchemaReady(t: { skip: (message?: string) => void }): Promise<boolean> {
  if (skipUnlessIsolatedTestDb(t)) {
    return false;
  }
  try {
    await prisma.$queryRaw`SELECT 1`;
  } catch {
    t.skip('PostgreSQL is not available');
    return false;
  }

  const indexRows = await prisma.$queryRaw<Array<{ indexname: string }>>`
    SELECT indexname
    FROM pg_indexes
    WHERE schemaname = current_schema()
      AND indexname IN (
        'uq_invoices_active_monthly_contract',
        'uq_invoice_payment_proofs_pending',
        'uq_renewal_requests_pending_contract',
        'uq_termination_notices_active_contract',
        'meter_readings_invoice_id_meter_type_key'
      )
  `;

  if (indexRows.length < 5) {
    t.skip('Phase 4 migration indexes are not applied yet');
    return false;
  }

  return true;
}

test('Live DB: Phase 4 partial unique indexes, MeterReading unique, Liquidation VARCHAR(40) & Room.adminLocked filter', async (t) => {
  if (!(await checkPhase4SchemaReady(t))) {
    return;
  }

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const createdIds: {
    userIds: string[];
    propertyId?: string;
    roomId?: string;
    contractIds: string[];
    invoiceIds: string[];
    liquidationId?: string;
  } = {
    userIds: [],
    contractIds: [],
    invoiceIds: [],
  };

  try {
    const landlord = await prisma.user.create({
      data: {
        fullName: 'P4 Landlord',
        email: `p4-ll-${suffix}@rentmate.test`,
        phone: `09${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
      },
    });
    const tenant = await prisma.user.create({
      data: {
        fullName: 'P4 Tenant',
        email: `p4-tn-${suffix}@rentmate.test`,
        phone: `08${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
        idCardNumber: '079201001234',
        idCardIssuedDate: new Date('2021-05-10T00:00:00.000Z'),
        idCardIssuedPlace: 'Cục CSQLHC về TTXH',
      },
    });
    createdIds.userIds.push(landlord.id, tenant.id);

    const property = await prisma.property.create({
      data: {
        landlordId: landlord.id,
        name: `P4 Property ${suffix}`,
        address: '123 Võ Văn Ngân, Thủ Đức, TP.HCM',
        status: 'ACTIVE',
      },
    });
    createdIds.propertyId = property.id;

    const room = await prisma.room.create({
      data: {
        propertyId: property.id,
        roomCode: `P4-${suffix.slice(-6)}`,
        areaM2: new Prisma.Decimal('25.00'),
        maxOccupants: 2,
        monthlyRent: new Prisma.Decimal('3500000.00'),
        depositRequired: new Prisma.Decimal('3500000.00'),
        electricityRate: new Prisma.Decimal('3800.00'),
        waterRate: new Prisma.Decimal('25000.00'),
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
        isArchived: false,
        adminLocked: false,
      },
    });
    createdIds.roomId = room.id;

    // 1. PUBLIC_ROOM_VISIBILITY_WHERE ẩn ngay phòng khi adminLocked = true
    const visibleBeforeLock = await prisma.room.count({
      where: { ...PUBLIC_ROOM_VISIBILITY_WHERE, id: room.id },
    });
    assert.equal(visibleBeforeLock, 1);

    await prisma.room.update({
      where: { id: room.id },
      data: { adminLocked: true, adminLockReason: 'Vi phạm nội dung', adminLockedAt: new Date() },
    });
    const visibleAfterLock = await prisma.room.count({
      where: { ...PUBLIC_ROOM_VISIBILITY_WHERE, id: room.id },
    });
    assert.equal(visibleAfterLock, 0);

    // 2. Tạo Contract ACTIVE và kiểm tra renewal RENEWED -> ACTIVE không vướng uq_contracts_live_room
    const contract1 = await prisma.contract.create({
      data: {
        roomId: room.id,
        tenantId: tenant.id,
        startDate: new Date('2026-01-01T00:00:00.000Z'),
        endDate: new Date('2026-06-30T00:00:00.000Z'),
        status: CONTRACT_STATUS.ACTIVE,
        rentSnapshot: new Prisma.Decimal('3500000.00'),
        depositSnapshot: new Prisma.Decimal('3500000.00'),
        electricityRate: new Prisma.Decimal('3800.00'),
        waterRate: new Prisma.Decimal('25000.00'),
      },
    });
    createdIds.contractIds.push(contract1.id);

    // uq_renewal_requests_pending_contract chặn 2 PENDING renewal
    await prisma.renewalRequest.create({
      data: {
        contractId: contract1.id,
        requestedById: tenant.id,
        proposedEndDate: new Date('2026-12-31T00:00:00.000Z'),
        status: RENEWAL_STATUS.PENDING,
      },
    });
    await assert.rejects(
      () =>
        prisma.renewalRequest.create({
          data: {
            contractId: contract1.id,
            requestedById: landlord.id,
            proposedEndDate: new Date('2026-12-31T00:00:00.000Z'),
            status: RENEWAL_STATUS.PENDING,
          },
        }),
      (err: any) => err?.code === 'P2002',
    );

    // uq_termination_notices_active_contract chặn 2 notice active
    await prisma.terminationNotice.create({
      data: {
        contractId: contract1.id,
        requestedById: tenant.id,
        noticeDate: new Date('2026-06-15T00:00:00.000Z'),
        plannedMoveout: new Date('2026-06-30T00:00:00.000Z'),
        isShortNotice: true,
        status: TERMINATION_NOTICE_STATUS.PENDING,
      },
    });
    await assert.rejects(
      () =>
        prisma.terminationNotice.create({
          data: {
            contractId: contract1.id,
            requestedById: landlord.id,
            noticeDate: new Date('2026-06-15T00:00:00.000Z'),
            plannedMoveout: new Date('2026-06-30T00:00:00.000Z'),
            status: TERMINATION_NOTICE_STATUS.ACKNOWLEDGED,
          },
        }),
      (err: any) => err?.code === 'P2002',
    );

    // Chuyển contract1 sang RENEWED trước khi tạo contract2 ACTIVE cùng roomId
    await prisma.contract.update({
      where: { id: contract1.id },
      data: { status: CONTRACT_RENEWED_STATUS },
    });
    const contract2 = await prisma.contract.create({
      data: {
        roomId: room.id,
        tenantId: tenant.id,
        renewedFromId: contract1.id,
        startDate: new Date('2026-07-01T00:00:00.000Z'),
        endDate: new Date('2026-12-31T00:00:00.000Z'),
        status: CONTRACT_STATUS.ACTIVE,
        rentSnapshot: new Prisma.Decimal('3500000.00'),
        depositSnapshot: new Prisma.Decimal('3500000.00'),
        depositCarried: new Prisma.Decimal('3500000.00'),
        electricityRate: new Prisma.Decimal('3800.00'),
        waterRate: new Prisma.Decimal('25000.00'),
      },
    });
    createdIds.contractIds.push(contract2.id);

    // 3. uq_invoices_active_monthly_contract & meter_readings_invoice_id_meter_type_key
    const billingMonth = new Date('2026-07-01T00:00:00.000Z');
    const cancelledDraft = await prisma.invoice.create({
      data: {
        contractId: contract2.id,
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth,
        status: INVOICE_STATUS.CANCELLED,
        cancelledReason: 'Tạo nháp nhầm',
        baseAmount: new Prisma.Decimal('3500000.00'),
        totalAmount: new Prisma.Decimal('3500000.00'),
      },
    });
    createdIds.invoiceIds.push(cancelledDraft.id);

    const activeInvoice = await prisma.invoice.create({
      data: {
        contractId: contract2.id,
        invoiceType: INVOICE_TYPE.MONTHLY,
        billingMonth,
        status: INVOICE_STATUS.ISSUED,
        baseAmount: new Prisma.Decimal('3700000.00'),
        totalAmount: new Prisma.Decimal('3700000.00'),
      },
    });
    createdIds.invoiceIds.push(activeInvoice.id);

    // Không cho tạo thêm MONTHLY không CANCELLED trùng tháng
    await assert.rejects(
      () =>
        prisma.invoice.create({
          data: {
            contractId: contract2.id,
            invoiceType: INVOICE_TYPE.MONTHLY,
            billingMonth,
            status: INVOICE_STATUS.DRAFT,
            baseAmount: new Prisma.Decimal('3700000.00'),
            totalAmount: new Prisma.Decimal('3700000.00'),
          },
        }),
      (err: any) => err?.code === 'P2002',
    );

    // Unique (invoiceId, meterType)
    await prisma.meterReading.create({
      data: {
        invoiceId: activeInvoice.id,
        recordedById: tenant.id,
        meterType: METER_TYPE.ELECTRICITY,
        previousValue: new Prisma.Decimal('100.000'),
        currentValue: new Prisma.Decimal('150.000'),
        unitPrice: new Prisma.Decimal('3800.00'),
        photoUrl: 'https://res.cloudinary.com/demo/electric.jpg',
      },
    });
    await assert.rejects(
      () =>
        prisma.meterReading.create({
          data: {
            invoiceId: activeInvoice.id,
            recordedById: landlord.id,
            meterType: METER_TYPE.ELECTRICITY,
            previousValue: new Prisma.Decimal('100.000'),
            currentValue: new Prisma.Decimal('155.000'),
            unitPrice: new Prisma.Decimal('3800.00'),
            photoUrl: 'https://res.cloudinary.com/demo/electric2.jpg',
          },
        }),
      (err: any) => err?.code === 'P2002',
    );

    // 4. uq_invoice_payment_proofs_pending
    await prisma.invoicePaymentProof.create({
      data: {
        invoiceId: activeInvoice.id,
        submittedById: tenant.id,
        amountReported: new Prisma.Decimal('2000000.00'),
        proofUrl: 'https://res.cloudinary.com/demo/proof1.jpg',
        status: PAYMENT_PROOF_STATUS.PENDING,
      },
    });
    await assert.rejects(
      () =>
        prisma.invoicePaymentProof.create({
          data: {
            invoiceId: activeInvoice.id,
            submittedById: tenant.id,
            amountReported: new Prisma.Decimal('1000000.00'),
            proofUrl: 'https://res.cloudinary.com/demo/proof2.jpg',
            status: PAYMENT_PROOF_STATUS.PENDING,
          },
        }),
      (err: any) => err?.code === 'P2002',
    );

    // 5. Liquidation.status chứa vừa trạng thái 27-28 ký tự (VARCHAR(40))
    const liqInvoice = await prisma.invoice.create({
      data: {
        contractId: contract2.id,
        invoiceType: INVOICE_TYPE.LIQUIDATION,
        status: INVOICE_STATUS.ISSUED,
        baseAmount: new Prisma.Decimal('1500000.00'),
        totalAmount: new Prisma.Decimal('1500000.00'),
      },
    });
    createdIds.invoiceIds.push(liqInvoice.id);

    const liquidation = await prisma.liquidation.create({
      data: {
        contractId: contract2.id,
        invoiceId: liqInvoice.id,
        depositCredit: new Prisma.Decimal('3500000.00'),
        finalBalance: new Prisma.Decimal('-2000000.00'),
        status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
        targetRoomStatus: 'VACANT',
      },
    });
    createdIds.liquidationId = liquidation.id;
    assert.equal(liquidation.status, LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION);
  } finally {
    if (createdIds.liquidationId) {
      await prisma.liquidation.deleteMany({ where: { id: createdIds.liquidationId } }).catch(() => {});
    }
    if (createdIds.invoiceIds.length > 0) {
      await prisma.invoicePaymentProof
        .deleteMany({ where: { invoiceId: { in: createdIds.invoiceIds } } })
        .catch(() => {});
      await prisma.meterReading
        .deleteMany({ where: { invoiceId: { in: createdIds.invoiceIds } } })
        .catch(() => {});
      await prisma.invoice.deleteMany({ where: { id: { in: createdIds.invoiceIds } } }).catch(() => {});
    }
    if (createdIds.contractIds.length > 0) {
      await prisma.terminationNotice
        .deleteMany({ where: { contractId: { in: createdIds.contractIds } } })
        .catch(() => {});
      await prisma.renewalRequest
        .deleteMany({ where: { contractId: { in: createdIds.contractIds } } })
        .catch(() => {});
      await prisma.contract.deleteMany({ where: { id: { in: [...createdIds.contractIds].reverse() } } }).catch(() => {});
    }
    if (createdIds.roomId) {
      await prisma.room.deleteMany({ where: { id: createdIds.roomId } }).catch(() => {});
    }
    if (createdIds.propertyId) {
      await prisma.property.deleteMany({ where: { id: createdIds.propertyId } }).catch(() => {});
    }
    if (createdIds.userIds.length > 0) {
      await prisma.user.deleteMany({ where: { id: { in: createdIds.userIds } } }).catch(() => {});
    }
  }
});
