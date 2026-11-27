import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { app } from '../../src/app';
import { LANDLORD_APPLICATION_STATUS } from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { mediaService } from '../../src/modules/media/media.service';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const VALID_JPEG_BUFFER = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const VALID_PNG_BUFFER = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const VALID_WEBP_BUFFER = Buffer.from([
  0x52, 0x49, 0x46, 0x46, 0x00, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50,
]);

function buildVerificationFormData(): FormData {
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

async function checkLandlordVerificationSchemaReady(t: {
  skip: (message?: string) => void;
}): Promise<boolean> {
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
      AND tablename = 'landlord_applications'
      AND indexname = 'uq_landlord_applications_pending_user'
  `;
  if (indexRows.length === 0) {
    t.skip('Phase 3 partial unique index uq_landlord_applications_pending_user is not applied');
    return false;
  }

  return true;
}

test('Live DB: concurrent POST /api/v1/landlord-verifications allows only 1 PENDING, rejects 2nd with 409, and rolls back orphan Cloudinary assets', async (t) => {
  if (!(await checkLandlordVerificationSchemaReady(t))) {
    return;
  }

  const originalUploadStream = mediaService.uploadStream.bind(mediaService);
  const originalDeleteResource = mediaService.deleteResource.bind(mediaService);
  const uploadedPublicIds: string[] = [];
  const deletedPublicIds: string[] = [];

  mediaService.uploadStream = async (_buffer: Buffer, options) => {
    const publicId = options.publicId ?? `rentmate/verifications/fallback_${Date.now()}`;
    uploadedPublicIds.push(publicId);
    return {
      secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.webp`,
      publicId,
    };
  };
  mediaService.deleteResource = async (publicId: string) => {
    deletedPublicIds.push(publicId);
    return true;
  };

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const userIds: string[] = [];
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const phone = `09${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`;

    const tenant = await prisma.user.create({
      data: {
        fullName: 'Verification Concurrency Tenant',
        email: `p3-verify-concurrent-${suffix}@rentmate.test`,
        phone,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(tenant.id);

    const token = signAccessToken(tenant.id);

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/v1/landlord-verifications`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: buildVerificationFormData(),
      }),
      fetch(`${baseUrl}/api/v1/landlord-verifications`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        body: buildVerificationFormData(),
      }),
    ]);

    const body1 = await res1.json();
    const body2 = await res2.json();
    const statuses = [res1.status, res2.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [201, 409]);

    const conflictBody = res1.status === 409 ? body1 : body2;
    assert.equal(conflictBody.code, 'VERIFICATION_ALREADY_PENDING');

    const pendingApps = await prisma.landlordApplication.findMany({
      where: { userId: tenant.id, status: LANDLORD_APPLICATION_STATUS.PENDING },
    });
    assert.equal(pendingApps.length, 1);

    // Total 6 uploads (3 per concurrent request); losing request's 3 assets must be rolled back
    assert.equal(uploadedPublicIds.length, 6);
    assert.equal(deletedPublicIds.length, 3);
  } finally {
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (userIds.length > 0) {
      await prisma.landlordApplication
        .deleteMany({ where: { userId: { in: userIds } } })
        .catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  }
});

test('Live DB: after REJECTED application, resubmitting creates a new PENDING row while preserving REJECTED history in GET /me', async (t) => {
  if (!(await checkLandlordVerificationSchemaReady(t))) {
    return;
  }

  const originalUploadStream = mediaService.uploadStream.bind(mediaService);
  const originalDeleteResource = mediaService.deleteResource.bind(mediaService);

  mediaService.uploadStream = async (_buffer: Buffer, options) => {
    const publicId = options.publicId ?? `rentmate/verifications/fallback_${Date.now()}`;
    return {
      secureUrl: `https://res.cloudinary.com/demo/image/upload/v1/${publicId}.webp`,
      publicId,
    };
  };
  mediaService.deleteResource = async () => true;

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const userIds: string[] = [];
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;
    const phone = `08${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`;

    const tenant = await prisma.user.create({
      data: {
        fullName: 'Verification Resubmit Tenant',
        email: `p3-verify-resubmit-${suffix}@rentmate.test`,
        phone,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(tenant.id);

    const rejected = await prisma.landlordApplication.create({
      data: {
        userId: tenant.id,
        cccdFrontUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old_front.webp',
        cccdBackUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old_back.webp',
        ownershipProofUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old_proof.webp',
        status: LANDLORD_APPLICATION_STATUS.REJECTED,
        rejectionReason: 'Ảnh giấy tờ sở hữu bị mất góc',
        submittedAt: new Date(Date.now() - 60_000),
        reviewedAt: new Date(Date.now() - 30_000),
      },
    });

    const token = signAccessToken(tenant.id);

    const submitRes = await fetch(`${baseUrl}/api/v1/landlord-verifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: buildVerificationFormData(),
    });
    assert.equal(submitRes.status, 201);
    const submitBody = await submitRes.json();
    assert.equal(submitBody.status, 'PENDING');
    assert.notEqual(submitBody.id, rejected.id);

    const historyRes = await fetch(`${baseUrl}/api/v1/landlord-verifications/me`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(historyRes.status, 200);
    const historyBody = await historyRes.json();
    assert.equal(historyBody.items.length, 2);
    assert.equal(historyBody.items[0].id, submitBody.id);
    assert.equal(historyBody.items[0].status, 'PENDING');
    assert.equal(historyBody.items[1].id, rejected.id);
    assert.equal(historyBody.items[1].status, 'REJECTED');
    assert.equal(historyBody.items[1].rejectionReason, 'Ảnh giấy tờ sở hữu bị mất góc');
  } finally {
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (userIds.length > 0) {
      await prisma.landlordApplication
        .deleteMany({ where: { userId: { in: userIds } } })
        .catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  }
});
