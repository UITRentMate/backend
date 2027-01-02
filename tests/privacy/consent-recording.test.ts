import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { register } from '../../src/modules/auth/auth.service';
import {
  toAdminLandlordVerificationDTO,
  toAdminLandlordVerificationListItemDTO,
  toLandlordVerificationDTO,
} from '../../src/modules/landlord-verifications/landlord-verification.mapper';
import { submitLandlordVerification } from '../../src/modules/landlord-verifications/landlord-verification.service';
import type {
  AdminLandlordVerificationRecord,
  UploadedVerificationFiles,
} from '../../src/modules/landlord-verifications/landlord-verification.types';
import { parseKycConsentField } from '../../src/modules/landlord-verifications/landlord-verification.validation';
import { mediaService } from '../../src/modules/media/media.service';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

function setEnv(key: string, value: string | undefined) {
  const original = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  undo.push(() => {
    if (original === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = original;
    }
  });
}

const VALID_JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PNG_BUFFER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

const TENANT_USER = {
  id: '550e8400-e29b-41d4-a716-446655440000',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Nguyen Van Tenant',
};

const VALID_FILES: UploadedVerificationFiles = {
  cccdFront: { buffer: VALID_JPEG_BUFFER, mimetype: 'image/jpeg', originalname: 'front.jpg' },
  cccdBack: { buffer: VALID_PNG_BUFFER, mimetype: 'image/png', originalname: 'back.png' },
  ownershipProof: { buffer: VALID_WEBP_BUFFER, mimetype: 'image/webp', originalname: 'proof.webp' },
};

