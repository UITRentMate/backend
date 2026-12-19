import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  AiServiceUnavailableError,
  type AiClient,
  type AiGenerateOptions,
} from '../../src/infrastructure/ai/gemini.client';
import type { PrismaRoomCardRecord } from '../../src/modules/rooms/room.repository';
import {
  buildAiRoomSearchWhere,
  type RoomSearchRepository,
  type RoomSearchRepositoryCriteria,
} from '../../src/modules/ai/room-search.repository';
import { RoomSearchService } from '../../src/modules/ai/room-search.service';

const CATALOG = [
  { id: '11111111-1111-4111-8111-111111111101', name: 'Máy lạnh' },
  { id: '11111111-1111-4111-8111-111111111102', name: 'Wi-Fi' },
  { id: '11111111-1111-4111-8111-111111111103', name: 'Gác lửng' },
];

function makeRoomRecord(overrides?: Partial<PrismaRoomCardRecord>): PrismaRoomCardRecord {
  return {
    id: '22222222-2222-4222-8222-222222222201',
    roomCode: 'P101',
    monthlyRent: 3_200_000,
    areaM2: 22,
    maxOccupants: 2,
    occupancyStatus: 'VACANT',
    property: {
      id: '33333333-3333-4333-8333-333333333301',
      name: 'Nhà trọ Ánh Dương',
      address: '123 Võ Văn Ngân, Thủ Đức, TP.HCM',
      propertyAmenities: [{ amenity: CATALOG[1] }],
    },
    images: [{ imageUrl: 'https://example.com/room-101.jpg' }],
    roomAmenities: [{ amenity: CATALOG[0] }],
    ...overrides,
  };
}

function createMockAiClient(impl: {
  generateJson?: (options: AiGenerateOptions) => Promise<unknown>;
}): AiClient {
  return {
    async generateText() {
      return '';
    },
    async generateJson<T>(options: AiGenerateOptions): Promise<T> {
      if (!impl.generateJson) {
        throw new Error('Unexpected generateJson call');
      }
      return (await impl.generateJson(options)) as T;
    },
  };
}

