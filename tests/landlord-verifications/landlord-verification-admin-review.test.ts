import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import {
  LANDLORD_APPLICATION_STATUS,
  NOTIFICATION_EVENT_TYPE,
} from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import {
  approveLandlordVerification,
  rejectLandlordVerification,
} from '../../src/modules/landlord-verifications/landlord-verification.service';
import { validateRejectApplicationBody } from '../../src/modules/landlord-verifications/landlord-verification.validation';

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
  fullName: 'Admin Reviewer',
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

const APP_ID = '44444444-4444-4444-8444-444444444444';
const NON_EXISTENT_APP_ID = '55555555-5555-4555-8555-555555555555';
const VALID_REASON = 'Ảnh CCCD mặt sau bị lóa sáng và giấy tờ sở hữu thiếu trang giáp lai.';

function makeAdminRecord(overrides: Partial<any> = {}) {
  return {
    id: APP_ID,
    userId: TENANT_USER.id,
    status: LANDLORD_APPLICATION_STATUS.PENDING,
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
    },
    reviewer: null,
    ...overrides,
  };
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

describe('Landlord Verification Admin Review — Validation & Service Unit Tests', () => {
  test('2. validateRejectApplicationBody validates strict object, trims rejectionReason, and enforces 10..1000 chars', () => {
    assert.deepEqual(validateRejectApplicationBody({ rejectionReason: `  ${VALID_REASON}  ` }), {
      rejectionReason: VALID_REASON,
    });

    for (const invalidBody of [
      undefined,
      null,
      {},
      { rejectionReason: '   ngắn   ' },
      { rejectionReason: 'a'.repeat(9) },
      { rejectionReason: 'a'.repeat(1001) },
      { rejectionReason: 1234567890 },
      { rejectionReason: VALID_REASON, extraField: 'not-allowed' },
    ]) {
      assert.throws(
        () => validateRejectApplicationBody(invalidBody),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
      );
    }
  });

  test('3. approve/reject throw 404 NOT_FOUND when application does not exist', async () => {
    const txClient = {
      $queryRaw: async () => [],
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));

    await assert.rejects(
      () => approveLandlordVerification(NON_EXISTENT_APP_ID, ADMIN_USER.id),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
    await assert.rejects(
      () => rejectLandlordVerification(NON_EXISTENT_APP_ID, ADMIN_USER.id, VALID_REASON),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
  });

  test('4. approve/reject throw 409 INVALID_APPLICATION_STATUS when status is not PENDING or updateMany count === 0', async () => {
    let userUpdated = false;
    let auditCreated = false;
    let notificationCreated = false;

    for (const status of [LANDLORD_APPLICATION_STATUS.APPROVED, LANDLORD_APPLICATION_STATUS.REJECTED]) {
      const txClient = {
        $queryRaw: async () => [{ id: APP_ID, user_id: TENANT_USER.id, status }],
        user: {
          update: async () => {
            userUpdated = true;
          },
        },
        auditLog: {
          create: async () => {
            auditCreated = true;
          },
        },
        notification: {
          create: async () => {
            notificationCreated = true;
          },
        },
      };
      stub(prisma, '$transaction', async (callback: any) => callback(txClient));

      await assert.rejects(
        () => approveLandlordVerification(APP_ID, ADMIN_USER.id),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'INVALID_APPLICATION_STATUS',
      );

      await assert.rejects(
        () => rejectLandlordVerification(APP_ID, ADMIN_USER.id, VALID_REASON),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'INVALID_APPLICATION_STATUS',
      );
    }

    // Mid-transaction count === 0 race
    const raceTxClient = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM landlord_applications')) {
          return [{ id: APP_ID, user_id: TENANT_USER.id, status: 'PENDING' }];
        }
        return [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }];
      },
      landlordApplication: {
        updateMany: async () => ({ count: 0 }),
      },
      user: {
        update: async () => {
          userUpdated = true;
        },
      },
      auditLog: {
        create: async () => {
          auditCreated = true;
        },
      },
      notification: {
        create: async () => {
          notificationCreated = true;
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(raceTxClient));

    await assert.rejects(
      () => approveLandlordVerification(APP_ID, ADMIN_USER.id),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'INVALID_APPLICATION_STATUS',
    );
    await assert.rejects(
      () => rejectLandlordVerification(APP_ID, ADMIN_USER.id, VALID_REASON),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 409 &&
        err.code === 'INVALID_APPLICATION_STATUS',
    );

    assert.equal(userUpdated, false);
    assert.equal(auditCreated, false);
    assert.equal(notificationCreated, false);
  });

  test('5. approve throws 409 APPLICANT_NOT_ELIGIBLE when applicant is LOCKED or already LANDLORD (no role upgrade, no AuditLog, no Notification)', async () => {
    for (const userRow of [
      { id: TENANT_USER.id, role: 'TENANT', account_status: 'LOCKED' },
      { id: TENANT_USER.id, role: 'LANDLORD', account_status: 'ACTIVE' },
    ]) {
      let appUpdated = false;
      let userUpdated = false;
      let auditCreated = false;
      let notificationCreated = false;

      const txClient = {
        $queryRaw: async (strings: TemplateStringsArray) => {
          const sql = strings.join(' ');
          if (sql.includes('FROM landlord_applications')) {
            return [{ id: APP_ID, user_id: TENANT_USER.id, status: 'PENDING' }];
          }
          return [userRow];
        },
        landlordApplication: {
          updateMany: async () => {
            appUpdated = true;
            return { count: 1 };
          },
        },
        user: {
          update: async () => {
            userUpdated = true;
          },
        },
        auditLog: {
          create: async () => {
            auditCreated = true;
          },
        },
        notification: {
          create: async () => {
            notificationCreated = true;
          },
        },
      };
      stub(prisma, '$transaction', async (callback: any) => callback(txClient));

      await assert.rejects(
        () => approveLandlordVerification(APP_ID, ADMIN_USER.id),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 409 &&
          err.code === 'APPLICANT_NOT_ELIGIBLE',
      );

      assert.equal(appUpdated, false);
      assert.equal(userUpdated, false);
      assert.equal(auditCreated, false);
      assert.equal(notificationCreated, false);
    }
  });
});

