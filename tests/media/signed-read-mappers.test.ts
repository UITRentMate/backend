import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { Prisma } from '@prisma/client';

import { AUDIT_ACTION } from '../../src/common/constants/admin-complaint.constants';
import { getCloudinaryClient } from '../../src/infrastructure/cloudinary/cloudinary.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  mapComplaintDetail,
  mapEvidenceHistory,
} from '../../src/modules/complaints/complaint.mapper';
import { COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION } from '../../src/modules/complaints/complaint.types';
import {
  mapToContractDetail,
  mapToHandoverRecord,
} from '../../src/modules/contracts/contract.mapper';
import {
  registerConversationEventHooks,
  resetConversationEventHooks,
} from '../../src/modules/conversations/conversation.events';
import { toMessageDto } from '../../src/modules/conversations/conversation.mapper';
import { ConversationService } from '../../src/modules/conversations/conversation.service';
import type { MessageCreatedEvent } from '../../src/modules/conversations/conversation.types';
import { listDepositReceipts } from '../../src/modules/deposits/deposit.service';
import {
  mapToFlatPaymentProof,
  mapToPaymentProof,
} from '../../src/modules/invoice-payments/invoice-payment.mapper';
import { createInvoiceService } from '../../src/modules/invoices/invoice.service';
import { LandlordDashboardRepository } from '../../src/modules/landlord-dashboard/landlord-dashboard.repository';
import { LandlordDashboardService } from '../../src/modules/landlord-dashboard/landlord-dashboard.service';
import {
  toAdminLandlordVerificationDTO,
  toLandlordVerificationDTO,
} from '../../src/modules/landlord-verifications/landlord-verification.mapper';
import { mapToLiquidation } from '../../src/modules/liquidations/liquidation.mapper';
import {
  mapRepairTicketDetail,
  mapRepairTicketListItem,
} from '../../src/modules/repair-tickets/repair-ticket.mapper';

const undo: Array<() => void> = [];
const NOW = new Date('2026-06-01T10:00:00.000Z');
const PLACEHOLDER = 'https://placehold.co/800x600/png?text=demo';
const LEGACY_UPLOAD =
  'https://res.cloudinary.com/demo/image/upload/v1731835000/rentmate/deposits/d-1/legacy.png';
const MALFORMED_REF = 'cloudinary-auth:bad';

function authRef(folder: string, name: string): string {
  return `cloudinary-auth:v1:jpg:rentmate/${folder}/${name}`;
}

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function installSignedUrlStub() {
  const client = getCloudinaryClient();
  const calls: Array<{ publicId: string; format: string; options: any }> = [];
  stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
    calls.push({ publicId, format, options });
    const params = new URLSearchParams({
      public_id: publicId,
      format,
      type: String(options?.type),
      resource_type: String(options?.resource_type),
      attachment: String(options?.attachment),
      expires_at: String(options?.expires_at),
    });
    return `https://api.cloudinary.com/v1_1/test-cloud/image/download?${params.toString()}`;
  });
  return calls;
}

function assertSignedUrl(actual: string | null | undefined, expectedPublicId: string) {
  assert.equal(typeof actual, 'string');
  assert.ok(actual!.startsWith('https://api.cloudinary.com/v1_1/test-cloud/image/download?'), actual!);
  assert.ok(!actual!.includes('cloudinary-auth:'), `raw ref leaked: ${actual}`);
  const parsed = new URL(actual!);
  assert.equal(parsed.searchParams.get('public_id'), expectedPublicId);
  assert.equal(parsed.searchParams.get('format'), 'jpg');
  assert.equal(parsed.searchParams.get('type'), 'authenticated');
  assert.equal(parsed.searchParams.get('resource_type'), 'image');
  assert.equal(parsed.searchParams.get('attachment'), 'false');
  const expiresAt = Number(parsed.searchParams.get('expires_at'));
  assert.ok(Number.isFinite(expiresAt) && expiresAt > 0, `invalid expires_at: ${actual}`);
}

function assertNoRawRef(actual: string | null | undefined) {
  if (typeof actual === 'string') {
    assert.ok(!actual.startsWith('cloudinary-auth:'), `raw ref leaked: ${actual}`);
  }
}

beforeEach(() => {
  installSignedUrlStub();
});

afterEach(() => {
  while (undo.length) undo.pop()!();
  resetConversationEventHooks();
});

