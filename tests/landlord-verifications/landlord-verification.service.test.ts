import assert from 'node:assert/strict';
import { test } from 'node:test';
import { LANDLORD_APPLICATION_STATUS } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { LandlordVerificationRepository } from '../../src/modules/landlord-verifications/landlord-verification.repository';
import { LandlordVerificationService } from '../../src/modules/landlord-verifications/landlord-verification.service';
import type {
  LandlordVerificationRecord,
  UploadedVerificationFiles,
} from '../../src/modules/landlord-verifications/landlord-verification.types';
import { mediaService } from '../../src/modules/media/media.service';

function makeValidFiles(): UploadedVerificationFiles {
  return {
    cccdFront: {
      originalname: 'front.jpg',
      mimetype: 'image/jpeg',
      buffer: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]),
    },
    cccdBack: {
      originalname: 'back.png',
      mimetype: 'image/png',
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    },
    ownershipProof: {
      originalname: 'proof.webp',
      mimetype: 'image/webp',
      buffer: Buffer.from([
        0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
      ]),
    },
  };
}

function makeApplicationRecord(userId: string): LandlordVerificationRecord {
  const now = new Date('2026-12-08T00:00:00.000Z');
  return {
    id: 'app-1111-2222-3333-444444444444',
    userId,
    cccdFrontUrl: 'https://res.cloudinary.com/demo/image/upload/v1/front.webp',
    cccdBackUrl: 'https://res.cloudinary.com/demo/image/upload/v1/back.webp',
    ownershipProofUrl: 'https://res.cloudinary.com/demo/image/upload/v1/proof.webp',
    status: LANDLORD_APPLICATION_STATUS.PENDING,
    rejectionReason: null,
    submittedAt: now,
    reviewedAt: null,
  };
}

