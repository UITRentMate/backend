import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, before, describe, test } from 'node:test';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import {
  AiServiceUnavailableError,
  type AiClient,
} from '../../src/infrastructure/ai/gemini.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import { RoomSearchService } from '../../src/modules/ai/room-search.service';

function evaluateRoomSearchTestDbGuard(
  testDbUrl = process.env.RENTMATE_AI_TEST_DATABASE_URL?.trim(),
  databaseUrl = process.env.DATABASE_URL?.trim(),
): { ok: boolean; fatal: boolean; reason: string } {
  if (databaseUrl && /(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(databaseUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'DATABASE_URL đang trỏ tới DB phát triển (_dev/rentmate_dev). Bị chặn tuyệt đối.',
    };
  }
  if (testDbUrl && /(?:_dev|rentmate_dev)(?:\?|$|\/)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL đang trỏ tới DB phát triển (_dev/rentmate_dev). Bị chặn tuyệt đối.',
    };
  }
  if (!testDbUrl || !databaseUrl) {
    return {
      ok: false,
      fatal: false,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL hoặc DATABASE_URL chưa được cấu hình.',
    };
  }
  if (testDbUrl !== databaseUrl) {
    return {
      ok: false,
      fatal: true,
      reason: 'RENTMATE_AI_TEST_DATABASE_URL không khớp DATABASE_URL.',
    };
  }
  if (!/_test(?:\?|$)/i.test(testDbUrl)) {
    return {
      ok: false,
      fatal: true,
      reason: 'URL cơ sở dữ liệu kiểm thử phải kết thúc bằng *_test.',
    };
  }
  return { ok: true, fatal: false, reason: 'OK' };
}

const dbGuard = evaluateRoomSearchTestDbGuard();
if (dbGuard.fatal) {
  throw new Error(`[AI Room Search DB Integration Guard] ${dbGuard.reason}`);
}

const describeDb = dbGuard.ok ? describe : describe.skip;