async function request(path: string, init: RequestInit = {}) {
  const server = app.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}${path}`, init);
    const text = await response.text();
    let body: any = {};
    try {
      body = JSON.parse(text);
    } catch {
      body = {};
    }
    return { response, body };
  } finally {
    server.close();
  }
}

describe('Registration consent recording', () => {
  test('register persists termsAcceptedAt (Date) and default privacyConsentVersion 2026-12-v1', async () => {
    setEnv('POLICY_VERSION', undefined);
    let capturedData: any;
    const before = Date.now();

    stub(prisma.user, 'create', async ({ data }: any) => {
      capturedData = data;
      return {
        id: TENANT_USER.id,
        fullName: data.fullName,
        role: data.role,
        accountStatus: data.accountStatus,
      };
    });

    await register({
      fullName: 'Nguyen Van A',
      email: 'consent-default@example.com',
      phone: '0901234567',
      password: 'Password@123',
    });

    const after = Date.now();
    assert.ok(capturedData.termsAcceptedAt instanceof Date);
    assert.ok(capturedData.termsAcceptedAt.getTime() >= before);
    assert.ok(capturedData.termsAcceptedAt.getTime() <= after);
    assert.equal(capturedData.privacyConsentVersion, '2026-12-v1');
  });

  test('register persists custom POLICY_VERSION when configured', async () => {
    setEnv('POLICY_VERSION', '2027-02-v2');
    let capturedData: any;

    stub(prisma.user, 'create', async ({ data }: any) => {
      capturedData = data;
      return {
        id: TENANT_USER.id,
        fullName: data.fullName,
        role: data.role,
        accountStatus: data.accountStatus,
      };
    });

    await register({
      fullName: 'Nguyen Van B',
      email: 'consent-custom@example.com',
      phone: '0907654321',
      password: 'Password@123',
    });

    assert.ok(capturedData.termsAcceptedAt instanceof Date);
    assert.equal(capturedData.privacyConsentVersion, '2027-02-v2');
  });
});

describe('KYC consent validation', () => {
  test('parseKycConsentField allows absent, non-object, true, "true", "1", and 1', () => {
    const allowed: unknown[] = [
      undefined,
      null,
      'string',
      [],
      {},
      { kycConsent: true },
      { kycConsent: 'true' },
      { kycConsent: ' TRUE ' },
      { kycConsent: '1' },
      { kycConsent: 1 },
      { privacyConsent: true },
      { privacyConsent: 'true' },
      { privacyConsent: '1' },
      { privacyConsent: 1 },
      { kycConsent: true, privacyConsent: '1' },
    ];

    for (const input of allowed) {
      assert.doesNotThrow(() => parseKycConsentField(input));
    }
  });

  test('parseKycConsentField rejects explicit false, 0, "false", "FALSE", "0", and "no" on either field', () => {
    const rejected: unknown[] = [
      { kycConsent: false },
      { kycConsent: 0 },
      { kycConsent: 'false' },
      { kycConsent: 'FALSE' },
      { kycConsent: ' false ' },
      { kycConsent: '0' },
      { kycConsent: ' 0 ' },
      { kycConsent: 'no' },
      { kycConsent: ' NO ' },
      { privacyConsent: false },
      { privacyConsent: 0 },
      { privacyConsent: 'false' },
      { privacyConsent: 'FALSE' },
      { privacyConsent: '0' },
      { privacyConsent: 'no' },
      { privacyConsent: 'No' },
      { kycConsent: true, privacyConsent: 'false' },
      { kycConsent: '0', privacyConsent: true },
      { kycConsent: 'no', privacyConsent: true },
    ];

    for (const input of rejected) {
      assert.throws(
        () => parseKycConsentField(input),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === 'VALIDATION_ERROR' &&
          err.message === 'Bạn cần đồng ý chính sách bảo mật dữ liệu để nộp hồ sơ xác minh',
      );
    }
  });
});

describe('KYC consent recording & documentsDeletedAt DTO mapping', () => {
  test('submitLandlordVerification persists kycConsentAt (Date) and privacy policyVersion', async () => {
    setEnv('POLICY_VERSION', '2027-03-v3');
    let capturedData: any;
    const before = Date.now();

    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async (_buf: Buffer, options: any) => ({
      secureUrl: `https://res.cloudinary.com/demo/image/authenticated/${options.publicId}.webp`,
      publicId: options.publicId,
      format: 'webp',
      deliveryType: 'authenticated',
      assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
    }));

    const txClient = {
      $queryRaw: async () => [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }],
      user: { findMany: async () => [] },
      landlordApplication: {
        findFirst: async () => null,
        create: async (args: any) => {
          capturedData = args.data;
          return {
            id: 'app-consent-1',
            userId: args.data.userId,
            status: args.data.status,
            cccdFrontUrl: args.data.cccdFrontUrl,
            cccdBackUrl: args.data.cccdBackUrl,
            ownershipProofUrl: args.data.ownershipProofUrl,
            rejectionReason: null,
            submittedAt: new Date('2027-01-02T05:00:00.000Z'),
            reviewedAt: null,
            documentsDeletedAt: null,
          };
        },
      },
    };
    stub(prisma, '$transaction', async (cb: any) => cb(txClient));

    const dto = await submitLandlordVerification(TENANT_USER.id, VALID_FILES);
    const after = Date.now();

    assert.ok(capturedData.kycConsentAt instanceof Date);
    assert.ok(capturedData.kycConsentAt.getTime() >= before);
    assert.ok(capturedData.kycConsentAt.getTime() <= after);
    assert.equal(capturedData.kycConsentVersion, '2027-03-v3');
    assert.equal(dto.documentsDeletedAt, null);
  });

  test('KYC mappers emit documentsDeletedAt as null or ISO string across owner, admin detail, and admin list DTOs', () => {
    const deletedAt = new Date('2027-01-10T12:34:56.000Z');
    const baseRecord: AdminLandlordVerificationRecord = {
      id: 'app-mapper-1',
      userId: TENANT_USER.id,
      status: 'REJECTED',
      cccdFrontUrl: 'https://res.cloudinary.com/demo/front.webp',
      cccdBackUrl: 'https://res.cloudinary.com/demo/back.webp',
      ownershipProofUrl: 'https://res.cloudinary.com/demo/proof.webp',
      rejectionReason: 'Ảnh không rõ',
      submittedAt: new Date('2027-01-01T00:00:00.000Z'),
      reviewedAt: new Date('2027-01-02T00:00:00.000Z'),
      documentsDeletedAt: null,
      user: {
        id: TENANT_USER.id,
        fullName: TENANT_USER.fullName,
        email: 'tenant@example.com',
        phone: '0901234567',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
      reviewer: null,
    };

    assert.equal(toLandlordVerificationDTO(baseRecord).documentsDeletedAt, null);
    assert.equal(toAdminLandlordVerificationDTO(baseRecord).documentsDeletedAt, null);
    assert.equal(toAdminLandlordVerificationListItemDTO(baseRecord).documentsDeletedAt, null);

    const recordWithDeletedAt: AdminLandlordVerificationRecord = {
      ...baseRecord,
      documentsDeletedAt: deletedAt,
    };

    assert.equal(toLandlordVerificationDTO(recordWithDeletedAt).documentsDeletedAt, deletedAt.toISOString());
    assert.equal(toAdminLandlordVerificationDTO(recordWithDeletedAt).documentsDeletedAt, deletedAt.toISOString());
    assert.equal(
      toAdminLandlordVerificationListItemDTO(recordWithDeletedAt).documentsDeletedAt,
      deletedAt.toISOString(),
    );
  });

  test('HTTP POST /api/v1/landlord-verifications rejects explicit kycConsent=false before uploading', async () => {
    let uploadCalled = false;
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    const formData = new FormData();
    formData.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
    formData.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
    formData.append(
      'ownershipProof',
      new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }),
      'proof.webp',
    );
    formData.append('kycConsent', 'false');

    const { response, body } = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: formData,
    });

    assert.equal(response.status, 400);
    assert.equal(body.code, 'VALIDATION_ERROR');
    assert.equal(body.message, 'Bạn cần đồng ý chính sách bảo mật dữ liệu để nộp hồ sơ xác minh');
    assert.equal(uploadCalled, false);
  });
});
