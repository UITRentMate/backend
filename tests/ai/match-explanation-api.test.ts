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

const TENANT_ID = '550e8400-e29b-41d4-a716-446655440001';
const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440002';
const ADMIN_ID = '550e8400-e29b-41d4-a716-446655440003';
const LOCKED_ID = '550e8400-e29b-41d4-a716-446655440004';
const MY_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440101';
const CANDIDATE_PROFILE_ID = '550e8400-e29b-41d4-a716-446655440102';

const USERS: Record<string, { id: string; role: string; accountStatus: string; fullName: string }> = {
  [TENANT_ID]: { id: TENANT_ID, role: 'TENANT', accountStatus: 'ACTIVE', fullName: 'Tenant A' },
  [LANDLORD_ID]: { id: LANDLORD_ID, role: 'LANDLORD', accountStatus: 'ACTIVE', fullName: 'Landlord B' },
  [ADMIN_ID]: { id: ADMIN_ID, role: 'ADMIN', accountStatus: 'ACTIVE', fullName: 'Admin C' },
  [LOCKED_ID]: { id: LOCKED_ID, role: 'TENANT', accountStatus: 'LOCKED', fullName: 'Tenant Locked' },
};

const MY_PROFILE = {
  id: MY_PROFILE_ID,
  gender: 'MALE',
  preferredGender: 'MALE',
  districtKeyword: 'Thủ Đức',
  maxBudget: 3_500_000,
  sleepSchedule: 'EARLY',
  smoking: false,
  hasPets: false,
  cookingFrequency: 'OCCASIONALLY',
  noiseLevel: 'QUIET',
  university: 'UIT',
  major: 'SE',
  hometown: 'Đà Nẵng',
  status: 'SEARCHING',
  user: { role: 'TENANT', accountStatus: 'ACTIVE' },
};

const CANDIDATE_PROFILE = {
  ...MY_PROFILE,
  id: CANDIDATE_PROFILE_ID,
  hasPets: true,
};

const undo: Array<() => void> = [];

function stub(target: any, method: string, impl: (...args: any[]) => any): void {
  const original = target[method];
  target[method] = impl;
  undo.push(() => {
    target[method] = original;
  });
}

