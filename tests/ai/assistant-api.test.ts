import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';
import { app } from '../../src/app';
import { AI_DEGRADED_STATUS } from '../../src/common/constants/ai.constants';
import { CONTRACT_STATUS } from '../../src/common/constants/phase3-status';
import {
  AiServiceUnavailableError,
  GeminiAiClient,
} from '../../src/infrastructure/ai/gemini.client';
import { prisma } from '../../src/infrastructure/database/prisma';
import { resetAiRateLimiterForTest } from '../../src/modules/ai/ai.shared';
import { getSuggestedLinksForRole } from '../../src/modules/ai/assistant.service';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const LANDLORD_ID = '22222222-2222-4222-8222-222222222222';
const ADMIN_ID = '33333333-3333-4333-8333-333333333333';
const LOCKED_ID = '44444444-4444-4444-8444-444444444444';

const USERS_BY_ID: Record<string, { id: string; role: string; accountStatus: string; fullName: string }> = {
  [TENANT_ID]: { id: TENANT_ID, role: 'TENANT', accountStatus: 'ACTIVE', fullName: 'Tenant Active' },
  [LANDLORD_ID]: { id: LANDLORD_ID, role: 'LANDLORD', accountStatus: 'ACTIVE', fullName: 'Landlord Active' },
  [ADMIN_ID]: { id: ADMIN_ID, role: 'ADMIN', accountStatus: 'ACTIVE', fullName: 'Admin Active' },
  [LOCKED_ID]: { id: LOCKED_ID, role: 'TENANT', accountStatus: 'LOCKED', fullName: 'Tenant Locked' },
};

const undo: Array<() => void> = [];

function stub(target: any, method: string, impl: (...args: any[]) => any): void {
  const original = target[method];
  target[method] = impl;
  undo.push(() => {
    target[method] = original;
  });
}

