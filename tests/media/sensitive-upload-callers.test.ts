import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { Prisma } from '@prisma/client';

import { ApiError } from '../../src/common/errors/api-error';
import { REPAIR_ATTACHMENT_STAGE } from '../../src/common/constants/phase3-status';
import { getCloudinaryClient } from '../../src/infrastructure/cloudinary/cloudinary.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  cleanupUploadedComplaintEvidence,
  uploadComplaintEvidenceToCloudinary,
} from '../../src/modules/complaints/complaint.upload';
import { recordContractHandover } from '../../src/modules/contracts/contract.service';
import {
  cleanupConversationAttachments,
  uploadConversationAttachment,
} from '../../src/modules/conversations/conversation.upload';
import { submitDepositReceipt } from '../../src/modules/deposits/deposit.service';
import { submitPaymentProof } from '../../src/modules/invoice-payments/invoice-payment.service';
import {
  rollbackMeterReadingPhoto,
  uploadMeterReadingPhoto,
} from '../../src/modules/invoices/invoice.cloudinary';
import { createInvoiceService } from '../../src/modules/invoices/invoice.service';
import type { ContractForMeterReading, InvoiceWithDetailsRow } from '../../src/modules/invoices/invoice.types';
import { submitLandlordVerification } from '../../src/modules/landlord-verifications/landlord-verification.service';
import {
  createContractLiquidation,
  disputeLiquidation,
  unilateralContractLiquidation,
  updateDisputedLiquidation,
  uploadLiquidationEvidence,
  uploadLiquidationRefundProof,
} from '../../src/modules/liquidations/liquidation.service';
import { mediaService } from '../../src/modules/media/media.service';
import type { UploadResult, UploadStreamOptions } from '../../src/modules/media/media.types';
import {
  cleanupUploadedRepairFiles,
  uploadRepairFilesToCloudinary,
} from '../../src/modules/repair-tickets/repair-ticket.upload';

const undo: Array<() => void> = [];
const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;

afterEach(() => {
  while (undo.length) undo.pop()!();
  if (originalCloudName === undefined) {
    delete process.env.CLOUDINARY_CLOUD_NAME;
  } else {
    process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
  }
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

const PNG_BUF = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeMulterFile(name = 'proof.png'): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: name,
    encoding: '7bit',
    mimetype: 'image/png',
    size: PNG_BUF.length,
    buffer: PNG_BUF,
    stream: undefined as any,
    destination: '',
    filename: '',
    path: '',
  };
}

function makeAuthResult(publicId: string, format = 'png'): UploadResult {
  return {
    secureUrl: `https://res.cloudinary.com/test-cloud/image/authenticated/s--raw--/v1/${publicId}.${format}`,
    publicId,
    format,
    deliveryType: 'authenticated',
    assetRef: `cloudinary-auth:v1:${format}:${publicId}`,
  };
}

function stubMediaCapture() {
  const uploads: UploadStreamOptions[] = [];
  const deletes: Array<{ ref: string; options: unknown }> = [];

  stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: UploadStreamOptions) => {
    uploads.push(options);
    const fullPublicId =
      options.folder && !options.publicId.startsWith(`${options.folder}/`)
        ? `${options.folder}/${options.publicId}`
        : options.publicId;
    return makeAuthResult(fullPublicId);
  });

  stub(mediaService, 'deleteResource', async (ref: string, options?: unknown) => {
    deletes.push({ ref, options });
    return true;
  });

  return { uploads, deletes };
}

const USER_ID = '550e8400-e29b-41d4-a716-446655441001';
const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655441002';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655441003';
const OTHER_CONTRACT_ID = '550e8400-e29b-41d4-a716-446655441004';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655441005';
const PROP_ID = '550e8400-e29b-41d4-a716-446655441006';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655441007';
const LIQ_ID = '550e8400-e29b-41d4-a716-446655441008';

