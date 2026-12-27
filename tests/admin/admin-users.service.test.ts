import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
} from '../../src/common/constants/admin-complaint.constants';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import {
  ADMIN_USER_SELECT,
  ADMIN_USER_SUMMARY_SELECT,
  AdminRepository,
} from '../../src/modules/admin/admin.repository';
import {
  AdminService,
  maskIdCardNumber,
} from '../../src/modules/admin/admin.service';
import type {
  AdminNotificationRow,
  AdminUserOverviewStatsDTO,
  AdminUserRow,
  AdminUserSummaryRow,
} from '../../src/modules/admin/admin.types';
import { validateListAdminUsersQuery } from '../../src/modules/admin/admin.validation';

const ADMIN_ACTOR: CurrentUser = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Root Admin',
};

const TARGET_USER_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const COMPLAINT_ID = '44444444-4444-4444-8444-444444444444';

function makeUserRow(overrides: Partial<AdminUserRow> = {}): AdminUserRow {
  return {
    id: TARGET_USER_ID,
    fullName: 'Nguyen Van A',
    email: 'vana@example.com',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    avatarUrl: null,
    dateOfBirth: new Date('2000-01-15T00:00:00.000Z'),
    address: 'TP.HCM',
    idCardNumber: '079200001234',
    idCardIssuedDate: new Date('2021-05-20T00:00:00.000Z'),
    idCardIssuedPlace: 'CCS QLHC',
    hasBadDebt: false,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    updatedAt: new Date('2026-01-02T10:00:00.000Z'),
    ...overrides,
  };
}

