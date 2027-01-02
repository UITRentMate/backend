import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import {
  NOTIFICATION_CATEGORY,
  NOTIFICATION_CATEGORY_BY_EVENT,
  NOTIFICATION_EVENT_TYPE,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { toAdminLandlordVerificationListItemDTO } from '../../src/modules/landlord-verifications/landlord-verification.mapper';
import {
  getAdminLandlordVerificationDetail,
  listAdminLandlordVerifications,
} from '../../src/modules/landlord-verifications/landlord-verification.service';
import {
  validateAdminVerificationListQuery,
  validateApplicationId,
} from '../../src/modules/landlord-verifications/landlord-verification.validation';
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

const ADMIN_USER = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'System Admin',
};

const TENANT_USER = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Nguyen Van Tenant',
};

const LANDLORD_USER = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  fullName: 'Tran Van Landlord',
};

const VALID_APP_ID = '44444444-4444-4444-8444-444444444444';
const NON_EXISTENT_APP_ID = '55555555-5555-4555-8555-555555555555';

const samplePendingRecord = {
  id: VALID_APP_ID,
  userId: TENANT_USER.id,
  status: 'PENDING',
  cccdFrontUrl: 'https://res.cloudinary.com/demo/image/upload/v1/front.webp',
  cccdBackUrl: 'https://res.cloudinary.com/demo/image/upload/v1/back.webp',
  ownershipProofUrl: 'https://res.cloudinary.com/demo/image/upload/v1/proof.webp',
  rejectionReason: null,
  submittedAt: new Date('2026-11-27T10:00:00.000Z'),
  reviewedAt: null,
  user: {
    id: TENANT_USER.id,
    fullName: TENANT_USER.fullName,
    email: 'tenant@rentmate.test',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    passwordHash: '$2b$12$shouldNeverLeak',
    avatarCloudinaryPublicId: 'rentmate/avatars/secret',
  },
  reviewer: null,
};

