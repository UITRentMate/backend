import assert from 'node:assert/strict';
import { afterEach, describe, test } from 'node:test';

import {
  AI_DEGRADED_STATUS,
  AI_LIMITS,
  DEFAULT_GEMINI_MODEL,
} from '../src/common/constants/ai.constants';
import {
  CHAT_LIMITS,
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
  SOCKET_EVENTS,
} from '../src/common/constants/chat.constants';
import {
  getEventTypesByCategory,
  getNotificationCategory,
  NOTIFICATION_CATEGORY,
  NOTIFICATION_CATEGORY_BY_EVENT,
  NOTIFICATION_EVENT_TYPE,
} from '../src/common/constants/phase3-status';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_GENDER,
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_NOTIFICATION_EVENT_TYPE,
  ROOMMATE_PROFILE_STATUS,
  ROOMMATE_RULES,
  SLEEP_SCHEDULE,
} from '../src/common/constants/roommate.constants';
import { getAiConfig } from '../src/config/env';
import { AiServiceUnavailableError, GeminiAiClient } from '../src/infrastructure/ai/gemini.client';
import { prisma } from '../src/infrastructure/database/prisma';
import { NotificationRepository } from '../src/modules/notifications/notification.repository';

describe('Phase 5 AI Env Configuration (BE-P5-00)', () => {
  test('getAiConfig returns safe defaults when GEMINI_API_KEY is missing without crashing', () => {
    const config = getAiConfig({});
    assert.deepEqual(config, {
      apiKey: '',
      model: 'gemini-3.5-flash-lite',
      timeoutMs: 12000,
    });
  });

  test('getAiConfig trims GEMINI_API_KEY / GEMINI_MODEL and falls back safely on invalid AI_TIMEOUT_MS', () => {
    assert.deepEqual(
      getAiConfig({
        GEMINI_API_KEY: '  test-key-123  ',
        GEMINI_MODEL: '  gemini-2.5-pro  ',
        AI_TIMEOUT_MS: '5000',
      }),
      {
        apiKey: 'test-key-123',
        model: 'gemini-2.5-pro',
        timeoutMs: 5000,
      },
    );

    assert.equal(getAiConfig({ AI_TIMEOUT_MS: 'not-a-number' }).timeoutMs, 12000);
    assert.equal(getAiConfig({ AI_TIMEOUT_MS: '-100' }).timeoutMs, 12000);
    assert.equal(getAiConfig({ AI_TIMEOUT_MS: '0' }).timeoutMs, 12000);
  });
});

describe('Phase 5 Domain Constants (Kiểu B) & PostgreSQL VARCHAR compatibility', () => {
  test('mọi hằng số trạng thái ở ghép & chat đều vừa khít PostgreSQL VARCHAR', () => {
    for (const val of Object.values(ROOMMATE_PROFILE_STATUS)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(ROOMMATE_GENDER)) {
      assert.ok(val.length <= 12);
    }
    for (const val of Object.values(PREFERRED_GENDER)) {
      assert.ok(val.length <= 12);
    }
    for (const val of Object.values(SLEEP_SCHEDULE)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(COOKING_FREQUENCY)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(NOISE_LEVEL)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(ROOMMATE_CONNECTION_STATUS)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(ROOMMATE_GROUP_STATUS)) {
      assert.ok(val.length <= 25);
    }
    for (const val of Object.values(ROOMMATE_GROUP_MEMBER_ROLE)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(ROOMMATE_GROUP_INVITATION_STATUS)) {
      assert.ok(val.length <= 20);
    }
    for (const val of Object.values(CONVERSATION_CATEGORY)) {
      assert.ok(val.length <= 25);
    }
    for (const val of Object.values(CONVERSATION_RELATED_TYPE)) {
      assert.ok(val.length <= 30);
    }
  });

  test('quy tắc ở ghép, chat và AI constants khớp đặc tả Phase 5', () => {
    assert.deepEqual(ROOMMATE_RULES, {
      MIN_GROUP_CAPACITY: 2,
      MAX_GROUP_CAPACITY: 6,
      MAX_BUDGET_DIFF_RATIO: 0.5,
      GROUP_CODE_LENGTH: 8,
    });

    assert.equal(CHAT_LIMITS.MAX_MESSAGE_LENGTH, 2000);
    assert.equal(CHAT_LIMITS.MAX_PREVIEW_LENGTH, 120);
    assert.equal(CHAT_LIMITS.MAX_ATTACHMENT_BYTES, 5 * 1024 * 1024);

    assert.deepEqual(Object.values(SOCKET_EVENTS), [
      'message:new',
      'messages:read',
      'conversation:updated',
      'conversation:deleted',
      'conversation:join',
      'conversation:leave',
      'conversation:typing',
      'notification:new',
    ]);

    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-3.5-flash-lite');
    assert.equal(AI_DEGRADED_STATUS, 'DEGRADED');
    assert.deepEqual(AI_LIMITS, {
      MAX_QUESTION_LENGTH: 500,
      MAX_HISTORY_MESSAGES: 6,
      MAX_SEARCH_QUERY_LENGTH: 300,
      MAX_CONTEXT_RECORDS: 15,
      DEFAULT_TIMEOUT_MS: 12000,
    });
  });

  test('NOTIFICATION_CATEGORY.ROOMMATE và toàn bộ 10 event ở ghép tích hợp đầy đủ vào phase3-status.ts', () => {
    assert.equal(NOTIFICATION_CATEGORY.ROOMMATE, 'ROOMMATE');

    const roommateEvents = Object.values(ROOMMATE_NOTIFICATION_EVENT_TYPE);
    assert.equal(roommateEvents.length, 10);

    for (const eventType of roommateEvents) {
      assert.ok(eventType.length <= 40, `${eventType} vượt quá VARCHAR(40)`);
      assert.ok(eventType in NOTIFICATION_EVENT_TYPE, `${eventType} thiếu trong NOTIFICATION_EVENT_TYPE`);
      assert.ok(
        eventType in NOTIFICATION_CATEGORY_BY_EVENT,
        `${eventType} thiếu trong NOTIFICATION_CATEGORY_BY_EVENT`,
      );
      assert.equal(getNotificationCategory(eventType), NOTIFICATION_CATEGORY.ROOMMATE);
    }

    const mappedEvents = getEventTypesByCategory(NOTIFICATION_CATEGORY.ROOMMATE);
    for (const eventType of roommateEvents) {
      assert.ok(mappedEvents.includes(eventType));
    }
  });
});