async function postAssistantQuery(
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
    const response = await fetch(`http://127.0.0.1:${port}/api/v1/ai/assistant/query`, {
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

describe('POST /api/v1/ai/assistant/query — HTTP API, Auth, Validation, Rate Limit & Degradation', () => {
  beforeEach(() => {
    resetAiRateLimiterForTest();
    stub(prisma.user, 'findUnique', async (args: any) => USERS_BY_ID[args?.where?.id] ?? null);
    stub(prisma.user, 'count', async () => 12);
    stub(prisma.property, 'findMany', async () => []);
    stub(prisma.property, 'count', async () => 3);
    stub(prisma.room, 'findMany', async () => []);
    stub(prisma.room, 'count', async () => 20);
    stub(prisma.contract, 'findMany', async () => []);
    stub(prisma.invoice, 'findMany', async () => []);
    stub(prisma.invoicePaymentProof, 'findMany', async () => []);
    stub(prisma.renewalRequest, 'findMany', async () => []);
    stub(prisma.terminationNotice, 'findMany', async () => []);
    stub(prisma.liquidation, 'findMany', async () => []);
    stub(prisma.repairTicket, 'findMany', async () => []);
    stub(prisma.repairTicket, 'count', async () => 2);
    stub(prisma.complaint, 'findMany', async () => []);
    stub(prisma.complaint, 'count', async () => 1);
    stub(prisma.viewingAppointment, 'findMany', async () => []);
    stub(prisma.rentalRequest, 'findMany', async () => []);
    stub(prisma.landlordApplication, 'findMany', async () => []);
    stub(prisma.landlordApplication, 'count', async () => 1);
    stub(prisma.auditLog, 'findMany', async () => []);
  });

  afterEach(() => {
    resetAiRateLimiterForTest();
    while (undo.length > 0) {
      undo.pop()!();
    }
  });

  test('thiếu token trả 401 UNAUTHORIZED', async () => {
    const res = await postAssistantQuery({ question: 'Xin chào' });
    assert.equal(res.status, 401);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'UNAUTHORIZED');
  });

  test('tài khoản LOCKED trả 403 ACCOUNT_LOCKED', async () => {
    const token = signAccessToken(LOCKED_ID);
    const res = await postAssistantQuery({ question: 'Xin chào' }, token);
    assert.equal(res.status, 403);
    assert.equal(res.body.success, false);
    assert.equal(res.body.code, 'ACCOUNT_LOCKED');
  });

  test('validation lỗi (question < 3, > 500 hoặc history > 6) trả 400 VALIDATION_ERROR', async () => {
    const token = signAccessToken(TENANT_ID);

    const shortRes = await postAssistantQuery({ question: 'hi' }, token);
    assert.equal(shortRes.status, 400);
    assert.equal(shortRes.body.code, 'VALIDATION_ERROR');

    const longRes = await postAssistantQuery({ question: 'a'.repeat(501) }, token);
    assert.equal(longRes.status, 400);
    assert.equal(longRes.body.code, 'VALIDATION_ERROR');

    const historyRes = await postAssistantQuery(
      {
        question: 'Xin chào',
        history: Array.from({ length: 7 }, () => ({ role: 'user', content: 'hi' })),
      },
      token,
    );
    assert.equal(historyRes.status, 400);
    assert.equal(historyRes.body.code, 'VALIDATION_ERROR');
  });

  test('vượt ngưỡng rate limit (> 15 req/60s cùng user) trả 429 RATE_LIMITED + Retry-After, reset khôi phục bình thường', async () => {
    const token = signAccessToken(TENANT_ID);
    stub(GeminiAiClient.prototype, 'generateJson', async () => ({
      answer: 'Xin chào bạn!',
      foundRelevantData: false,
      references: [],
    }));

    for (let i = 0; i < 15; i += 1) {
      const okRes = await postAssistantQuery({ question: 'Xin chào' }, token);
      assert.equal(okRes.status, 200);
    }

    const blockedRes = await postAssistantQuery({ question: 'Xin chào' }, token);
    assert.equal(blockedRes.status, 429);
    assert.equal(blockedRes.body.success, false);
    assert.equal(blockedRes.body.code, 'RATE_LIMITED');
    const retryAfter = Number(blockedRes.headers.get('retry-after'));
    assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1);

    resetAiRateLimiterForTest();
    const recoveredRes = await postAssistantQuery({ question: 'Xin chào' }, token);
    assert.equal(recoveredRes.status, 200);
  });

  test('request hợp lệ (TENANT, LANDLORD, ADMIN) trả 200 OK kèm Cache-Control: no-store và X-Content-Type-Options: nosniff', async () => {
    const contractId = '550e8400-e29b-41d4-a716-446655440010';
    const propId = '550e8400-e29b-41d4-a716-446655440020';

    stub(prisma.contract, 'findMany', async () => [
      {
        id: contractId,
        roomId: '550e8400-e29b-41d4-a716-446655440030',
        tenantId: TENANT_ID,
        startDate: new Date('2026-01-01'),
        endDate: new Date('2026-12-31'),
        status: CONTRACT_STATUS.ACTIVE,
        pendingMoveout: false,
        rentSnapshot: 3500000,
        depositSnapshot: 3500000,
        electricityRate: 3500,
        waterRate: 15000,
        depositCarried: 0,
        holdExpiresAt: null,
        depositDeadlineAt: null,
        activatedAt: new Date('2026-01-01'),
        room: {
          id: '550e8400-e29b-41d4-a716-446655440030',
          roomCode: 'P101',
          property: { id: propId, name: 'Nhà trọ An Bình', address: '12 Thủ Đức' },
        },
        contractResidents: [],
      },
    ]);
    stub(prisma.property, 'findMany', async () => [
      {
        id: propId,
        landlordId: LANDLORD_ID,
        name: 'Nhà trọ An Bình',
        address: '12 Thủ Đức',
        houseRules: null,
        status: 'ACTIVE',
        createdAt: new Date('2026-01-01'),
      },
    ]);

    stub(GeminiAiClient.prototype, 'generateJson', async (opts: any) => {
      if (String(opts.prompt).includes(contractId)) {
        return {
          answer: 'Bạn có 1 hợp đồng đang ACTIVE tại phòng P101.',
          foundRelevantData: true,
          references: [{ type: 'CONTRACT', id: contractId, label: 'Hợp đồng phòng P101' }],
        };
      }
      if (String(opts.prompt).includes(propId)) {
        return {
          answer: 'Bạn đang quản lý khu trọ Nhà trọ An Bình.',
          foundRelevantData: true,
          references: [{ type: 'PROPERTY', id: propId, label: 'Khu trọ Nhà trọ An Bình' }],
        };
      }
      return {
        answer: 'Hệ thống đang có 12 người dùng.',
        foundRelevantData: true,
        references: [{ type: 'PLATFORM_STATS', id: 'platform-overview', label: 'Thống kê' }],
      };
    });

    const tenantRes = await postAssistantQuery(
      { question: 'Xem hợp đồng của tôi' },
      signAccessToken(TENANT_ID),
    );
    assert.equal(tenantRes.status, 200);
    assert.equal(tenantRes.headers.get('cache-control'), 'no-store');
    assert.equal(tenantRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(tenantRes.body.aiStatus, 'OK');
    assert.equal(tenantRes.body.foundRelevantData, true);
    assert.equal(tenantRes.body.references[0].id, contractId);

    const landlordRes = await postAssistantQuery(
      { question: 'Xem khu trọ của tôi' },
      signAccessToken(LANDLORD_ID),
    );
    assert.equal(landlordRes.status, 200);
    assert.equal(landlordRes.body.aiStatus, 'OK');
    assert.equal(landlordRes.body.references[0].id, propId);

    const adminRes = await postAssistantQuery(
      { question: 'Thống kê tổng quan người dùng trên hệ thống' },
      signAccessToken(ADMIN_ID),
    );
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.aiStatus, 'OK');
    assert.equal(adminRes.body.references[0].id, 'platform-overview');
  });

  test('Gemini lỗi AiServiceUnavailableError trả 200 OK với aiStatus=DEGRADED và suggestedLinks theo role', async () => {
    stub(GeminiAiClient.prototype, 'generateJson', async () => {
      throw new AiServiceUnavailableError('UPSTREAM_ERROR', 'Gemini 503');
    });

    const tenantRes = await postAssistantQuery(
      { question: 'Xin chào, hướng dẫn sử dụng' },
      signAccessToken(TENANT_ID),
    );
    assert.equal(tenantRes.status, 200);
    assert.equal(tenantRes.headers.get('cache-control'), 'no-store');
    assert.equal(tenantRes.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(tenantRes.body.aiStatus, AI_DEGRADED_STATUS);
    assert.equal(tenantRes.body.fallbackUsed, true);
    assert.equal(tenantRes.body.foundRelevantData, false);
    assert.deepEqual(tenantRes.body.references, []);
    assert.deepEqual(tenantRes.body.suggestedLinks, getSuggestedLinksForRole('TENANT'));

    const adminRes = await postAssistantQuery(
      { question: 'Thống kê tổng quan hệ thống' },
      signAccessToken(ADMIN_ID),
    );
    assert.equal(adminRes.status, 200);
    assert.equal(adminRes.body.aiStatus, AI_DEGRADED_STATUS);
    assert.deepEqual(adminRes.body.suggestedLinks, getSuggestedLinksForRole('ADMIN'));
  });
});
