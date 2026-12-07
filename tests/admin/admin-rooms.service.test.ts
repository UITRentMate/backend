import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
} from '../../src/common/constants/admin-complaint.constants';
import { ApiError } from '../../src/common/errors/api-error';
import type { CurrentUser } from '../../src/common/middleware/require-role';
import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import type { AdminRoomRow } from '../../src/modules/admin/admin.types';
import { PropertyRepository } from '../../src/modules/properties/property.repository';
import { PropertyService } from '../../src/modules/properties/property.service';

const ADMIN_ACTOR: CurrentUser = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Root Admin',
};

const ROOM_ID = '22222222-2222-4222-8222-222222222222';
const PROPERTY_ID = '33333333-3333-4333-8333-333333333333';
const LANDLORD_ID = '44444444-4444-4444-8444-444444444444';

function makeRoomRow(overrides: Partial<AdminRoomRow> = {}): AdminRoomRow {
  return {
    id: ROOM_ID,
    propertyId: PROPERTY_ID,
    roomCode: 'P.101',
    occupancyStatus: 'VACANT',
    visibilityStatus: 'VISIBLE',
    isArchived: false,
    adminLocked: false,
    adminLockReason: null,
    adminLockedAt: null,
    createdAt: new Date('2026-01-01T10:00:00.000Z'),
    property: {
      id: PROPERTY_ID,
      name: 'Nha tro Hoa Mai',
      landlordId: LANDLORD_ID,
    },
    ...overrides,
  };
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

describe('AdminService - Room Moderation & PropertyService BR-05', () => {
  test('lockRoom locks room, preserves visibilityStatus, writes AuditLog ROOM_ADMIN_LOCKED and notifies landlord', async () => {
    const fixedNow = new Date('2026-02-10T09:00:00.000Z');
    const auditCalls: unknown[] = [];
    const notifCalls: unknown[] = [];
    let rowLocked = false;

    stub(AdminRepository, 'runInTransaction', async (fn) => fn({} as never));
    stub(AdminRepository, 'lockRoomRowForUpdate', async () => {
      rowLocked = true;
    });
    stub(AdminRepository, 'findRoomById', async () =>
      makeRoomRow({ visibilityStatus: 'VISIBLE', adminLocked: false }),
    );
    stub(AdminRepository, 'updateRoomAdminLock', async (_db, _roomId, data) =>
      makeRoomRow({
        visibilityStatus: 'VISIBLE',
        adminLocked: data.adminLocked,
        adminLockReason: data.adminLockReason,
        adminLockedAt: data.adminLockedAt,
      }),
    );
    stub(AdminRepository, 'createAuditLog', async (_db, input) => {
      auditCalls.push(input);
      return {} as never;
    });
    stub(AdminRepository, 'createNotification', async (_db, input) => {
      notifCalls.push(input);
      return {} as never;
    });

    const result = await AdminService.lockRoom(
      ROOM_ID,
      { reason: 'Phòng có dấu hiệu vi phạm an toàn PCCC' },
      ADMIN_ACTOR,
      fixedNow,
    );

    assert.equal(rowLocked, true);
    assert.equal(result.room.adminLocked, true);
    assert.equal(result.room.adminLockReason, 'Phòng có dấu hiệu vi phạm an toàn PCCC');
    assert.equal(result.room.adminLockedAt, fixedNow.toISOString());
    assert.equal(result.room.visibilityStatus, 'VISIBLE');

    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      actorId: ADMIN_ACTOR.id,
      entityType: AUDIT_ENTITY_TYPE.ROOM,
      entityId: ROOM_ID,
      action: AUDIT_ACTION.ROOM_ADMIN_LOCKED,
      oldData: {
        adminLocked: false,
        adminLockReason: null,
        adminLockedAt: null,
      },
      newData: {
        adminLocked: true,
        adminLockReason: 'Phòng có dấu hiệu vi phạm an toàn PCCC',
        adminLockedAt: fixedNow.toISOString(),
      },
    });

    assert.equal(notifCalls.length, 1);
    assert.deepEqual(notifCalls[0], {
      recipientId: LANDLORD_ID,
      title: 'Phòng P.101 đã bị quản trị viên khóa',
      eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ROOM_ADMIN_LOCKED,
      payload: {
        content:
          'Phòng P.101 thuộc khu trọ Nha tro Hoa Mai đã bị khóa. Lý do: Phòng có dấu hiệu vi phạm an toàn PCCC',
        relatedEntityType: AUDIT_ENTITY_TYPE.ROOM,
        relatedEntityId: ROOM_ID,
        roomId: ROOM_ID,
        propertyId: PROPERTY_ID,
        reason: 'Phòng có dấu hiệu vi phạm an toàn PCCC',
      },
    });
  });

  test('lockRoom throws 404 when room missing and 409 ROOM_ALREADY_LOCKED when already locked', async () => {
    stub(AdminRepository, 'runInTransaction', async (fn) => fn({} as never));
    stub(AdminRepository, 'lockRoomRowForUpdate', async () => undefined);
    stub(AdminRepository, 'findRoomById', async () => null);

    await assert.rejects(
      () => AdminService.lockRoom(ROOM_ID, { reason: 'Valid reason' }, ADMIN_ACTOR),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );

    stub(AdminRepository, 'findRoomById', async () => makeRoomRow({ adminLocked: true }));

    await assert.rejects(
      () => AdminService.lockRoom(ROOM_ID, { reason: 'Valid reason' }, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_ALREADY_LOCKED',
    );
  });

  test('unlockRoom unlocks room, clears reason/timestamp, preserves visibilityStatus, writes AuditLog and notifies landlord', async () => {
    const lockedAt = new Date('2026-02-01T08:00:00.000Z');
    const auditCalls: unknown[] = [];
    const notifCalls: unknown[] = [];

    stub(AdminRepository, 'runInTransaction', async (fn) => fn({} as never));
    stub(AdminRepository, 'lockRoomRowForUpdate', async () => undefined);
    stub(AdminRepository, 'findRoomById', async () =>
      makeRoomRow({
        visibilityStatus: 'HIDDEN',
        adminLocked: true,
        adminLockReason: 'Old reason',
        adminLockedAt: lockedAt,
      }),
    );
    stub(AdminRepository, 'updateRoomAdminLock', async (_db, _roomId, data) =>
      makeRoomRow({
        visibilityStatus: 'HIDDEN',
        adminLocked: data.adminLocked,
        adminLockReason: data.adminLockReason,
        adminLockedAt: data.adminLockedAt,
      }),
    );
    stub(AdminRepository, 'createAuditLog', async (_db, input) => {
      auditCalls.push(input);
      return {} as never;
    });
    stub(AdminRepository, 'createNotification', async (_db, input) => {
      notifCalls.push(input);
      return {} as never;
    });

    const result = await AdminService.unlockRoom(
      ROOM_ID,
      { reason: 'Đã khắc phục xong' },
      ADMIN_ACTOR,
    );

    assert.equal(result.room.adminLocked, false);
    assert.equal(result.room.adminLockReason, null);
    assert.equal(result.room.adminLockedAt, null);
    assert.equal(result.room.visibilityStatus, 'HIDDEN');

    assert.equal(auditCalls.length, 1);
    assert.deepEqual(auditCalls[0], {
      actorId: ADMIN_ACTOR.id,
      entityType: AUDIT_ENTITY_TYPE.ROOM,
      entityId: ROOM_ID,
      action: AUDIT_ACTION.ROOM_ADMIN_UNLOCKED,
      oldData: {
        adminLocked: true,
        adminLockReason: 'Old reason',
        adminLockedAt: lockedAt.toISOString(),
      },
      newData: {
        adminLocked: false,
        adminLockReason: null,
        adminLockedAt: null,
        reason: 'Đã khắc phục xong',
      },
    });

    assert.equal(notifCalls.length, 1);
    assert.deepEqual(notifCalls[0], {
      recipientId: LANDLORD_ID,
      title: 'Phòng P.101 đã được mở khóa',
      eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ROOM_ADMIN_UNLOCKED,
      payload: {
        content: 'Phòng P.101 thuộc khu trọ Nha tro Hoa Mai đã được mở khóa. Ghi chú: Đã khắc phục xong',
        relatedEntityType: AUDIT_ENTITY_TYPE.ROOM,
        relatedEntityId: ROOM_ID,
        roomId: ROOM_ID,
        propertyId: PROPERTY_ID,
        reason: 'Đã khắc phục xong',
      },
    });
  });

  test('unlockRoom throws 404 when room missing and 409 ROOM_NOT_LOCKED when not locked', async () => {
    stub(AdminRepository, 'runInTransaction', async (fn) => fn({} as never));
    stub(AdminRepository, 'lockRoomRowForUpdate', async () => undefined);
    stub(AdminRepository, 'findRoomById', async () => null);

    await assert.rejects(
      () => AdminService.unlockRoom(ROOM_ID, {}, ADMIN_ACTOR),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'NOT_FOUND',
    );

    stub(AdminRepository, 'findRoomById', async () => makeRoomRow({ adminLocked: false }));

    await assert.rejects(
      () => AdminService.unlockRoom(ROOM_ID, {}, ADMIN_ACTOR),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 409 && err.code === 'ROOM_NOT_LOCKED',
    );
  });

  test('PropertyService.getPublicPropertyDetail excludes rooms with adminLocked=true even if VACANT, VISIBLE, not archived', async () => {
    stub(
      PropertyRepository as unknown as Record<string, unknown>,
      'findPropertyById',
      async () => ({
        id: PROPERTY_ID,
        name: 'Nha tro Hoa Mai',
        address: '123 Duong ABC',
        houseRules: null,
        latitude: null,
        longitude: null,
        coverImageUrl: null,
        status: 'ACTIVE',
        landlord: {
          id: LANDLORD_ID,
          fullName: 'Chu tro',
          accountStatus: 'ACTIVE',
        },
        propertyAmenities: [],
        rooms: [
          {
            id: ROOM_ID,
            roomCode: 'P.101',
            floor: 1,
            areaM2: 20,
            maxOccupants: 2,
            monthlyRent: 3000000,
            depositRequired: 3000000,
            occupancyStatus: 'VACANT',
            visibilityStatus: 'VISIBLE',
            isArchived: false,
            adminLocked: true,
            images: [],
          },
          {
            id: '55555555-5555-4555-8555-555555555555',
            roomCode: 'P.102',
            floor: 1,
            areaM2: 22,
            maxOccupants: 2,
            monthlyRent: 3500000,
            depositRequired: 3500000,
            occupancyStatus: 'VACANT',
            visibilityStatus: 'VISIBLE',
            isArchived: false,
            adminLocked: false,
            images: [],
          },
        ],
      }),
    );

    const detail = await PropertyService.getPublicPropertyDetail(PROPERTY_ID);
    assert.equal(detail.rooms.length, 1);
    assert.equal(detail.rooms[0]?.id, '55555555-5555-4555-8555-555555555555');
  });
});