const sampleRejectedRecord = {
  id: '66666666-6666-4666-8666-666666666666',
  userId: TENANT_USER.id,
  status: 'REJECTED',
  cccdFrontUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old-front.webp',
  cccdBackUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old-back.webp',
  ownershipProofUrl: 'https://res.cloudinary.com/demo/image/upload/v1/old-proof.webp',
  rejectionReason: 'Ảnh giấy tờ sở hữu bị mờ',
  submittedAt: new Date('2026-11-20T09:00:00.000Z'),
  reviewedAt: new Date('2026-11-21T15:30:00.000Z'),
  user: {
    id: TENANT_USER.id,
    fullName: TENANT_USER.fullName,
    email: 'tenant@rentmate.test',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
  },
  reviewer: {
    id: ADMIN_USER.id,
    fullName: ADMIN_USER.fullName,
  },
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

describe('Admin Landlord Verification Validation & Service — Unit Tests', () => {
  test('validateAdminVerificationListQuery applies defaults, accepts pageSize alias, and rejects invalid query params', () => {
    assert.deepEqual(validateAdminVerificationListQuery({}), { page: 1, limit: 20 });
    assert.deepEqual(
      validateAdminVerificationListQuery({ status: 'PENDING', page: '2', pageSize: '15' }),
      { status: 'PENDING', page: 2, limit: 15 },
    );
    assert.deepEqual(
      validateAdminVerificationListQuery({ status: 'APPROVED', page: '3', limit: '10', pageSize: '50' }),
      { status: 'APPROVED', page: 3, limit: 10 },
    );

    for (const invalid of [
      { status: 'UNKNOWN' },
      { status: 'pending' },
      { page: '0' },
      { page: '10001' },
      { page: 'abc' },
      { page: '1.5' },
      { limit: '0' },
      { limit: '51' },
      { pageSize: '51' },
    ]) {
      assert.throws(
        () => validateAdminVerificationListQuery(invalid),
        (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }
  });

  test('validateApplicationId accepts UUID and rejects malformed IDs with exact Vietnamese message', () => {
    assert.equal(validateApplicationId(VALID_APP_ID), VALID_APP_ID);

    for (const badId of ['', 'not-a-uuid', '12345', undefined]) {
      assert.throws(
        () => validateApplicationId(badId),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === 'VALIDATION_ERROR' &&
          err.message === 'Mã hồ sơ xác minh không đúng định dạng UUID',
      );
    }
  });

  test('listAdminLandlordVerifications queries with safe select, computes totalPages, and maps applicant/reviewer without leaking secrets', async () => {
    let capturedFindArgs: any;
    let capturedCountArgs: any;

    stub(prisma.landlordApplication, 'findMany', async (args: any) => {
      capturedFindArgs = args;
      return [samplePendingRecord, sampleRejectedRecord];
    });
    stub(prisma.landlordApplication, 'count', async (args: any) => {
      capturedCountArgs = args;
      return 25;
    });

    const result = await listAdminLandlordVerifications({
      status: 'PENDING',
      page: 2,
      limit: 10,
    });

    assert.deepEqual(capturedFindArgs.where, { status: 'PENDING' });
    assert.deepEqual(capturedCountArgs.where, { status: 'PENDING' });
    assert.equal(capturedFindArgs.skip, 10);
    assert.equal(capturedFindArgs.take, 10);
    assert.deepEqual(capturedFindArgs.orderBy, [{ submittedAt: 'desc' }, { id: 'desc' }]);
    assert.equal('passwordHash' in capturedFindArgs.select.user.select, false);
    assert.equal('avatarCloudinaryPublicId' in capturedFindArgs.select.user.select, false);

    assert.deepEqual(result.pagination, {
      page: 2,
      limit: 10,
      total: 25,
      totalPages: 3,
    });
    assert.equal(result.items.length, 2);
    assert.deepEqual(result.items[0], {
      id: VALID_APP_ID,
      userId: TENANT_USER.id,
      status: 'PENDING',
      documentCount: 3,
      hasDocuments: true,
      rejectionReason: null,
      submittedAt: samplePendingRecord.submittedAt.toISOString(),
      reviewedAt: null,
      documentsDeletedAt: null,
      applicant: {
        id: TENANT_USER.id,
        fullName: TENANT_USER.fullName,
        email: 'tenant@rentmate.test',
        phone: '0901234567',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
      reviewer: null,
    });
    assert.equal('cccdFrontUrl' in result.items[0], false);
    assert.equal('cccdBackUrl' in result.items[0], false);
    assert.equal('ownershipProofUrl' in result.items[0], false);
    assert.equal('passwordHash' in result.items[0].applicant, false);
    assert.equal('avatarCloudinaryPublicId' in result.items[0].applicant, false);
    assert.deepEqual(result.items[1].reviewer, {
      id: ADMIN_USER.id,
      fullName: ADMIN_USER.fullName,
    });
  });

  test('toAdminLandlordVerificationListItemDTO counts 0/1/2/3 non-empty trimmed document refs without resolving signed URLs', () => {
    let resolveCalled = false;
    stub(mediaService, 'resolveAssetUrl', () => {
      resolveCalled = true;
      return 'https://should-not-be-called.example';
    });

    const cases = [
      {
        docs: { cccdFrontUrl: '', cccdBackUrl: '   ', ownershipProofUrl: '\t\n' },
        documentCount: 0,
        hasDocuments: false,
      },
      {
        docs: {
          cccdFrontUrl: '  cloudinary-auth:v1:webp:front  ',
          cccdBackUrl: '',
          ownershipProofUrl: '   ',
        },
        documentCount: 1,
        hasDocuments: true,
      },
      {
        docs: {
          cccdFrontUrl: 'cloudinary-auth:v1:webp:front',
          cccdBackUrl: 'cloudinary-auth:v1:webp:back',
          ownershipProofUrl: '  ',
        },
        documentCount: 2,
        hasDocuments: true,
      },
      {
        docs: {
          cccdFrontUrl: 'cloudinary-auth:v1:webp:front',
          cccdBackUrl: 'cloudinary-auth:v1:webp:back',
          ownershipProofUrl: 'cloudinary-auth:v1:webp:proof',
        },
        documentCount: 3,
        hasDocuments: true,
      },
    ];

    for (const c of cases) {
      const dto = toAdminLandlordVerificationListItemDTO({
        ...samplePendingRecord,
        ...c.docs,
      });
      assert.equal(dto.documentCount, c.documentCount);
      assert.equal(dto.hasDocuments, c.hasDocuments);
      assert.equal('cccdFrontUrl' in dto, false);
      assert.equal('cccdBackUrl' in dto, false);
      assert.equal('ownershipProofUrl' in dto, false);
    }

    assert.equal(resolveCalled, false);
  });

  test('getAdminLandlordVerificationDetail returns full DTO, records LANDLORD_VERIFICATION_VIEWED audit without URL/PII, skips audit on 404, and fails closed on audit error', async () => {
    const auditCalls: any[] = [];
    stub(prisma.auditLog, 'create', async (args: any) => {
      auditCalls.push(args);
      return { id: 'audit-1' };
    });

    // 404 skips recordAuditLog
    stub(prisma.landlordApplication, 'findUnique', async () => null);
    await assert.rejects(
      () => getAdminLandlordVerificationDetail(NON_EXISTENT_APP_ID, ADMIN_USER.id),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
    assert.equal(auditCalls.length, 0);

    // 200 records LANDLORD_VERIFICATION_VIEWED without URL/PII
    stub(prisma.landlordApplication, 'findUnique', async (args: any) => {
      assert.equal(args.where.id, VALID_APP_ID);
      assert.equal('passwordHash' in args.select.user.select, false);
      return sampleRejectedRecord;
    });

    const detail = await getAdminLandlordVerificationDetail(VALID_APP_ID, ADMIN_USER.id);
    assert.equal(detail.id, sampleRejectedRecord.id);
    assert.equal(detail.cccdFrontUrl, sampleRejectedRecord.cccdFrontUrl);
    assert.equal(detail.cccdBackUrl, sampleRejectedRecord.cccdBackUrl);
    assert.equal(detail.ownershipProofUrl, sampleRejectedRecord.ownershipProofUrl);
    assert.equal(detail.rejectionReason, 'Ảnh giấy tờ sở hữu bị mờ');
    assert.deepEqual(detail.reviewer, {
      id: ADMIN_USER.id,
      fullName: ADMIN_USER.fullName,
    });

    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].data.actorId, ADMIN_USER.id);
    assert.equal(auditCalls[0].data.entityType, 'LandlordApplication');
    assert.equal(auditCalls[0].data.entityId, sampleRejectedRecord.id);
    assert.equal(auditCalls[0].data.action, 'LANDLORD_VERIFICATION_VIEWED');
    assert.deepEqual(auditCalls[0].data.newData, {
      applicationId: sampleRejectedRecord.id,
      applicantUserId: sampleRejectedRecord.userId,
      status: sampleRejectedRecord.status,
      documentCount: 3,
    });
    const serializedAudit = JSON.stringify(auditCalls[0].data.newData);
    assert.equal(serializedAudit.includes('cloudinary'), false);
    assert.equal(serializedAudit.includes('http'), false);
    assert.equal(serializedAudit.includes('email'), false);
    assert.equal(serializedAudit.includes('phone'), false);
    assert.equal(serializedAudit.includes(sampleRejectedRecord.user.email), false);
    assert.equal(serializedAudit.includes(sampleRejectedRecord.user.phone), false);

    // Fail-closed: auditLog.create DB error rejects without returning URLs
    stub(prisma.auditLog, 'create', async () => {
      throw new Error('Audit DB unavailable');
    });
    await assert.rejects(
      () => getAdminLandlordVerificationDetail(VALID_APP_ID, ADMIN_USER.id),
      { message: 'Audit DB unavailable' },
    );
  });

  test('NOTIFICATION_CATEGORY_BY_EVENT maps LANDLORD_VERIFICATION_SUBMITTED to SYSTEM', () => {
    assert.equal(
      NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_SUBMITTED,
      'LANDLORD_VERIFICATION_SUBMITTED',
    );
    assert.equal(
      NOTIFICATION_CATEGORY_BY_EVENT[NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_SUBMITTED],
      NOTIFICATION_CATEGORY.SYSTEM,
    );
  });
});

describe('HTTP Admin Landlord Verification Read Endpoints (LAND-04 & LAND-05)', () => {
  test('1. RBAC enforcement on GET /api/v1/admin/landlord-verifications and GET /:applicationId', async () => {
    const endpoints = [
      '/api/v1/admin/landlord-verifications',
      `/api/v1/admin/landlord-verifications/${VALID_APP_ID}`,
    ];

    for (const endpoint of endpoints) {
      // Unauthenticated -> 401
      const unauthRes = await request(endpoint);
      assert.equal(unauthRes.response.status, 401);
      assert.equal(unauthRes.body.code, 'UNAUTHORIZED');

      // TENANT ACTIVE -> 403 FORBIDDEN
      stub(prisma.user, 'findUnique', async () => TENANT_USER);
      const tenantRes = await request(endpoint, {
        headers: { Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
      });
      assert.equal(tenantRes.response.status, 403);
      assert.equal(tenantRes.body.code, 'FORBIDDEN');

      // LANDLORD ACTIVE -> 403 FORBIDDEN
      stub(prisma.user, 'findUnique', async () => LANDLORD_USER);
      const landlordRes = await request(endpoint, {
        headers: { Authorization: `Bearer ${signAccessToken(LANDLORD_USER.id)}` },
      });
      assert.equal(landlordRes.response.status, 403);
      assert.equal(landlordRes.body.code, 'FORBIDDEN');

      // ADMIN LOCKED -> 403 ACCOUNT_LOCKED
      stub(prisma.user, 'findUnique', async () => ({
        ...ADMIN_USER,
        accountStatus: 'LOCKED',
      }));
      const lockedAdminRes = await request(endpoint, {
        headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
      });
      assert.equal(lockedAdminRes.response.status, 403);
      assert.equal(lockedAdminRes.body.code, 'ACCOUNT_LOCKED');
    }
  });

  test('2a. GET /api/v1/admin/landlord-verifications returns default pagination (page=1, limit=20) with safe applicant & reviewer', async () => {
    let capturedFindArgs: any;
    stub(prisma.user, 'findUnique', async () => ADMIN_USER);
    stub(prisma.landlordApplication, 'findMany', async (args: any) => {
      capturedFindArgs = args;
      return [samplePendingRecord];
    });
    stub(prisma.landlordApplication, 'count', async () => 1);

    const { response, body } = await request('/api/v1/admin/landlord-verifications', {
      headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
    });

    assert.equal(response.status, 200);
    assert.deepEqual(capturedFindArgs.where, {});
    assert.equal(capturedFindArgs.skip, 0);
    assert.equal(capturedFindArgs.take, 20);
    assert.deepEqual(body.pagination, {
      page: 1,
      limit: 20,
      total: 1,
      totalPages: 1,
    });
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].documentCount, 3);
    assert.equal(body.items[0].hasDocuments, true);
    assert.equal('cccdFrontUrl' in body.items[0], false);
    assert.equal('cccdBackUrl' in body.items[0], false);
    assert.equal('ownershipProofUrl' in body.items[0], false);
    assert.equal(body.items[0].applicant.email, 'tenant@rentmate.test');
    assert.equal('passwordHash' in body.items[0].applicant, false);
    assert.equal(body.items[0].reviewer, null);
  });

  test('2b. GET /api/v1/admin/landlord-verifications supports status filters (PENDING/APPROVED/REJECTED), custom page/limit, and pageSize alias', async () => {
    stub(prisma.user, 'findUnique', async () => ADMIN_USER);

    for (const status of ['PENDING', 'APPROVED', 'REJECTED']) {
      let capturedFindArgs: any;
      stub(prisma.landlordApplication, 'findMany', async (args: any) => {
        capturedFindArgs = args;
        return [];
      });
      stub(prisma.landlordApplication, 'count', async () => 0);

      const { response, body } = await request(
        `/api/v1/admin/landlord-verifications?status=${status}&page=3&limit=15`,
        {
          headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
        },
      );

      assert.equal(response.status, 200);
      assert.deepEqual(capturedFindArgs.where, { status });
      assert.equal(capturedFindArgs.skip, 30);
      assert.equal(capturedFindArgs.take, 15);
      assert.deepEqual(body.pagination, {
        page: 3,
        limit: 15,
        total: 0,
        totalPages: 0,
      });
    }

    // pageSize alias when limit is omitted
    let aliasFindArgs: any;
    stub(prisma.landlordApplication, 'findMany', async (args: any) => {
      aliasFindArgs = args;
      return [sampleRejectedRecord];
    });
    stub(prisma.landlordApplication, 'count', async () => 21);

    const aliasRes = await request(
      '/api/v1/admin/landlord-verifications?status=REJECTED&page=2&pageSize=10',
      {
        headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
      },
    );

    assert.equal(aliasRes.response.status, 200);
    assert.equal(aliasFindArgs.skip, 10);
    assert.equal(aliasFindArgs.take, 10);
    assert.deepEqual(aliasRes.body.pagination, {
      page: 2,
      limit: 10,
      total: 21,
      totalPages: 3,
    });
  });

  test('2c. GET /api/v1/admin/landlord-verifications returns 400 VALIDATION_ERROR on invalid status, page, or limit', async () => {
    stub(prisma.user, 'findUnique', async () => ADMIN_USER);

    const invalidQueries = [
      'status=INVALID',
      'page=0',
      'page=10001',
      'limit=51',
      'pageSize=51',
      'page=abc',
    ];

    for (const qs of invalidQueries) {
      const { response, body } = await request(`/api/v1/admin/landlord-verifications?${qs}`, {
        headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
      });
      assert.equal(response.status, 400, `Expected 400 for query: ${qs}`);
      assert.equal(body.code, 'VALIDATION_ERROR');
    }
  });

  test('3. GET /api/v1/admin/landlord-verifications/:applicationId handles 200 detail, 400 invalid UUID, and 404 NOT_FOUND', async () => {
    stub(prisma.user, 'findUnique', async () => ADMIN_USER);

    // 200 OK with full document URLs, applicant, reviewer, rejectionReason + audit log
    const auditCalls: any[] = [];
    stub(prisma.auditLog, 'create', async (args: any) => {
      auditCalls.push(args);
      return { id: 'audit-http-1' };
    });
    stub(prisma.landlordApplication, 'findUnique', async () => sampleRejectedRecord);
    const okRes = await request(`/api/v1/admin/landlord-verifications/${sampleRejectedRecord.id}`, {
      headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
    });
    assert.equal(okRes.response.status, 200);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0].data.actorId, ADMIN_USER.id);
    assert.equal(auditCalls[0].data.action, 'LANDLORD_VERIFICATION_VIEWED');
    assert.equal(okRes.body.id, sampleRejectedRecord.id);
    assert.equal(okRes.body.cccdFrontUrl, sampleRejectedRecord.cccdFrontUrl);
    assert.equal(okRes.body.cccdBackUrl, sampleRejectedRecord.cccdBackUrl);
    assert.equal(okRes.body.ownershipProofUrl, sampleRejectedRecord.ownershipProofUrl);
    assert.equal(okRes.body.rejectionReason, 'Ảnh giấy tờ sở hữu bị mờ');
    assert.deepEqual(okRes.body.applicant, {
      id: TENANT_USER.id,
      fullName: TENANT_USER.fullName,
      email: 'tenant@rentmate.test',
      phone: '0901234567',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    });
    assert.deepEqual(okRes.body.reviewer, {
      id: ADMIN_USER.id,
      fullName: ADMIN_USER.fullName,
    });

    // 400 VALIDATION_ERROR on invalid UUID
    const invalidRes = await request('/api/v1/admin/landlord-verifications/not-a-valid-uuid', {
      headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
    });
    assert.equal(invalidRes.response.status, 400);
    assert.equal(invalidRes.body.code, 'VALIDATION_ERROR');

    // 404 NOT_FOUND on non-existent UUID
    stub(prisma.landlordApplication, 'findUnique', async () => null);
    const notFoundRes = await request(`/api/v1/admin/landlord-verifications/${NON_EXISTENT_APP_ID}`, {
      headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
    });
    assert.equal(notFoundRes.response.status, 404);
    assert.equal(notFoundRes.body.code, 'NOT_FOUND');
  });
});