describe('Task 3: All 10 sensitive read mappers resolve authenticated refs via resolveAssetUrl', () => {
  test('1. landlord-verification.mapper signs cccdFrontUrl, cccdBackUrl, ownershipProofUrl for tenant and admin DTOs', () => {
    const frontRef = authRef('verifications/u-1', 'cccd_front');
    const backRef = authRef('verifications/u-1', 'cccd_back');
    const ownerRef = authRef('verifications/u-1', 'ownership_proof');

    const baseRecord = {
      id: 'app-1',
      userId: 'u-1',
      status: 'PENDING',
      cccdFrontUrl: frontRef,
      cccdBackUrl: backRef,
      ownershipProofUrl: ownerRef,
      rejectionReason: null,
      submittedAt: NOW,
      reviewedAt: null,
    };

    const tenantDto = toLandlordVerificationDTO(baseRecord);
    assertSignedUrl(tenantDto.cccdFrontUrl, 'rentmate/verifications/u-1/cccd_front');
    assertSignedUrl(tenantDto.cccdBackUrl, 'rentmate/verifications/u-1/cccd_back');
    assertSignedUrl(tenantDto.ownershipProofUrl, 'rentmate/verifications/u-1/ownership_proof');

    const adminDto = toAdminLandlordVerificationDTO({
      ...baseRecord,
      user: {
        id: 'u-1',
        fullName: 'Nguyen Van A',
        email: 'a@example.com',
        phone: '0900000001',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
      reviewer: null,
    });
    assertSignedUrl(adminDto.cccdFrontUrl, 'rentmate/verifications/u-1/cccd_front');
    assertSignedUrl(adminDto.cccdBackUrl, 'rentmate/verifications/u-1/cccd_back');
    assertSignedUrl(adminDto.ownershipProofUrl, 'rentmate/verifications/u-1/ownership_proof');

    const legacyDto = toLandlordVerificationDTO({
      ...baseRecord,
      cccdFrontUrl: PLACEHOLDER,
      cccdBackUrl: LEGACY_UPLOAD,
      ownershipProofUrl: MALFORMED_REF,
    });
    assert.equal(legacyDto.cccdFrontUrl, PLACEHOLDER);
    assert.equal(legacyDto.cccdBackUrl, LEGACY_UPLOAD);
    assert.equal(legacyDto.ownershipProofUrl, '');
    assertNoRawRef(legacyDto.ownershipProofUrl);
  });

  test('2. deposit.service listDepositReceipts signs proofUrl via toReceiptDto', async () => {
    const depRef = authRef('deposits/c-1', 'proof-1');
    stub(prisma.contract, 'findFirst', async () => ({
      depositReceipts: [
        {
          id: 'dep-1',
          contractId: 'c-1',
          amount: new Prisma.Decimal('1000000.00'),
          proofUrl: depRef,
          status: 'PENDING',
          submittedAt: NOW,
          confirmedById: null,
          confirmedAt: null,
          rejectionReason: null,
        },
        {
          id: 'dep-2',
          contractId: 'c-1',
          amount: new Prisma.Decimal('1000000.00'),
          proofUrl: PLACEHOLDER,
          status: 'REJECTED',
          submittedAt: NOW,
          confirmedById: null,
          confirmedAt: null,
          rejectionReason: 'Mo',
        },
        {
          id: 'dep-3',
          contractId: 'c-1',
          amount: new Prisma.Decimal('1000000.00'),
          proofUrl: MALFORMED_REF,
          status: 'REJECTED',
          submittedAt: NOW,
          confirmedById: null,
          confirmedAt: null,
          rejectionReason: 'Loi',
        },
      ],
    }));

    const result = await listDepositReceipts({ id: 'u-1', role: 'TENANT' }, 'c-1');
    assertSignedUrl(result.items[0].proofUrl, 'rentmate/deposits/c-1/proof-1');
    assert.equal(result.items[1].proofUrl, PLACEHOLDER);
    assert.equal(result.items[2].proofUrl, '');
    assertNoRawRef(result.items[2].proofUrl);
  });

  test('3. contract.mapper signs handover photos and depositReceipts[].proofUrl', () => {
    const electricRef = authRef('handovers/c-1', 'electric');
    const waterRef = authRef('handovers/c-1', 'water');
    const depositRef = authRef('deposits/c-1', 'dep-1');

    const handover = mapToHandoverRecord({
      id: 'h-1',
      contractId: 'c-1',
      handoverAt: NOW,
      electricityE0: new Prisma.Decimal('120.5'),
      waterW0: new Prisma.Decimal('40.0'),
      electricPhotoUrl: electricRef,
      waterPhotoUrl: waterRef,
    });
    assertSignedUrl(handover.electricPhotoUrl, 'rentmate/handovers/c-1/electric');
    assertSignedUrl(handover.waterPhotoUrl, 'rentmate/handovers/c-1/water');

    const badHandover = mapToHandoverRecord({
      id: 'h-2',
      contractId: 'c-1',
      handoverAt: NOW,
      electricityE0: new Prisma.Decimal('120.5'),
      waterW0: new Prisma.Decimal('40.0'),
      electricPhotoUrl: PLACEHOLDER,
      waterPhotoUrl: MALFORMED_REF,
    });
    assert.equal(badHandover.electricPhotoUrl, PLACEHOLDER);
    assert.equal(badHandover.waterPhotoUrl, '');
    assertNoRawRef(badHandover.waterPhotoUrl);

    const detail = mapToContractDetail({
      id: 'c-1',
      roomId: 'r-1',
      tenantId: 't-1',
      rentalRequestId: null,
      renewedFromId: null,
      startDate: NOW,
      endDate: NOW,
      status: 'ACTIVE',
      pendingMoveout: false,
      rentSnapshot: new Prisma.Decimal('3000000'),
      depositSnapshot: new Prisma.Decimal('3000000'),
      electricityRate: new Prisma.Decimal('3500'),
      waterRate: new Prisma.Decimal('20000'),
      depositCarried: new Prisma.Decimal('0'),
      holdExpiresAt: null,
      depositDeadlineAt: null,
      tenantNote: null,
      cancellationReason: null,
      acceptedAt: NOW,
      activatedAt: NOW,
      contractServiceFees: [],
      handoverRecord: {
        id: 'h-1',
        contractId: 'c-1',
        handoverAt: NOW,
        electricityE0: new Prisma.Decimal('120.5'),
        waterW0: new Prisma.Decimal('40.0'),
        electricPhotoUrl: electricRef,
        waterPhotoUrl: PLACEHOLDER,
      },
      depositReceipts: [
        {
          id: 'dep-1',
          amount: new Prisma.Decimal('3000000'),
          proofUrl: depositRef,
          status: 'CONFIRMED',
          submittedAt: NOW,
          confirmedById: 'l-1',
          confirmedAt: NOW,
          rejectionReason: null,
        },
        {
          id: 'dep-2',
          amount: new Prisma.Decimal('3000000'),
          proofUrl: PLACEHOLDER,
          status: 'REJECTED',
          submittedAt: NOW,
          confirmedById: null,
          confirmedAt: null,
          rejectionReason: null,
        },
        {
          id: 'dep-3',
          amount: new Prisma.Decimal('3000000'),
          proofUrl: MALFORMED_REF,
          status: 'REJECTED',
          submittedAt: NOW,
          confirmedById: null,
          confirmedAt: null,
          rejectionReason: null,
        },
      ],
      contractResidents: [],
      room: {
        id: 'r-1',
        roomCode: 'P101',
        maxOccupants: 2,
        property: {
          id: 'p-1',
          name: 'Nha tro A',
          landlord: { id: 'l-1', fullName: 'Chu tro' },
        },
      },
      tenant: { id: 't-1', fullName: 'Khach thue', avatarUrl: null },
    } as any);

    assertSignedUrl(detail.handoverRecord!.electricPhotoUrl, 'rentmate/handovers/c-1/electric');
    assert.equal(detail.handoverRecord!.waterPhotoUrl, PLACEHOLDER);
    assertSignedUrl(detail.depositReceipts[0].proofUrl, 'rentmate/deposits/c-1/dep-1');
    assert.equal(detail.depositReceipts[1].proofUrl, PLACEHOLDER);
    assert.equal(detail.depositReceipts[2].proofUrl, '');
    assertNoRawRef(detail.depositReceipts[2].proofUrl);
  });

  test('4. landlord-dashboard.service signs pendingReceipts deposits and paymentProofs proofUrl', async () => {
    const depRef = authRef('deposits/c-1', 'dash-dep');
    const payRef = authRef('payment-proofs/inv-1', 'dash-pay');

    stub(LandlordDashboardRepository, 'findActiveProperties', async () => [
      { id: 'p-1', name: 'Nha tro A', totalRooms: 1 },
    ]);
    stub(LandlordDashboardRepository, 'findPropertyPreviewRooms', async () => []);
    stub(LandlordDashboardRepository, 'getDashboardAggregates', async () => ({
      roomStatusCounts: [],
      adminLockedRoomsCount: 0,
      activeContractsCount: 1,
      recordedElectricityContractsCount: 0,
      revenueSum: { totalAmount: 0, lateFee: 0, paidAmount: 0 },
      pendingViewingAppointmentsCount: 0,
      pendingRentalRequestsCount: 0,
      openRepairTicketsCount: 0,
      urgentRepairTicketsCount: 0,
      overdueInvoicesCount: 0,
      pendingDepositReceiptsCount: 3,
      pendingPaymentProofsCount: 3,
      pendingDeposits: [
        {
          id: 'd-1',
          contractId: 'c-1',
          amount: 1000000,
          proofUrl: depRef,
          submittedAt: NOW,
          contract: { room: { roomCode: 'P101' }, tenant: { fullName: 'A' } },
        },
        {
          id: 'd-2',
          contractId: 'c-2',
          amount: 1000000,
          proofUrl: PLACEHOLDER,
          submittedAt: NOW,
          contract: { room: { roomCode: 'P102' }, tenant: { fullName: 'B' } },
        },
        {
          id: 'd-3',
          contractId: 'c-3',
          amount: 1000000,
          proofUrl: MALFORMED_REF,
          submittedAt: NOW,
          contract: { room: { roomCode: 'P103' }, tenant: { fullName: 'C' } },
        },
      ],
      pendingPaymentProofs: [
        {
          id: 'pp-1',
          invoiceId: 'inv-1',
          amountReported: 2000000,
          proofUrl: payRef,
          submittedAt: NOW,
          invoice: { contract: { room: { roomCode: 'P101' }, tenant: { fullName: 'A' } } },
        },
        {
          id: 'pp-2',
          invoiceId: 'inv-2',
          amountReported: 2000000,
          proofUrl: PLACEHOLDER,
          submittedAt: NOW,
          invoice: { contract: { room: { roomCode: 'P102' }, tenant: { fullName: 'B' } } },
        },
        {
          id: 'pp-3',
          invoiceId: 'inv-3',
          amountReported: 2000000,
          proofUrl: MALFORMED_REF,
          submittedAt: NOW,
          invoice: { contract: { room: { roomCode: 'P103' }, tenant: { fullName: 'C' } } },
        },
      ],
      todayAppointments: [],
    }));

    const dto = await LandlordDashboardService.getDashboard('l-1', {}, NOW);
    assertSignedUrl(dto.pendingReceipts.deposits[0].proofUrl, 'rentmate/deposits/c-1/dash-dep');
    assert.equal(dto.pendingReceipts.deposits[1].proofUrl, PLACEHOLDER);
    assert.equal(dto.pendingReceipts.deposits[2].proofUrl, '');
    assertNoRawRef(dto.pendingReceipts.deposits[2].proofUrl);

    assertSignedUrl(
      dto.pendingReceipts.paymentProofs[0].proofUrl,
      'rentmate/payment-proofs/inv-1/dash-pay',
    );
    assert.equal(dto.pendingReceipts.paymentProofs[1].proofUrl, PLACEHOLDER);
    assert.equal(dto.pendingReceipts.paymentProofs[2].proofUrl, '');
    assertNoRawRef(dto.pendingReceipts.paymentProofs[2].proofUrl);
  });

  test('5. invoice-payment.mapper signs proofUrl for mapToPaymentProof and mapToFlatPaymentProof', () => {
    const payRef = authRef('payment-proofs/inv-1', 'proof-1');
    const row = {
      id: 'pp-1',
      invoiceId: 'inv-1',
      submittedById: 't-1',
      amountReported: new Prisma.Decimal('2000000'),
      confirmedAmount: null,
      proofUrl: payRef,
      status: 'PENDING',
      confirmedById: null,
      submittedAt: NOW,
      reviewedAt: null,
      rejectionReason: null,
      invoice: {
        contract: { room: { roomCode: 'P101' } },
        billingMonth: NOW,
        invoiceType: 'MONTHLY',
        status: 'ISSUED',
      },
    };

    const proofDto = mapToPaymentProof(row);
    assertSignedUrl(proofDto.proofUrl, 'rentmate/payment-proofs/inv-1/proof-1');

    const flatDto = mapToFlatPaymentProof(row);
    assertSignedUrl(flatDto.proofUrl, 'rentmate/payment-proofs/inv-1/proof-1');

    const placeholderDto = mapToPaymentProof({ ...row, proofUrl: PLACEHOLDER });
    assert.equal(placeholderDto.proofUrl, PLACEHOLDER);

    const malformedDto = mapToFlatPaymentProof({ ...row, proofUrl: MALFORMED_REF });
    assert.equal(malformedDto.proofUrl, '');
    assertNoRawRef(malformedDto.proofUrl);
  });

  test('6. invoice.service signs meterReadings[].photoUrl, items[].evidenceUrl, and paymentProofs[].proofUrl', async () => {
    const meterRef = authRef('meter-readings/c-1', 'e-1');
    const itemRef = authRef('liquidations/c-1', 'damage-1');
    const proofRef = authRef('payment-proofs/inv-1', 'p-1');

    const invoiceRow = {
      id: 'inv-1',
      contractId: 'c-1',
      adjustsInvoiceId: null,
      invoiceType: 'MONTHLY',
      billingMonth: NOW,
      status: 'ISSUED',
      baseAmount: new Prisma.Decimal('100000'),
      oldDebt: new Prisma.Decimal('0'),
      totalAmount: new Prisma.Decimal('100000'),
      paidAmount: new Prisma.Decimal('0'),
      lateFee: new Prisma.Decimal('0'),
      isWaterEstimated: false,
      cancelledReason: null,
      dueAt: null,
      issuedAt: NOW,
      paidAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      contract: {
        id: 'c-1',
        tenantId: 't-1',
        room: { id: 'r-1', roomCode: 'P101', property: { id: 'p-1', landlordId: 'l-1' } },
        contractResidents: [],
      },
      items: [
        {
          id: 'it-1',
          invoiceId: 'inv-1',
          itemType: 'DAMAGE',
          description: 'A',
          quantity: new Prisma.Decimal('1'),
          unitPrice: new Prisma.Decimal('100000'),
          amount: new Prisma.Decimal('100000'),
          reason: null,
          evidenceUrl: itemRef,
        },
        {
          id: 'it-2',
          invoiceId: 'inv-1',
          itemType: 'OTHER',
          description: 'B',
          quantity: new Prisma.Decimal('1'),
          unitPrice: new Prisma.Decimal('0'),
          amount: new Prisma.Decimal('0'),
          reason: null,
          evidenceUrl: PLACEHOLDER,
        },
        {
          id: 'it-3',
          invoiceId: 'inv-1',
          itemType: 'OTHER',
          description: 'C',
          quantity: new Prisma.Decimal('1'),
          unitPrice: new Prisma.Decimal('0'),
          amount: new Prisma.Decimal('0'),
          reason: null,
          evidenceUrl: MALFORMED_REF,
        },
      ],
      meterReadings: [
        {
          id: 'mr-1',
          invoiceId: 'inv-1',
          recordedById: 'l-1',
          meterType: 'ELECTRICITY',
          previousValue: new Prisma.Decimal('10'),
          currentValue: new Prisma.Decimal('20'),
          unitPrice: new Prisma.Decimal('3500'),
          photoUrl: meterRef,
          recordedAt: NOW,
          invoice: { contractId: 'c-1', billingMonth: NOW },
        },
        {
          id: 'mr-2',
          invoiceId: 'inv-1',
          recordedById: 'l-1',
          meterType: 'WATER',
          previousValue: new Prisma.Decimal('1'),
          currentValue: new Prisma.Decimal('2'),
          unitPrice: new Prisma.Decimal('20000'),
          photoUrl: MALFORMED_REF,
          recordedAt: NOW,
          invoice: { contractId: 'c-1', billingMonth: NOW },
        },
      ],
      paymentProofs: [
        {
          id: 'pp-1',
          invoiceId: 'inv-1',
          submittedById: 't-1',
          amountReported: new Prisma.Decimal('100000'),
          confirmedAmount: null,
          proofUrl: proofRef,
          status: 'PENDING',
          confirmedById: null,
          submittedAt: NOW,
          reviewedAt: null,
          rejectionReason: null,
        },
        {
          id: 'pp-2',
          invoiceId: 'inv-1',
          submittedById: 't-1',
          amountReported: new Prisma.Decimal('100000'),
          confirmedAmount: null,
          proofUrl: PLACEHOLDER,
          status: 'REJECTED',
          confirmedById: null,
          submittedAt: NOW,
          reviewedAt: null,
          rejectionReason: null,
        },
        {
          id: 'pp-3',
          invoiceId: 'inv-1',
          submittedById: 't-1',
          amountReported: new Prisma.Decimal('100000'),
          confirmedAmount: null,
          proofUrl: MALFORMED_REF,
          status: 'REJECTED',
          confirmedById: null,
          submittedAt: NOW,
          reviewedAt: null,
          rejectionReason: null,
        },
      ],
      adjustmentInvoices: [],
    };

    const service = createInvoiceService({
      findInvoiceForLifecycle: async () => invoiceRow,
      findRoomForMeterReadingAccess: async () => ({ id: 'r-1', activeContractId: 'c-1' }),
      findRoomMeterReadings: async () => ({
        items: [
          invoiceRow.meterReadings[0],
          { ...invoiceRow.meterReadings[1], photoUrl: PLACEHOLDER },
          invoiceRow.meterReadings[1],
        ],
        totalItems: 3,
      }),
    } as any);

    const detail = await service.getInvoiceDetail({ id: 'l-1', role: 'LANDLORD' }, 'inv-1');
    assertSignedUrl(detail.items[0].evidenceUrl, 'rentmate/liquidations/c-1/damage-1');
    assert.equal(detail.items[1].evidenceUrl, PLACEHOLDER);
    assert.equal(detail.items[2].evidenceUrl, null);

    assertSignedUrl(detail.meterReadings[0].photoUrl, 'rentmate/meter-readings/c-1/e-1');
    assert.equal(detail.meterReadings[1].photoUrl, null);

    assertSignedUrl(detail.paymentProofs[0].proofUrl, 'rentmate/payment-proofs/inv-1/p-1');
    assert.equal(detail.paymentProofs[1].proofUrl, PLACEHOLDER);
    assert.equal(detail.paymentProofs[2].proofUrl, '');
    assertNoRawRef(detail.paymentProofs[2].proofUrl);

    const readings = await service.listRoomMeterReadings(
      { id: 'l-1', role: 'LANDLORD' },
      'r-1',
      { page: 1, limit: 10 },
    );
    assertSignedUrl(readings.items[0].photoUrl, 'rentmate/meter-readings/c-1/e-1');
    assert.equal(readings.items[1].photoUrl, PLACEHOLDER);
    assert.equal(readings.items[2].photoUrl, null);
  });

  test('7. liquidation.mapper signs inspectionUrl, refundProofUrl, disputeEvidenceUrl, and invoice.items[].evidenceUrl', () => {
    const inspectRef = authRef('unilateral-liquidations/c-1', 'insp-1');
    const refundRef = authRef('liquidations/liq-1', 'refund-1');
    const disputeRef = authRef('liquidations/c-1', 'dispute-1');
    const itemRef = authRef('liquidations/c-1', 'item-1');

    const dto = mapToLiquidation({
      id: 'liq-1',
      contractId: 'c-1',
      invoiceId: 'inv-1',
      actualMoveout: NOW,
      depositCredit: new Prisma.Decimal('3000000'),
      finalBalance: new Prisma.Decimal('-500000'),
      status: 'DISPUTED',
      targetRoomStatus: 'VACANT',
      responseDeadline: NOW,
      inspectionUrl: inspectRef,
      unilateralReason: null,
      refundProofUrl: refundRef,
      refundConfirmedAt: null,
      disputeReason: 'Sai so',
      disputeEvidenceUrl: disputeRef,
      finalizedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      invoice: {
        id: 'inv-1',
        status: 'DRAFT',
        baseAmount: new Prisma.Decimal('100000'),
        oldDebt: new Prisma.Decimal('0'),
        totalAmount: new Prisma.Decimal('100000'),
        paidAmount: new Prisma.Decimal('0'),
        items: [
          {
            id: 'it-1',
            itemType: 'DAMAGE',
            description: 'A',
            quantity: new Prisma.Decimal('1'),
            unitPrice: new Prisma.Decimal('100000'),
            amount: new Prisma.Decimal('100000'),
            reason: null,
            evidenceUrl: itemRef,
          },
          {
            id: 'it-2',
            itemType: 'OTHER',
            description: 'B',
            quantity: new Prisma.Decimal('1'),
            unitPrice: new Prisma.Decimal('0'),
            amount: new Prisma.Decimal('0'),
            reason: null,
            evidenceUrl: PLACEHOLDER,
          },
          {
            id: 'it-3',
            itemType: 'OTHER',
            description: 'C',
            quantity: new Prisma.Decimal('1'),
            unitPrice: new Prisma.Decimal('0'),
            amount: new Prisma.Decimal('0'),
            reason: null,
            evidenceUrl: MALFORMED_REF,
          },
        ],
      },
    } as any);

    assertSignedUrl(dto.inspectionUrl, 'rentmate/unilateral-liquidations/c-1/insp-1');
    assertSignedUrl(dto.refundProofUrl, 'rentmate/liquidations/liq-1/refund-1');
    assertSignedUrl(dto.disputeEvidenceUrl, 'rentmate/liquidations/c-1/dispute-1');
    assertSignedUrl(dto.invoice!.items[0].evidenceUrl, 'rentmate/liquidations/c-1/item-1');
    assert.equal(dto.invoice!.items[1].evidenceUrl, PLACEHOLDER);
    assert.equal(dto.invoice!.items[2].evidenceUrl, null);

    const badDto = mapToLiquidation({
      id: 'liq-2',
      contractId: 'c-1',
      invoiceId: 'inv-2',
      actualMoveout: null,
      depositCredit: new Prisma.Decimal('0'),
      finalBalance: new Prisma.Decimal('0'),
      status: 'PENDING_TENANT_CONFIRMATION',
      targetRoomStatus: 'VACANT',
      responseDeadline: null,
      inspectionUrl: PLACEHOLDER,
      unilateralReason: null,
      refundProofUrl: MALFORMED_REF,
      refundConfirmedAt: null,
      disputeReason: null,
      disputeEvidenceUrl: MALFORMED_REF,
      finalizedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
    });
    assert.equal(badDto.inspectionUrl, PLACEHOLDER);
    assert.equal(badDto.refundProofUrl, null);
    assert.equal(badDto.disputeEvidenceUrl, null);
  });

  test('8. complaint.mapper signs mapEvidenceHistory (AuditLog.newData) and mapComplaintDetail fields', () => {
    const initialRef = authRef('complaints/comp-1', 'initial');
    const extraRef = authRef('complaints/comp-1', 'extra');
    const auditRef = authRef('complaints/comp-1', 'audit-ev');

    const logs = [
      {
        id: 'log-1',
        actorId: 'admin-1',
        action: AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED,
        newData: { recipientUserId: 't-1', message: 'Bo sung anh' },
        createdAt: new Date('2026-06-01T08:00:00.000Z'),
      },
      {
        id: 'log-2',
        actorId: 't-1',
        action: COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
        newData: { evidenceNote: 'Anh 1', evidenceUrl: auditRef },
        createdAt: new Date('2026-06-01T09:00:00.000Z'),
      },
      {
        id: 'log-3',
        actorId: 't-1',
        action: COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
        newData: { evidenceNote: 'Demo', evidenceUrl: PLACEHOLDER },
        createdAt: new Date('2026-06-01T09:30:00.000Z'),
      },
      {
        id: 'log-4',
        actorId: 't-1',
        action: COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
        newData: { evidenceNote: 'Bad', evidenceUrl: MALFORMED_REF },
        createdAt: new Date('2026-06-01T10:00:00.000Z'),
      },
    ];

    const history = mapEvidenceHistory(logs);
    assert.equal(history[0].evidenceUrl, null);
    assertSignedUrl(history[1].evidenceUrl, 'rentmate/complaints/comp-1/audit-ev');
    assert.equal(history[2].evidenceUrl, PLACEHOLDER);
    assert.equal(history[3].evidenceUrl, null);
    assertNoRawRef(history[3].evidenceUrl);

    const detail = mapComplaintDetail(
      {
        id: 'comp-1',
        reporterId: 't-1',
        targetUserId: null,
        targetRoomId: null,
        originTicketId: null,
        contractId: null,
        subject: 'Khieu nai',
        reason: 'OTHER',
        description: null,
        evidenceUrl: initialRef,
        evidenceRequestMessage: null,
        extraEvidenceUrl: extraRef,
        evidenceNote: null,
        status: 'OPEN',
        handledById: null,
        resolution: null,
        createdAt: NOW,
        updatedAt: NOW,
        reporter: { id: 't-1', fullName: 'A', avatarUrl: null, role: 'TENANT' },
        targetUser: null,
        targetRoom: null,
        originTicket: null,
        contract: null,
        handledBy: null,
      },
      logs,
    );
    assertSignedUrl(detail.evidenceUrl, 'rentmate/complaints/comp-1/initial');
    assertSignedUrl(detail.extraEvidenceUrl, 'rentmate/complaints/comp-1/extra');
    assertSignedUrl(detail.evidenceHistory[1].evidenceUrl, 'rentmate/complaints/comp-1/audit-ev');

    const badDetail = mapComplaintDetail({
      id: 'comp-2',
      reporterId: 't-1',
      targetUserId: null,
      targetRoomId: null,
      originTicketId: null,
      contractId: null,
      subject: 'Khieu nai 2',
      reason: 'OTHER',
      description: null,
      evidenceUrl: PLACEHOLDER,
      evidenceRequestMessage: null,
      extraEvidenceUrl: MALFORMED_REF,
      evidenceNote: null,
      status: 'OPEN',
      handledById: null,
      resolution: null,
      createdAt: NOW,
      updatedAt: NOW,
      reporter: { id: 't-1', fullName: 'A', avatarUrl: null, role: 'TENANT' },
      targetUser: null,
      targetRoom: null,
      originTicket: null,
      contract: null,
      handledBy: null,
    });
    assert.equal(badDetail.evidenceUrl, PLACEHOLDER);
    assert.equal(badDetail.extraEvidenceUrl, null);
  });

  test('9. conversation.mapper toMessageDto signs attachment.url including Socket.IO emitMessageCreated path', async () => {
    const attachRef = authRef('conversations/conv-1', 'msg-img');
    const makeRawMessage = (attachmentUrl: string | null) => ({
      id: 'msg-1',
      conversationId: 'conv-1',
      senderId: 'u-1',
      content: 'Gui anh',
      attachmentUrl,
      attachmentName: 'photo.jpg',
      attachmentPublicId: attachmentUrl ? 'rentmate/conversations/conv-1/msg-img' : null,
      createdAt: NOW,
      sender: { id: 'u-1', fullName: 'A', avatarUrl: null },
    });

    const signedDto = toMessageDto(makeRawMessage(attachRef), 'u-1');
    assertSignedUrl(signedDto.attachment?.url, 'rentmate/conversations/conv-1/msg-img');

    const placeholderDto = toMessageDto(makeRawMessage(PLACEHOLDER), 'u-1');
    assert.equal(placeholderDto.attachment?.url, PLACEHOLDER);

    const malformedDto = toMessageDto(makeRawMessage(MALFORMED_REF), 'u-1');
    assert.equal(malformedDto.attachment?.url, '');
    assertNoRawRef(malformedDto.attachment?.url);

    // Socket.IO emitMessageCreated path via ConversationService.sendMessage
    const emitted: MessageCreatedEvent[] = [];
    registerConversationEventHooks({
      onMessageCreated: (event) => {
        emitted.push(event);
      },
    });
    const fakeRepo = {
      findById: async () => ({
        id: 'conv-1',
        category: 'ROOM_RENTAL',
        relatedType: 'RENTAL_REQUEST',
        relatedId: 'rr-1',
        inquiryTenantId: null,
        roomId: 'r-1',
        roommateGroupId: null,
        title: null,
        lastMessagePreview: null,
        lastMessageAt: null,
        createdAt: NOW,
        updatedAt: NOW,
        participants: [
          {
            conversationId: 'conv-1',
            userId: 'u-1',
            lastReadAt: null,
            deletedAt: null,
            joinedAt: NOW,
            user: { id: 'u-1', fullName: 'A', role: 'TENANT', avatarUrl: null },
          },
        ],
      }),
      resolveContext: async () => ({ isLocked: false }),
      createMessageInTransaction: async () => ({
        message: makeRawMessage(attachRef),
        lastMessageAt: NOW,
      }),
    };
    const svc = new ConversationService(fakeRepo as any);
    const sent = await svc.sendMessage('u-1', 'conv-1', 'Gui anh');
    assertSignedUrl(sent.attachment?.url, 'rentmate/conversations/conv-1/msg-img');
    assert.equal(emitted.length, 1);
    assertSignedUrl(emitted[0].message.attachment?.url, 'rentmate/conversations/conv-1/msg-img');
  });

  test('10. repair-ticket.mapper signs thumbnailUrl, attachments[].fileUrl, and attachmentsByStage', () => {
    const initRef = authRef('repairs/p-1/tk-1/initial', 'img-1');
    const compRef = authRef('repairs/p-1/tk-1/completion', 'img-2');
    const reopenRef = authRef('repairs/p-1/tk-1/reopen', 'img-3');

    const baseListRow = {
      id: 'tk-1',
      title: 'Sua ong nuoc',
      priority: 'HIGH',
      status: 'OPEN',
      scheduledAt: null,
      completedAt: null,
      closedAt: null,
      createdAt: NOW,
      property: { id: 'p-1', name: 'Nha tro A', address: '123 Duong A' },
      room: { id: 'r-1', roomCode: 'P101' },
      createdBy: { id: 't-1', fullName: 'A', avatarUrl: null },
      attachments: [{ id: 'a-1', fileUrl: initRef, stage: 'INITIAL' }],
    };

    const listDto = mapRepairTicketListItem(baseListRow, NOW);
    assertSignedUrl(listDto.thumbnailUrl, 'rentmate/repairs/p-1/tk-1/initial/img-1');

    const placeholderList = mapRepairTicketListItem(
      { ...baseListRow, attachments: [{ id: 'a-1', fileUrl: PLACEHOLDER, stage: 'INITIAL' }] },
      NOW,
    );
    assert.equal(placeholderList.thumbnailUrl, PLACEHOLDER);

    const malformedList = mapRepairTicketListItem(
      { ...baseListRow, attachments: [{ id: 'a-1', fileUrl: MALFORMED_REF, stage: 'INITIAL' }] },
      NOW,
    );
    assert.equal(malformedList.thumbnailUrl, null);
    assertNoRawRef(malformedList.thumbnailUrl);

    const uploader = { id: 't-1', fullName: 'A', avatarUrl: null };
    const detailDto = mapRepairTicketDetail(
      {
        ...baseListRow,
        propertyId: 'p-1',
        roomId: 'r-1',
        createdById: 't-1',
        billedInvoiceId: null,
        description: 'Nuoc ro ri',
        resolutionPlan: null,
        repairCost: null,
        costBearer: null,
        attachments: [
          { id: 'a-1', fileUrl: initRef, stage: 'INITIAL', reason: null, uploadedBy: uploader },
          { id: 'a-2', fileUrl: compRef, stage: 'COMPLETION', reason: null, uploadedBy: uploader },
          { id: 'a-3', fileUrl: PLACEHOLDER, stage: 'COMPLETION', reason: null, uploadedBy: uploader },
          { id: 'a-4', fileUrl: reopenRef, stage: 'REOPEN_EVIDENCE', reason: 'Chua xong', uploadedBy: uploader },
          { id: 'a-5', fileUrl: MALFORMED_REF, stage: 'REOPEN_EVIDENCE', reason: 'Loi', uploadedBy: uploader },
        ],
      },
      [],
      NOW,
    );

    assertSignedUrl(detailDto.attachments[0].fileUrl, 'rentmate/repairs/p-1/tk-1/initial/img-1');
    assertSignedUrl(detailDto.attachments[1].fileUrl, 'rentmate/repairs/p-1/tk-1/completion/img-2');
    assert.equal(detailDto.attachments[2].fileUrl, PLACEHOLDER);
    assertSignedUrl(detailDto.attachments[3].fileUrl, 'rentmate/repairs/p-1/tk-1/reopen/img-3');
    assert.equal(detailDto.attachments[4].fileUrl, '');
    assertNoRawRef(detailDto.attachments[4].fileUrl);

    assertSignedUrl(
      detailDto.attachmentsByStage.INITIAL[0].fileUrl,
      'rentmate/repairs/p-1/tk-1/initial/img-1',
    );
    assertSignedUrl(
      detailDto.attachmentsByStage.COMPLETION[0].fileUrl,
      'rentmate/repairs/p-1/tk-1/completion/img-2',
    );
    assert.equal(detailDto.attachmentsByStage.COMPLETION[1].fileUrl, PLACEHOLDER);
    assertSignedUrl(
      detailDto.attachmentsByStage.REOPEN_EVIDENCE[0].fileUrl,
      'rentmate/repairs/p-1/tk-1/reopen/img-3',
    );
    assert.equal(detailDto.attachmentsByStage.REOPEN_EVIDENCE[1].fileUrl, '');
  });
});