describe('HTTP Admin Landlord Verification Review Endpoints (LAND-06 & LAND-07)', () => {
  test('1. RBAC on PATCH /approve & PATCH /reject: 401, TENANT 403, LANDLORD 403, locked ADMIN 403', async () => {
    const requests = [
      { path: `/api/v1/admin/landlord-verifications/${APP_ID}/approve`, body: undefined },
      {
        path: `/api/v1/admin/landlord-verifications/${APP_ID}/reject`,
        body: JSON.stringify({ rejectionReason: VALID_REASON }),
      },
    ];

    for (const item of requests) {
      const headersBase: Record<string, string> = item.body
        ? { 'Content-Type': 'application/json' }
        : {};

      const unauthRes = await request(item.path, {
        method: 'PATCH',
        headers: headersBase,
        body: item.body,
      });
      assert.equal(unauthRes.response.status, 401);
      assert.equal(unauthRes.body.code, 'UNAUTHORIZED');

      stub(prisma.user, 'findUnique', async () => TENANT_USER);
      const tenantRes = await request(item.path, {
        method: 'PATCH',
        headers: { ...headersBase, Authorization: `Bearer ${signAccessToken(TENANT_USER.id)}` },
        body: item.body,
      });
      assert.equal(tenantRes.response.status, 403);
      assert.equal(tenantRes.body.code, 'FORBIDDEN');

      stub(prisma.user, 'findUnique', async () => LANDLORD_USER);
      const landlordRes = await request(item.path, {
        method: 'PATCH',
        headers: { ...headersBase, Authorization: `Bearer ${signAccessToken(LANDLORD_USER.id)}` },
        body: item.body,
      });
      assert.equal(landlordRes.response.status, 403);
      assert.equal(landlordRes.body.code, 'FORBIDDEN');

      stub(prisma.user, 'findUnique', async () => ({
        ...ADMIN_USER,
        accountStatus: 'LOCKED',
      }));
      const lockedAdminRes = await request(item.path, {
        method: 'PATCH',
        headers: { ...headersBase, Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
        body: item.body,
      });
      assert.equal(lockedAdminRes.response.status, 403);
      assert.equal(lockedAdminRes.body.code, 'ACCOUNT_LOCKED');
    }
  });

  test('2. Invalid UUID on /approve & /reject returns 400; invalid /reject body returns 400 VALIDATION_ERROR', async () => {
    stub(prisma.user, 'findUnique', async () => ADMIN_USER);
    const adminToken = signAccessToken(ADMIN_USER.id);

    const badUuidApprove = await request('/api/v1/admin/landlord-verifications/bad-id/approve', {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(badUuidApprove.response.status, 400);
    assert.equal(badUuidApprove.body.code, 'VALIDATION_ERROR');

    const badUuidReject = await request('/api/v1/admin/landlord-verifications/bad-id/reject', {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${adminToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ rejectionReason: VALID_REASON }),
    });
    assert.equal(badUuidReject.response.status, 400);
    assert.equal(badUuidReject.body.code, 'VALIDATION_ERROR');

    for (const invalidPayload of [
      {},
      { rejectionReason: 'Quá ngắn' },
      { rejectionReason: 'x'.repeat(1001) },
      { rejectionReason: VALID_REASON, unknownField: true },
    ]) {
      const res = await request(`/api/v1/admin/landlord-verifications/${APP_ID}/reject`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${adminToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(invalidPayload),
      });
      assert.equal(res.response.status, 400);
      assert.equal(res.body.code, 'VALIDATION_ERROR');
    }
  });

  test('6. Happy path PATCH /approve returns 200, updates status/reviewer/reviewedAt, upgrades User.role=LANDLORD, writes AuditLog & Notification', async () => {
    let capturedAppUpdate: any;
    let capturedUserUpdate: any;
    let capturedAuditLog: any;
    let capturedNotification: any;

    stub(prisma.user, 'findUnique', async () => ADMIN_USER);

    const txClient = {
      $queryRaw: async (strings: TemplateStringsArray) => {
        const sql = strings.join(' ');
        if (sql.includes('FROM landlord_applications')) {
          return [{ id: APP_ID, user_id: TENANT_USER.id, status: 'PENDING' }];
        }
        return [{ id: TENANT_USER.id, role: 'TENANT', account_status: 'ACTIVE' }];
      },
      landlordApplication: {
        updateMany: async (args: any) => {
          capturedAppUpdate = args;
          return { count: 1 };
        },
        findUnique: async () =>
          makeAdminRecord({
            status: LANDLORD_APPLICATION_STATUS.APPROVED,
            reviewedAt: capturedAppUpdate.data.reviewedAt,
            user: {
              id: TENANT_USER.id,
              fullName: TENANT_USER.fullName,
              email: 'tenant@rentmate.test',
              phone: '0901234567',
              role: 'LANDLORD',
              accountStatus: 'ACTIVE',
            },
            reviewer: {
              id: ADMIN_USER.id,
              fullName: ADMIN_USER.fullName,
            },
          }),
      },
      user: {
        update: async (args: any) => {
          capturedUserUpdate = args;
          return { id: TENANT_USER.id };
        },
      },
      auditLog: {
        create: async (args: any) => {
          capturedAuditLog = args;
          return { id: 'audit-1' };
        },
      },
      notification: {
        create: async (args: any) => {
          capturedNotification = args;
          return { id: 'notif-1' };
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));

    const { response, body } = await request(
      `/api/v1/admin/landlord-verifications/${APP_ID}/approve`,
      {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}` },
      },
    );

    assert.equal(response.status, 200);
    assert.equal(capturedAppUpdate.where.id, APP_ID);
    assert.equal(capturedAppUpdate.where.status, LANDLORD_APPLICATION_STATUS.PENDING);
    assert.equal(capturedAppUpdate.data.status, LANDLORD_APPLICATION_STATUS.APPROVED);
    assert.equal(capturedAppUpdate.data.reviewerId, ADMIN_USER.id);
    assert.ok(capturedAppUpdate.data.reviewedAt instanceof Date);

    assert.deepEqual(capturedUserUpdate.where, { id: TENANT_USER.id });
    assert.deepEqual(capturedUserUpdate.data, { role: 'LANDLORD' });

    assert.equal(capturedAuditLog.data.actorId, ADMIN_USER.id);
    assert.equal(capturedAuditLog.data.entityType, 'LandlordApplication');
    assert.equal(capturedAuditLog.data.entityId, APP_ID);
    assert.equal(capturedAuditLog.data.action, 'LANDLORD_VERIFICATION_APPROVED');
    assert.deepEqual(capturedAuditLog.data.oldData, {
      status: LANDLORD_APPLICATION_STATUS.PENDING,
      userRole: 'TENANT',
    });
    assert.equal(capturedAuditLog.data.newData.status, LANDLORD_APPLICATION_STATUS.APPROVED);
    assert.equal(capturedAuditLog.data.newData.userRole, 'LANDLORD');

    assert.equal(capturedNotification.data.recipientId, TENANT_USER.id);
    assert.equal(
      capturedNotification.data.eventType,
      NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_APPROVED,
    );
    assert.equal(capturedNotification.data.payload.actionUrl, '/landlord/properties');

    assert.equal(body.status, 'APPROVED');
    assert.equal(body.applicant.role, 'LANDLORD');
    assert.deepEqual(body.reviewer, { id: ADMIN_USER.id, fullName: ADMIN_USER.fullName });
  });

  test('7. Happy path PATCH /reject returns 200, updates status/reviewer/rejectionReason, keeps User.role=TENANT, writes AuditLog & Notification with rejectionReason', async () => {
    let capturedAppUpdate: any;
    let userUpdated = false;
    let capturedAuditLog: any;
    let capturedNotification: any;

    stub(prisma.user, 'findUnique', async () => ADMIN_USER);

    const txClient = {
      $queryRaw: async () => [{ id: APP_ID, user_id: TENANT_USER.id, status: 'PENDING' }],
      landlordApplication: {
        updateMany: async (args: any) => {
          capturedAppUpdate = args;
          return { count: 1 };
        },
        findUnique: async () =>
          makeAdminRecord({
            status: LANDLORD_APPLICATION_STATUS.REJECTED,
            rejectionReason: VALID_REASON,
            reviewedAt: capturedAppUpdate.data.reviewedAt,
            reviewer: {
              id: ADMIN_USER.id,
              fullName: ADMIN_USER.fullName,
            },
          }),
      },
      user: {
        update: async () => {
          userUpdated = true;
          return { id: TENANT_USER.id };
        },
      },
      auditLog: {
        create: async (args: any) => {
          capturedAuditLog = args;
          return { id: 'audit-2' };
        },
      },
      notification: {
        create: async (args: any) => {
          capturedNotification = args;
          return { id: 'notif-2' };
        },
      },
    };
    stub(prisma, '$transaction', async (callback: any) => callback(txClient));

    const { response, body } = await request(
      `/api/v1/admin/landlord-verifications/${APP_ID}/reject`,
      {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${signAccessToken(ADMIN_USER.id)}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ rejectionReason: `  ${VALID_REASON}  ` }),
      },
    );

    assert.equal(response.status, 200);
    assert.equal(userUpdated, false);
    assert.equal(capturedAppUpdate.data.status, LANDLORD_APPLICATION_STATUS.REJECTED);
    assert.equal(capturedAppUpdate.data.reviewerId, ADMIN_USER.id);
    assert.equal(capturedAppUpdate.data.rejectionReason, VALID_REASON);

    assert.equal(capturedAuditLog.data.action, 'LANDLORD_VERIFICATION_REJECTED');
    assert.equal(capturedAuditLog.data.newData.rejectionReason, VALID_REASON);

    assert.equal(capturedNotification.data.recipientId, TENANT_USER.id);
    assert.equal(
      capturedNotification.data.eventType,
      NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_REJECTED,
    );
    assert.equal(capturedNotification.data.payload.rejectionReason, VALID_REASON);
    assert.match(capturedNotification.data.payload.content, new RegExp(VALID_REASON));

    assert.equal(body.status, 'REJECTED');
    assert.equal(body.rejectionReason, VALID_REASON);
    assert.equal(body.applicant.role, 'TENANT');
    assert.deepEqual(body.reviewer, { id: ADMIN_USER.id, fullName: ADMIN_USER.fullName });
  });
});
