import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import {
  ADMIN_AUDIT_ACTOR_SELECT,
  AdminRepository,
} from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import type { AdminAuditLogRow } from '../../src/modules/admin/admin.types';
import { validateListAdminAuditLogsQuery } from '../../src/modules/admin/admin.validation';

const LOG_ID = '11111111-1111-4111-8111-111111111111';
const ACTOR_ID = '22222222-2222-4222-8222-222222222222';
const ENTITY_ID = '33333333-3333-4333-8333-333333333333';

function makeAuditLogRow(overrides: Partial<AdminAuditLogRow> = {}): AdminAuditLogRow {
  return {
    id: LOG_ID,
    actorId: ACTOR_ID,
    entityType: 'USER',
    entityId: ENTITY_ID,
    action: 'USER_LOCKED',
    oldData: { accountStatus: 'ACTIVE' },
    newData: { accountStatus: 'LOCKED', reason: 'Vi phạm' },
    createdAt: new Date('2026-03-01T12:00:00.000Z'),
    actor: {
      id: ACTOR_ID,
      fullName: 'Root Admin',
      email: 'admin@example.com',
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  };
}

function assertNoPasswordHash(obj: unknown): void {
  const serialized = JSON.stringify(obj);
  assert.equal(serialized.includes('passwordHash'), false);
  assert.equal(serialized.includes('password_hash'), false);
}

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

describe('AdminService - Immutable AuditLog Read APIs', () => {
  test('ADMIN_AUDIT_ACTOR_SELECT never includes passwordHash', () => {
    assert.equal('passwordHash' in ADMIN_AUDIT_ACTOR_SELECT, false);
  });

  test('validateListAdminAuditLogsQuery normalizes date-only to end-of-day and rejects from > to', () => {
    const parsed = validateListAdminAuditLogsQuery({
      entityType: 'user',
      entityId: ENTITY_ID,
      action: 'user_locked',
      actorId: ACTOR_ID,
      from: '2026-03-01',
      to: '2026-03-05',
      page: '2',
      limit: '50',
    });

    assert.equal(parsed.entityType, 'user');
    assert.equal(parsed.action, 'user_locked');
    assert.equal(parsed.from?.toISOString(), '2026-03-01T00:00:00.000Z');
    assert.equal(parsed.to?.toISOString(), '2026-03-05T23:59:59.999Z');
    assert.equal(parsed.page, 2);
    assert.equal(parsed.limit, 50);

    const isoParsed = validateListAdminAuditLogsQuery({
      from: '2026-03-01T08:30:00.000Z',
      to: '2026-03-01T18:30:00.000Z',
    });
    assert.equal(isoParsed.from?.toISOString(), '2026-03-01T08:30:00.000Z');
    assert.equal(isoParsed.to?.toISOString(), '2026-03-01T18:30:00.000Z');

    assert.throws(
      () =>
        validateListAdminAuditLogsQuery({
          from: '2026-03-10',
          to: '2026-03-05',
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () =>
        validateListAdminAuditLogsQuery({
          from: '2026-02-30T10:00:00Z',
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });

  test('listAuditLogs returns mapped logs with pagination and zero passwordHash', async () => {
    let capturedQuery: unknown = null;
    stub(AdminRepository, 'listAuditLogs', async (query) => {
      capturedQuery = query;
      return {
        rows: [makeAuditLogRow()],
        total: 1,
      };
    });

    const query = validateListAdminAuditLogsQuery({
      entityType: 'User',
      action: 'USER_LOCKED',
      page: '1',
      limit: '20',
    });
    const result = await AdminService.listAuditLogs(query);

    assert.deepEqual(capturedQuery, query);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0]?.id, LOG_ID);
    assert.equal(result.items[0]?.actor?.email, 'admin@example.com');
    assert.deepEqual(result.pagination, {
      page: 1,
      limit: 20,
      total: 1,
      totalPages: 1,
    });
    assertNoPasswordHash(result);
  });

  test('getAuditLogDetail returns full oldData, newData, actor without passwordHash, and 404 when missing', async () => {
    stub(AdminRepository, 'findAuditLogById', async (logId) =>
      logId === LOG_ID ? makeAuditLogRow() : null,
    );

    const detail = await AdminService.getAuditLogDetail(LOG_ID);
    assert.equal(detail.id, LOG_ID);
    assert.deepEqual(detail.oldData, { accountStatus: 'ACTIVE' });
    assert.deepEqual(detail.newData, { accountStatus: 'LOCKED', reason: 'Vi phạm' });
    assert.equal(detail.actor?.fullName, 'Root Admin');
    assertNoPasswordHash(detail);

    await assert.rejects(
      () => AdminService.getAuditLogDetail('44444444-4444-4444-8444-444444444444'),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
  });
});