function makeUserSummaryRow(
  overrides: Partial<AdminUserSummaryRow> = {},
): AdminUserSummaryRow {
  return {
    id: TARGET_USER_ID,
    fullName: 'Nguyen Van A',
    email: 'vana@example.com',
    phone: '0901234567',
    role: 'TENANT',
    accountStatus: 'ACTIVE',
    avatarUrl: null,
    hasBadDebt: false,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    updatedAt: new Date('2026-01-02T10:00:00.000Z'),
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

function stubRepo<K extends keyof typeof AdminRepository>(
  key: K,
  impl: (typeof AdminRepository)[K],
): void {
  const original = AdminRepository[key];
  (AdminRepository as Record<string, unknown>)[key] = impl;
  undoList.push(() => {
    (AdminRepository as Record<string, unknown>)[key] = original;
  });
}

describe('AdminService - User Management', () => {
  test('ADMIN_USER_SELECT and ADMIN_USER_SUMMARY_SELECT never include passwordHash or sensitive list PII', () => {
    assert.equal('passwordHash' in ADMIN_USER_SELECT, false);
    assert.equal('passwordHash' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('avatarCloudinaryPublicId' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('idCardNumber' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('idCardIssuedDate' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('idCardIssuedPlace' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('dateOfBirth' in ADMIN_USER_SUMMARY_SELECT, false);
    assert.equal('address' in ADMIN_USER_SUMMARY_SELECT, false);
  });

  test('maskIdCardNumber masks all characters except last 4', () => {
    assert.equal(maskIdCardNumber(null), null);
    assert.equal(maskIdCardNumber('   '), null);
    assert.equal(maskIdCardNumber('12'), '**');
    assert.equal(maskIdCardNumber('1234'), '****');
    assert.equal(maskIdCardNumber('079099001234'), '********1234');
  });

  test('validateListAdminUsersQuery accepts INACTIVE and rejects PENDING_VERIFICATION', () => {
    const valid = validateListAdminUsersQuery({ accountStatus: 'INACTIVE' });
    assert.equal(valid.accountStatus, 'INACTIVE');

    assert.throws(
      () => validateListAdminUsersQuery({ accountStatus: 'PENDING_VERIFICATION' }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });

  test('listUsers passes filters and pagination and returns summary items without PII or passwordHash', async () => {
    let capturedQuery: unknown = null;
    stubRepo('listUsers', async (query) => {
      capturedQuery = query;
      return {
        rows: [
          makeUserSummaryRow({ hasBadDebt: true }),
          makeUserSummaryRow({
            id: '55555555-5555-4555-8555-555555555555',
            fullName: 'Tran Thi B',
          }),
        ],
        total: 5,
      };
    });

    const result = await AdminService.listUsers({
      role: 'TENANT',
      accountStatus: 'INACTIVE',
      hasBadDebt: true,
      keyword: 'Nguyen',
      page: 2,
      limit: 2,
    });

    assert.deepEqual(capturedQuery, {
      role: 'TENANT',
      accountStatus: 'INACTIVE',
      hasBadDebt: true,
      keyword: 'Nguyen',
      page: 2,
      limit: 2,
    });
    assert.equal(result.items.length, 2);
    assert.deepEqual(result.pagination, {
      page: 2,
      limit: 2,
      total: 5,
      totalPages: 3,
    });
    const firstItem = result.items[0] as unknown as Record<string, unknown>;
    assert.equal('idCardNumber' in firstItem, false);
    assert.equal('idCardIssuedDate' in firstItem, false);
    assert.equal('idCardIssuedPlace' in firstItem, false);
    assert.equal('dateOfBirth' in firstItem, false);
    assert.equal('address' in firstItem, false);
    assertNoPasswordHash(result);
  });

  test('getUserDetail returns user with masked idCardNumber and overview stats without passwordHash', async () => {
    const stats: AdminUserOverviewStatsDTO = {
      propertyCount: 2,
      contractCount: 4,
      activeContractCount: 1,
      complaintsFiledCount: 3,
      complaintsAgainstCount: 1,
    };

    stubRepo('findUserById', async () => makeUserRow({ role: 'LANDLORD' }));
    stubRepo('getUserOverviewStats', async () => stats);
    stubRepo('findLatestLandlordApplicationId', async () => null);

    const result = await AdminService.getUserDetail(TARGET_USER_ID);
    assert.equal(result.user.id, TARGET_USER_ID);
    assert.equal(result.user.idCardNumber, '********1234');
    assert.deepEqual(result.stats, stats);
    assert.equal(result.latestLandlordApplicationId, null);
    assertNoPasswordHash(result);
  });

  test('getUserDetail throws 404 NOT_FOUND when user does not exist', async () => {
    stubRepo('findUserById', async () => null);

    await assert.rejects(
      () => AdminService.getUserDetail(TARGET_USER_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
  });

  test('lockUser blocks self-lock with 422 CANNOT_LOCK_SELF', async () => {
    await assert.rejects(
      () => AdminService.lockUser(ADMIN_ACTOR.id, { reason: 'Self lock test' }, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 422 && err.code === 'CANNOT_LOCK_SELF',
    );
  });

  test('lockUser blocks locking another ADMIN with 403 CANNOT_LOCK_ADMIN', async () => {
    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('lockUserRowForUpdate', async () => undefined);
    stubRepo('findUserById', async () => makeUserRow({ id: OTHER_ADMIN_ID, role: 'ADMIN' }));

    await assert.rejects(
      () => AdminService.lockUser(OTHER_ADMIN_ID, { reason: 'Locking admin' }, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 403 && err.code === 'CANNOT_LOCK_ADMIN',
    );
  });

  test('lockUser blocks already LOCKED user with 409 USER_ALREADY_LOCKED', async () => {
    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('lockUserRowForUpdate', async () => undefined);
    stubRepo('findUserById', async () => makeUserRow({ accountStatus: 'LOCKED' }));

    await assert.rejects(
      () => AdminService.lockUser(TARGET_USER_ID, { reason: 'Already locked' }, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'USER_ALREADY_LOCKED',
    );
  });

  test('lockUser locks user, revokes sessions, writes AuditLog USER_LOCKED and Notification ACCOUNT_LOCKED', async () => {
    const auditCalls: unknown[] = [];
    const notifCalls: unknown[] = [];
    let rowLocked = false;

    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('lockUserRowForUpdate', async () => {
      rowLocked = true;
    });
    stubRepo('findUserById', async () => makeUserRow({ accountStatus: 'ACTIVE' }));
    stubRepo('updateUserAccountStatus', async (_db, userId, accountStatus) =>
      makeUserRow({ id: userId, accountStatus }),
    );
    stubRepo('revokeActiveRefreshSessions', async () => 3);
    stubRepo('createAuditLog', async (_db, input) => {
      auditCalls.push(input);
      return {} as never;
    });
    stubRepo('createNotification', async (_db, input) => {
      notifCalls.push(input);
      return {} as never;
    });

    const result = await AdminService.lockUser(
      TARGET_USER_ID,
      { reason: 'Vi phạm nội quy nghiêm trọng' },
      ADMIN_ACTOR,
    );

    assert.equal(rowLocked, true);
    assert.equal(result.user.accountStatus, 'LOCKED');
    assert.equal(result.revokedSessionsCount, 3);
    assertNoPasswordHash(result);

    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      actorId: ADMIN_ACTOR.id,
      entityType: AUDIT_ENTITY_TYPE.USER,
      entityId: TARGET_USER_ID,
      action: AUDIT_ACTION.USER_LOCKED,
      oldData: { accountStatus: 'ACTIVE' },
      newData: {
        accountStatus: 'LOCKED',
        reason: 'Vi phạm nội quy nghiêm trọng',
        revokedSessionsCount: 3,
      },
    });

    assert.equal(notifCalls.length, 1);
    assert.deepEqual(notifCalls[0], {
      recipientId: TARGET_USER_ID,
      title: 'Tài khoản của bạn đã bị khóa',
      eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ACCOUNT_LOCKED,
      payload: {
        content: 'Tài khoản của bạn đã bị quản trị viên khóa. Lý do: Vi phạm nội quy nghiêm trọng',
        relatedEntityType: AUDIT_ENTITY_TYPE.USER,
        relatedEntityId: TARGET_USER_ID,
        reason: 'Vi phạm nội quy nghiêm trọng',
      },
    });
  });

  test('unlockUser blocks non-LOCKED user with 409 USER_NOT_LOCKED', async () => {
    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('lockUserRowForUpdate', async () => undefined);
    stubRepo('findUserById', async () => makeUserRow({ accountStatus: 'ACTIVE' }));

    await assert.rejects(
      () => AdminService.unlockUser(TARGET_USER_ID, { reason: 'Unlock attempt' }, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'USER_NOT_LOCKED',
    );
  });

  test('unlockUser transitions LOCKED -> ACTIVE and writes AuditLog USER_UNLOCKED + Notification ACCOUNT_UNLOCKED', async () => {
    const auditCalls: unknown[] = [];
    const notifCalls: unknown[] = [];

    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('lockUserRowForUpdate', async () => undefined);
    stubRepo('findUserById', async () => makeUserRow({ accountStatus: 'LOCKED' }));
    stubRepo('updateUserAccountStatus', async (_db, userId, accountStatus) =>
      makeUserRow({ id: userId, accountStatus }),
    );
    stubRepo('createAuditLog', async (_db, input) => {
      auditCalls.push(input);
      return {} as never;
    });
    stubRepo('createNotification', async (_db, input) => {
      notifCalls.push(input);
      return {} as never;
    });

    const result = await AdminService.unlockUser(
      TARGET_USER_ID,
      { reason: 'Đã xác minh lại thông tin' },
      ADMIN_ACTOR,
    );

    assert.equal(result.user.accountStatus, 'ACTIVE');
    assertNoPasswordHash(result);

    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      actorId: ADMIN_ACTOR.id,
      entityType: AUDIT_ENTITY_TYPE.USER,
      entityId: TARGET_USER_ID,
      action: AUDIT_ACTION.USER_UNLOCKED,
      oldData: { accountStatus: 'LOCKED' },
      newData: { accountStatus: 'ACTIVE', reason: 'Đã xác minh lại thông tin' },
    });

    assert.equal(notifCalls.length, 1);
    assert.deepEqual(notifCalls[0], {
      recipientId: TARGET_USER_ID,
      title: 'Tài khoản của bạn đã được mở khóa',
      eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ACCOUNT_UNLOCKED,
      payload: {
        content: 'Tài khoản của bạn đã được mở khóa. Ghi chú: Đã xác minh lại thông tin',
        relatedEntityType: AUDIT_ENTITY_TYPE.USER,
        relatedEntityId: TARGET_USER_ID,
        reason: 'Đã xác minh lại thông tin',
      },
    });
  });

  test('warnUser throws 404 when user or relatedComplaintId is missing', async () => {
    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('findUserById', async () => null);

    await assert.rejects(
      () => AdminService.warnUser(TARGET_USER_ID, { message: 'Cảnh báo lần 1' }, ADMIN_ACTOR),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );

    stubRepo('findUserById', async () => makeUserRow());
    stubRepo('complaintExists', async () => false);

    await assert.rejects(
      () =>
        AdminService.warnUser(
          TARGET_USER_ID,
          { message: 'Cảnh báo lần 1', relatedComplaintId: COMPLAINT_ID },
          ADMIN_ACTOR,
        ),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );
  });

  test('warnUser creates ADMIN_WARNING notification and USER_WARNED audit log', async () => {
    const auditCalls: unknown[] = [];
    const notifCalls: unknown[] = [];
    const createdNotif: AdminNotificationRow = {
      id: '66666666-6666-4666-8666-666666666666',
      recipientId: TARGET_USER_ID,
      title: 'Cảnh báo từ quản trị viên',
      eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ADMIN_WARNING,
      payload: { message: 'Vui lòng tuân thủ quy định', relatedComplaintId: COMPLAINT_ID },
      isRead: false,
      createdAt: new Date('2026-01-05T12:00:00.000Z'),
    };

    stubRepo('runInTransaction', async (fn) => fn({} as never));
    stubRepo('findUserById', async () => makeUserRow());
    stubRepo('complaintExists', async () => true);
    stubRepo('createNotification', async (_db, input) => {
      notifCalls.push(input);
      return createdNotif;
    });
    stubRepo('createAuditLog', async (_db, input) => {
      auditCalls.push(input);
      return {} as never;
    });

    const result = await AdminService.warnUser(
      TARGET_USER_ID,
      { message: 'Vui lòng tuân thủ quy định', relatedComplaintId: COMPLAINT_ID },
      ADMIN_ACTOR,
    );

    assert.equal(result.userId, TARGET_USER_ID);
    assert.equal(result.message, 'Vui lòng tuân thủ quy định');
    assert.equal(result.relatedComplaintId, COMPLAINT_ID);
    assert.equal(result.notification.eventType, ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ADMIN_WARNING);
    assert.equal(notifCalls.length, 1);
    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      actorId: ADMIN_ACTOR.id,
      entityType: AUDIT_ENTITY_TYPE.USER,
      entityId: TARGET_USER_ID,
      action: AUDIT_ACTION.USER_WARNED,
      oldData: null,
      newData: {
        message: 'Vui lòng tuân thủ quy định',
        relatedComplaintId: COMPLAINT_ID,
      },
    });
    assertNoPasswordHash(result);
  });
});
