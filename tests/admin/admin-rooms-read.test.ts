import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';
import { Prisma } from '@prisma/client';
import { ApiError } from '../../src/common/errors/api-error';
import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import type {
  AdminRoomDetailRow,
  AdminRoomListItemRow,
  AdminUserRow,
} from '../../src/modules/admin/admin.types';
import { validateListAdminRoomsQuery } from '../../src/modules/admin/admin.validation';
import { validateAdminVerificationListQuery } from '../../src/modules/landlord-verifications/landlord-verification.validation';

const ROOM_ID = '22222222-2222-4222-8222-222222222222';
const PROPERTY_ID = '33333333-3333-4333-8333-333333333333';
const LANDLORD_ID = '44444444-4444-4444-8444-444444444444';
const APP_ID = '55555555-5555-4555-8555-555555555555';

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

function makeRoomListItemRow(
  overrides: Partial<AdminRoomListItemRow> = {},
): AdminRoomListItemRow {
  return {
    id: ROOM_ID,
    propertyId: PROPERTY_ID,
    roomCode: 'P.101',
    floor: 1,
    areaM2: new Prisma.Decimal('24.5'),
    maxOccupants: 2,
    monthlyRent: new Prisma.Decimal('3500000'),
    depositRequired: new Prisma.Decimal('3500000'),
    occupancyStatus: 'VACANT',
    visibilityStatus: 'VISIBLE',
    isArchived: false,
    adminLocked: true,
    adminLockReason: 'Chờ xác minh hình ảnh thực tế',
    adminLockedAt: new Date('2026-12-20T09:00:00.000Z'),
    createdAt: new Date('2026-12-01T09:00:00.000Z'),
    property: {
      id: PROPERTY_ID,
      name: 'Nhà trọ Hoa Mai',
      address: '123 Võ Văn Ngân, Thủ Đức',
      status: 'ACTIVE',
      landlordId: LANDLORD_ID,
      landlord: {
        id: LANDLORD_ID,
        fullName: 'Nguyễn Văn Chủ',
        email: 'landlord@rentmate.edu.vn',
        phone: '0901234567',
        accountStatus: 'ACTIVE',
      },
    },
    images: [{ imageUrl: 'https://cdn.example.com/room-101.jpg' }],
    _count: { complaints: 2 },
    ...overrides,
  };
}

function makeRoomDetailRow(
  overrides: Partial<AdminRoomDetailRow> = {},
): AdminRoomDetailRow {
  const base = makeRoomListItemRow();
  return {
    ...base,
    description: 'Phòng sáng thoáng, gần ĐH CNTT',
    electricityRate: new Prisma.Decimal('3500'),
    waterRate: new Prisma.Decimal('15000'),
    roomAmenities: [{ amenity: { id: 'ra-1', name: 'Máy lạnh' } }],
    property: {
      ...base.property,
      propertyAmenities: [{ amenity: { id: 'pa-1', name: 'Gửi xe' } }],
    },
    images: [
      { id: 'img-1', imageUrl: 'https://cdn.example.com/room-101.jpg', sortOrder: 0 },
    ],
    ...overrides,
  };
}

describe('BE-6: Admin rooms read & User-KYC link', () => {
  test('validateListAdminRoomsQuery parses filters and rejects unknown keys', () => {
    const parsed = validateListAdminRoomsQuery({
      adminLocked: 'true',
      visibilityStatus: 'VISIBLE',
      occupancyStatus: 'VACANT',
      keyword: '  P.101  ',
      page: '2',
      limit: '15',
    });
    assert.deepEqual(parsed, {
      adminLocked: true,
      visibilityStatus: 'VISIBLE',
      occupancyStatus: 'VACANT',
      keyword: 'P.101',
      page: 2,
      limit: 15,
    });

    assert.throws(
      () => validateListAdminRoomsQuery({ extraKey: 'nope' }),
      (err) => err instanceof ApiError && err.statusCode === 400,
    );
  });

  test('validateAdminVerificationListQuery accepts applicantId UUID and normalizes lowercase', () => {
    const parsed = validateAdminVerificationListQuery({
      applicantId: LANDLORD_ID.toUpperCase(),
      status: 'PENDING',
    });
    assert.equal(parsed.applicantId, LANDLORD_ID);
    assert.equal(parsed.status, 'PENDING');

    assert.throws(
      () => validateAdminVerificationListQuery({ applicantId: 'bad-id' }),
      (err) => err instanceof ApiError && err.statusCode === 400,
    );
  });

  test('listRooms includes admin-locked rooms with numeric prices and pagination', async () => {
    stub(AdminRepository, 'listRooms', async () => ({
      rows: [makeRoomListItemRow()],
      total: 1,
    }));

    const result = await AdminService.listRooms({
      adminLocked: true,
      page: 1,
      limit: 20,
    });

    assert.equal(result.pagination.total, 1);
    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].adminLocked, true);
    assert.equal(result.items[0].monthlyRent, 3500000);
    assert.equal(result.items[0].areaM2, 24.5);
    assert.equal(result.items[0].thumbnailUrl, 'https://cdn.example.com/room-101.jpg');
    assert.equal(result.items[0].complaintsCount, 2);
  });

  test('getRoomDetail returns detail DTO and throws 404 when missing', async () => {
    stub(AdminRepository, 'findRoomDetailById', async () => ({
      row: makeRoomDetailRow(),
      activeComplaintsCount: 1,
    }));

    const detail = await AdminService.getRoomDetail(ROOM_ID);
    assert.equal(detail.id, ROOM_ID);
    assert.equal(detail.description, 'Phòng sáng thoáng, gần ĐH CNTT');
    assert.equal(detail.electricityRate, 3500);
    assert.equal(detail.waterRate, 15000);
    assert.equal(detail.activeComplaintsCount, 1);
    assert.equal(detail.images.length, 1);
    assert.deepEqual(detail.amenities, {
      roomAmenities: [{ id: 'ra-1', name: 'Máy lạnh' }],
      propertyAmenities: [{ id: 'pa-1', name: 'Gửi xe' }],
    });
    assert.equal('propertyAmenities' in detail.property, false);

    stub(AdminRepository, 'findRoomDetailById', async () => null);
    await assert.rejects(
      () => AdminService.getRoomDetail(ROOM_ID),
      (err) => err instanceof ApiError && err.statusCode === 404,
    );
  });

  test('getUserDetail exposes latestLandlordApplicationId', async () => {
    const userRow: AdminUserRow = {
      id: LANDLORD_ID,
      fullName: 'Nguyễn Văn Chủ',
      email: 'landlord@rentmate.edu.vn',
      phone: '0901234567',
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      avatarUrl: null,
      dateOfBirth: null,
      address: null,
      idCardNumber: '079201001234',
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
      hasBadDebt: false,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
      updatedAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    stub(AdminRepository, 'findUserById', async () => userRow);
    stub(AdminRepository, 'getUserOverviewStats', async () => ({
      propertyCount: 1,
      contractCount: 2,
      activeContractCount: 1,
      complaintsFiledCount: 0,
      complaintsAgainstCount: 0,
    }));
    stub(AdminRepository, 'findLatestLandlordApplicationId', async () => APP_ID);

    const result = await AdminService.getUserDetail(LANDLORD_ID);
    assert.equal(result.latestLandlordApplicationId, APP_ID);
    assert.equal(result.user.idCardNumber, '********1234');
  });
});
