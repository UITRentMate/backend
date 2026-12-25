import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { AdminService } from '../../src/modules/admin/admin.service';
import type { AdminAuditLogDTO } from '../../src/modules/admin/admin.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const ADMIN_ACTIVE = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Admin Active',
};

const TENANT_ACTIVE = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Tenant Active',
};

const LOG_ID = '22222222-2222-4222-8222-222222222222';
const NOT_FOUND_LOG_ID = '44444444-4444-4444-8444-444444444444';

const SAMPLE_AUDIT_LOG_DTO: AdminAuditLogDTO = {
  id: LOG_ID,
  actorId: ADMIN_ACTIVE.id,
  actor: {
    id: ADMIN_ACTIVE.id,
    fullName: ADMIN_ACTIVE.fullName,
    email: 'admin@example.com',
    role: 'ADMIN',
    accountStatus: 'ACTIVE',
  },
  entityType: 'USER',
  entityId: '55555555-5555-4555-8555-555555555555',
  action: 'USER_LOCKED',
  oldData: { accountStatus: 'ACTIVE' },
  newData: { accountStatus: 'LOCKED', reason: 'Vi phạm' },
  createdAt: '2026-03-01T12:00:00.000Z',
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
    [TENANT_ACTIVE.id, TENANT_ACTIVE],
  ]);

  stub(
    prisma.user as unknown as Record<string, unknown>,
    'findUnique',
    (async ({ where }: { where?: { id?: string } }) => {
      return (where?.id ? usersById.get(where.id) : undefined) ?? null;
    }) as unknown,
  );
}

async function withAppServer<T>(work: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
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

describe('Admin AuditLog HTTP API & App Mount Tests', () => {
  test('mounted app serves /health and /api/v1/admin/audit-logs with 403 for non-admin, 400 on bad range, 200 on valid query', async () => {
    stubAuthUsers();
    stub(AdminService, 'listAuditLogs', async () => ({
      items: [SAMPLE_AUDIT_LOG_DTO],
      pagination: { page: 1, limit: 20, total: 1, totalPages: 1 },
    }));

    await withAppServer(async (baseUrl) => {
      const healthRes = await fetch(`${baseUrl}/health`);
      assert.equal(healthRes.status, 200);

      const forbiddenRes = await fetch(`${baseUrl}/api/v1/admin/audit-logs`, {
        headers: bearer(TENANT_ACTIVE.id),
      });
      assert.equal(forbiddenRes.status, 403);

      const badRangeRes = await fetch(
        `${baseUrl}/api/v1/admin/audit-logs?from=2026-03-10&to=2026-03-01`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(badRangeRes.status, 400);

      const okRes = await fetch(
        `${baseUrl}/api/v1/admin/audit-logs?entityType=user&from=2026-03-01&to=2026-03-05`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(okRes.status, 200);
      const rawText = await okRes.text();
      assert.equal(rawText.includes('passwordHash'), false);
      const okBody = JSON.parse(rawText) as { items: AdminAuditLogDTO[] };
      assert.equal(okBody.items.length, 1);
      assert.equal(okBody.items[0]?.id, LOG_ID);
    });
  });

  test('GET /api/v1/admin/audit-logs/:logId returns 200 and 404', async () => {
    stubAuthUsers();
    stub(AdminService, 'getAuditLogDetail', async (logId) => {
      if (logId !== LOG_ID) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy bản ghi nhật ký');
      }
      return SAMPLE_AUDIT_LOG_DTO;
    });

    await withAppServer(async (baseUrl) => {
      const okRes = await fetch(`${baseUrl}/api/v1/admin/audit-logs/${LOG_ID}`, {
        headers: bearer(ADMIN_ACTIVE.id),
      });
      assert.equal(okRes.status, 200);
      const body = (await okRes.json()) as AdminAuditLogDTO;
      assert.equal(body.id, LOG_ID);

      const notFoundRes = await fetch(
        `${baseUrl}/api/v1/admin/audit-logs/${NOT_FOUND_LOG_ID}`,
        { headers: bearer(ADMIN_ACTIVE.id) },
      );
      assert.equal(notFoundRes.status, 404);
    });
  });

  test('BR-23 immutability: PUT, PATCH, and DELETE on /api/v1/admin/audit-logs/:logId return 404', async () => {
    stubAuthUsers();

    await withAppServer(async (baseUrl) => {
      for (const method of ['PUT', 'PATCH', 'DELETE'] as const) {
        const res = await fetch(`${baseUrl}/api/v1/admin/audit-logs/${LOG_ID}`, {
          method,
          headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
          body: method === 'DELETE' ? undefined : JSON.stringify({ action: 'TAMPER' }),
        });
        assert.equal(res.status, 404, `${method} must not be registered on audit-logs`);
      }
    });
  });
});