describe('GeminiAiClient (BE-P5-00)', () => {
  test('gửi API key qua header x-goog-api-key (không lộ trên URL), hỗ trợ systemInstruction và parse text', async () => {
    let capturedUrl = '';
    let capturedInit: RequestInit | undefined;

    const client = new GeminiAiClient({
      apiKey: 'secret-gemini-key-xyz',
      model: 'gemini-2.5-flash',
      timeoutMs: 2000,
      fetchImpl: async (input, init) => {
        capturedUrl = String(input);
        capturedInit = init;
        return new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: 'Xin chào từ RentMate' }] } }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      },
    });

    const text = await client.generateText({
      systemInstruction: 'Chỉ trả lời ngắn gọn.',
      prompt: 'Chào bạn',
      temperature: 0.2,
    });

    assert.equal(text, 'Xin chào từ RentMate');
    assert.equal(
      capturedUrl,
      'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent',
    );
    assert.equal(capturedUrl.includes('secret-gemini-key-xyz'), false);

    const headers = capturedInit?.headers as Record<string, string>;
    assert.equal(headers['x-goog-api-key'], 'secret-gemini-key-xyz');

    const body = JSON.parse(String(capturedInit?.body));
    assert.deepEqual(body.systemInstruction, { parts: [{ text: 'Chỉ trả lời ngắn gọn.' }] });
    assert.equal(body.generationConfig.temperature, 0.2);
  });

  test('generateJson bật responseMimeType application/json và bóc được markdown JSON fence', async () => {
    let sentMimeType = '';

    const client = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async (_input, init) => {
        const body = JSON.parse(String(init?.body));
        sentMimeType = body.generationConfig?.responseMimeType;
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: '```json\n{"maxPrice": 3500000, "locationKeyword": "Thu Duc"}\n```' }],
                },
              },
            ],
          }),
          { status: 200 },
        );
      },
    });

    const result = await client.generateJson<{ maxPrice: number; locationKeyword: string }>({
      prompt: 'Tìm phòng dưới 3tr5 Thủ Đức',
    });

    assert.equal(sentMimeType, 'application/json');
    assert.deepEqual(result, { maxPrice: 3500000, locationKeyword: 'Thu Duc' });
  });

  test('ném AiServiceUnavailableError (MISSING_API_KEY) khi thiếu key mà không gọi fetch', async () => {
    let fetchCalled = false;
    const client = new GeminiAiClient({
      apiKey: '   ',
      fetchImpl: async () => {
        fetchCalled = true;
        throw new Error('Should not call fetch');
      },
    });

    await assert.rejects(
      () => client.generateText({ prompt: 'Hello' }),
      (err: unknown) =>
        err instanceof AiServiceUnavailableError && err.reason === 'MISSING_API_KEY',
    );
    assert.equal(fetchCalled, false);
  });

  test('ném AiServiceUnavailableError đúng reason khi gặp HTTP 429/503 và không rò rỉ apiKey', async () => {
    const apiKey = 'super-secret-api-key-999';
    const rateLimitClient = new GeminiAiClient({
      apiKey,
      fetchImpl: async () => new Response('Quota exceeded', { status: 429 }),
    });

    await assert.rejects(
      () => rateLimitClient.generateText({ prompt: 'test' }),
      (err: unknown) =>
        err instanceof AiServiceUnavailableError &&
        err.reason === 'RATE_LIMITED' &&
        err.statusCode === 429 &&
        !err.message.includes(apiKey),
    );

    const upstreamClient = new GeminiAiClient({
      apiKey,
      fetchImpl: async () => new Response('Service unavailable', { status: 503 }),
    });

    await assert.rejects(
      () => upstreamClient.generateText({ prompt: 'test' }),
      (err: unknown) =>
        err instanceof AiServiceUnavailableError &&
        err.reason === 'UPSTREAM_ERROR' &&
        err.statusCode === 503 &&
        !err.message.includes(apiKey),
    );
  });

  test('hủy request qua AbortController khi vượt timeoutMs và ném reason TIMEOUT', async () => {
    const client = new GeminiAiClient({
      apiKey: 'secret-key',
      timeoutMs: 25,
      fetchImpl: (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            const abortErr = new Error('The operation was aborted');
            abortErr.name = 'AbortError';
            reject(abortErr);
          });
        }),
    });

    await assert.rejects(
      () => client.generateText({ prompt: 'slow request' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'TIMEOUT',
    );
  });

  test('ném AiServiceUnavailableError khi candidates rỗng hoặc JSON không parse được', async () => {
    const emptyClient = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async () => new Response(JSON.stringify({ candidates: [] }), { status: 200 }),
    });

    await assert.rejects(
      () => emptyClient.generateText({ prompt: 'empty' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'EMPTY_RESPONSE',
    );

    const badJsonClient = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ content: { parts: [{ text: '{invalid json' }] } }],
          }),
          { status: 200 },
        ),
    });

    await assert.rejects(
      () => badJsonClient.generateJson({ prompt: 'bad json' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'INVALID_JSON',
    );
  });

  test('chặn finishReason/promptFeedback bị safety block ngay cả khi có text một phần và chịu JSON null an toàn', async () => {
    const blockedFinishClient = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'partial text' }] } }],
          }),
          { status: 200 },
        ),
    });

    await assert.rejects(
      () => blockedFinishClient.generateText({ prompt: 'blocked finishReason' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'EMPTY_RESPONSE',
    );

    const blockedPromptClient = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            promptFeedback: { blockReason: 'PROHIBITED_CONTENT' },
            candidates: [{ content: { parts: [{ text: 'partial text' }] } }],
          }),
          { status: 200 },
        ),
    });

    await assert.rejects(
      () => blockedPromptClient.generateText({ prompt: 'blocked prompt' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'EMPTY_RESPONSE',
    );

    const nullJsonClient = new GeminiAiClient({
      apiKey: 'secret-key',
      fetchImpl: async () => new Response('null', { status: 200 }),
    });

    await assert.rejects(
      () => nullJsonClient.generateText({ prompt: 'null body' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'EMPTY_RESPONSE',
    );
  });

  test('giữ timeout AbortController cho tới khi đọc xong response.json() và ném TIMEOUT nếu treo body', { timeout: 500 }, async () => {
    const client = new GeminiAiClient({
      apiKey: 'secret-key',
      timeoutMs: 25,
      fetchImpl: async (_input, init) =>
        ({
          ok: true,
          status: 200,
          json: () =>
            new Promise((_resolve, reject) => {
              init?.signal?.addEventListener('abort', () => {
                const abortErr = new Error('Body read aborted');
                abortErr.name = 'AbortError';
                reject(abortErr);
              });
            }),
        }) as unknown as Response,
    });

    await assert.rejects(
      () => client.generateText({ prompt: 'hanging body' }),
      (err: unknown) => err instanceof AiServiceUnavailableError && err.reason === 'TIMEOUT',
    );
  });
});

