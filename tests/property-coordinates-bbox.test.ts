import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  validateCreateProperty,
  validateUpdateProperty,
} from '../src/modules/properties/property.validation';
import {
  mapToLandlordPropertyCard,
  mapToPublicPropertyDetail,
} from '../src/modules/properties/property.mapper';
import { validateSearchRoomsQuery } from '../src/modules/rooms/room.validation';
import { RoomRepository } from '../src/modules/rooms/room.repository';
import { mapToRoomCardDTO } from '../src/modules/rooms/room.mapper';

describe('BE-14 Property coordinates validation and mapping', () => {
  it('accepts omitted coordinates, explicit null pair, and valid lat/lng pair', () => {
    const omitted = validateCreateProperty({
      name: 'Khu trọ A',
      address: '123 Đường 1, TP.HCM',
    });
    assert.equal(omitted.latitude, undefined);
    assert.equal(omitted.longitude, undefined);

    const cleared = validateUpdateProperty({
      name: 'Khu trọ A',
      address: '123 Đường 1, TP.HCM',
      latitude: null,
      longitude: null,
    });
    assert.equal(cleared.latitude, null);
    assert.equal(cleared.longitude, null);

    const paired = validateCreateProperty({
      name: 'Khu trọ B',
      address: '456 Đường 2, TP.HCM',
      latitude: 10.77758,
      longitude: 106.68089,
    });
    assert.equal(paired.latitude, 10.77758);
    assert.equal(paired.longitude, 106.68089);
  });

  it('rejects unpaired or out-of-range coordinates', () => {
    assert.throws(
      () =>
        validateCreateProperty({
          name: 'Khu trọ A',
          address: '123 Đường 1',
          latitude: 10.77,
        }),
      /Dữ liệu đầu vào không hợp lệ/,
    );
    assert.throws(
      () =>
        validateUpdateProperty({
          name: 'Khu trọ A',
          address: '123 Đường 1',
          latitude: 10.77,
          longitude: null,
        }),
      /Dữ liệu đầu vào không hợp lệ/,
    );
    assert.throws(
      () =>
        validateCreateProperty({
          name: 'Khu trọ A',
          address: '123 Đường 1',
          latitude: 91,
          longitude: 106.68,
        }),
      /Dữ liệu đầu vào không hợp lệ/,
    );
    assert.throws(
      () =>
        validateCreateProperty({
          name: 'Khu trọ A',
          address: '123 Đường 1',
          latitude: 10.77,
          longitude: 181,
        }),
      /Dữ liệu đầu vào không hợp lệ/,
    );
  });

  it('maps Prisma Decimal-like coordinates to JS number or null', () => {
    const decimalMock = (n: number) => ({ toNumber: () => n });
    const card = mapToLandlordPropertyCard(
      {
        id: 'prop-1',
        name: 'Test',
        address: 'HCM',
        latitude: decimalMock(10.870008),
        longitude: decimalMock(106.803054),
        houseRules: null,
        coverImageUrl: null,
        status: 'ACTIVE',
        propertyAmenities: [],
        createdAt: new Date(),
      },
      { totalRooms: 1, vacantRooms: 1, occupiedRooms: 0, maintenanceRooms: 0 },
    );
    assert.strictEqual(card.latitude, 10.870008);
    assert.strictEqual(card.longitude, 106.803054);

    const detail = mapToPublicPropertyDetail(
      {
        id: 'prop-2',
        name: 'Null Coords',
        address: 'HCM',
        latitude: null,
        longitude: null,
        houseRules: null,
        coverImageUrl: null,
        landlord: { id: 'll-1', fullName: 'Owner' },
        propertyAmenities: [],
      },
      [],
      0,
    );
    assert.strictEqual(detail.latitude, null);
    assert.strictEqual(detail.longitude, null);
  });
});

describe('BE-14 Room discovery bbox filtering', () => {
  it('validates complete bbox queries and rejects partial or inverted bounds', () => {
    const valid = validateSearchRoomsQuery({
      minLat: '10.70',
      maxLat: '10.90',
      minLng: '106.60',
      maxLng: '106.85',
    });
    assert.equal(valid.minLat, 10.7);
    assert.equal(valid.maxLat, 10.9);
    assert.equal(valid.minLng, 106.6);
    assert.equal(valid.maxLng, 106.85);

    assert.throws(
      () => validateSearchRoomsQuery({ minLat: '10.70', maxLat: '10.90' }),
      /Dữ liệu tìm kiếm không hợp lệ/,
    );
    assert.throws(
      () =>
        validateSearchRoomsQuery({
          minLat: '10.95',
          maxLat: '10.70',
          minLng: '106.60',
          maxLng: '106.85',
        }),
      /Dữ liệu tìm kiếm không hợp lệ/,
    );
    assert.throws(
      () =>
        validateSearchRoomsQuery({
          minLat: '10.70',
          maxLat: '10.90',
          minLng: '106.90',
          maxLng: '106.60',
        }),
      /Dữ liệu tìm kiếm không hợp lệ/,
    );
  });

  it('adds bbox property range condition to buildSearchWhere and maps room card coordinates', () => {
    const where = RoomRepository.buildSearchWhere({
      minLat: 10.7,
      maxLat: 10.9,
      minLng: 106.6,
      maxLng: 106.85,
    });
    assert.ok(Array.isArray(where.AND));
    assert.ok(
      where.AND.some((cond) => {
        try {
          assert.deepStrictEqual(cond, {
            property: {
              latitude: { gte: 10.7, lte: 10.9 },
              longitude: { gte: 106.6, lte: 106.85 },
            },
          });
          return true;
        } catch {
          return false;
        }
      }),
    );

    const card = mapToRoomCardDTO({
      id: 'room-1',
      roomCode: 'A101',
      monthlyRent: 3500000,
      areaM2: 24,
      maxOccupants: 2,
      occupancyStatus: 'VACANT',
      property: {
        id: 'prop-1',
        name: 'Khu trọ Test',
        address: 'TP. Thủ Đức, TP.HCM',
        latitude: { toNumber: () => 10.870008 } as any,
        longitude: { toNumber: () => 106.803054 } as any,
        propertyAmenities: [],
      },
      images: [],
      roomAmenities: [],
    });
    assert.strictEqual(card.latitude, 10.870008);
    assert.strictEqual(card.longitude, 106.803054);
  });
});