test('submitLandlordVerification maps matching P2002 targets to 409 VERIFICATION_ALREADY_PENDING and rethrows non-matching P2002', async () => {
  const originalFindApplicant = LandlordVerificationRepository.findApplicantById;
  const originalHasPending = LandlordVerificationRepository.hasPendingApplication;
  const originalLockApplicant = LandlordVerificationRepository.lockApplicantForUpdate;
  const originalCreateApp = LandlordVerificationRepository.createApplicationInTx;
  const originalFindActiveAdminIds = (LandlordVerificationRepository as any).findActiveAdminIdsInTx;
  const originalTransaction = prisma.$transaction.bind(prisma);
  const originalUploadStream = mediaService.uploadStream.bind(mediaService);
  const originalDeleteResource = mediaService.deleteResource.bind(mediaService);

  const userId = 'user-p2002-test';
  let activeError: unknown;
  let deletedIds: string[] = [];

  LandlordVerificationRepository.findApplicantById = async () => ({
    id: userId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  });
  LandlordVerificationRepository.hasPendingApplication = async () => false;
  LandlordVerificationRepository.lockApplicantForUpdate = async () => ({
    id: userId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  });
  LandlordVerificationRepository.createApplicationInTx = async () => {
    throw activeError;
  };
  let txQueue = Promise.resolve();
  (prisma as unknown as { $transaction: typeof prisma.$transaction }).$transaction = (async (
    fn: (tx: unknown) => Promise<unknown>,
  ) => {
    const run = txQueue.then(() => fn({}));
    txQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as unknown as typeof prisma.$transaction;

  mediaService.uploadStream = async (_buf, opts) => {
    const publicId = opts.publicId ?? 'mock-id';
    return {
      publicId,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.webp`,
    };
  };
  mediaService.deleteResource = async (publicId: string) => {
    deletedIds.push(publicId);
    return true;
  };

  try {
    // 1. Matching constraint name in meta.target
    deletedIds = [];
    activeError = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: { target: 'uq_landlord_applications_pending_user' },
    });
    await assert.rejects(
      () => LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'VERIFICATION_ALREADY_PENDING',
    );
    assert.equal(deletedIds.length, 3);

    // 2. Matching column name array in meta.target
    deletedIds = [];
    activeError = Object.assign(new Error('Unique constraint failed'), {
      code: 'P2002',
      meta: { target: ['user_id'] },
    });
    await assert.rejects(
      () => LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'VERIFICATION_ALREADY_PENDING',
    );
    assert.equal(deletedIds.length, 3);

    // 3. Non-matching column in meta.target must rethrow original error, NOT 409
    deletedIds = [];
    const unrelatedError = Object.assign(new Error('Unique constraint failed on other_unique_col'), {
      code: 'P2002',
      meta: { target: ['other_unique_col'] },
    });
    activeError = unrelatedError;
    await assert.rejects(
      () => LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
      (err: unknown) => err === unrelatedError,
    );
    assert.equal(deletedIds.length, 3);

    // 4. Absent meta.target with non-matching named constraint in message must rethrow
    deletedIds = [];
    const otherNamedError = Object.assign(
      new Error('Unique constraint failed on the constraint: `uq_some_other_table_key`'),
      { code: 'P2002' },
    );
    activeError = otherNamedError;
    await assert.rejects(
      () => LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
      (err: unknown) => err === otherNamedError,
    );
    assert.equal(deletedIds.length, 3);
  } finally {
    LandlordVerificationRepository.findApplicantById = originalFindApplicant;
    LandlordVerificationRepository.hasPendingApplication = originalHasPending;
    LandlordVerificationRepository.lockApplicantForUpdate = originalLockApplicant;
    LandlordVerificationRepository.createApplicationInTx = originalCreateApp;
    (LandlordVerificationRepository as any).findActiveAdminIdsInTx = originalFindActiveAdminIds;
    (prisma as unknown as { $transaction: typeof prisma.$transaction }).$transaction =
      originalTransaction;
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
  }
});

test('concurrent submit barrier guarantees both requests upload 3 assets (6 total) before racing into $transaction', async () => {
  const originalFindApplicant = LandlordVerificationRepository.findApplicantById;
  const originalHasPending = LandlordVerificationRepository.hasPendingApplication;
  const originalLockApplicant = LandlordVerificationRepository.lockApplicantForUpdate;
  const originalCreateApp = LandlordVerificationRepository.createApplicationInTx;
  const originalFindActiveAdminIds = (LandlordVerificationRepository as any).findActiveAdminIdsInTx;
  const originalTransaction = prisma.$transaction.bind(prisma);
  const originalUploadStream = mediaService.uploadStream.bind(mediaService);
  const originalDeleteResource = mediaService.deleteResource.bind(mediaService);

  const userId = 'user-concurrent-barrier-test';
  const uploadedPublicIds: string[] = [];
  const deletedPublicIds: string[] = [];
  let persistedPending = false;
  let frontUploadCount = 0;
  let proofUploadCount = 0;

  let releaseFirstBarrier!: () => void;
  const firstBarrier = new Promise<void>((resolve) => {
    releaseFirstBarrier = resolve;
  });
  let releaseFinalBarrier!: () => void;
  const finalBarrier = new Promise<void>((resolve) => {
    releaseFinalBarrier = resolve;
  });
  const firstTimeout = setTimeout(releaseFirstBarrier, 5000);
  const finalTimeout = setTimeout(releaseFinalBarrier, 5000);

  LandlordVerificationRepository.findApplicantById = async () => ({
    id: userId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  });
  LandlordVerificationRepository.hasPendingApplication = async () => persistedPending;
  LandlordVerificationRepository.lockApplicantForUpdate = async () => ({
    id: userId,
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  });
  LandlordVerificationRepository.createApplicationInTx = async () => {
    persistedPending = true;
    return makeApplicationRecord(userId);
  };
  (LandlordVerificationRepository as any).findActiveAdminIdsInTx = async () => [];
  let txQueue = Promise.resolve();
  (prisma as unknown as { $transaction: typeof prisma.$transaction }).$transaction = (async (
    fn: (tx: unknown) => Promise<unknown>,
  ) => {
    const run = txQueue.then(() => fn({}));
    txQueue = run.then(
      () => undefined,
      () => undefined,
    );
    return run;
  }) as unknown as typeof prisma.$transaction;

  mediaService.uploadStream = async (_buf, opts) => {
    const publicId = opts.publicId ?? `mock-id-${uploadedPublicIds.length + 1}`;
    if (publicId.includes('cccd_front')) {
      frontUploadCount += 1;
      if (frontUploadCount >= 2) {
        releaseFirstBarrier();
      } else {
        await firstBarrier;
      }
    } else if (publicId.includes('ownership_proof')) {
      proofUploadCount += 1;
      if (proofUploadCount >= 2) {
        releaseFinalBarrier();
      } else {
        await finalBarrier;
      }
    }

    uploadedPublicIds.push(publicId);
    return {
      publicId,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.webp`,
    };
  };
  mediaService.deleteResource = async (publicId: string) => {
    deletedPublicIds.push(publicId);
    return true;
  };

  try {
    const results = await Promise.allSettled([
      LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
      LandlordVerificationService.submitLandlordVerification(userId, makeValidFiles()),
    ]);

    const fulfilled = results.filter((r) => r.status === 'fulfilled');
    const rejected = results.filter((r) => r.status === 'rejected');

    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.ok(rejected[0].reason instanceof ApiError);
    assert.equal(rejected[0].reason.statusCode, 409);
    assert.equal(rejected[0].reason.code, 'VERIFICATION_ALREADY_PENDING');
    assert.equal(uploadedPublicIds.length, 6);
    assert.equal(deletedPublicIds.length, 3);
  } finally {
    clearTimeout(firstTimeout);
    clearTimeout(finalTimeout);
    LandlordVerificationRepository.findApplicantById = originalFindApplicant;
    LandlordVerificationRepository.hasPendingApplication = originalHasPending;
    LandlordVerificationRepository.lockApplicantForUpdate = originalLockApplicant;
    LandlordVerificationRepository.createApplicationInTx = originalCreateApp;
    (LandlordVerificationRepository as any).findActiveAdminIdsInTx = originalFindActiveAdminIds;
    (prisma as unknown as { $transaction: typeof prisma.$transaction }).$transaction =
      originalTransaction;
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
  }
});
