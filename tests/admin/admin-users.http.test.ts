import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import express from 'express';
import { ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE } from '../../src/common/constants/admin-complaint.constants';
import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { adminRouter } from '../../src/modules/admin/admin.routes';
import { AdminService } from '../../src/modules/admin/admin.service';
import type {
  AdminUserDTO,
  AdminUserSummaryDTO,
} from '../../src/modules/admin/admin.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const ADMIN_ACTIVE = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Admin Active',
};

const ADMIN_LOCKED = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'ADMIN',
  accountStatus: 'LOCKED',
  fullName: 'Admin Locked',
};

const TENANT_ACTIVE = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Tenant Active',
};

const LANDLORD_ACTIVE = {
  id: '44444444-4444-4444-8444-444444444444',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  fullName: 'Landlord Active',
};

const TARGET_USER_ID = '55555555-5555-4555-8555-555555555555';
const COMPLAINT_ID = '66666666-6666-4666-8666-666666666666';

const SAMPLE_USER_SUMMARY_DTO: AdminUserSummaryDTO = {
  id: TARGET_USER_ID,
  fullName: 'Nguyen Van A',
  email: 'vana@example.com',
  phone: '0901234567',
  role: 'TENANT',
  accountStatus: 'INACTIVE',
  avatarUrl: null,
  hasBadDebt: false,
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
};

const SAMPLE_USER_DTO: AdminUserDTO = {
  id: TARGET_USER_ID,
  fullName: 'Nguyen Van A',
  email: 'vana@example.com',
  phone: '0901234567',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  avatarUrl: null,
  dateOfBirth: '2000-01-15',
  address: 'TP.HCM',
  idCardNumber: '********1234',
  idCardIssuedDate: null,
  idCardIssuedPlace: null,
  hasBadDebt: false,
  createdAt: '2026-01-01T10:00:00.000Z',
  updatedAt: '2026-01-01T10:00:00.000Z',
};

const undoList: Array<() => void> = [];

afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stub<T extends Record<string, unknown>, K extends keyof T>(
  target: T,
  key: K,
  impl: T[K],
): void {
  const original = target[key];
  target[key] = impl;
  undoList.push(() => {
    target[key] = original;
  });
}

function stubAuthUsers(): void {
  const usersById = new Map([
    [ADMIN_ACTIVE.id, ADMIN_ACTIVE],
    [ADMIN_LOCKED.id, ADMIN_LOCKED],
    [TENANT_ACTIVE.id, TENANT_ACTIVE],
    [LANDLORD_ACTIVE.id, LANDLORD_ACTIVE],
  ]);

  stub(prisma.user as unknown as Record<string, unknown>, 'findUnique', (async ({ where }: { where?: { id?: string } }) => {
    return (where?.id ? usersById.get(where.id) : undefined) ?? null;
  }) as unknown);
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(adminRouter);
  app.use(errorHandler);
  return app;
}

