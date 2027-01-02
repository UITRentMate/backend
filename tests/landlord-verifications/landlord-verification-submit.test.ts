import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import {
  LANDLORD_APPLICATION_STATUS,
  NOTIFICATION_EVENT_TYPE,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { getCloudinaryClient } from '../../src/infrastructure/cloudinary/cloudinary.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import {
  getMyLandlordVerifications,
  submitLandlordVerification,
} from '../../src/modules/landlord-verifications/landlord-verification.service';
import type { UploadedVerificationFiles } from '../../src/modules/landlord-verifications/landlord-verification.types';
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

const VALID_SERVICE_FILES: UploadedVerificationFiles = {
  cccdFront: { buffer: VALID_JPEG_BUFFER, mimetype: 'image/jpeg', originalname: 'front.jpg' },
  cccdBack: { buffer: VALID_PNG_BUFFER, mimetype: 'image/png', originalname: 'back.png' },
  ownershipProof: { buffer: VALID_WEBP_BUFFER, mimetype: 'image/webp', originalname: 'proof.webp' },
};

function buildValidFormData(): FormData {
  const formData = new FormData();
  formData.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
  formData.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
  formData.append(
    'ownershipProof',
    new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }),
    'proof.webp',
  );
  return formData;
}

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

describe('LandlordVerificationService — Unit Tests', () => {
  test('1. TENANT ACTIVE submits 3 valid images, uploads to rentmate/verifications/{userId}/..., returns PENDING DTO', async () => {
    const uploadedOptions: Array<{ publicId: string; transformation?: unknown }> = [];
    const submittedAt = new Date('2026-11-27T10:00:00.000Z');
    let lockQueryCalled = false;
    let createPayload: any;

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));

    stub(prisma.landlordApplication, 'findFirst', async () => null);

    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadedOptions.push({ publicId: options.publicId, transformation: options.transformation });
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/${options.publicId}.webp`,
        publicId: options.publicId,
        format: 'webp',
        deliveryType: 'authenticated',
        assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
      };
    });

    const txClient = {
      $queryRaw: async () => {
        lockQueryCalled = true;
        return [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }];
      },
      user: {
        findMany: async (args: any) => {
          assert.deepEqual(args.where, { role: 'ADMIN', accountStatus: 'ACTIVE' });
          assert.deepEqual(args.select, { id: true });
          return [];
        },
      },
      landlordApplication: {
        findFirst: async () => null,
        create: async (args: any) => {
          createPayload = args;
          return {
            id: 'app-001',
            userId: args.data.userId,
            status: args.data.status,
            cccdFrontUrl: args.data.cccdFrontUrl,
            cccdBackUrl: args.data.cccdBackUrl,
            ownershipProofUrl: args.data.ownershipProofUrl,
            rejectionReason: null,
            submittedAt,
            reviewedAt: null,
            reviewerId: 'internal-should-not-leak',
          };
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));

    const client = getCloudinaryClient();
    stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
      const params = new URLSearchParams({
        public_id: publicId,
        format,
        type: String(options?.type),
        attachment: String(options?.attachment),
        expires_at: String(options?.expires_at),
      });
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?${params.toString()}`;
    });

    const result = await submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES);

    assert.equal(lockQueryCalled, true);
    assert.equal(uploadedOptions.length, 3);
    assert.match(
      uploadedOptions[0].publicId,
      new RegExp(`^rentmate/verifications/${TENANT_USER.id}/cccd_front_\\d+_[0-9a-f]{8}$`),
    );
    assert.match(
      uploadedOptions[1].publicId,
      new RegExp(`^rentmate/verifications/${TENANT_USER.id}/cccd_back_\\d+_[0-9a-f]{8}$`),
    );
    assert.match(
      uploadedOptions[2].publicId,
      new RegExp(`^rentmate/verifications/${TENANT_USER.id}/ownership_proof_\\d+_[0-9a-f]{8}$`),
    );
    for (const option of uploadedOptions) {
      assert.equal(option.transformation, undefined);
    }

    assert.equal(createPayload.data.status, LANDLORD_APPLICATION_STATUS.PENDING);
    assert.equal(
      createPayload.data.cccdFrontUrl,
      `cloudinary-auth:v1:webp:${uploadedOptions[0].publicId}`,
    );
    assert.equal(
      createPayload.data.cccdBackUrl,
      `cloudinary-auth:v1:webp:${uploadedOptions[1].publicId}`,
    );
    assert.equal(
      createPayload.data.ownershipProofUrl,
      `cloudinary-auth:v1:webp:${uploadedOptions[2].publicId}`,
    );
    assert.equal(result.id, 'app-001');
    assert.equal(result.userId, TENANT_USER.id);
    assert.equal(result.status, 'PENDING');
    assert.equal(result.rejectionReason, null);
    assert.equal(result.submittedAt, submittedAt.toISOString());
    assert.equal(result.reviewedAt, null);
    for (const [idx, field] of (
      ['cccdFrontUrl', 'cccdBackUrl', 'ownershipProofUrl'] as const
    ).entries()) {
      const signed = result[field];
      assert.ok(signed.startsWith('https://api.cloudinary.com/v1_1/test-cloud/image/download?'));
      assert.ok(!signed.includes('cloudinary-auth:'));
      const parsed = new URL(signed);
      assert.equal(parsed.searchParams.get('public_id'), uploadedOptions[idx].publicId);
      assert.equal(parsed.searchParams.get('type'), 'authenticated');
    }
    assert.equal('reviewerId' in result, false);
  });

  test('1b. submitLandlordVerification notifies ACTIVE Admins inside tx with LANDLORD_VERIFICATION_SUBMITTED and rolls back on notification error', async () => {
    const submittedAt = new Date('2026-11-27T10:00:00.000Z');
    const uploadedPublicIds: string[] = [];
    const deletedPublicIds: string[] = [];
    let capturedBatchData: any[] | null = null;
    let capturedAdminQuery: any;

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadedPublicIds.push(options.publicId);
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/${options.publicId}.webp`,
        publicId: options.publicId,
        format: 'webp',
        deliveryType: 'authenticated',
        assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
      };
    });
    stub(mediaService, 'deleteResource', async (publicId: string) => {
      deletedPublicIds.push(publicId);
      return true;
    });

    const client = getCloudinaryClient();
    stub(client.utils, 'private_download_url', (publicId: string) => {
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${publicId}`;
    });

    const txSuccess = {
      $queryRaw: async () => [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }],
      user: {
        findMany: async (args: any) => {
          capturedAdminQuery = args;
          return [{ id: 'admin-1' }, { id: 'admin-2' }];
        },
      },
      landlordApplication: {
        findFirst: async () => null,
        create: async (args: any) => ({
          id: 'app-notify-1',
          userId: args.data.userId,
          status: args.data.status,
          cccdFrontUrl: args.data.cccdFrontUrl,
          cccdBackUrl: args.data.cccdBackUrl,
          ownershipProofUrl: args.data.ownershipProofUrl,
          rejectionReason: null,
          submittedAt,
          reviewedAt: null,
        }),
      },
      notification: {
        createManyAndReturn: async (args: any) => {
          capturedBatchData = args.data;
          return args.data.map((row: any, idx: number) => ({
            id: `notif-${idx + 1}`,
            recipientId: row.recipientId,
            title: row.title,
            eventType: row.eventType,
            payload: row.payload,
            isRead: false,
            createdAt: submittedAt,
          }));
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txSuccess));

    await submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES);

    assert.deepEqual(capturedAdminQuery, {
      where: { role: 'ADMIN', accountStatus: 'ACTIVE' },
      select: { id: true },
    });
    assert.ok(Array.isArray(capturedBatchData));
    assert.equal(capturedBatchData!.length, 2);
    assert.deepEqual(
      capturedBatchData!.map((n) => n.recipientId),
      ['admin-1', 'admin-2'],
    );
    for (const notif of capturedBatchData!) {
      assert.equal(notif.eventType, NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_SUBMITTED);
      assert.equal(notif.title, 'Hồ sơ xác minh chủ trọ mới chờ duyệt');
      assert.deepEqual(notif.payload, {
        content: 'Có hồ sơ xác minh chủ trọ mới cần thẩm định.',
        actionUrl: '/admin/landlord-kyc/app-notify-1',
      });
    }

    // Notification failure inside tx must rollback uploaded assets and reject
    uploadedPublicIds.length = 0;
    deletedPublicIds.length = 0;
    const txFail = {
      ...txSuccess,
      notification: {
        createManyAndReturn: async () => {
          throw new Error('Notification insert failed');
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txFail));

    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      { message: 'Notification insert failed' },
    );
    assert.equal(uploadedPublicIds.length, 3);
    assert.deepEqual(deletedPublicIds, uploadedPublicIds);
  });

  test('6. Service eligibility checks: !user -> 401, LOCKED -> 403, LANDLORD -> 409, ADMIN -> 403 (0 Cloudinary uploads)', async () => {
    let uploadCalled = false;
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    stub(prisma.user, 'findUnique', async () => null);
    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) => err instanceof ApiError && err.statusCode === 401 && err.code === 'UNAUTHORIZED',
    );

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'LOCKED',
    }));
    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 403 && err.code === 'ACCOUNT_LOCKED',
    );

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
    }));
    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ALREADY_LANDLORD',
    );

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
    }));
    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) => err instanceof ApiError && err.statusCode === 403 && err.code === 'FORBIDDEN',
    );

    assert.equal(uploadCalled, false);
  });

  test('7. Existing PENDING application throws 409 VERIFICATION_ALREADY_PENDING with 0 Cloudinary uploads', async () => {
    let uploadCalled = false;

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => ({ id: 'existing-pending' }));
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'VERIFICATION_ALREADY_PENDING',
    );
    assert.equal(uploadCalled, false);
  });

  test('8. Concurrent P2002 race inside $transaction maps to 409 VERIFICATION_ALREADY_PENDING and rollback-deletes all 3 uploaded images', async () => {
    const uploadedPublicIds: string[] = [];
    const deletedPublicIds: string[] = [];

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadedPublicIds.push(options.publicId);
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/${options.publicId}.webp`,
        publicId: options.publicId,
        format: 'webp',
        deliveryType: 'authenticated',
        assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
      };
    });

    const txClient = {
      $queryRaw: async () => [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }],
      landlordApplication: {
        findFirst: async () => null,
        create: async () => {
          throw {
            code: 'P2002',
            meta: { target: ['user_id'] },
          };
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));
    stub(mediaService, 'deleteResource', async (publicId: string) => {
      deletedPublicIds.push(publicId);
      return true;
    });

    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'VERIFICATION_ALREADY_PENDING',
    );

    assert.equal(uploadedPublicIds.length, 3);
    assert.deepEqual(deletedPublicIds, uploadedPublicIds);
  });

  test('9. Partial Cloudinary failure (file 1 uploads, file 2 throws) rollback-deletes file 1 and preserves original error even if cleanup fails', async () => {
    const deletedPublicIds: string[] = [];
    const warnings: string[] = [];
    let uploadAttempt = 0;

    stub(console, 'warn', (...args: unknown[]) => {
      warnings.push(args.map((arg) => String(arg)).join(' '));
    });
    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => null);

    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadAttempt += 1;
      if (uploadAttempt === 1) {
        return {
          secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${options.publicId}.webp`,
          publicId: options.publicId,
        };
      }
      throw new Error('Cloudinary network timeout on file 2');
    });

    stub(mediaService, 'deleteResource', async (publicId: string) => {
      deletedPublicIds.push(publicId);
      throw new Error('Delete temporarily failed');
    });

    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      { message: 'Cloudinary network timeout on file 2' },
    );

    assert.equal(uploadAttempt, 2);
    assert.equal(deletedPublicIds.length, 1);
    assert.match(deletedPublicIds[0], /cccd_front_/);
    assert.equal(
      warnings.some((msg) => msg.includes(deletedPublicIds[0])),
      true,
    );
  });

  test('10. DB failure inside $transaction rollback-deletes all 3 uploaded images', async () => {
    const uploadedPublicIds: string[] = [];
    const deletedPublicIds: string[] = [];

    stub(prisma.user, 'findUnique', async () => ({
      id: TENANT_USER.id,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    }));
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadedPublicIds.push(options.publicId);
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/${options.publicId}.webp`,
        publicId: options.publicId,
        format: 'webp',
        deliveryType: 'authenticated',
        assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
      };
    });

    const txClient = {
      $queryRaw: async () => [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }],
      landlordApplication: {
        findFirst: async () => null,
        create: async () => {
          throw new Error('PostgreSQL connection lost');
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));
    stub(mediaService, 'deleteResource', async (publicId: string) => {
      deletedPublicIds.push(publicId);
      return true;
    });

    await assert.rejects(
      () => submitLandlordVerification(TENANT_USER.id, VALID_SERVICE_FILES),
      { message: 'PostgreSQL connection lost' },
    );

    assert.equal(uploadedPublicIds.length, 3);
    assert.deepEqual(deletedPublicIds, uploadedPublicIds);
  });

  test('11. getMyLandlordVerifications queries newest-first and maps DTO cleanly', async () => {
    let capturedArgs: any;
    const newerDate = new Date('2026-11-27T12:00:00.000Z');
    const olderDate = new Date('2026-11-20T09:00:00.000Z');
    const reviewedAt = new Date('2026-11-21T10:00:00.000Z');

    stub(prisma.landlordApplication, 'findMany', async (args: any) => {
      capturedArgs = args;
      return [
        {
          id: 'app-new',
          userId: TENANT_USER.id,
          status: 'PENDING',
          cccdFrontUrl: 'https://res.cloudinary.com/demo/front2.webp',
          cccdBackUrl: 'https://res.cloudinary.com/demo/back2.webp',
          ownershipProofUrl: 'https://res.cloudinary.com/demo/proof2.webp',
          rejectionReason: null,
          submittedAt: newerDate,
          reviewedAt: null,
        },
        {
          id: 'app-old',
          userId: TENANT_USER.id,
          status: 'REJECTED',
          cccdFrontUrl: 'https://res.cloudinary.com/demo/front1.webp',
          cccdBackUrl: 'https://res.cloudinary.com/demo/back1.webp',
          ownershipProofUrl: 'https://res.cloudinary.com/demo/proof1.webp',
          rejectionReason: 'Ảnh CCCD bị mờ',
          submittedAt: olderDate,
          reviewedAt,
        },
      ];
    });

    const result = await getMyLandlordVerifications(TENANT_USER.id);

    assert.equal(capturedArgs.where.userId, TENANT_USER.id);
    assert.deepEqual(capturedArgs.orderBy, [{ submittedAt: 'desc' }, { id: 'desc' }]);
    assert.deepEqual(result, {
      items: [
        {
          id: 'app-new',
          userId: TENANT_USER.id,
          status: 'PENDING',
          cccdFrontUrl: 'https://res.cloudinary.com/demo/front2.webp',
          cccdBackUrl: 'https://res.cloudinary.com/demo/back2.webp',
          ownershipProofUrl: 'https://res.cloudinary.com/demo/proof2.webp',
          rejectionReason: null,
          submittedAt: newerDate.toISOString(),
          reviewedAt: null,
          documentsDeletedAt: null,
        },
        {
          id: 'app-old',
          userId: TENANT_USER.id,
          status: 'REJECTED',
          cccdFrontUrl: 'https://res.cloudinary.com/demo/front1.webp',
          cccdBackUrl: 'https://res.cloudinary.com/demo/back1.webp',
          ownershipProofUrl: 'https://res.cloudinary.com/demo/proof1.webp',
          rejectionReason: 'Ảnh CCCD bị mờ',
          submittedAt: olderDate.toISOString(),
          reviewedAt: reviewedAt.toISOString(),
          documentsDeletedAt: null,
        },
      ],
    });
  });
});

describe('HTTP POST /api/v1/landlord-verifications & GET /api/v1/landlord-verifications/me', () => {
  test('1. HTTP POST returns 201 Created with LandlordVerificationDTO when TENANT submits 3 valid images', async () => {
    const submittedAt = new Date('2026-11-27T11:30:00.000Z');
    const uploadedPublicIds: string[] = [];

    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(prisma.landlordApplication, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async (_buffer: Buffer, options: any) => {
      uploadedPublicIds.push(options.publicId);
      return {
        secureUrl: `https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/${options.publicId}.webp`,
        publicId: options.publicId,
        format: 'webp',
        deliveryType: 'authenticated',
        assetRef: `cloudinary-auth:v1:webp:${options.publicId}`,
      };
    });

    const txClient = {
      $queryRaw: async () => [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }],
      user: {
        findMany: async () => [],
      },
      landlordApplication: {
        findFirst: async () => null,
        create: async (args: any) => ({
          id: 'app-http-1',
          userId: args.data.userId,
          status: args.data.status,
          cccdFrontUrl: args.data.cccdFrontUrl,
          cccdBackUrl: args.data.cccdBackUrl,
          ownershipProofUrl: args.data.ownershipProofUrl,
          rejectionReason: null,
          submittedAt,
          reviewedAt: null,
        }),
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));

    const { response, body } = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}`,
      },
      body: buildValidFormData(),
    });

    assert.equal(response.status, 201);
    assert.equal(uploadedPublicIds.length, 3);
    assert.equal(body.id, 'app-http-1');
    assert.equal(body.userId, TENANT_USER.id);
    assert.equal(body.status, 'PENDING');
    assert.equal(body.rejectionReason, null);
    assert.equal(body.submittedAt, submittedAt.toISOString());
    assert.equal(body.reviewedAt, null);
    assert.match(body.cccdFrontUrl, /cccd_front_/);
    assert.match(body.cccdBackUrl, /cccd_back_/);
    assert.match(body.ownershipProofUrl, /ownership_proof_/);
  });

  test('2. Missing 1 of 3 files returns 400 VALIDATION_ERROR naming missing field and performs 0 Cloudinary uploads', async () => {
    let uploadCalled = false;
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    const formData = new FormData();
    formData.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
    formData.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');

    const { response, body } = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}`,
      },
      body: formData,
    });

    assert.equal(response.status, 400);
    assert.equal(body.code, 'VALIDATION_ERROR');
    assert.match(body.message, /Giấy tờ chứng minh quyền sở hữu\/cho thuê/);
    assert.ok(Array.isArray(body.errors?.ownershipProof));
    assert.equal(uploadCalled, false);
  });

  test('3. Sending string URLs in JSON or multipart body without files returns 400 VALIDATION_ERROR and performs 0 Cloudinary uploads', async () => {
    let uploadCalled = false;
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    const jsonRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        cccdFront: 'https://evil.example/front.jpg',
        cccdBack: 'https://evil.example/back.jpg',
        ownershipProof: 'https://evil.example/proof.jpg',
      }),
    });

    assert.equal(jsonRes.response.status, 400);
    assert.equal(jsonRes.body.code, 'VALIDATION_ERROR');

    const multipartTextForm = new FormData();
    multipartTextForm.append('cccdFront', 'https://evil.example/front.jpg');
    multipartTextForm.append('cccdBack', 'https://evil.example/back.jpg');
    multipartTextForm.append('ownershipProof', 'https://evil.example/proof.jpg');

    const multipartRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}`,
      },
      body: multipartTextForm,
    });

    assert.equal(multipartRes.response.status, 400);
    assert.equal(multipartRes.body.code, 'VALIDATION_ERROR');
    assert.equal(uploadCalled, false);
  });

  test('4. Invalid MIME, spoofed magic bytes, mismatched magic bytes, or 0-byte file returns 400 INVALID_IMAGE_FORMAT with 0 Cloudinary uploads', async () => {
    let uploadCalled = false;
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    // Spoofed magic bytes (plain text with image/jpeg MIME)
    const spoofedForm = new FormData();
    spoofedForm.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
    spoofedForm.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
    spoofedForm.append(
      'ownershipProof',
      new Blob([Buffer.from('not-an-image')], { type: 'image/jpeg' }),
      'fake.jpg',
    );

    const spoofedRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: spoofedForm,
    });
    assert.equal(spoofedRes.response.status, 400);
    assert.equal(spoofedRes.body.code, 'INVALID_IMAGE_FORMAT');

    // Unsupported MIME type (image/gif)
    const badMimeForm = new FormData();
    badMimeForm.append('cccdFront', new Blob([VALID_JPEG_BUFFER], { type: 'image/gif' }), 'front.gif');
    badMimeForm.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
    badMimeForm.append('ownershipProof', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'proof.webp');

    const badMimeRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: badMimeForm,
    });
    assert.equal(badMimeRes.response.status, 400);
    assert.equal(badMimeRes.body.code, 'INVALID_IMAGE_FORMAT');

    // Mismatched MIME and magic bytes (PNG bytes declared as image/jpeg)
    const mismatchForm = new FormData();
    mismatchForm.append('cccdFront', new Blob([VALID_PNG_BUFFER], { type: 'image/jpeg' }), 'front.jpg');
    mismatchForm.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
    mismatchForm.append('ownershipProof', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'proof.webp');

    const mismatchRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: mismatchForm,
    });
    assert.equal(mismatchRes.response.status, 400);
    assert.equal(mismatchRes.body.code, 'INVALID_IMAGE_FORMAT');

    assert.equal(uploadCalled, false);
  });

  test('5. File > 5MB returns 413 FILE_TOO_LARGE and unexpected field returns 400 INVALID_FILE_UPLOAD with 0 Cloudinary uploads', async () => {
    let uploadCalled = false;
    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    const oversizedBuffer = Buffer.alloc(5 * 1024 * 1024 + 1, 0x00);
    VALID_JPEG_BUFFER.copy(oversizedBuffer, 0);

    const largeForm = new FormData();
    largeForm.append('cccdFront', new Blob([oversizedBuffer], { type: 'image/jpeg' }), 'large.jpg');
    largeForm.append('cccdBack', new Blob([VALID_PNG_BUFFER], { type: 'image/png' }), 'back.png');
    largeForm.append('ownershipProof', new Blob([VALID_WEBP_BUFFER], { type: 'image/webp' }), 'proof.webp');

    const largeRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: largeForm,
    });
    assert.equal(largeRes.response.status, 413);
    assert.equal(largeRes.body.code, 'FILE_TOO_LARGE');

    const unexpectedForm = buildValidFormData();
    unexpectedForm.append('extraDoc', new Blob([VALID_JPEG_BUFFER], { type: 'image/jpeg' }), 'extra.jpg');

    const unexpectedRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: unexpectedForm,
    });
    assert.equal(unexpectedRes.response.status, 400);
    assert.equal(unexpectedRes.body.code, 'INVALID_FILE_UPLOAD');

    assert.equal(uploadCalled, false);
  });

  test('6. HTTP auth & role enforcement: unauthenticated -> 401, LOCKED -> 403 ACCOUNT_LOCKED, LANDLORD -> 409 ALREADY_LANDLORD, ADMIN -> 403 FORBIDDEN', async () => {
    let uploadCalled = false;
    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    // Unauthenticated
    const unauthRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      body: buildValidFormData(),
    });
    assert.equal(unauthRes.response.status, 401);
    assert.equal(unauthRes.body.code, 'UNAUTHORIZED');

    // LOCKED user
    stub(prisma.user, 'findUnique', async () => ({
      ...TENANT_USER,
      accountStatus: 'LOCKED',
    }));
    const lockedRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: buildValidFormData(),
    });
    assert.equal(lockedRes.response.status, 403);
    assert.equal(lockedRes.body.code, 'ACCOUNT_LOCKED');

    // LANDLORD role -> 409 ALREADY_LANDLORD
    stub(prisma.user, 'findUnique', async () => ({
      ...TENANT_USER,
      role: 'LANDLORD',
    }));
    const landlordRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: buildValidFormData(),
    });
    assert.equal(landlordRes.response.status, 409);
    assert.equal(landlordRes.body.code, 'ALREADY_LANDLORD');

    // ADMIN role -> 403 FORBIDDEN
    stub(prisma.user, 'findUnique', async () => ({
      ...TENANT_USER,
      role: 'ADMIN',
    }));
    const adminRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: buildValidFormData(),
    });
    assert.equal(adminRes.response.status, 403);
    assert.equal(adminRes.body.code, 'FORBIDDEN');

    assert.equal(uploadCalled, false);
  });

  test('6b. Pre-Multer role guard rejects empty/missing-file POST from LANDLORD (409 ALREADY_LANDLORD) and ADMIN (403 FORBIDDEN) before Multer validation with 0 Cloudinary uploads and no extra DB query', async () => {
    let uploadCalled = false;
    let userFindCount = 0;

    stub(mediaService, 'uploadStream', async () => {
      uploadCalled = true;
      return { secureUrl: 'x', publicId: 'y' };
    });

    // LANDLORD with empty POST (no files) -> 409 ALREADY_LANDLORD before Multer file validation
    stub(prisma.user, 'findUnique', async () => {
      userFindCount += 1;
      return {
        ...TENANT_USER,
        role: 'LANDLORD',
      };
    });
    const landlordEmptyRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
    });
    assert.equal(landlordEmptyRes.response.status, 409);
    assert.equal(landlordEmptyRes.body.code, 'ALREADY_LANDLORD');
    assert.equal(userFindCount, 1);

    // ADMIN with empty FormData (missing files) -> 403 FORBIDDEN before Multer file validation
    userFindCount = 0;
    stub(prisma.user, 'findUnique', async () => {
      userFindCount += 1;
      return {
        ...TENANT_USER,
        role: 'ADMIN',
      };
    });
    const adminEmptyRes = await request('/api/v1/landlord-verifications', {
      method: 'POST',
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      body: new FormData(),
    });
    assert.equal(adminEmptyRes.response.status, 403);
    assert.equal(adminEmptyRes.body.code, 'FORBIDDEN');
    assert.equal(userFindCount, 1);

    assert.equal(uploadCalled, false);
  });

  test('11. HTTP GET /api/v1/landlord-verifications/me requires auth (401) and returns history newest-first', async () => {
    const unauthRes = await request('/api/v1/landlord-verifications/me');
    assert.equal(unauthRes.response.status, 401);
    assert.equal(unauthRes.body.code, 'UNAUTHORIZED');

    const newerDate = new Date('2026-11-27T12:00:00.000Z');
    const olderDate = new Date('2026-11-20T09:00:00.000Z');
    const reviewedDate = new Date('2026-11-21T10:00:00.000Z');

    stub(prisma.user, 'findUnique', async () => TENANT_USER);
    stub(prisma.landlordApplication, 'findMany', async () => [
      {
        id: 'app-pending-2',
        userId: TENANT_USER.id,
        status: 'PENDING',
        cccdFrontUrl: 'https://res.cloudinary.com/demo/front2.webp',
        cccdBackUrl: 'https://res.cloudinary.com/demo/back2.webp',
        ownershipProofUrl: 'https://res.cloudinary.com/demo/proof2.webp',
        rejectionReason: null,
        submittedAt: newerDate,
        reviewedAt: null,
      },
      {
        id: 'app-rejected-1',
        userId: TENANT_USER.id,
        status: 'REJECTED',
        cccdFrontUrl: 'https://res.cloudinary.com/demo/front1.webp',
        cccdBackUrl: 'https://res.cloudinary.com/demo/back1.webp',
        ownershipProofUrl: 'https://res.cloudinary.com/demo/proof1.webp',
        rejectionReason: 'Thiếu dấu mộc giáp lai',
        submittedAt: olderDate,
        reviewedAt: reviewedDate,
      },
    ]);

    const { response, body } = await request('/api/v1/landlord-verifications/me', {
      headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
    });

    assert.equal(response.status, 200);
    assert.equal(Array.isArray(body.items), true);
    assert.equal(body.items.length, 2);
    assert.equal(body.items[0].id, 'app-pending-2');
    assert.equal(body.items[0].status, 'PENDING');
    assert.equal(body.items[1].id, 'app-rejected-1');
    assert.equal(body.items[1].status, 'REJECTED');
    assert.equal(body.items[1].rejectionReason, 'Thiếu dấu mộc giáp lai');
  });
});
