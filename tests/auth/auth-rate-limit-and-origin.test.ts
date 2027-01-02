import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';
import express, { type Request, type Response } from 'express';

import { errorHandler } from '../../src/common/middleware/error-handler';
import {
  normalizeEmailKey,
  normalizeIdentifierKey,
  resetAllRateLimitersForTest,
} from '../../src/common/middleware/rate-limit.middleware';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  createAiRateLimitMiddleware,
  resetAiRateLimiterForTest,
} from '../../src/modules/ai/ai.shared';
import { createAuthRoutes } from '../../src/modules/auth/auth.routes';

const undo: Array<() => void> = [];

beforeEach(() => {
  resetAllRateLimitersForTest();
});

afterEach(() => {
  resetAllRateLimitersForTest();
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function setEnvTemp(key: string, value: string | undefined) {
  const previous = process.env[key];
  if (value === undefined) {
    delete process.env[key];
  } else {
    process.env[key] = value;
  }
  undo.push(() => {
    if (previous === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = previous;
    }
  });
}

function createTestApp(deps: Parameters<typeof createAuthRoutes>[0] = {}) {
  const testApp = express();
  testApp.set('trust proxy', 1);
  testApp.use(express.json());
  testApp.use(
    '/api/v1/auth',
    createAuthRoutes({
      emailSender: {
        sendPasswordResetEmail: async () => undefined,
      },
      ...deps,
    }),
  );
  testApp.use(errorHandler);
  return testApp;
}

async function withServer<T>(targetApp: express.Express, fn: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(targetApp);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

async function postJson(
  baseUrl: string,
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
) {
  const response = await fetch(`${baseUrl}${path}`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text) as Record<string, unknown>;
  } catch {
    json = null;
  }
  return { status: response.status, headers: response.headers, body: json, raw: text };
}

describe('auth rate limiting & Origin CSRF guard', () => {
  test('/login allows 10 requests per (IP, username), 11th returns 429 + Retry-After, and distinct user-b still passes until IP cap 30', async () => {
    const app = createTestApp();

    await withServer(app, async (baseUrl) => {
      const headers = { 'x-forwarded-for': '203.0.113.10' };

      // 10 requests for user-a should not be rate limited (fail validation with 400 before DB)
      for (let i = 1; i <= 10; i++) {
        const res = await postJson(baseUrl, '/api/v1/auth/login', { username: 'user-a@example.com' }, headers);
        assert.notEqual(res.status, 429, `user-a request #${i} should not be 429`);
      }

      // 11th request for user-a hits per-(IP, username) limit
      const blockedUserA = await postJson(
        baseUrl,
        '/api/v1/auth/login',
        { username: '  USER-A@Example.com  ' },
        headers,
      );
      assert.equal(blockedUserA.status, 429);
      assert.equal(blockedUserA.body?.code, 'RATE_LIMITED');
      assert.ok(Number(blockedUserA.headers.get('retry-after')) >= 1, 'Expected Retry-After header');

      // user-b on the same IP is unaffected by user-a's per-username limit (IP counter is now at 11)
      let totalIpRequests = 11;
      for (let i = 1; i <= 10; i++) {
        totalIpRequests += 1;
        const res = await postJson(baseUrl, '/api/v1/auth/login', { username: 'user-b@example.com' }, headers);
        assert.notEqual(res.status, 429, `user-b request #${i} (IP #${totalIpRequests}) should not be 429`);
      }

      for (let i = 1; totalIpRequests < 30; i++) {
        totalIpRequests += 1;
        const res = await postJson(
          baseUrl,
          '/api/v1/auth/login',
          { username: `other${i}@example.com` },
          headers,
        );
        assert.notEqual(res.status, 429, `other${i} (IP #${totalIpRequests}) should not be 429`);
      }

      // 31st request from same IP hits IP limit even with a brand-new username
      const blockedIp = await postJson(baseUrl, '/api/v1/auth/login', { username: 'fresh@example.com' }, headers);
      assert.equal(blockedIp.status, 429);
      assert.equal(blockedIp.body?.code, 'RATE_LIMITED');
      assert.ok(Number(blockedIp.headers.get('retry-after')) >= 1, 'Expected Retry-After header');
    });
  });

  test('/forgot-password hits 429 at 6th req per (IP, email) and at 16th req per IP across distinct emails', async () => {
    stub(prisma.user, 'findUnique', (async () => null) as unknown as typeof prisma.user.findUnique);
    const app = createTestApp();

    await withServer(app, async (baseUrl) => {
      const headers = { 'x-forwarded-for': '203.0.113.20' };

      // Same email: 5 pass, 6th returns 429
      for (let i = 1; i <= 5; i++) {
        const res = await postJson(
          baseUrl,
          '/api/v1/auth/forgot-password',
          { email: 'target@example.com' },
          headers,
        );
        assert.equal(res.status, 200, `forgot-password target #${i} should pass`);
      }
      const blockedEmail = await postJson(
        baseUrl,
        '/api/v1/auth/forgot-password',
        { email: 'target@example.com' },
        headers,
      );
      assert.equal(blockedEmail.status, 429);
      assert.equal(blockedEmail.body?.code, 'RATE_LIMITED');
      assert.ok(Number(blockedEmail.headers.get('retry-after')) >= 1);

      // Distinct emails until IP count hits 15 (already sent 6 from this IP)
      for (let i = 7; i <= 15; i++) {
        const res = await postJson(
          baseUrl,
          '/api/v1/auth/forgot-password',
          { email: `user${i}@example.com` },
          headers,
        );
        assert.equal(res.status, 200, `forgot-password IP #${i} should pass`);
      }

      // 16th request from same IP hits IP cap even with new email
      const blockedIp = await postJson(
        baseUrl,
        '/api/v1/auth/forgot-password',
        { email: 'user16@example.com' },
        headers,
      );
      assert.equal(blockedIp.status, 429);
      assert.equal(blockedIp.body?.code, 'RATE_LIMITED');
      assert.ok(Number(blockedIp.headers.get('retry-after')) >= 1);
    });
  });

  test('/register hits 429 at 11th req, /reset-password at 11th req, /refresh and /logout at 61st req', async () => {
    const app = createTestApp();

    await withServer(app, async (baseUrl) => {
      // /register: 10 allowed, 11th -> 429
      for (let i = 1; i <= 10; i++) {
        const res = await postJson(baseUrl, '/api/v1/auth/register', {}, { 'x-forwarded-for': '203.0.113.31' });
        assert.notEqual(res.status, 429);
      }
      const regBlocked = await postJson(baseUrl, '/api/v1/auth/register', {}, { 'x-forwarded-for': '203.0.113.31' });
      assert.equal(regBlocked.status, 429);
      assert.equal(regBlocked.body?.code, 'RATE_LIMITED');

      // /reset-password: 10 allowed, 11th -> 429
      for (let i = 1; i <= 10; i++) {
        const res = await postJson(baseUrl, '/api/v1/auth/reset-password', {}, { 'x-forwarded-for': '203.0.113.32' });
        assert.notEqual(res.status, 429);
      }
      const resetBlocked = await postJson(baseUrl, '/api/v1/auth/reset-password', {}, { 'x-forwarded-for': '203.0.113.32' });
      assert.equal(resetBlocked.status, 429);
      assert.equal(resetBlocked.body?.code, 'RATE_LIMITED');

      // /refresh: 60 allowed, 61st -> 429
      for (let i = 1; i <= 60; i++) {
        const res = await postJson(baseUrl, '/api/v1/auth/refresh', {}, { 'x-forwarded-for': '203.0.113.33' });
        assert.notEqual(res.status, 429);
      }
      const refreshBlocked = await postJson(baseUrl, '/api/v1/auth/refresh', {}, { 'x-forwarded-for': '203.0.113.33' });
      assert.equal(refreshBlocked.status, 429);
      assert.equal(refreshBlocked.body?.code, 'RATE_LIMITED');

      // /logout: 60 allowed, 61st -> 429
      for (let i = 1; i <= 60; i++) {
        const res = await postJson(baseUrl, '/api/v1/auth/logout', {}, { 'x-forwarded-for': '203.0.113.34' });
        assert.notEqual(res.status, 429);
      }
      const logoutBlocked = await postJson(baseUrl, '/api/v1/auth/logout', {}, { 'x-forwarded-for': '203.0.113.34' });
      assert.equal(logoutBlocked.status, 429);
      assert.equal(logoutBlocked.body?.code, 'RATE_LIMITED');
    });
  });

  test('POST /refresh and /logout enforce Origin CSRF guard against disallowed origins', async () => {
    setEnvTemp('CORS_ORIGINS', 'https://app.rentmate.example, http://localhost:5173');
    const app = createTestApp();

    await withServer(app, async (baseUrl) => {
      for (const path of ['/api/v1/auth/refresh', '/api/v1/auth/logout']) {
        const evil = await postJson(baseUrl, path, {}, { origin: 'https://evil.example' });
        assert.equal(evil.status, 403, `${path} should reject evil Origin`);
        assert.equal(evil.body?.code, 'FORBIDDEN_ORIGIN');

        const allowed = await postJson(baseUrl, path, {}, { origin: 'https://app.rentmate.example' });
        assert.notEqual(allowed.status, 403, `${path} should allow configured Origin`);

        const absent = await postJson(baseUrl, path, {});
        assert.notEqual(absent.status, 403, `${path} should allow absent Origin`);
      }
    });
  });

  test('createAiRateLimitMiddleware preserves AI message and resets via resetAiRateLimiterForTest', () => {
    const mw = createAiRateLimitMiddleware({ maxRequests: 1, windowMs: 60_000 });

    const invoke = () => {
      let nextError: unknown;
      let retryAfter: string | undefined;
      const req = { ip: '127.0.0.1', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
      const res = {
        locals: { currentUser: { id: 'ai-user-1' } },
        setHeader(name: string, value: string) {
          if (name.toLowerCase() === 'retry-after') {
            retryAfter = value;
          }
        },
      } as unknown as Response;
      mw(req, res, (err?: unknown) => {
        nextError = err;
      });
      return { nextError, retryAfter };
    };

    assert.equal(invoke().nextError, undefined);
    const blocked = invoke();
    assert.ok(blocked.nextError instanceof Error);
    assert.equal((blocked.nextError as { statusCode?: number }).statusCode, 429);
    assert.equal((blocked.nextError as { code?: string }).code, 'RATE_LIMITED');
    assert.equal(
      blocked.nextError.message,
      'Bạn đã gửi quá nhiều yêu cầu AI. Vui lòng thử lại sau.',
    );
    assert.ok(Number(blocked.retryAfter) >= 1);

    resetAiRateLimiterForTest();
    assert.equal(invoke().nextError, undefined);
  });

  test('normalizeEmailKey returns SHA-256 hex digest and never raw email', () => {
    const rawEmail = '  Sensitive.User@Example.COM  ';
    const expected = createHash('sha256').update('sensitive.user@example.com').digest('hex');
    const actual = normalizeEmailKey({ email: rawEmail });

    assert.equal(actual, expected);
    assert.equal(actual.length, 64);
    assert.equal(actual.includes('sensitive'), false);
    assert.equal(actual.includes('@'), false);
    assert.equal(normalizeEmailKey({ email: '   ' }), '');
    assert.equal(normalizeEmailKey({}), '');
    assert.equal(normalizeEmailKey(null), '');
    assert.equal(normalizeEmailKey('not-an-object'), '');
  });

  test('normalizeIdentifierKey hashes username identically to normalizeEmailKey for email', () => {
    const usernameDigest = normalizeIdentifierKey({ username: ' User@Ex.com ' }, 'username');
    const emailDigest = normalizeEmailKey({ email: 'user@ex.com' });
    const expected = createHash('sha256').update('user@ex.com').digest('hex');

    assert.equal(usernameDigest, expected);
    assert.equal(usernameDigest, emailDigest);
    assert.equal(usernameDigest.length, 64);
    assert.equal(normalizeIdentifierKey({ username: '   ' }, 'username'), '');
    assert.equal(normalizeIdentifierKey({ email: 'user@ex.com' }, 'username'), '');
  });
});
