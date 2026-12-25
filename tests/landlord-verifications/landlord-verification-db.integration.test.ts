import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';
import { app } from '../../src/app';
import {
  LANDLORD_APPLICATION_STATUS,
  NOTIFICATION_EVENT_TYPE,
} from '../../src/common/constants/phase3-status';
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

function extractDatabaseName(url?: string): string | null {
  if (!url) {
    return null;
  }
  try {
    const parsed = new URL(url);
    const dbName = parsed.pathname.replace(/^\/+/, '').trim();
    return dbName || null;
  } catch {
    return null;
  }
}

export function isIsolatedTestDbUrl(databaseUrl?: string, dedicatedTestUrl?: string): boolean {
  const normalizedDatabaseUrl = databaseUrl?.trim();
  const normalizedDedicatedUrl = dedicatedTestUrl?.trim();
  if (!normalizedDatabaseUrl) {
    return false;
  }
  if (normalizedDedicatedUrl && normalizedDatabaseUrl !== normalizedDedicatedUrl) {
    return false;
  }
  const dbName = extractDatabaseName(normalizedDatabaseUrl);
  if (!dbName || /rentmate_dev/i.test(dbName)) {
    return false;
  }
  return /_test$/i.test(dbName);
}

export function isIsolatedTestDb(): boolean {
  return isIsolatedTestDbUrl(
    process.env.DATABASE_URL,
    process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL ??
      process.env.RENTMATE_TEST_DATABASE_URL,
  );
}

test('DB guard blocks rentmate_dev, non-*_test DBs, and mismatched test DB URL', () => {
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalTestDatabaseUrl = process.env.RENTMATE_TEST_DATABASE_URL;
  const originalVerificationTestDatabaseUrl =
    process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL;

  try {
    delete process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL;
    process.env.DATABASE_URL = 'postgresql://postgres:pass@localhost:5432/rentmate_test';
    process.env.RENTMATE_TEST_DATABASE_URL =
      'postgresql://postgres:pass@localhost:5432/rentmate_test';

    assert.equal(isIsolatedTestDbUrl(undefined), false);
    assert.equal(isIsolatedTestDb(), true);

    process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL =
      'postgresql://postgres:pass@localhost:5432/rentmate_test';
    assert.equal(isIsolatedTestDb(), true);

    process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL =
      'postgresql://postgres:pass@localhost:5432/other_test';
    assert.equal(isIsolatedTestDb(), false);

    assert.equal(
      isIsolatedTestDbUrl('postgresql://postgres:pass@localhost:5432/rentmate_dev'),
      false,
    );
    assert.equal(
      isIsolatedTestDbUrl('postgresql://postgres:pass@localhost:5432/rentmate_dev?schema=public'),
      false,
    );
    assert.equal(isIsolatedTestDbUrl('postgresql://postgres:pass@localhost:5432/rentmate'), false);
    assert.equal(
      isIsolatedTestDbUrl(
        'postgresql://postgres:pass@localhost:5432/rentmate_test',
        'postgresql://postgres:pass@localhost:5432/other_test',
      ),
      false,
    );
    assert.equal(
      isIsolatedTestDbUrl('postgresql://postgres:pass@localhost:5432/rentmate_test'),
      true,
    );
    assert.equal(
      isIsolatedTestDbUrl(
        'postgresql://postgres:pass@localhost:5432/rentmate_test?schema=public',
        'postgresql://postgres:pass@localhost:5432/rentmate_test?schema=public',
      ),
      true,
    );
  } finally {
    if (originalDatabaseUrl === undefined) {
      delete process.env.DATABASE_URL;
    } else {
      process.env.DATABASE_URL = originalDatabaseUrl;
    }

    if (originalTestDatabaseUrl === undefined) {
      delete process.env.RENTMATE_TEST_DATABASE_URL;
    } else {
      process.env.RENTMATE_TEST_DATABASE_URL = originalTestDatabaseUrl;
    }

    if (originalVerificationTestDatabaseUrl === undefined) {
      delete process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL;
    } else {
      process.env.RENTMATE_LANDLORD_VERIFICATION_TEST_DATABASE_URL =
        originalVerificationTestDatabaseUrl;
    }
  }
});

