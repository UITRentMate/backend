import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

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

describe('Phase 5 AI Env Configuration (BE-P5-00)', () => {
  test('getAiConfig returns safe defaults when GEMINI_API_KEY is missing without crashing', () => {
    const config = getAiConfig({});
    assert.deepEqual(config, {
      apiKey: '',
      model: 'gemini-2.5-flash',
      timeoutMs: 8000,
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

    assert.equal(getAiConfig({ AI_TIMEOUT_MS: 'not-a-number' }).timeoutMs, 8000);
    assert.equal(getAiConfig({ AI_TIMEOUT_MS: '-100' }).timeoutMs, 8000);
    assert.equal(getAiConfig({ AI_TIMEOUT_MS: '0' }).timeoutMs, 8000);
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

    assert.equal(DEFAULT_GEMINI_MODEL, 'gemini-2.5-flash');
    assert.equal(AI_DEGRADED_STATUS, 'DEGRADED');
    assert.deepEqual(AI_LIMITS, {
      MAX_QUESTION_LENGTH: 500,
      MAX_HISTORY_MESSAGES: 6,
      MAX_SEARCH_QUERY_LENGTH: 300,
      MAX_CONTEXT_RECORDS: 15,
      DEFAULT_TIMEOUT_MS: 8000,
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
