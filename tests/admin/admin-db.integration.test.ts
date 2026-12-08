import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
} from '../../src/common/constants/admin-complaint.constants';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { prisma } from '../../src/infrastructure/database/prisma';
import { AdminService } from '../../src/modules/admin/admin.service';
import { validateListAdminAuditLogsQuery } from '../../src/modules/admin/admin.validation';
import { PropertyService } from '../../src/modules/properties/property.service';

export function isIsolatedTestDb(
  testDbUrl = process.env.RENTMATE_ADMIN_TEST_DATABASE_URL?.trim(),
  databaseUrl = process.env.DATABASE_URL?.trim(),
): boolean {
  const effectiveUrl = testDbUrl || databaseUrl;
  if (!effectiveUrl) {
    return false;
  }
  if (/\/rentmate_dev(\?|$)/i.test(effectiveUrl)) {
    return false;
  }
  if (testDbUrl && databaseUrl && testDbUrl !== databaseUrl) {
    return false;
  }
  return /_test(\?|$)/i.test(effectiveUrl);
}

describe('Admin DB Guard Unit Check', () => {
  test('isIsolatedTestDb accepts *_test and rejects rentmate_dev or missing URL', () => {
    assert.equal(isIsolatedTestDb('', ''), false);
    assert.equal(
      isIsolatedTestDb(
        'postgresql://postgres:pass@localhost:5432/rentmate_dev',
        'postgresql://postgres:pass@localhost:5432/rentmate_dev',
      ),
      false,
    );
    assert.equal(
      isIsolatedTestDb(
        'postgresql://postgres:pass@localhost:5432/rentmate_test',
        'postgresql://postgres:pass@localhost:5432/rentmate_dev',
      ),
      false,
    );
    assert.equal(
      isIsolatedTestDb(
        'postgresql://postgres:pass@localhost:5432/rentmate_test',
        'postgresql://postgres:pass@localhost:5432/rentmate_test',
      ),
      true,
    );
  });
});