describeDb('BE-P5-06 AI Room Search — PostgreSQL Integration Tests (BR-05, UC-34, BR-20)', () => {
  const marker = `AISEARCH_${randomUUID().slice(0, 8)}`;
  const activeLandlordId = randomUUID();
  const lockedLandlordId = randomUUID();
  const activePropertyId = randomUUID();
  const inactivePropertyId = randomUUID();
  const lockedLandlordPropertyId = randomUUID();
  const noPetPropertyId = randomUUID();
  const amenityAcId = randomUUID();
  const amenityAcName = `Máy lạnh ${marker}`;

  const publicExactRoomId = randomUUID();
  const publicSimilarRoomId = randomUUID();
  const adminLockedRoomId = randomUUID();
  const rentedRoomId = randomUUID();
  const hiddenRoomId = randomUUID();
  const archivedRoomId = randomUUID();
  const inactivePropRoomId = randomUUID();
  const lockedLandlordRoomId = randomUUID();
  const noPetRoomId = randomUUID();

  before(async () => {
    await prisma.user.createMany({
      data: [
        {
          id: activeLandlordId,
          email: `landlord-active-${marker}@test.local`,
          passwordHash: 'hashed-password-placeholder',
          fullName: 'Chủ trọ Active',
          phone: '0900000101',
          role: 'LANDLORD',
          accountStatus: 'ACTIVE',
        },
        {
          id: lockedLandlordId,
          email: `landlord-locked-${marker}@test.local`,
          passwordHash: 'hashed-password-placeholder',
          fullName: 'Chủ trọ Locked',
          phone: '0900000102',
          role: 'LANDLORD',
          accountStatus: 'LOCKED',
        },
      ],
    });

    await prisma.amenity.create({
      data: {
        id: amenityAcId,
        name: amenityAcName,
        scope: 'ROOM',
      },
    });

    await prisma.property.createMany({
      data: [
        {
          id: activePropertyId,
          landlordId: activeLandlordId,
          name: `Nhà trọ Xanh ${marker}`,
          address: `123 Võ Văn Ngân, ${marker}, Thủ Đức, TP.HCM`,
          houseRules: 'Cho phép nuôi mèo nhỏ, giữ vệ sinh chung',
          status: 'ACTIVE',
        },
        {
          id: inactivePropertyId,
          landlordId: activeLandlordId,
          name: `Nhà trọ Ngưng ${marker}`,
          address: `456 Võ Văn Ngân, ${marker}, Thủ Đức, TP.HCM`,
          status: 'INACTIVE',
        },
        {
          id: lockedLandlordPropertyId,
          landlordId: lockedLandlordId,
          name: `Nhà trọ Chủ Khóa ${marker}`,
          address: `789 Võ Văn Ngân, ${marker}, Thủ Đức, TP.HCM`,
          status: 'ACTIVE',
        },
        {
          id: noPetPropertyId,
          landlordId: activeLandlordId,
          name: `Nhà trọ Cấm Pet ${marker}`,
          address: `999 Võ Văn Ngân, ${marker}, Thủ Đức, TP.HCM`,
          houseRules: 'Không nuôi thú cưng dưới mọi hình thức',
          status: 'ACTIVE',
        },
      ],
    });

    await prisma.room.createMany({
      data: [
        {
          id: publicExactRoomId,
          propertyId: activePropertyId,
          roomCode: 'EXACT-101',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_200_000,
          depositRequired: 3_200_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: publicSimilarRoomId,
          propertyId: activePropertyId,
          roomCode: 'SIMILAR-102',
          areaM2: 20,
          maxOccupants: 2,
          monthlyRent: 3_800_000,
          depositRequired: 3_800_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: adminLockedRoomId,
          propertyId: activePropertyId,
          roomCode: 'LOCKED-103',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: true,
        },
        {
          id: rentedRoomId,
          propertyId: activePropertyId,
          roomCode: 'RENTED-104',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'RENTED',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: hiddenRoomId,
          propertyId: activePropertyId,
          roomCode: 'HIDDEN-105',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'HIDDEN',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: archivedRoomId,
          propertyId: activePropertyId,
          roomCode: 'ARCHIVED-106',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: true,
          adminLocked: false,
        },
        {
          id: inactivePropRoomId,
          propertyId: inactivePropertyId,
          roomCode: 'INACTIVE-PROP-107',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: lockedLandlordRoomId,
          propertyId: lockedLandlordPropertyId,
          roomCode: 'LOCKED-LL-108',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_000_000,
          depositRequired: 3_000_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
        {
          id: noPetRoomId,
          propertyId: noPetPropertyId,
          roomCode: 'NOPET-109',
          areaM2: 22,
          maxOccupants: 2,
          monthlyRent: 3_100_000,
          depositRequired: 3_100_000,
          electricityRate: 3500,
          waterRate: 15000,
          occupancyStatus: 'VACANT',
          visibilityStatus: 'VISIBLE',
          isArchived: false,
          adminLocked: false,
        },
      ],
    });

    await prisma.roomAmenity.createMany({
      data: [
        { roomId: publicExactRoomId, amenityId: amenityAcId },
        { roomId: adminLockedRoomId, amenityId: amenityAcId },
        { roomId: rentedRoomId, amenityId: amenityAcId },
        { roomId: hiddenRoomId, amenityId: amenityAcId },
        { roomId: archivedRoomId, amenityId: amenityAcId },
        { roomId: inactivePropRoomId, amenityId: amenityAcId },
        { roomId: lockedLandlordRoomId, amenityId: amenityAcId },
        { roomId: noPetRoomId, amenityId: amenityAcId },
      ],
    });
  });

  after(async () => {
    await prisma.roomAmenity.deleteMany({ where: { amenityId: amenityAcId } });
    await prisma.room.deleteMany({
      where: {
        propertyId: {
          in: [activePropertyId, inactivePropertyId, lockedLandlordPropertyId, noPetPropertyId],
        },
      },
    });
    await prisma.property.deleteMany({
      where: {
        id: {
          in: [activePropertyId, inactivePropertyId, lockedLandlordPropertyId, noPetPropertyId],
        },
      },
    });
    await prisma.amenity.deleteMany({ where: { id: amenityAcId } });
    await prisma.user.deleteMany({
      where: { id: { in: [activeLandlordId, lockedLandlordId] } },
    });
  });

  test('EXACT chỉ trả phòng đạt đủ 6 điều kiện công khai BR-05 và lọc mềm petFriendlyHint', async () => {
    const mockAi: AiClient = {
      async generateText() {
        return '';
      },
      async generateJson<T>() {
        return {
          maxPrice: 3_500_000,
          locationKeyword: marker,
          amenities: [amenityAcName],
          petFriendlyHint: true,
        } as T;
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi });
    const res = await service.search({
      query: `Tìm phòng ${marker} dưới 3tr5 có máy lạnh cho nuôi mèo`,
      page: 1,
      pageSize: 10,
    });

    assert.equal(res.aiStatus, 'OK');
    assert.equal(res.fallbackUsed, false);
    assert.equal(res.matchType, 'EXACT');

    const ids = res.rooms.map((r) => r.roomId);
    assert.deepEqual(ids, [publicExactRoomId]);
    // Đảm bảo tuyệt đối không lọt 6 trạng thái vi phạm BR-05 và phòng cấm thú cưng
    for (const forbiddenId of [
      adminLockedRoomId,
      rentedRoomId,
      hiddenRoomId,
      archivedRoomId,
      inactivePropRoomId,
      lockedLandlordRoomId,
      noPetRoomId,
    ]) {
      assert.ok(!ids.includes(forbiddenId));
    }
  });

  test('SIMILAR tự động nới lỏng khi EXACT trả 0 phòng và không làm lọt phòng không công khai', async () => {
    const mockAi: AiClient = {
      async generateText() {
        return '';
      },
      async generateJson<T>() {
        return {
          maxPrice: 3_400_000,
          minArea: 45,
          locationKeyword: marker,
          amenities: [amenityAcName],
          petFriendlyHint: false,
        } as T;
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi });
    const res = await service.search({
      query: `Tìm phòng ${marker} rộng trên 45m2 dưới 3tr4`,
      page: 1,
      pageSize: 10,
    });

    assert.equal(res.matchType, 'SIMILAR');
    assert.ok(res.rooms.length >= 1 && res.rooms.length <= 6);
    assert.ok(res.suggestedAdjustments.length >= 1);

    const ids = res.rooms.map((r) => r.roomId);
    assert.ok(ids.includes(publicExactRoomId));
    assert.ok(ids.includes(publicSimilarRoomId));
    for (const forbiddenId of [
      adminLockedRoomId,
      rentedRoomId,
      hiddenRoomId,
      archivedRoomId,
      inactivePropRoomId,
      lockedLandlordRoomId,
    ]) {
      assert.ok(!ids.includes(forbiddenId));
    }
  });

  test('DEGRADED fallback khi Gemini timeout vẫn truy vấn PostgreSQL an toàn (BR-20)', async () => {
    const mockAi: AiClient = {
      async generateText() {
        return '';
      },
      async generateJson() {
        throw new AiServiceUnavailableError('TIMEOUT', 'Gemini timeout');
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi });
    const res = await service.search({
      query: `Tìm phòng tại ${marker} dưới 3tr5`,
      page: 1,
      pageSize: 10,
    });

    assert.equal(res.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.fallbackUsed, true);
    assert.equal(res.matchType, 'EXACT');
    const ids = res.rooms.map((r) => r.roomId);
    assert.ok(ids.includes(publicExactRoomId));
    assert.ok(!ids.includes(adminLockedRoomId));
    assert.ok(!ids.includes(rentedRoomId));
    assert.ok(!ids.includes(hiddenRoomId));
  });
});