async function checkLandlordVerificationSchemaReady(t: {
  skip: (message?: string) => void;
}): Promise<boolean> {
  if (!isIsolatedTestDb()) {
    t.skip(
      'Isolated *_test DATABASE_URL is required (rentmate_dev and non-*_test databases are blocked)',
    );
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

  mediaService.uploadStream = async (_buffer: Buffer, options) => {
    const publicId = options.publicId ?? `rentmate/verifications/fallback_${Date.now()}`;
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
    clearTimeout(firstTimeout);
    clearTimeout(finalTimeout);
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

test('Live DB: concurrent 2-Admin approve/reject race allows only 1 winner and rejects the 2nd with 409 INVALID_APPLICATION_STATUS', async (t) => {
  if (!(await checkLandlordVerificationSchemaReady(t))) {
    return;
  }

  const suffix = `${Date.now()}-${Math.floor(Math.random() * 100000)}`;
  const userIds: string[] = [];
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

  try {
    const port = (server.address() as AddressInfo).port;
    const baseUrl = `http://127.0.0.1:${port}`;

    const tenant = await prisma.user.create({
      data: {
        fullName: 'Race Review Tenant',
        email: `p3-race-tenant-${suffix}@rentmate.test`,
        phone: `09${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(tenant.id);

    const admin1 = await prisma.user.create({
      data: {
        fullName: 'Race Review Admin 1',
        email: `p3-race-admin1-${suffix}@rentmate.test`,
        phone: `08${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(admin1.id);

    const admin2 = await prisma.user.create({
      data: {
        fullName: 'Race Review Admin 2',
        email: `p3-race-admin2-${suffix}@rentmate.test`,
        phone: `07${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(admin2.id);

    const appRecord = await prisma.landlordApplication.create({
      data: {
        userId: tenant.id,
        cccdFrontUrl: 'https://res.cloudinary.com/demo/image/upload/v1/front.webp',
        cccdBackUrl: 'https://res.cloudinary.com/demo/image/upload/v1/back.webp',
        ownershipProofUrl: 'https://res.cloudinary.com/demo/image/upload/v1/proof.webp',
        status: LANDLORD_APPLICATION_STATUS.PENDING,
      },
    });

    const [approveRes, rejectRes] = await Promise.all([
      fetch(`${baseUrl}/api/v1/admin/landlord-verifications/${appRecord.id}/approve`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${signAccessToken(admin1.id)}` },
      }),
      fetch(`${baseUrl}/api/v1/admin/landlord-verifications/${appRecord.id}/reject`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${signAccessToken(admin2.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          rejectionReason: 'Hồ sơ cần bổ sung thêm thông tin chủ sở hữu.',
        }),
      }),
    ]);

    const approveBody = await approveRes.json();
    const rejectBody = await rejectRes.json();
    const statuses = [approveRes.status, rejectRes.status].sort((a, b) => a - b);
    assert.deepEqual(statuses, [200, 409]);

    const loserBody = approveRes.status === 409 ? approveBody : rejectBody;
    assert.equal(loserBody.code, 'INVALID_APPLICATION_STATUS');

    const auditCount = await prisma.auditLog.count({
      where: { entityType: 'LandlordApplication', entityId: appRecord.id },
    });
    assert.equal(auditCount, 1);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (userIds.length > 0) {
      await prisma.notification
        .deleteMany({ where: { recipientId: { in: userIds } } })
        .catch(() => {});
      await prisma.auditLog
        .deleteMany({ where: { actorId: { in: userIds }, entityType: 'LandlordApplication' } })
        .catch(() => {});
      await prisma.landlordApplication
        .deleteMany({ where: { userId: { in: userIds } } })
        .catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  }
});

test('Live DB E2E: TENANT submits -> ADMIN approves -> user creates property (201), AuditLog & Notification persisted', async (t) => {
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

    const tenant = await prisma.user.create({
      data: {
        fullName: 'E2E Approve Tenant',
        email: `p3-e2e-approve-tenant-${suffix}@rentmate.test`,
        phone: `09${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(tenant.id);

    const admin = await prisma.user.create({
      data: {
        fullName: 'E2E Approve Admin',
        email: `p3-e2e-approve-admin-${suffix}@rentmate.test`,
        phone: `08${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(admin.id);

    const tenantToken = signAccessToken(tenant.id);
    const adminToken = signAccessToken(admin.id);

    // 1. TENANT submits verification
    const submitRes = await fetch(`${baseUrl}/api/v1/landlord-verifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantToken}` },
      body: buildVerificationFormData(),
    });
    assert.equal(submitRes.status, 201);
    const submitBody = await submitRes.json();

    // 2. ADMIN approves verification
    const approveRes = await fetch(
      `${baseUrl}/api/v1/admin/landlord-verifications/${submitBody.id}/approve`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${adminToken}` },
      },
    );
    assert.equal(approveRes.status, 200);
    const approveBody = await approveRes.json();
    assert.equal(approveBody.status, LANDLORD_APPLICATION_STATUS.APPROVED);
    assert.equal(approveBody.applicant.role, 'LANDLORD');

    // 3. Elevated user immediately creates a property -> 201 Created
    const propRes = await fetch(`${baseUrl}/api/v1/landlord/properties`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tenantToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: `Nhà trọ E2E ${suffix}`,
        address: '123 Võ Văn Ngân, TP. Thủ Đức, TP.HCM',
      }),
    });
    assert.equal(propRes.status, 201);

    // 4. Verify AuditLog and Notification in DB
    const auditLogs = await prisma.auditLog.findMany({
      where: {
        entityType: 'LandlordApplication',
        entityId: submitBody.id,
        action: 'LANDLORD_VERIFICATION_APPROVED',
      },
    });
    assert.equal(auditLogs.length, 1);

    const notifications = await prisma.notification.findMany({
      where: {
        recipientId: tenant.id,
        eventType: NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_APPROVED,
      },
    });
    assert.equal(notifications.length, 1);
  } finally {
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (userIds.length > 0) {
      await prisma.property
        .deleteMany({ where: { landlordId: { in: userIds } } })
        .catch(() => {});
      await prisma.notification
        .deleteMany({ where: { recipientId: { in: userIds } } })
        .catch(() => {});
      await prisma.auditLog
        .deleteMany({ where: { actorId: { in: userIds }, entityType: 'LandlordApplication' } })
        .catch(() => {});
      await prisma.landlordApplication
        .deleteMany({ where: { userId: { in: userIds } } })
        .catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  }
});

test('Live DB E2E: ADMIN rejects -> TENANT resubmits new PENDING (201) -> GET /me returns both new PENDING and old REJECTED', async (t) => {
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

    const tenant = await prisma.user.create({
      data: {
        fullName: 'E2E Reject Tenant',
        email: `p3-e2e-reject-tenant-${suffix}@rentmate.test`,
        phone: `07${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(tenant.id);

    const admin = await prisma.user.create({
      data: {
        fullName: 'E2E Reject Admin',
        email: `p3-e2e-reject-admin-${suffix}@rentmate.test`,
        phone: `06${String(Math.floor(Math.random() * 100000000)).padStart(8, '0')}`,
        passwordHash: 'test-only',
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
    });
    userIds.push(admin.id);

    const tenantToken = signAccessToken(tenant.id);
    const adminToken = signAccessToken(admin.id);

    // 1. TENANT submits first application
    const submit1Res = await fetch(`${baseUrl}/api/v1/landlord-verifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantToken}` },
      body: buildVerificationFormData(),
    });
    assert.equal(submit1Res.status, 201);
    const submit1Body = await submit1Res.json();

    // 2. ADMIN rejects first application
    const reason = 'Giấy tờ chứng minh sở hữu bị mờ và thiếu trang dấu giáp lai.';
    const rejectRes = await fetch(
      `${baseUrl}/api/v1/admin/landlord-verifications/${submit1Body.id}/reject`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ rejectionReason: reason }),
      },
    );
    assert.equal(rejectRes.status, 200);
    const rejectBody = await rejectRes.json();
    assert.equal(rejectBody.status, LANDLORD_APPLICATION_STATUS.REJECTED);
    assert.equal(rejectBody.applicant.role, 'TENANT');

    // 3. TENANT resubmits new application -> 201 Created
    const submit2Res = await fetch(`${baseUrl}/api/v1/landlord-verifications`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tenantToken}` },
      body: buildVerificationFormData(),
    });
    assert.equal(submit2Res.status, 201);
    const submit2Body = await submit2Res.json();
    assert.notEqual(submit2Body.id, submit1Body.id);

    // 4. GET /me returns both new PENDING and old REJECTED
    const historyRes = await fetch(`${baseUrl}/api/v1/landlord-verifications/me`, {
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(historyRes.status, 200);
    const historyBody = await historyRes.json();
    assert.equal(historyBody.items.length, 2);
    assert.equal(historyBody.items[0].id, submit2Body.id);
    assert.equal(historyBody.items[0].status, LANDLORD_APPLICATION_STATUS.PENDING);
    assert.equal(historyBody.items[1].id, submit1Body.id);
    assert.equal(historyBody.items[1].status, LANDLORD_APPLICATION_STATUS.REJECTED);
    assert.equal(historyBody.items[1].rejectionReason, reason);
  } finally {
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (userIds.length > 0) {
      await prisma.notification
        .deleteMany({ where: { recipientId: { in: userIds } } })
        .catch(() => {});
      await prisma.auditLog
        .deleteMany({ where: { actorId: { in: userIds }, entityType: 'LandlordApplication' } })
        .catch(() => {});
      await prisma.landlordApplication
        .deleteMany({ where: { userId: { in: userIds } } })
        .catch(() => {});
      await prisma.user.deleteMany({ where: { id: { in: userIds } } }).catch(() => {});
    }
  }
});