describe('Admin Operations PostgreSQL Integration Tests', () => {
  let dbReady = false;

  before(async () => {
    if (!isIsolatedTestDb()) {
      return;
    }
    try {
      await prisma.$queryRaw`SELECT 1`;
      dbReady = true;
    } catch {
      dbReady = false;
    }
  });

  after(async () => {
    if (dbReady) {
      await prisma.$disconnect();
    }
  });

  test('end-to-end user lock/unlock, room lock/unlock + BR-05, and audit-log queries', async (t) => {
    if (!dbReady) {
      t.skip('PostgreSQL *_test database is unavailable; skipping live DB integration test');
      return;
    }

    const suffix = randomUUID().slice(0, 8);
    const createdUserIds: string[] = [];
    const createdPropertyIds: string[] = [];
    const createdRoomIds: string[] = [];

    try {
      const adminActorRow = await prisma.user.create({
        data: {
          fullName: `Admin Actor ${suffix}`,
          email: `admin-actor-${suffix}@example.com`,
          phone: `0901${suffix.slice(0, 6)}`,
          passwordHash: 'hashed-secret',
          role: 'ADMIN',
          accountStatus: 'ACTIVE',
        },
        select: { id: true, role: true, accountStatus: true, fullName: true },
      });
      createdUserIds.push(adminActorRow.id);

      const otherAdminRow = await prisma.user.create({
        data: {
          fullName: `Other Admin ${suffix}`,
          email: `other-admin-${suffix}@example.com`,
          phone: `0902${suffix.slice(0, 6)}`,
          passwordHash: 'hashed-secret',
          role: 'ADMIN',
          accountStatus: 'ACTIVE',
        },
        select: { id: true },
      });
      createdUserIds.push(otherAdminRow.id);

      const landlordRow = await prisma.user.create({
        data: {
          fullName: `Landlord ${suffix}`,
          email: `landlord-${suffix}@example.com`,
          phone: `0903${suffix.slice(0, 6)}`,
          passwordHash: 'hashed-secret',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
        },
        select: { id: true },
      });
      createdUserIds.push(landlordRow.id);

      const tenantRow = await prisma.user.create({
        data: {
          fullName: `Tenant ${suffix}`,
          email: `tenant-${suffix}@example.com`,
          phone: `0904${suffix.slice(0, 6)}`,
          passwordHash: 'hashed-secret',
          role: 'TENANT',
          accountStatus: 'ACTIVE',
          idCardNumber: '079099001234',
        },
        select: { id: true },
      });
      createdUserIds.push(tenantRow.id);

      await prisma.refreshSession.create({
        data: {
          userId: tenantRow.id,
          familyId: randomUUID(),
          tokenHash: randomUUID().replaceAll('-', '').padEnd(64, '0').slice(0, 64),
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });

      const propertyRow = await prisma.property.create({
        data: {
          landlordId: landlordRow.id,
          name: `Property ${suffix}`,
          address: `123 Test Street ${suffix}`,
          status: 'ACTIVE',
        },
        select: { id: true },
      });
      createdPropertyIds.push(propertyRow.id);

      const lockedTargetRoom = await prisma.room.create({
        data: {
          propertyId: propertyRow.id,
          roomCode: `P101-${suffix}`,
          areaM2: 20,
          maxOccupants: 2,
          monthlyRent: 3000000,
          depositRequired: 3000000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
        },
        select: { id: true },
      });
      createdRoomIds.push(lockedTargetRoom.id);

      const visibleRoom = await prisma.room.create({
        data: {
          propertyId: propertyRow.id,
          roomCode: `P102-${suffix}`,
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3500000,
          depositRequired: 3500000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
        },
        select: { id: true },
      });
      createdRoomIds.push(visibleRoom.id);

      const actor: CurrentUser = {
        id: adminActorRow.id,
        role: adminActorRow.role,
        accountStatus: adminActorRow.accountStatus,
        fullName: adminActorRow.fullName,
      };

      // 1. Self-lock blocked (422) and locking another ADMIN blocked (403)
      await assert.rejects(
        () => AdminService.lockUser(actor.id, { reason: 'Self lock test' }, actor),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 422 && err.code === 'CANNOT_LOCK_SELF',
      );
      await assert.rejects(
        () => AdminService.lockUser(otherAdminRow.id, { reason: 'Admin lock test' }, actor),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 403 && err.code === 'CANNOT_LOCK_ADMIN',
      );

      // 1b. listUsers omits sensitive PII & getUserDetail masks idCardNumber
      const listedUsers = await AdminService.listUsers({
        keyword: tenantRow.id ? `Tenant ${suffix}` : undefined,
        page: 1,
        limit: 10,
      });
      assert.equal(listedUsers.items.length, 1);
      assert.equal('idCardNumber' in (listedUsers.items[0] as unknown as Record<string, unknown>), false);
      const userDetail = await AdminService.getUserDetail(tenantRow.id);
      assert.equal(userDetail.user.idCardNumber, '********1234');

      // 2. lockUser revokes sessions, writes AuditLog USER_LOCKED, creates Notification ACCOUNT_LOCKED
      const lockRes = await AdminService.lockUser(
        tenantRow.id,
        { reason: 'DB integration lock test' },
        actor,
      );
      assert.equal(lockRes.user.accountStatus, 'LOCKED');
      assert.equal(lockRes.revokedSessionsCount, 1);

      const activeSessions = await prisma.refreshSession.count({
        where: { userId: tenantRow.id, revokedAt: null },
      });
      assert.equal(activeSessions, 0);

      const lockNotifs = await prisma.notification.findMany({
        where: {
          recipientId: tenantRow.id,
          eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ACCOUNT_LOCKED,
        },
      });
      assert.equal(lockNotifs.length, 1);

      // 3. unlockUser restores ACTIVE and writes AuditLog USER_UNLOCKED
      const unlockRes = await AdminService.unlockUser(
        tenantRow.id,
        { reason: 'DB integration unlock test' },
        actor,
      );
      assert.equal(unlockRes.user.accountStatus, 'ACTIVE');

      // 4. lockRoom sets adminLocked=true preserving visibilityStatus, hides from PropertyService.getPublicPropertyDetail
      const lockedRoomRes = await AdminService.lockRoom(
        lockedTargetRoom.id,
        { reason: 'Violation in room' },
        actor,
      );
      assert.equal(lockedRoomRes.room.adminLocked, true);
      assert.equal(lockedRoomRes.room.visibilityStatus, 'VISIBLE');

      const publicDetail = await PropertyService.getPublicPropertyDetail(propertyRow.id);
      assert.equal(publicDetail.rooms.length, 1);
      assert.equal(publicDetail.rooms[0]?.id, visibleRoom.id);

      const unlockedRoomRes = await AdminService.unlockRoom(
        lockedTargetRoom.id,
        { reason: 'Resolved' },
        actor,
      );
      assert.equal(unlockedRoomRes.room.adminLocked, false);

      // 5. listAuditLogs case-insensitive filter & from..to, getAuditLogDetail without passwordHash
      const todayStr = new Date().toISOString().slice(0, 10);
      const logsQuery = validateListAdminAuditLogsQuery({
        entityType: 'user',
        entityId: tenantRow.id,
        from: todayStr,
        to: todayStr,
      });
      const logsRes = await AdminService.listAuditLogs(logsQuery);
      assert.ok(logsRes.items.length >= 2);
      assert.equal(
        logsRes.items.some((item) => item.action === AUDIT_ACTION.USER_LOCKED),
        true,
      );
      assert.equal(
        logsRes.items.some((item) => item.action === AUDIT_ACTION.USER_UNLOCKED),
        true,
      );

      const firstLogId = logsRes.items[0]!.id;
      const detail = await AdminService.getAuditLogDetail(firstLogId);
      assert.equal(detail.entityType, AUDIT_ENTITY_TYPE.USER);
      assert.equal(JSON.stringify(detail).includes('passwordHash'), false);
    } finally {
      await prisma.notification.deleteMany({
        where: { recipientId: { in: createdUserIds } },
      });
      await prisma.refreshSession.deleteMany({
        where: { userId: { in: createdUserIds } },
      });
      await prisma.auditLog.deleteMany({
        where: { actorId: { in: createdUserIds } },
      });
      if (createdRoomIds.length > 0) {
        await prisma.room.deleteMany({ where: { id: { in: createdRoomIds } } });
      }
      if (createdPropertyIds.length > 0) {
        await prisma.property.deleteMany({ where: { id: { in: createdPropertyIds } } });
      }
      if (createdUserIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
      }
    }
  });
});