describe('BE-P5-06 RoomSearchService', () => {
  it('trả về matchType=EXACT kèm matchExplanation và che PII trước khi gửi prompt sang Gemini', async () => {
    let capturedPrompt = '';
    const capturedQueries: RoomSearchRepositoryCriteria[] = [];

    const mockAi = createMockAiClient({
      async generateJson(options) {
        capturedPrompt = options.prompt;
        return {
          maxPrice: 3_500_000,
          capacity: 2,
          locationKeyword: 'Thủ Đức',
          amenities: ['Máy lạnh'],
          petFriendlyHint: false,
        };
      },
    });

    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms(criteria) {
        capturedQueries.push(criteria);
        return { records: [makeRoomRecord()], totalItems: 1 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Tìm phòng Thủ Đức dưới 3tr5 có máy lạnh cho 2 người, liên hệ 0912345678',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.aiStatus, 'OK');
    assert.equal(result.fallbackUsed, false);
    assert.equal(result.fallbackNotice, undefined);
    assert.equal(result.matchType, 'EXACT');
    assert.equal(result.rooms.length, 1);
    assert.equal(result.rooms[0].roomCode, 'P101');
    assert.match(result.rooms[0].matchExplanation, /Thủ Đức/);
    assert.match(result.rooms[0].matchExplanation, /Máy lạnh/);
    assert.equal(result.pagination.totalItems, 1);
    assert.equal(result.pagination.totalPages, 1);
    assert.equal(result.suggestedAdjustments.length, 0);
    assert.ok(result.suggestedLinks.length >= 1);

    // Đảm bảo SĐT đã được che trước khi gửi sang Gemini
    assert.ok(!capturedPrompt.includes('0912345678'));
    assert.ok(capturedPrompt.includes('[PHONE_REDACTED]'));
    assert.equal(capturedQueries.length, 1);
    assert.deepEqual(capturedQueries[0].amenityIds, [CATALOG[0].id]);
  });

  it('tự động nới lỏng sang SIMILAR (tối đa 6 phòng) khi EXACT trả 0 phòng', async () => {
    const capturedQueries: RoomSearchRepositoryCriteria[] = [];

    const mockAi = createMockAiClient({
      async generateJson() {
        return {
          maxPrice: 3_000_000,
          minArea: 25,
          capacity: 2,
          locationKeyword: 'Thủ Đức',
          amenities: ['Máy lạnh', 'Gác lửng'],
          petFriendlyHint: true,
        };
      },
    });

    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms(criteria) {
        capturedQueries.push(criteria);
        if (capturedQueries.length === 1) {
          return { records: [], totalItems: 0 };
        }
        return {
          records: [makeRoomRecord({ monthlyRent: 3_400_000 })],
          totalItems: 1,
        };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Phòng Thủ Đức dưới 3tr trên 25m2 có máy lạnh gác lửng cho nuôi mèo',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.aiStatus, 'OK');
    assert.equal(result.matchType, 'SIMILAR');
    assert.equal(result.rooms.length, 1);
    assert.equal(result.pagination.pageSize, 6);
    assert.ok(result.suggestedAdjustments.length >= 1);
    assert.match(result.rooms[0].matchExplanation, /tương đồng/i);

    // Lần 1 là EXACT (có excludePetForbiddenHouseRules vì catalog không có amenity thú cưng)
    assert.equal(capturedQueries[0].excludePetForbiddenHouseRules, true);
    // Lần 2 là Bậc 1: nới maxPrice +20% (3_600_000), bỏ amenities/minArea/pet
    assert.equal(capturedQueries[1].maxPrice, 3_600_000);
    assert.equal(capturedQueries[1].locationKeyword, 'Thủ Đức');
    assert.equal(capturedQueries[1].amenityIds, undefined);
  });

  it('trả về matchType=NONE khi cả EXACT và các bậc nới lỏng đều không có phòng', async () => {
    const mockAi = createMockAiClient({
      async generateJson() {
        return {
          maxPrice: 1_500_000,
          locationKeyword: 'Quận 1',
          amenities: ['Máy lạnh'],
        };
      },
    });

    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms() {
        return { records: [], totalItems: 0 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Phòng Quận 1 dưới 1tr5 có máy lạnh',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.aiStatus, 'OK');
    assert.equal(result.matchType, 'NONE');
    assert.deepEqual(result.rooms, []);
    assert.equal(result.pagination.totalItems, 0);
    assert.ok(result.suggestedAdjustments.length >= 1);
  });

  it('chuyển sang fallback deterministic (aiStatus=DEGRADED, fallbackUsed=true) khi Gemini timeout/429 (BR-20)', async () => {
    const mockAi = createMockAiClient({
      async generateJson() {
        throw new AiServiceUnavailableError('TIMEOUT', 'Request timed out');
      },
    });

    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms() {
        return { records: [makeRoomRecord()], totalItems: 1 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Tìm phòng Thủ Đức dưới 3tr5 có máy lạnh',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.aiStatus, 'DEGRADED');
    assert.equal(result.fallbackUsed, true);
    assert.ok(typeof result.fallbackNotice === 'string' && result.fallbackNotice.length > 0);
    assert.equal(result.matchType, 'EXACT');
    assert.equal(result.parsedCriteria.maxPrice, 3_500_000);
    assert.equal(result.parsedCriteria.locationKeyword, 'Thủ Đức');
    assert.deepEqual(result.parsedCriteria.amenities, ['Máy lạnh']);
    assert.equal(result.rooms.length, 1);
  });

  it('nới lỏng sang Bậc 2a (giữ khu vực) và Bậc 2b (giữ tầm giá nới) khi Bậc 1 trả 0 phòng, đồng thời map petAmenityId nếu DB có tiện ích thú cưng', async () => {
    const petCatalog = [
      ...CATALOG,
      { id: '11111111-1111-4111-8111-111111111199', name: 'Cho nuôi thú cưng' },
    ];
    const capturedQueries: RoomSearchRepositoryCriteria[] = [];

    const mockAi = createMockAiClient({
      async generateJson() {
        return {
          minPrice: 2_000_000,
          maxPrice: 3_000_000,
          capacity: 2,
          locationKeyword: 'Thủ Đức',
          amenities: ['Máy lạnh'],
          petFriendlyHint: true,
        };
      },
    });

    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return petCatalog;
      },
      async searchPublicRooms(criteria) {
        capturedQueries.push(criteria);
        // Lần 1 (EXACT), lần 2 (Bậc 1), lần 3 (Bậc 2a) trả 0 -> lần 4 (Bậc 2b) trả phòng
        if (capturedQueries.length < 4) {
          return { records: [], totalItems: 0 };
        }
        return { records: [makeRoomRecord({ monthlyRent: 3_500_000 })], totalItems: 1 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Phòng Thủ Đức 2-3tr cho 2 người có máy lạnh, cho nuôi mèo',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.matchType, 'SIMILAR');
    assert.equal(capturedQueries.length, 4);
    // EXACT đã gắn petAmenityId và KHÔNG bật excludePetForbiddenHouseRules
    assert.ok(capturedQueries[0].amenityIds?.includes('11111111-1111-4111-8111-111111111199'));
    assert.equal(capturedQueries[0].excludePetForbiddenHouseRules, false);
    // Bậc 1 nới minPrice -20% (1_600_000) và maxPrice +20% (3_600_000)
    assert.equal(capturedQueries[1].minPrice, 1_600_000);
    assert.equal(capturedQueries[1].maxPrice, 3_600_000);
    // Bậc 2a giữ locationKeyword
    assert.equal(capturedQueries[2].locationKeyword, 'Thủ Đức');
    // Bậc 2b giữ giá nới bỏ locationKeyword và mô tả đủ cả minPrice & maxPrice
    assert.equal(capturedQueries[3].locationKeyword, undefined);
    assert.equal(capturedQueries[3].minPrice, 1_600_000);
    assert.equal(capturedQueries[3].maxPrice, 3_600_000);
    assert.match(result.rooms[0].matchExplanation, /từ 1,6 triệu đến 3,6 triệu/);
  });

  it('fallback sang DEGRADED khi Gemini trả JSON sai khóa schema ({ budget, district })', async () => {
    const mockAi = createMockAiClient({
      async generateJson() {
        return { budget: 3_500_000, district: 'Thủ Đức' };
      },
    });
    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms() {
        return { records: [makeRoomRecord()], totalItems: 1 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Phòng Thủ Đức dưới 3tr5 có máy lạnh',
      page: 1,
      pageSize: 10,
    });

    assert.equal(result.aiStatus, 'DEGRADED');
    assert.equal(result.fallbackUsed, true);
    assert.equal(result.parsedCriteria.maxPrice, 3_500_000);
  });

  it('hỗ trợ phân trang page > 1 và page > totalPages khi totalItems > 0 mà không nhảy sang SIMILAR', async () => {
    let repoCalls = 0;
    const mockAi = createMockAiClient({
      async generateJson() {
        return { locationKeyword: 'Thủ Đức', maxPrice: 3_500_000 };
      },
    });
    const mockRepo: RoomSearchRepository = {
      async findAllAmenities() {
        return CATALOG;
      },
      async searchPublicRooms() {
        repoCalls += 1;
        return { records: [], totalItems: 2 };
      },
    };

    const service = new RoomSearchService({ aiClient: mockAi, repository: mockRepo });
    const result = await service.search({
      query: 'Phòng Thủ Đức dưới 3tr5',
      page: 3,
      pageSize: 10,
    });

    assert.equal(result.matchType, 'EXACT');
    assert.deepEqual(result.rooms, []);
    assert.equal(result.pagination.page, 3);
    assert.equal(result.pagination.totalItems, 2);
    assert.equal(result.pagination.totalPages, 1);
    assert.equal(repoCalls, 1);
  });

  it('buildAiRoomSearchWhere luôn áp dụng PUBLIC_ROOM_VISIBILITY_WHERE (không lồng trùng) và lọc mềm petFriendlyHint mở rộng', () => {
    const whereWithPet = buildAiRoomSearchWhere({
      locationKeyword: 'Thủ Đức',
      maxPrice: 3_500_000,
      excludePetForbiddenHouseRules: true,
    });

    assert.ok(Array.isArray(whereWithPet.AND));
    assert.equal(whereWithPet.AND.length, 2);
    const baseAnd = (whereWithPet.AND[0] as any).AND;
    assert.equal(baseAnd[0].occupancyStatus, 'VACANT');
    assert.equal(baseAnd[0].adminLocked, false);
    const petClauses = (whereWithPet.AND[1] as any).property.OR[1].AND;
    assert.ok(petClauses.length >= 10);

    const whereNoPet = buildAiRoomSearchWhere({
      locationKeyword: 'Thủ Đức',
      excludePetForbiddenHouseRules: false,
    });
    assert.ok(Array.isArray(whereNoPet.AND));
    assert.equal((whereNoPet.AND[0] as any).occupancyStatus, 'VACANT');
  });
});