describe('Task 2: Sensitive upload callers use kyc/sensitive presets and assetRef', () => {
  test('1. submitLandlordVerification uses preset kyc, stores assetRef, and rolls back with type authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    let storedData: Record<string, unknown> | null = null;

    stub(prisma.user, 'findUnique', async () => ({
      id: USER_ID,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [{ id: USER_ID, role: 'TENANT', account_status: 'ACTIVE' }],
        user: {
          findMany: async () => [],
        },
        landlordApplication: {
          findFirst: async () => null,
          create: async ({ data }: { data: Record<string, unknown> }) => {
            storedData = data;
            return {
              id: 'app-1',
              userId: USER_ID,
              status: 'PENDING',
              cccdFrontUrl: data.cccdFrontUrl,
              cccdBackUrl: data.cccdBackUrl,
              ownershipProofUrl: data.ownershipProofUrl,
              rejectionReason: null,
              submittedAt: new Date('2026-01-01T00:00:00.000Z'),
              reviewedAt: null,
            };
          },
        },
      };
      return fn(tx);
    });

    await submitLandlordVerification(USER_ID, {
      cccdFront: makeMulterFile('front.png'),
      cccdBack: makeMulterFile('back.png'),
      ownershipProof: makeMulterFile('owner.png'),
    });

    assert.equal(uploads.length, 3);
    assert.ok(uploads.every((u) => u.preset === 'kyc'));
    assert.ok(storedData !== null);
    assert.equal(
      storedData!['cccdFrontUrl'],
      `cloudinary-auth:v1:png:${uploads[0].publicId}`,
    );
    assert.equal(
      storedData!['cccdBackUrl'],
      `cloudinary-auth:v1:png:${uploads[1].publicId}`,
    );
    assert.equal(
      storedData!['ownershipProofUrl'],
      `cloudinary-auth:v1:png:${uploads[2].publicId}`,
    );

    // DB failure rollback must delete all 3 assets with { type: 'authenticated' }
    uploads.length = 0;
    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });

    await assert.rejects(() =>
      submitLandlordVerification(USER_ID, {
        cccdFront: makeMulterFile('front.png'),
        cccdBack: makeMulterFile('back.png'),
        ownershipProof: makeMulterFile('owner.png'),
      }),
    );

    assert.equal(deletes.length, 3);
    assert.deepEqual(
      deletes.map((d) => d.options),
      [{ type: 'authenticated' }, { type: 'authenticated' }, { type: 'authenticated' }],
    );
  });

  test('2. submitDepositReceipt uses preset sensitive, stores assetRef, returns signed URL, and rolls back with type authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const client = getCloudinaryClient();
    stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(publicId)}&format=${format}&type=${options.type}&attachment=${options.attachment}&expires_at=${options.expires_at}`;
    });
    let storedProofUrl: string | null = null;
    const futureDeadline = new Date(Date.now() + 86_400_000);
    const contractRow = {
      tenantId: USER_ID,
      status: 'AWAITING_DEPOSIT',
      depositSnapshot: new Prisma.Decimal('1000000.00'),
      depositDeadlineAt: futureDeadline,
      room: { property: { landlordId: LANDLORD_ID } },
      depositReceipts: [],
    };

    stub(prisma.contract, 'findFirst', async () => contractRow);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: { findFirst: async () => contractRow },
        depositReceipt: {
          create: async ({ data }: any) => {
            storedProofUrl = data.proofUrl;
            return {
              id: 'dep-1',
              contractId: CONTRACT_ID,
              amount: data.amount,
              proofUrl: data.proofUrl,
              status: 'PENDING',
              submittedAt: new Date('2026-01-01T00:00:00.000Z'),
              confirmedById: null,
              confirmedAt: null,
              rejectionReason: null,
            };
          },
        },
        notification: { create: async () => ({}) },
      };
      return fn(tx);
    });

    const dto = await submitDepositReceipt(USER_ID, CONTRACT_ID, new Prisma.Decimal('1000000.00'), PNG_BUF);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(storedProofUrl?.startsWith(`cloudinary-auth:v1:png:rentmate/deposits/${CONTRACT_ID}/`));
    assert.ok(dto.proofUrl.startsWith('https://api.cloudinary.com/v1_1/test-cloud/image/download?'));
    assert.ok(dto.proofUrl.includes('type=authenticated'));
    assert.ok(!dto.proofUrl.includes('cloudinary-auth:'));

    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });
    await assert.rejects(() =>
      submitDepositReceipt(USER_ID, CONTRACT_ID, new Prisma.Decimal('1000000.00'), PNG_BUF),
    );
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('3. submitPaymentProof uses preset sensitive, stores assetRef, returns signed URL, and rolls back with type authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const client = getCloudinaryClient();
    stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(publicId)}&format=${format}&type=${options.type}&attachment=${options.attachment}&expires_at=${options.expires_at}`;
    });
    let storedProofUrl: string | null = null;
    const invoiceRow = {
      id: INVOICE_ID,
      status: 'ISSUED',
      dueAt: new Date(Date.now() + 86_400_000),
      lateFee: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('2000000.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      contract: {
        id: CONTRACT_ID,
        tenantId: USER_ID,
        room: { property: { landlordId: LANDLORD_ID } },
      },
      paymentProofs: [],
    };

    stub(prisma.invoice, 'findFirst', async () => invoiceRow);
    stub(prisma.invoice, 'findMany', async () => []);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        invoice: { findFirst: async () => invoiceRow },
        invoicePaymentProof: {
          create: async ({ data }: any) => {
            storedProofUrl = data.proofUrl;
            return {
              id: 'proof-1',
              invoiceId: INVOICE_ID,
              submittedById: USER_ID,
              amountReported: data.amountReported,
              confirmedAmount: null,
              proofUrl: data.proofUrl,
              status: 'PENDING',
              confirmedById: null,
              submittedAt: new Date('2026-01-01T00:00:00.000Z'),
              reviewedAt: null,
              rejectionReason: null,
            };
          },
        },
        notification: { createMany: async () => ({ count: 1 }), create: async () => ({}) },
      };
      return fn(tx);
    });

    const dto = await submitPaymentProof(USER_ID, INVOICE_ID, new Prisma.Decimal('1000000.00'), PNG_BUF);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(storedProofUrl?.startsWith(`cloudinary-auth:v1:png:rentmate/payment-proofs/${INVOICE_ID}/`));
    assert.ok(dto.proofUrl.startsWith('https://api.cloudinary.com/v1_1/test-cloud/image/download?'));
    assert.ok(dto.proofUrl.includes('type=authenticated'));
    assert.ok(!dto.proofUrl.includes('cloudinary-auth:'));

    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });
    await assert.rejects(() =>
      submitPaymentProof(USER_ID, INVOICE_ID, new Prisma.Decimal('1000000.00'), PNG_BUF),
    );
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('4. recordContractHandover uses preset sensitive, stores assetRef for E0/W0, and rolls back with type authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    let storedHandover: Record<string, unknown> | null = null;
    const contractRow = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: USER_ID,
      status: 'DEPOSIT_CONFIRMED',
      room: { property: { landlordId: LANDLORD_ID } },
      handoverRecord: null,
    };

    stub(prisma.contract, 'findUnique', async () => contractRow);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId: ROOM_ID }),
          findUnique: async () => contractRow,
        },
        handoverRecord: {
          create: async ({ data }: any) => {
            storedHandover = data;
            return {
              id: 'hand-1',
              contractId: CONTRACT_ID,
              electricityE0: data.electricityE0,
              waterW0: data.waterW0,
              electricPhotoUrl: data.electricPhotoUrl,
              waterPhotoUrl: data.waterPhotoUrl,
              handoverAt: new Date('2026-01-01T00:00:00.000Z'),
            };
          },
        },
        auditLog: { create: async () => ({}) },
      };
      return fn(tx);
    });

    await recordContractHandover(LANDLORD_ID, {
      contractId: CONTRACT_ID,
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('10.000'),
      electricPhoto: PNG_BUF,
      waterPhoto: PNG_BUF,
    });

    assert.equal(uploads.length, 2);
    assert.ok(uploads.every((u) => u.preset === 'sensitive'));
    assert.ok(
      String(storedHandover?.['electricPhotoUrl']).startsWith(
        `cloudinary-auth:v1:png:rentmate/handovers/${CONTRACT_ID}/`,
      ),
    );
    assert.ok(
      String(storedHandover?.['waterPhotoUrl']).startsWith(
        `cloudinary-auth:v1:png:rentmate/handovers/${CONTRACT_ID}/`,
      ),
    );

    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });
    await assert.rejects(() =>
      recordContractHandover(LANDLORD_ID, {
        contractId: CONTRACT_ID,
        electricityE0: new Prisma.Decimal('100.000'),
        waterW0: new Prisma.Decimal('10.000'),
        electricPhoto: PNG_BUF,
        waterPhoto: PNG_BUF,
      }),
    );
    assert.equal(deletes.length, 2);
    assert.deepEqual(
      deletes.map((d) => d.options),
      [{ type: 'authenticated' }, { type: 'authenticated' }],
    );
  });

  test('5. uploadMeterReadingPhoto & rollbackMeterReadingPhoto use preset sensitive and type authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const res = await uploadMeterReadingPhoto(CONTRACT_ID, PNG_BUF);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(res.assetRef.startsWith(`cloudinary-auth:v1:png:rentmate/meter-readings/${CONTRACT_ID}/`));

    await rollbackMeterReadingPhoto(res.publicId);
    assert.equal(deletes.length, 1);
    assert.equal(deletes[0].ref, res.publicId);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('6. uploadComplaintEvidenceToCloudinary & cleanup use preset sensitive, return assetRef, delete authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const res = await uploadComplaintEvidenceToCloudinary(makeMulterFile(), {
      complaintId: 'comp-1',
      stage: 'initial',
    });
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.equal(res.secureUrl, `cloudinary-auth:v1:png:${res.publicId}`);

    await cleanupUploadedComplaintEvidence(res.publicId);
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('7. uploadConversationAttachment & cleanup use preset sensitive, return assetRef, delete authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const res = await uploadConversationAttachment('conv-1', makeMulterFile('chat.png'));
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.equal(res.url, `cloudinary-auth:v1:png:${res.publicId}`);

    await cleanupConversationAttachments([res.publicId]);
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('8. uploadRepairFilesToCloudinary & cleanup use preset sensitive, return assetRef, delete authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    const res = await uploadRepairFilesToCloudinary([makeMulterFile('leak.png')], {
      propertyId: PROP_ID,
      ticketId: 'ticket-1',
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
    });
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.equal(res[0].fileUrl, `cloudinary-auth:v1:png:${res[0].publicId}`);

    await cleanupUploadedRepairFiles([res[0].publicId]);
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('9. uploadLiquidationRefundProof and unilateralContractLiquidation use preset sensitive, store assetRef, rollback authenticated', async () => {
    const { uploads, deletes } = stubMediaCapture();
    let storedRefundUrl: string | null = null;
    let storedInspectionUrl: string | null = null;
    const baseLiq = {
      id: LIQ_ID,
      contractId: CONTRACT_ID,
      invoiceId: INVOICE_ID,
      actualMoveout: new Date('2026-02-01T00:00:00.000Z'),
      depositCredit: new Prisma.Decimal('2000000.00'),
      finalBalance: new Prisma.Decimal('-500000.00'),
      status: 'AWAITING_REFUND',
      targetRoomStatus: 'VACANT',
      responseDeadline: new Date('2025-01-01T00:00:00.000Z'),
      refundProofUrl: null,
      refundConfirmedAt: null,
      inspectionUrl: null,
      disputeReason: null,
      disputeEvidenceUrl: null,
      unilateralReason: null,
      finalizedAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      contract: {
        roomId: ROOM_ID,
        tenantId: USER_ID,
        room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
        contractServiceFees: [],
      },
      invoice: {
        id: INVOICE_ID,
        status: 'DRAFT',
        baseAmount: new Prisma.Decimal('0.00'),
        oldDebt: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('0.00'),
        paidAmount: new Prisma.Decimal('0.00'),
        items: [],
      },
    };

    stub(prisma.liquidation, 'findFirst', async () => baseLiq);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        liquidation: {
          findFirst: async () => baseLiq,
          update: async ({ data }: any) => {
            storedRefundUrl = data.refundProofUrl;
            return { ...baseLiq, ...data };
          },
        },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 1 }), create: async () => ({}) },
      };
      return fn(tx);
    });

    await uploadLiquidationRefundProof(LANDLORD_ID, LIQ_ID, PNG_BUF);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(storedRefundUrl?.startsWith(`cloudinary-auth:v1:png:rentmate/liquidations/${LIQ_ID}/`));

    // Rollback check on refund proof
    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });
    await assert.rejects(() => uploadLiquidationRefundProof(LANDLORD_ID, LIQ_ID, PNG_BUF));
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });

    // Unilateral liquidation check
    uploads.length = 0;
    deletes.length = 0;
    const unilateralContract = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: USER_ID,
      rentalRequestId: null,
      status: 'ACTIVE',
      activatedAt: new Date('2025-01-01T00:00:00.000Z'),
      startDate: new Date('2025-01-01T00:00:00.000Z'),
      endDate: new Date('2025-06-01T00:00:00.000Z'),
      rentSnapshot: new Prisma.Decimal('3000000.00'),
      depositSnapshot: new Prisma.Decimal('3000000.00'),
      depositCarried: new Prisma.Decimal('0.00'),
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      handoverRecord: null,
      contractServiceFees: [],
      contractResidents: [],
      terminationNotices: [],
      invoices: [],
      liquidation: {
        ...baseLiq,
        status: 'PENDING_TENANT_CONFIRMATION',
        finalBalance: new Prisma.Decimal('0.00'),
        responseDeadline: new Date('2025-01-02T00:00:00.000Z'),
      },
    };
    stub(prisma.contract, 'findFirst', async () => ({ id: CONTRACT_ID, roomId: ROOM_ID }));
    stub(prisma.complaint, 'findFirst', async () => null);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId: ROOM_ID }),
          findUnique: async () => unilateralContract,
          update: async () => ({ tenantId: USER_ID, rentalRequestId: null }),
        },
        complaint: { findFirst: async () => null },
        invoice: {
          findUnique: async () => ({ status: 'DRAFT' }),
          update: async () => ({}),
          findMany: async () => [],
          count: async () => 0,
        },
        liquidation: {
          update: async ({ data }: any) => {
            storedInspectionUrl = data.inspectionUrl;
            return { ...baseLiq, ...data };
          },
        },
        contractResident: { updateMany: async () => ({ count: 0 }) },
        room: { update: async () => ({}) },
        terminationNotice: { updateMany: async () => ({ count: 0 }) },
        user: { update: async () => ({}) },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 1 }), create: async () => ({}) },
      };
      return fn(tx);
    });

    await unilateralContractLiquidation(LANDLORD_ID, {
      contractId: CONTRACT_ID,
      unilateralReason: 'Người thuê bỏ đi quá 5 ngày không phản hồi',
      targetRoomStatus: 'VACANT',
      inspectionPhoto: PNG_BUF,
    });
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(
      storedInspectionUrl?.startsWith(
        `cloudinary-auth:v1:png:rentmate/unilateral-liquidations/${CONTRACT_ID}/`,
      ),
    );

    deletes.length = 0;
    stub(prisma, '$transaction', async () => {
      throw new Error('DB down');
    });
    await assert.rejects(() =>
      unilateralContractLiquidation(LANDLORD_ID, {
        contractId: CONTRACT_ID,
        unilateralReason: 'Người thuê bỏ đi quá 5 ngày không phản hồi',
        targetRoomStatus: 'VACANT',
        inspectionPhoto: PNG_BUF,
      }),
    );
    assert.equal(deletes.length, 1);
    assert.deepEqual(deletes[0].options, { type: 'authenticated' });
  });

  test('10. uploadLiquidationEvidence uses preset sensitive and returns { ref, url, publicId } with signed url', async () => {
    const { uploads } = stubMediaCapture();
    const client = getCloudinaryClient();
    stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(publicId)}&format=${format}&type=${options.type}&expires_at=${options.expires_at}`;
    });

    const result = await uploadLiquidationEvidence(CONTRACT_ID, PNG_BUF);
    assert.equal(uploads.length, 1);
    assert.equal(uploads[0].preset, 'sensitive');
    assert.ok(result.ref.startsWith(`cloudinary-auth:v1:png:rentmate/liquidations/${CONTRACT_ID}/evidence-`));
    assert.ok(result.url.startsWith('https://api.cloudinary.com/v1_1/test-cloud/image/download?'));
    assert.ok(result.url.includes('type=authenticated'));
    assert.equal(result.publicId, result.ref.slice('cloudinary-auth:v1:png:'.length));
  });

  test('liquidation rejects private_download_url belonging to a different contractId with 422 INVALID_EVIDENCE_REF', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    const foreignUrl = `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(`rentmate/liquidations/${OTHER_CONTRACT_ID}/evidence-1`)}&format=png&type=authenticated&expires_at=1900000000`;
    const ownMeterRef = `cloudinary-auth:v1:png:rentmate/meter-readings/${CONTRACT_ID}/m-1`;
    const ownLiqUrl = `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(`rentmate/liquidations/${CONTRACT_ID}/ev-1`)}&format=png&type=authenticated&expires_at=1900000000`;

    let persistedItems: any[] = [];
    let persistedMeterPhotos: string[] = [];
    let persistedDisputeUrl: string | null = null;

    const contractRow = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: USER_ID,
      rentalRequestId: null,
      status: 'ACTIVE',
      activatedAt: new Date('2026-01-01T00:00:00.000Z'),
      startDate: new Date('2026-01-01T00:00:00.000Z'),
      endDate: new Date('2026-12-31T00:00:00.000Z'),
      rentSnapshot: new Prisma.Decimal('3000000.00'),
      depositSnapshot: new Prisma.Decimal('3000000.00'),
      depositCarried: new Prisma.Decimal('0.00'),
      electricityRate: new Prisma.Decimal('3500.00'),
      waterRate: new Prisma.Decimal('20000.00'),
      room: { id: ROOM_ID, property: { landlordId: LANDLORD_ID } },
      handoverRecord: { electricityE0: new Prisma.Decimal('0'), waterW0: new Prisma.Decimal('0') },
      contractServiceFees: [],
      contractResidents: [],
      terminationNotices: [],
      invoices: [],
      liquidation: null as any,
    };

    const existingLiq = {
      id: LIQ_ID,
      contractId: CONTRACT_ID,
      invoiceId: INVOICE_ID,
      status: 'DISPUTED',
      actualMoveout: new Date('2026-02-01T00:00:00.000Z'),
      depositCredit: new Prisma.Decimal('3000000.00'),
      finalBalance: new Prisma.Decimal('0.00'),
      targetRoomStatus: 'VACANT',
      responseDeadline: new Date('2026-02-10T00:00:00.000Z'),
      contract: contractRow,
      invoice: {
        id: INVOICE_ID,
        status: 'DRAFT',
        baseAmount: new Prisma.Decimal('0.00'),
        oldDebt: new Prisma.Decimal('0.00'),
        totalAmount: new Prisma.Decimal('0.00'),
        paidAmount: new Prisma.Decimal('0.00'),
        items: [],
      },
    };

    stub(prisma.liquidation, 'findFirst', async () => ({
      id: LIQ_ID,
      contractId: CONTRACT_ID,
      contract: { roomId: ROOM_ID, tenantId: USER_ID },
    }));
    stub(prisma.complaint, 'findFirst', async () => null);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: {
          findFirst: async () => ({ roomId: ROOM_ID }),
          findUnique: async () => contractRow,
          update: async () => ({}),
        },
        complaint: { findFirst: async () => null },
        repairTicket: { findMany: async () => [], updateMany: async () => ({ count: 0 }) },
        meterReading: {
          findFirst: async () => null,
          findMany: async () => [],
          deleteMany: async () => ({ count: 0 }),
          createMany: async ({ data }: any) => {
            persistedMeterPhotos = data.map((d: any) => d.photoUrl);
            return { count: data.length };
          },
        },
        invoice: {
          findMany: async () => [],
          create: async ({ data }: any) => {
            persistedItems = data.items.create;
            return { id: INVOICE_ID };
          },
          update: async ({ data }: any) => {
            persistedItems = data.items.create;
            return { id: INVOICE_ID };
          },
        },
        invoiceItem: { deleteMany: async () => ({ count: 0 }) },
        liquidation: {
          findFirst: async () => existingLiq,
          create: async ({ data }: any) => ({ ...existingLiq, ...data, createdAt: new Date(), updatedAt: new Date() }),
          update: async ({ data }: any) => {
            persistedDisputeUrl = data.disputeEvidenceUrl ?? null;
            return { ...existingLiq, ...data, createdAt: new Date(), updatedAt: new Date() };
          },
        },
        auditLog: { create: async () => ({}) },
        notification: { createMany: async () => ({ count: 1 }), create: async () => ({}) },
      };
      return fn(tx);
    });

    // Foreign contractId on deduction evidence -> 422
    await assert.rejects(
      () =>
        createContractLiquidation(LANDLORD_ID, {
          id: CONTRACT_ID,
          actualMoveout: new Date('2026-02-15T00:00:00.000Z'),
          finalElectricity: new Prisma.Decimal('10'),
          finalWater: new Prisma.Decimal('5'),
          finalElectricPhotoUrl: ownMeterRef,
          finalWaterPhotoUrl: ownMeterRef,
          targetRoomStatus: 'VACANT',
          deductions: [
            {
              itemType: 'DAMAGE',
              description: 'Hỏng khóa cửa',
              amount: new Prisma.Decimal('100000'),
              evidenceUrl: foreignUrl,
            },
          ],
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_EVIDENCE_REF',
    );

    // Valid own meter-reading ref + own signed liquidation URL -> canonicalized to cloudinary-auth:v1:...
    await createContractLiquidation(LANDLORD_ID, {
      id: CONTRACT_ID,
      actualMoveout: new Date('2026-02-15T00:00:00.000Z'),
      finalElectricity: new Prisma.Decimal('10'),
      finalWater: new Prisma.Decimal('5'),
      finalElectricPhotoUrl: ownMeterRef,
      finalWaterPhotoUrl: ownLiqUrl,
      targetRoomStatus: 'VACANT',
      deductions: [
        {
          itemType: 'DAMAGE',
          description: 'Hỏng khóa cửa',
          amount: new Prisma.Decimal('100000'),
          evidenceUrl: ownLiqUrl,
        },
      ],
    });
    assert.deepEqual(persistedMeterPhotos, [
      ownMeterRef,
      `cloudinary-auth:v1:png:rentmate/liquidations/${CONTRACT_ID}/ev-1`,
    ]);
    const damageItem = persistedItems.find((i) => i.itemType === 'DAMAGE');
    assert.equal(
      damageItem.evidenceUrl,
      `cloudinary-auth:v1:png:rentmate/liquidations/${CONTRACT_ID}/ev-1`,
    );

    // Foreign contractId on updateDisputedLiquidation -> 422
    await assert.rejects(
      () =>
        updateDisputedLiquidation(LANDLORD_ID, {
          id: LIQ_ID,
          actualMoveout: new Date('2026-02-15T00:00:00.000Z'),
          finalElectricity: new Prisma.Decimal('10'),
          finalWater: new Prisma.Decimal('5'),
          finalElectricPhotoUrl: foreignUrl,
          finalWaterPhotoUrl: ownMeterRef,
          targetRoomStatus: 'VACANT',
          deductions: [],
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_EVIDENCE_REF',
    );

    // Foreign contractId on disputeLiquidation -> 422
    existingLiq.status = 'PENDING_TENANT_CONFIRMATION';
    await assert.rejects(
      () =>
        disputeLiquidation(USER_ID, {
          liquidationId: LIQ_ID,
          disputeReason: 'Chỉ số điện không đúng thực tế',
          disputeEvidenceUrl: foreignUrl,
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_EVIDENCE_REF',
    );

    // Valid own dispute evidence URL -> canonicalized
    await disputeLiquidation(USER_ID, {
      liquidationId: LIQ_ID,
      disputeReason: 'Chỉ số điện không đúng thực tế',
      disputeEvidenceUrl: ownLiqUrl,
    });
    assert.equal(
      persistedDisputeUrl,
      `cloudinary-auth:v1:png:rentmate/liquidations/${CONTRACT_ID}/ev-1`,
    );
  });

  test('invoice.service canonicalizes optional evidenceUrl on adjustment/update and preserves null', async () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'test-cloud';
    const ownMeterUrl = `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(`rentmate/meter-readings/${CONTRACT_ID}/m-1`)}&format=webp&type=authenticated&expires_at=1900000000`;
    const foreignUrl = `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(`rentmate/liquidations/${OTHER_CONTRACT_ID}/ev-1`)}&format=png&type=authenticated&expires_at=1900000000`;

    let lastSavedItems: any[] = [];
    const contract: ContractForMeterReading = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: USER_ID,
      status: 'ACTIVE',
      electricityRate: new Prisma.Decimal('3500.00'),
      waterRate: new Prisma.Decimal('20000.00'),
      rentSnapshot: new Prisma.Decimal('3000000.00'),
      activatedAt: new Date('2026-01-01T00:00:00.000Z'),
      room: { id: ROOM_ID, roomCode: 'P101', property: { id: PROP_ID, landlordId: LANDLORD_ID } },
      handoverRecord: null,
    };
    const makeInvoiceRow = (status: string): InvoiceWithDetailsRow => ({
      id: INVOICE_ID,
      contractId: CONTRACT_ID,
      adjustsInvoiceId: null,
      invoiceType: 'MONTHLY',
      billingMonth: new Date('2026-01-01T00:00:00.000Z'),
      status,
      baseAmount: new Prisma.Decimal('100000.00'),
      oldDebt: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('100000.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      lateFee: new Prisma.Decimal('0.00'),
      isWaterEstimated: false,
      cancelledReason: null,
      dueAt: null,
      issuedAt: null,
      paidAt: null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
      items: [],
      meterReadings: [],
      contract: { room: { property: { landlordId: LANDLORD_ID } } },
    });

    const service = createInvoiceService({
      runInTransaction: async (fn) => fn({} as Prisma.TransactionClient),
      lockContractRow: async () => undefined,
      lockInvoiceRow: async () => undefined,
      findContractForMeterReading: async () => contract,
      findInvoiceByIdForContract: async () => ({
        id: 'target-inv',
        invoiceType: 'MONTHLY',
        status: 'ISSUED',
        billingMonth: new Date('2026-01-01T00:00:00.000Z'),
      }),
      createAdjustmentDraftInvoice: async () => ({ id: INVOICE_ID, status: 'DRAFT' }),
      findInvoiceWithDetailsById: async () => makeInvoiceRow('DRAFT'),
      replaceInvoiceItemsAndUpdateTotals: async (_tx, _id, items) => {
        lastSavedItems = items;
      },
      releaseRepairTicketsForInvoice: async () => 0,
      recordAuditLog: async () => undefined,
    } as Parameters<typeof createInvoiceService>[0]);

    // Adjustment invoice: canonicalizes valid own meter-reading URL
    await service.createInvoice({ id: LANDLORD_ID, role: 'LANDLORD' }, CONTRACT_ID, {
      invoiceType: 'ADJUSTMENT',
      adjustsInvoiceId: 'target-inv',
      reason: 'Điều chỉnh tiền nước',
      evidenceUrl: ownMeterUrl,
      items: [{ description: 'Phụ thu nước', quantity: 1, unitPrice: 50000 }],
    });
    assert.equal(
      lastSavedItems[0].evidenceUrl,
      `cloudinary-auth:v1:webp:rentmate/meter-readings/${CONTRACT_ID}/m-1`,
    );

    // Adjustment invoice: rejects foreign contractId with 422
    await assert.rejects(
      () =>
        service.createInvoice({ id: LANDLORD_ID, role: 'LANDLORD' }, CONTRACT_ID, {
          invoiceType: 'ADJUSTMENT',
          adjustsInvoiceId: 'target-inv',
          reason: 'Điều chỉnh tiền nước',
          evidenceUrl: foreignUrl,
          items: [{ description: 'Phụ thu nước', quantity: 1, unitPrice: 50000 }],
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_EVIDENCE_REF',
    );

    // Adjustment invoice: preserves null
    await service.createInvoice({ id: LANDLORD_ID, role: 'LANDLORD' }, CONTRACT_ID, {
      invoiceType: 'ADJUSTMENT',
      adjustsInvoiceId: 'target-inv',
      reason: 'Điều chỉnh tiền nước',
      evidenceUrl: null,
      items: [{ description: 'Phụ thu nước', quantity: 1, unitPrice: 50000 }],
    });
    assert.equal(lastSavedItems[0].evidenceUrl, null);

    // updateDraftInvoice: canonicalizes valid ref, preserves null/undefined, rejects foreign
    await service.updateDraftInvoice({ id: LANDLORD_ID, role: 'LANDLORD' }, INVOICE_ID, {
      items: [
        { itemType: 'OTHER', description: 'A', quantity: 1, unitPrice: 10000, evidenceUrl: ownMeterUrl },
        { itemType: 'OTHER', description: 'B', quantity: 1, unitPrice: 10000, evidenceUrl: null },
        { itemType: 'OTHER', description: 'C', quantity: 1, unitPrice: 10000 },
      ],
    });
    assert.deepEqual(
      lastSavedItems.map((i) => i.evidenceUrl),
      [`cloudinary-auth:v1:webp:rentmate/meter-readings/${CONTRACT_ID}/m-1`, null, null],
    );

    await assert.rejects(
      () =>
        service.updateDraftInvoice({ id: LANDLORD_ID, role: 'LANDLORD' }, INVOICE_ID, {
          items: [
            { itemType: 'OTHER', description: 'Bad', quantity: 1, unitPrice: 10000, evidenceUrl: foreignUrl },
          ],
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'INVALID_EVIDENCE_REF',
    );
  });
});