async function withServer<T>(work: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(createTestApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  try {
    return await work(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function bearer(userId: string): HeadersInit {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

function assertNoPasswordHashInText(text: string): void {
  assert.equal(text.includes('passwordHash'), false);
  assert.equal(text.includes('password_hash'), false);
}

describe('Admin Users HTTP API Tests', () => {
  test('enforces 401 UNAUTHORIZED, 403 FORBIDDEN for TENANT/LANDLORD, and 403 ACCOUNT_LOCKED for locked admin', async () => {
    stubAuthUsers();

    await withServer(async (baseUrl) => {
      const noAuth = await fetch(`${baseUrl}/api/v1/admin/users`);
      assert.equal(noAuth.status, 401);

      const tenantRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
        headers: bearer(TENANT_ACTIVE.id),
      });
      assert.equal(tenantRes.status, 403);
      const tenantBody = (await tenantRes.json()) as { code: string };
      assert.equal(tenantBody.code, 'FORBIDDEN');

      const landlordRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
        headers: bearer(LANDLORD_ACTIVE.id),
      });
      assert.equal(landlordRes.status, 403);
      const landlordBody = (await landlordRes.json()) as { code: string };
      assert.equal(landlordBody.code, 'FORBIDDEN');

      const lockedAdminRes = await fetch(`${baseUrl}/api/v1/admin/users`, {
        headers: bearer(ADMIN_LOCKED.id),
      });
      assert.equal(lockedAdminRes.status, 403);
      const lockedAdminBody = (await lockedAdminRes.json()) as { code: string };
      assert.equal(lockedAdminBody.code, 'ACCOUNT_LOCKED');
    });
  });

  test('GET /api/v1/admin/users returns 200 with summary items (no PII), accepts INACTIVE, rejects PENDING_VERIFICATION and invalid limit', async () => {
    stubAuthUsers();
    stub(AdminService, 'listUsers', async () => ({
      items: [SAMPLE_USER_SUMMARY_DTO],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    }));

    await withServer(async (baseUrl) => {
      const okRes = await fetch(
        `${baseUrl}/api/v1/admin/users?role=TENANT&accountStatus=INACTIVE&hasBadDebt=false&keyword=Nguyen&page=1&limit=20`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assertNoPasswordHashInText(rawText);
      for (const forbiddenKey of [
        'idCardNumber',
        'idCardIssuedDate',
        'idCardIssuedPlace',
        'dateOfBirth',
        'address',
      ]) {
        assert.equal(rawText.includes(forbiddenKey), false);
      }
      const body = JSON.parse(rawText) as {
        items: AdminUserSummaryDTO[];
        pagination: { total: number };
      };
      assert.equal(body.items.length, 1);
      assert.equal(body.items[0]?.accountStatus, 'INACTIVE');
      assert.equal(body.pagination.total, 1);

      const legacyStatusRes = await fetch(
        `${baseUrl}/api/v1/admin/users?accountStatus=PENDING_VERIFICATION`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(legacyStatusRes.status, 400);
      const legacyBody = (await legacyStatusRes.json()) as { code: string };
      assert.equal(legacyBody.code, 'VALIDATION_ERROR');

      const badRes = await fetch(`${baseUrl}/api/v1/admin/users?limit=500`, {
        headers: bearer(ADMIN_ACTIVE.id),
      });
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { code: string };
      assert.equal(badBody.code, 'VALIDATION_ERROR');
    });
  });

  test('GET /api/v1/admin/users/:userId returns 200 with masked idCardNumber and maps 404 NOT_FOUND', async () => {
    stubAuthUsers();
    stub(AdminService, 'getUserDetail', async (userId) => {
      if (userId !== TARGET_USER_ID) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
      }
      return {
        user: SAMPLE_USER_DTO,
        stats: {
          propertyCount: 0,
          contractCount: 1,
          activeContractCount: 1,
          complaintsFiledCount: 0,
          complaintsAgainstCount: 0,
        },
      };
    });

    await withServer(async (baseUrl) => {
      const okRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}`, {
        headers: bearer(ADMIN_ACTIVE.id),
      });
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assertNoPasswordHashInText(rawText);
      const body = JSON.parse(rawText) as { user: AdminUserDTO };
      assert.equal(body.user.idCardNumber, '********1234');

      const notFoundRes = await fetch(
        `${baseUrl}/api/v1/admin/users/77777777-7777-4777-8777-777777777777`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(notFoundRes.status, 404);
    });
  });

  test('PATCH /api/v1/admin/users/:userId/lock validates body and returns 200, 400, 403, 409, 422', async () => {
    stubAuthUsers();
    stub(AdminService, 'lockUser', async (userId) => {
      if (userId === ADMIN_ACTIVE.id) {
        throw new ApiError(422, 'CANNOT_LOCK_SELF', 'Không thể tự khóa tài khoản');
      }
      if (userId === ADMIN_LOCKED.id) {
        throw new ApiError(403, 'CANNOT_LOCK_ADMIN', 'Không thể khóa admin');
      }
      if (userId === LANDLORD_ACTIVE.id) {
        throw new ApiError(409, 'USER_ALREADY_LOCKED', 'Tài khoản đã bị khóa');
      }
      return {
        user: { ...SAMPLE_USER_DTO, accountStatus: 'LOCKED' },
        revokedSessionsCount: 2,
      };
    });

    await withServer(async (baseUrl) => {
      const badRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'abc' }),
      });
      assert.equal(badRes.status, 400);

      const selfRes = await fetch(`${baseUrl}/api/v1/admin/users/${ADMIN_ACTIVE.id}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Valid reason length' }),
      });
      assert.equal(selfRes.status, 422);

      const adminRes = await fetch(`${baseUrl}/api/v1/admin/users/${ADMIN_LOCKED.id}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Valid reason length' }),
      });
      assert.equal(adminRes.status, 403);

      const conflictRes = await fetch(`${baseUrl}/api/v1/admin/users/${LANDLORD_ACTIVE.id}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Valid reason length' }),
      });
      assert.equal(conflictRes.status, 409);

      const okRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Vi phạm quy định hệ thống' }),
      });
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assertNoPasswordHashInText(rawText);
      const okBody = JSON.parse(rawText) as { user: AdminUserDTO; revokedSessionsCount: number };
      assert.equal(okBody.user.accountStatus, 'LOCKED');
      assert.equal(okBody.revokedSessionsCount, 2);
    });
  });

  test('PATCH /api/v1/admin/users/:userId/unlock returns 200 and 409', async () => {
    stubAuthUsers();
    stub(AdminService, 'unlockUser', async (userId) => {
      if (userId === TENANT_ACTIVE.id) {
        throw new ApiError(409, 'USER_NOT_LOCKED', 'Tài khoản không bị khóa');
      }
      return { user: { ...SAMPLE_USER_DTO, accountStatus: 'ACTIVE' } };
    });

    await withServer(async (baseUrl) => {
      const conflictRes = await fetch(`${baseUrl}/api/v1/admin/users/${TENANT_ACTIVE.id}/unlock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(conflictRes.status, 409);

      const okRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}/unlock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Đã xác minh' }),
      });
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assertNoPasswordHashInText(rawText);
    });
  });

  test('POST /api/v1/admin/users/:userId/warnings returns 201 and 400/404', async () => {
    stubAuthUsers();
    stub(AdminService, 'warnUser', async (userId, input) => {
      if (userId !== TARGET_USER_ID) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
      }
      return {
        notification: {
          id: '88888888-8888-4888-8888-888888888888',
          recipientId: userId,
          title: 'Cảnh báo từ quản trị viên',
          eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ADMIN_WARNING,
          payload: { message: input.message, relatedComplaintId: input.relatedComplaintId },
          isRead: false,
          createdAt: '2026-01-05T12:00:00.000Z',
        },
        userId,
        message: input.message,
        relatedComplaintId: input.relatedComplaintId ?? null,
      };
    });

    await withServer(async (baseUrl) => {
      const badRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}/warnings`, {
        method: 'POST',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: 'hi' }),
      });
      assert.equal(badRes.status, 400);

      const okRes = await fetch(`${baseUrl}/api/v1/admin/users/${TARGET_USER_ID}/warnings`, {
        method: 'POST',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({
          message: 'Vui lòng phản hồi khiếu nại đúng hạn',
          relatedComplaintId: COMPLAINT_ID,
        }),
      });
      assert.equal(okRes.status, 201);
      const rawText = await okRes.text();
      assertNoPasswordHashInText(rawText);
      const okBody = JSON.parse(rawText) as { userId: string; relatedComplaintId: string };
      assert.equal(okBody.userId, TARGET_USER_ID);
      assert.equal(okBody.relatedComplaintId, COMPLAINT_ID);
    });
  });
});