async function postExplain(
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
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/ai/roommate-match-explanation`, {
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

describe('POST /api/v1/ai/roommate-match-explanation — HTTP API, RBAC, Anti-IDOR, Rate Limit & Degradation', () => {
  beforeEach(() => {
    resetAiRateLimiterForTest();
    stub(prisma.user, 'findUnique', async (args: any) => USERS[args?.where?.id] ?? null);
    stub(prisma.roommateProfile, 'findUnique', async (args: any) => {
      if (args?.where?.userId === TENANT_ID) return MY_PROFILE;
      if (args?.where?.id === CANDIDATE_PROFILE_ID) return CANDIDATE_PROFILE;
      return null;
    });
    stub(prisma.roommateConnection, 'findFirst', async () => null);
    stub(prisma.roommateGroupMember, 'findFirst', async () => null);
  });

  afterEach(() => {
    while (undo.length > 0) {
      undo.pop()?.();
    }
    resetAiRateLimiterForTest();
  });

  test('401 UNAUTHORIZED khi thiếu token; 403 FORBIDDEN cho LANDLORD/ADMIN; 403 ACCOUNT_LOCKED cho tài khoản bị khóa', async () => {
    const noToken = await postExplain({ candidateProfileId: CANDIDATE_PROFILE_ID });
    assert.equal(noToken.status, 401);

    const landlordRes = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID },
      signAccessToken(LANDLORD_ID),
    );
    assert.equal(landlordRes.status, 403);
    assert.equal(landlordRes.body.code, 'FORBIDDEN');

    const adminRes = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID },
      signAccessToken(ADMIN_ID),
    );
    assert.equal(adminRes.status, 403);
    assert.equal(adminRes.body.code, 'FORBIDDEN');

    const lockedRes = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID },
      signAccessToken(LOCKED_ID),
    );
    assert.equal(lockedRes.status, 403);
    assert.equal(lockedRes.body.code, 'ACCOUNT_LOCKED');
  });

  test('400 VALIDATION_ERROR khi candidateProfileId sai UUID hoặc thừa trường', async () => {
    const token = signAccessToken(TENANT_ID);
    const badUuid = await postExplain({ candidateProfileId: 'invalid' }, token);
    assert.equal(badUuid.status, 400);
    assert.equal(badUuid.body.code, 'VALIDATION_ERROR');

    const extraField = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID, extra: 1 },
      token,
    );
    assert.equal(extraField.status, 400);
    assert.equal(extraField.body.code, 'VALIDATION_ERROR');
  });

  test('200 OK trả điểm hệ thống (90), 7 factors, diễn giải AI và header bảo mật', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      summary: 'Hai bạn đạt mức hòa hợp cao (90/100) với nhiều điểm tương đồng.',
      highlights: ['Cùng khu vực Thủ Đức', 'Cùng không hút thuốc'],
      considerations: ['Ứng viên có nuôi thú cưng'],
    }));

    const res = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID },
      signAccessToken(TENANT_ID),
    );

    assert.equal(res.status, 200);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(res.body.aiStatus, 'OK');
    assert.equal(res.body.fallbackUsed, false);
    assert.equal(res.body.score, 90);
    assert.equal(res.body.factors.length, 7);
    assert.equal(res.body.highlights.length, 2);
  });

  test('200 DEGRADED fallbackUsed=true vẫn trả đủ score=90 và 7 factors khi Gemini timeout (UC-35)', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => {
      throw new AiServiceUnavailableError('TIMEOUT', 'Gemini timed out');
    });

    const res = await postExplain(
      { candidateProfileId: CANDIDATE_PROFILE_ID },
      signAccessToken(TENANT_ID),
    );

    assert.equal(res.status, 200);
    assert.equal(res.body.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(res.body.fallbackUsed, true);
    assert.ok(typeof res.body.fallbackNotice === 'string' && res.body.fallbackNotice.length > 0);
    assert.equal(res.body.score, 90);
    assert.equal(res.body.factors.length, 7);
    assert.match(res.body.summary, /90\/100/);
  });

  test('429 RATE_LIMITED kèm Retry-After khi vượt 15 requests/60s', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      summary: 'Hai bạn có mức hòa hợp tốt.',
      highlights: ['Cùng khu vực'],
      considerations: [],
    }));
    const token = signAccessToken(TENANT_ID);

    for (let i = 0; i < 15; i += 1) {
      const ok = await postExplain({ candidateProfileId: CANDIDATE_PROFILE_ID }, token);
      assert.equal(ok.status, 200);
    }

    const blocked = await postExplain({ candidateProfileId: CANDIDATE_PROFILE_ID }, token);
    assert.equal(blocked.status, 429);
    assert.equal(blocked.body.code, 'RATE_LIMITED');
    assert.ok(Number(blocked.headers.get('retry-after')) >= 1);
  });

  test('422 ROOMMATE_PROFILE_REQUIRED khi caller chưa có hồ sơ và 404 Anti-IDOR khi target không tồn tại/PAUSED', async () => {
    const token = signAccessToken(TENANT_ID);

    stub(prisma.roommateProfile, 'findUnique', async () => null);
    const noProfileRes = await postExplain({ candidateProfileId: CANDIDATE_PROFILE_ID }, token);
    assert.equal(noProfileRes.status, 422);
    assert.equal(noProfileRes.body.code, 'ROOMMATE_PROFILE_REQUIRED');

    stub(prisma.roommateProfile, 'findUnique', async (args: any) => {
      if (args?.where?.userId === TENANT_ID) return MY_PROFILE;
      return { ...CANDIDATE_PROFILE, status: 'PAUSED' };
    });
    const pausedTargetRes = await postExplain({ candidateProfileId: CANDIDATE_PROFILE_ID }, token);
    assert.equal(pausedTargetRes.status, 404);
    assert.equal(pausedTargetRes.body.code, 'ROOMMATE_CANDIDATE_NOT_FOUND');
  });
});