describe('NotificationRepository SYSTEM filter regression (BE-P5-00)', () => {
  const undo: Array<() => void> = [];

  afterEach(() => {
    while (undo.length > 0) {
      undo.pop()!();
    }
  });

  test('lọc category=SYSTEM loại trừ toàn bộ ROOMMATE_* notification events', async () => {
    let capturedWhere: any;
    const originalFindMany = prisma.notification.findMany;
    const originalCount = prisma.notification.count;
    undo.push(() => {
      prisma.notification.findMany = originalFindMany;
      prisma.notification.count = originalCount;
    });

    prisma.notification.findMany = (async (args: any) => {
      capturedWhere = args?.where;
      return [];
    }) as typeof prisma.notification.findMany;
    prisma.notification.count = (async () => 0) as typeof prisma.notification.count;

    await NotificationRepository.findNotificationsList('550e8400-e29b-41d4-a716-446655440010', {
      page: 1,
      limit: 20,
      category: NOTIFICATION_CATEGORY.SYSTEM,
    });

    const excluded = capturedWhere?.eventType?.notIn as string[];
    assert.ok(Array.isArray(excluded));
    for (const roommateEvent of Object.values(ROOMMATE_NOTIFICATION_EVENT_TYPE)) {
      assert.ok(
        excluded.includes(roommateEvent),
        `SYSTEM filter phải loại trừ event ${roommateEvent} thuộc category ROOMMATE`,
      );
    }
  });
});
