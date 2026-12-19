import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import { parseRoomSearchFallback } from '../../src/modules/ai/room-search.fallback';
import {
  sanitizeAiRoomSearchCriteria,
  validateRoomSearchBody,
} from '../../src/modules/ai/room-search.validation';

const SAMPLE_AMENITIES = [
  { id: '11111111-1111-4111-8111-111111111101', name: 'Máy lạnh' },
  { id: '11111111-1111-4111-8111-111111111102', name: 'Wi-Fi' },
  { id: '11111111-1111-4111-8111-111111111103', name: 'Gác lửng' },
  { id: '11111111-1111-4111-8111-111111111104', name: 'Máy giặt' },
  { id: '11111111-1111-4111-8111-111111111105', name: 'Bãi giữ xe' },
];

describe('BE-P5-06 validateRoomSearchBody', () => {
  it('chấp nhận payload hợp lệ và áp dụng mặc định page=1, pageSize=10', () => {
    const result = validateRoomSearchBody({
      query: '  Tìm phòng gần Thủ Đức dưới 3tr5 có máy lạnh  ',
    });

    assert.deepEqual(result, {
      query: 'Tìm phòng gần Thủ Đức dưới 3tr5 có máy lạnh',
      page: 1,
      pageSize: 10,
    });
  });

  it('chấp nhận page và pageSize hợp lệ trong biên 1..30', () => {
    const result = validateRoomSearchBody({
      query: 'Phòng Quận 7 có gác lửng',
      page: 2,
      pageSize: 30,
    });

    assert.deepEqual(result, {
      query: 'Phòng Quận 7 có gác lửng',
      page: 2,
      pageSize: 30,
    });
  });

  it('từ chối query dưới 3 ký tự hoặc vượt quá 300 ký tự', () => {
    assert.throws(
      () => validateRoomSearchBody({ query: 'ab' }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () => validateRoomSearchBody({ query: 'a'.repeat(301) }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );
  });

  it('từ chối pageSize > 30, page < 1 hoặc trường thừa', () => {
    assert.throws(
      () => validateRoomSearchBody({ query: 'Phòng Thủ Đức', pageSize: 31 }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () => validateRoomSearchBody({ query: 'Phòng Thủ Đức', page: 0 }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () => validateRoomSearchBody({ query: 'Phòng Thủ Đức', sql: 'DROP TABLE rooms' }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );

    assert.throws(
      () => validateRoomSearchBody({ query: 'Phòng Thủ Đức', page: 1001 }),
      (error: unknown) =>
        error instanceof ApiError &&
        error.statusCode === 400 &&
        error.code === 'VALIDATION_ERROR',
    );
  });

  it('loại bỏ ký tự điều khiển NUL (\\u0000) khỏi query trước khi truy vấn DB', () => {
    const result = validateRoomSearchBody({
      query: 'Tìm phòng tại Làng\u0000Đại Học dưới 3tr',
    });
    assert.ok(!result.query.includes('\u0000'));
  });
});

describe('BE-P5-06 sanitizeAiRoomSearchCriteria', () => {
  it('chuẩn hóa JSON hợp lệ từ Gemini và map đúng danh mục tiện ích DB', () => {
    const sanitized = sanitizeAiRoomSearchCriteria(
      {
        minPrice: 2000000,
        maxPrice: 3500000,
        minArea: 20,
        capacity: 2,
        locationKeyword: '  Thủ Đức  ',
        amenities: ['may lanh', 'Wi-Fi', 'Hồ bơi vô cực (không có trong DB)'],
        petFriendlyHint: true,
      },
      SAMPLE_AMENITIES,
    );

    assert.deepEqual(sanitized, {
      minPrice: 2000000,
      maxPrice: 3500000,
      minArea: 20,
      capacity: 2,
      locationKeyword: 'Thủ Đức',
      amenities: ['Máy lạnh', 'Wi-Fi'],
      petFriendlyHint: true,
    });
  });

  it('loại bỏ giá âm, sai kiểu, cắt chuỗi vượt 100 ký tự và tự hoán đổi khi minPrice > maxPrice', () => {
    const sanitized = sanitizeAiRoomSearchCriteria(
      {
        minPrice: 4000000,
        maxPrice: 2500000,
        minArea: -15,
        capacity: 'hai',
        locationKeyword: `${'Thủ Đức '.repeat(20)}`,
        amenities: [123, 'MÁY LẠNH', 'máy lạnh'],
        petFriendlyHint: 'yes',
      },
      SAMPLE_AMENITIES,
    );

    assert.ok(sanitized);
    assert.equal(sanitized.minPrice, 2500000);
    assert.equal(sanitized.maxPrice, 4000000);
    assert.equal(sanitized.minArea, null);
    assert.equal(sanitized.capacity, null);
    assert.ok(sanitized.locationKeyword !== null && sanitized.locationKeyword.length <= 100);
    assert.deepEqual(sanitized.amenities, ['Máy lạnh']);
    assert.equal(sanitized.petFriendlyHint, false);
  });

  it('trả về null nếu phản hồi từ Gemini không phải object hợp lệ hoặc chỉ chứa khóa lạ', () => {
    assert.equal(sanitizeAiRoomSearchCriteria(null, SAMPLE_AMENITIES), null);
    assert.equal(sanitizeAiRoomSearchCriteria('SELECT * FROM rooms', SAMPLE_AMENITIES), null);
    assert.equal(sanitizeAiRoomSearchCriteria(['Máy lạnh'], SAMPLE_AMENITIES), null);
    assert.equal(
      sanitizeAiRoomSearchCriteria({ budget: 3_500_000, district: 'Thủ Đức' }, SAMPLE_AMENITIES),
      null,
    );
  });
});

describe('BE-P5-06 parseRoomSearchFallback (Deterministic Vietnamese Regex/Keyword)', () => {
  it('trích xuất chính xác "dưới 3tr5", khu vực và tiện ích "máy lạnh"', () => {
    const parsed = parseRoomSearchFallback(
      'Tìm phòng gần Thủ Đức dưới 3tr5 có máy lạnh cho 2 người',
      SAMPLE_AMENITIES,
    );

    assert.equal(parsed.minPrice, null);
    assert.equal(parsed.maxPrice, 3_500_000);
    assert.equal(parsed.capacity, 2);
    assert.equal(parsed.locationKeyword, 'Thủ Đức');
    assert.deepEqual(parsed.amenities, ['Máy lạnh']);
    assert.equal(parsed.petFriendlyHint, false);
  });

  it('trích xuất khoảng giá "2-4 triệu", diện tích "25m2" và nhu cầu nuôi thú cưng', () => {
    const parsed = parseRoomSearchFallback(
      'Cần phòng 2-4 triệu diện tích 25m2 tại Bình Thạnh có gác lửng, cho nuôi mèo',
      SAMPLE_AMENITIES,
    );

    assert.equal(parsed.minPrice, 2_000_000);
    assert.equal(parsed.maxPrice, 4_000_000);
    assert.equal(parsed.minArea, 25);
    assert.equal(parsed.locationKeyword, 'Bình Thạnh');
    assert.deepEqual(parsed.amenities, ['Gác lửng']);
    assert.equal(parsed.petFriendlyHint, true);
  });

  it('trích xuất giá kiểu "3.5 triệu", "trên 2tr" và tiện ích không dấu "wifi", "may giat"', () => {
    const parsedMax = parseRoomSearchFallback(
      'Phòng Quận 7 tối đa 3.5 triệu có wifi và may giat',
      SAMPLE_AMENITIES,
    );
    assert.equal(parsedMax.maxPrice, 3_500_000);
    assert.equal(parsedMax.locationKeyword, 'Quận 7');
    assert.deepEqual(parsedMax.amenities.sort(), ['Máy giặt', 'Wi-Fi'].sort());

    const parsedMin = parseRoomSearchFallback('Phòng trên 2tr5 ở Gò Vấp', SAMPLE_AMENITIES);
    assert.equal(parsedMin.minPrice, 2_500_000);
    assert.equal(parsedMin.locationKeyword, 'Gò Vấp');
  });

  it('không nhầm diện tích "trên 20m2" / "khoảng 25m2" / "từ 20m2 đến 30m2" thành giá tiền', () => {
    const a = parseRoomSearchFallback('Tìm phòng trên 20m2 ở Thủ Đức', SAMPLE_AMENITIES);
    assert.equal(a.minArea, 20);
    assert.equal(a.minPrice, null);
    assert.equal(a.maxPrice, null);
    assert.equal(a.locationKeyword, 'Thủ Đức');

    const b = parseRoomSearchFallback('Phòng khoảng 25m2 dưới 3tr5', SAMPLE_AMENITIES);
    assert.equal(b.minArea, 25);
    assert.equal(b.maxPrice, 3_500_000);

    const c = parseRoomSearchFallback('Phòng từ 20m2 đến 30m2 giá 3500k', SAMPLE_AMENITIES);
    assert.equal(c.minArea, 20);
    assert.equal(c.maxPrice, 3_500_000);
    assert.equal(c.minPrice, null);
  });

  it('xử lý đúng câu phủ định thú cưng, giới từ không dấu, không bắt nhầm location/synonym và chặn giá tràn số', () => {
    const noPet = parseRoomSearchFallback(
      'Phòng ở dưới 3tr không nuôi thú cưng, mang theo đồ cá nhân',
      SAMPLE_AMENITIES,
    );
    assert.equal(noPet.petFriendlyHint, false);
    assert.equal(noPet.locationKeyword, null);
    assert.deepEqual(noPet.amenities, []);

    const unaccented = parseRoomSearchFallback(
      'Tim phong o Binh Duong duoi 3tr',
      SAMPLE_AMENITIES,
    );
    assert.equal(unaccented.locationKeyword, 'Binh Duong');
    assert.equal(unaccented.maxPrice, 3_000_000);

    const hugePrice = parseRoomSearchFallback(`Phòng dưới ${'9'.repeat(50)}tr`, SAMPLE_AMENITIES);
    assert.equal(hugePrice.maxPrice, null);
  });

  it('giữ nguyên dấu tiếng Việt cho địa danh ngoài danh mục và không cắt nhầm Chợ / Ngã Tư / Gia Định / Cô Giang', () => {
    assert.equal(
      parseRoomSearchFallback('Tìm phòng gần Võ Văn Ngân dưới 3tr5', SAMPLE_AMENITIES).locationKeyword,
      'Võ Văn Ngân',
    );
    assert.equal(
      parseRoomSearchFallback('Tìm phòng ở Bình Dương dưới 3tr', SAMPLE_AMENITIES).locationKeyword,
      'Bình Dương',
    );
    assert.equal(
      parseRoomSearchFallback('Phòng gần ĐH Bách Khoa có máy lạnh', SAMPLE_AMENITIES).locationKeyword,
      'ĐH Bách Khoa',
    );
    assert.equal(
      parseRoomSearchFallback('Phòng gần Chợ Bến Thành dưới 4tr', SAMPLE_AMENITIES).locationKeyword,
      'Chợ Bến Thành',
    );
    assert.equal(
      parseRoomSearchFallback('Phòng gần Ngã Tư Hàng Xanh cho 2 người', SAMPLE_AMENITIES).locationKeyword,
      'Ngã Tư Hàng Xanh',
    );
    assert.equal(
      parseRoomSearchFallback('Phòng ở Gia Định giá 3.500.000đ', SAMPLE_AMENITIES).locationKeyword,
      'Gia Định',
    );
    assert.equal(
      parseRoomSearchFallback('Phòng tại Cô Giang có wifi', SAMPLE_AMENITIES).locationKeyword,
      'Cô Giang',
    );
  });

  it('nhận diện đầy đủ số tiền VNĐ (3.500.000, 3.500.000đ, 3,500,000 vnd, 3500000) và 3tr500', () => {
    assert.equal(
      parseRoomSearchFallback('Tìm phòng dưới 3.500.000 ở Thủ Đức', SAMPLE_AMENITIES).maxPrice,
      3_500_000,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng giá 3.500.000đ tại Bình Thạnh', SAMPLE_AMENITIES).maxPrice,
      3_500_000,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng 3,500,000 vnd có máy lạnh', SAMPLE_AMENITIES).maxPrice,
      3_500_000,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng 3500000 ở Quận 7', SAMPLE_AMENITIES).maxPrice,
      3_500_000,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng dưới 3tr500 có wifi', SAMPLE_AMENITIES).maxPrice,
      3_500_000,
    );
    const vndRange = parseRoomSearchFallback(
      'Phòng 2.500.000 - 3.500.000đ tại Thủ Đức',
      SAMPLE_AMENITIES,
    );
    assert.equal(vndRange.minPrice, 2_500_000);
    assert.equal(vndRange.maxPrice, 3_500_000);

    const mixedRange = parseRoomSearchFallback('Phòng 2.500.000 - 3tr5 ở Thủ Đức', SAMPLE_AMENITIES);
    assert.equal(mixedRange.minPrice, 2_500_000);
    assert.equal(mixedRange.maxPrice, 3_500_000);
  });

  it('không bắt nhầm mã phòng, số thường, SĐT, tiền cọc làm giá thuê và cắt sạch đuôi địa danh', () => {
    assert.equal(
      parseRoomSearchFallback('Phòng mã 102030 ở Thủ Đức', SAMPLE_AMENITIES).maxPrice,
      null,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng số 123456789 ở Thủ Đức', SAMPLE_AMENITIES).maxPrice,
      null,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng liên hệ 090.123.456 ở Thủ Đức', SAMPLE_AMENITIES).maxPrice,
      null,
    );
    assert.equal(
      parseRoomSearchFallback('Phòng ở Thủ Đức đặt cọc 500.000', SAMPLE_AMENITIES).maxPrice,
      null,
    );

    assert.equal(
      parseRoomSearchFallback('Phòng ở Võ Văn Ngân giá rẻ', SAMPLE_AMENITIES).locationKeyword,
      'Võ Văn Ngân',
    );
    const tanCang = parseRoomSearchFallback(
      'Phòng ở Tân Cảng không cho nuôi thú cưng',
      SAMPLE_AMENITIES,
    );
    assert.equal(tanCang.locationKeyword, 'Tân Cảng');
    assert.equal(tanCang.petFriendlyHint, false);

    const hoConRua = parseRoomSearchFallback(
      'Phòng ở khu vực Hồ Con Rùa wifi',
      SAMPLE_AMENITIES,
    );
    assert.equal(hoConRua.locationKeyword, 'Hồ Con Rùa');
    assert.deepEqual(hoConRua.amenities, ['Wi-Fi']);
  });
});
