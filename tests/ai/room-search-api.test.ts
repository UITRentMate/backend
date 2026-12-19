import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import {
  AiServiceUnavailableError,
  GeminiAiClient,
} from '../../src/infrastructure/ai/gemini.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import { resetAiRateLimiterForTest } from '../../src/modules/ai/ai.shared';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const USER_A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SAMPLE_AMENITY = { id: '11111111-1111-4111-8111-111111111101', name: 'Máy lạnh' };
const SAMPLE_ROOM_RECORD = {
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
    propertyAmenities: [],
  },
  images: [{ imageUrl: 'https://example.com/room.jpg' }],
  roomAmenities: [{ amenity: SAMPLE_AMENITY }],
};

const undo: Array<() => void> = [];

function stub(target: any, method: string, impl: (...args: any[]) => any): void {
  const original = target[method];
  target[method] = impl;
  undo.push(() => {
    target[method] = original;
  });
}

async function postRoomSearch(
  body: unknown,
  token?: string,
): Promise<{ status: number; headers: Headers; body: any }> {
  const server = app.listen(0);
  try {
    const port = (server.address() as AddressInfo).port;
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/ai/room-search`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    });
    const payload = await response.json();
    return { status: response.status, headers: response.headers, body: payload };
  } finally {
    server.close();
  }
}

describe('POST /api/v1/ai/room-search — HTTP API, Soft Auth, Validation, Rate Limit & Degradation', () => {
  beforeEach(() => {
    resetAiRateLimiterForTest();
    stub(prisma.amenity, 'findMany', async () => [SAMPLE_AMENITY]);
    stub(prisma.room, 'findMany', async () => [SAMPLE_ROOM_RECORD]);
    stub(prisma.room, 'count', async () => 1);
  });

  afterEach(() => {
    while (undo.length > 0) {
      undo.pop()?.();
    }
    resetAiRateLimiterForTest();
  });

  test('200 OK cho khách (không token), trả về EXACT + header bảo mật', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      maxPrice: 3_500_000,
      locationKeyword: 'Thủ Đức',
      amenities: ['Máy lạnh'],
      petFriendlyHint: false,
    }));

    const res = await postRoomSearch({
      query: 'Tìm phòng Thủ Đức dưới 3tr5 có máy lạnh',
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.body.aiStatus, 'OK');
    assert.equal(res.body.fallbackUsed, false);
    assert.equal(res.body.matchType, 'EXACT');
    assert.equal(res.body.rooms.length, 1);
    assert.equal(res.body.rooms[0].roomCode, 'P101');
  });

  test('200 OK khi gửi Bearer token lỗi/hết hạn (optionalAuth mềm không trả 401)', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      maxPrice: 3_500_000,
      locationKeyword: 'Thủ Đức',
    }));

    const res = await postRoomSearch(
      { query: 'Tìm phòng Thủ Đức dưới 3tr5' },
      'invalid.jwt.token',
    );

    assert.equal(res.status, 200);
    assert.equal(res.body.aiStatus, 'OK');
    assert.equal(res.body.matchType, 'EXACT');
  });

  test('400 VALIDATION_ERROR khi thiếu body, page=0, thừa trường (.strict) hoặc pageSize > 30', async () => {
    const emptyBody = await postRoomSearch({});
    assert.equal(emptyBody.status, 400);
    assert.equal(emptyBody.body.code, 'VALIDATION_ERROR');

    const shortRes = await postRoomSearch({ query: 'ab' });
    assert.equal(shortRes.status, 400);
    assert.equal(shortRes.body.code, 'VALIDATION_ERROR');

    const zeroPage = await postRoomSearch({ query: 'Tìm phòng Thủ Đức', page: 0 });
    assert.equal(zeroPage.status, 400);
    assert.equal(zeroPage.body.code, 'VALIDATION_ERROR');

    const extraField = await postRoomSearch({ query: 'Tìm phòng Thủ Đức', extra: true });
    assert.equal(extraField.status, 400);
    assert.equal(extraField.body.code, 'VALIDATION_ERROR');

    const badPageSize = await postRoomSearch({
      query: 'Tìm phòng Thủ Đức',
      pageSize: 31,
    });
    assert.equal(badPageSize.status, 400);
    assert.equal(badPageSize.body.code, 'VALIDATION_ERROR');
  });

  test('200 DEGRADED fallbackUsed=true khi Gemini timeout (BR-20 không trả 500)', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => {
      throw new AiServiceUnavailableError('TIMEOUT', 'Gemini timed out');
    });

    const res = await postRoomSearch({
      query: 'Tìm phòng Thủ Đức dưới 3tr5 có máy lạnh',
    });

    assert.equal(res.status, 200);
    assert.equal(res.body.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.body.fallbackUsed, true);
    assert.ok(typeof res.body.fallbackNotice === 'string' && res.body.fallbackNotice.length > 0);
    assert.equal(res.body.parsedCriteria.maxPrice, 3_500_000);
    assert.equal(res.body.parsedCriteria.locationKeyword, 'Thủ Đức');
    assert.deepEqual(res.body.parsedCriteria.amenities, ['Máy lạnh']);
  });

  test('429 RATE_LIMITED kèm Retry-After khi vượt 15 requests/60s, tách biệt bucket user vs guest IP', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      locationKeyword: 'Thủ Đức',
    }));

    // 15 request của guest (IP) thành công
    for (let i = 0; i < 15; i += 1) {
      const okRes = await postRoomSearch({ query: 'Phòng Thủ Đức giá rẻ' });
      assert.equal(okRes.status, 200);
    }

    // Request thứ 16 của guest bị 429
    const blockedGuest = await postRoomSearch({ query: 'Phòng Thủ Đức giá rẻ' });
    assert.equal(blockedGuest.status, 429);
    assert.equal(blockedGuest.body.code, 'RATE_LIMITED');
    assert.ok(Number(blockedGuest.headers.get('retry-after')) >= 1);

    // Người dùng đã đăng nhập với token hợp lệ có bucket riêng user:<id> nên vẫn được 200
    const userToken = signAccessToken(USER_A_ID);
    const authedRes = await postRoomSearch({ query: 'Phòng Thủ Đức giá rẻ' }, userToken);
    assert.equal(authedRes.status, 200);
  });
});
