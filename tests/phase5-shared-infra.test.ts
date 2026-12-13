import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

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
