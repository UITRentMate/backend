import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AI_DEGRADED_STATUS } from '../../common/constants/ai.constants';
import { ApiError } from '../../common/errors/api-error';
import { createDefaultGeminiClient, type AiClient } from '../../infrastructure/ai/gemini.client';

export type AiStatus = 'OK' | typeof AI_DEGRADED_STATUS;

export interface SuggestedLink {
  label: string;
  path: string;
}

export interface AiRateLimitOptions {
  maxRequests?: number;
  windowMs?: number;
  enabled?: boolean;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

interface RateLimitState {
  buckets: Map<string, RateLimitBucket>;
  lastSweepAt: number;
}

const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 15;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_SWEEP_INTERVAL_MS = 60_000;
export const MAX_RATE_LIMIT_BUCKETS = 10_000;

const registeredRateLimiters = new Set<RateLimitState>();

/**
 * Danh sách tên trường nhạy cảm bị loại bỏ đệ quy ở Lớp 2.
 * Cố ý KHÔNG đưa 'address' vào danh sách này để giữ nguyên Property.address và fullName;
 * User.address đã được chặn ở Lớp 1 qua Prisma select allowlist.
 */
const SENSITIVE_PII_KEY_NAMES = new Set([
  'password',
  'passwordhash',
  'phone',
  'contactphone',
  'email',
  'idcardnumber',
  'idcardissueddate',
  'idcardissuedplace',
  'cccd',
  'cccdfronturl',
  'cccdbackurl',
  'ownershipproofurl',
  'evidenceurl',
  'extraevidenceurl',
  'proofurl',
  'inspectionurl',
  'refundproofurl',
  'disputeevidenceurl',
  'dateofbirth',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
]);

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const UUID_REGEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const VN_PHONE_REGEX = /(?<![0-9a-fA-F])(?:\+84[\s.-]?|0)[1-9](?:[\s.-]?\d){8,9}(?![0-9a-fA-F:])/g;
const CCCD_12_DIGIT_REGEX = /(?<![0-9a-fA-F-])\d{12}(?![0-9a-fA-F-])/g;

function normalizeKeyName(key: string): string {
  return key.replace(/[_-]/g, '').toLowerCase();
}

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_PII_KEY_NAMES.has(normalizeKeyName(key));
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Trả về AiClient mặc định từ hạ tầng Gemini nếu không có client inject cho test.
 */
export function resolveAiClient(injected?: AiClient): AiClient {
  return injected ?? createDefaultGeminiClient();
}

/**
 * Che email, số điện thoại Việt Nam và số CCCD 12 chữ số trong chuỗi văn bản tự do,
 * đồng thời giữ nguyên các chuỗi ngày tháng, số tiền và UUID.
 */
export function sanitizePiiText(input: string): string {
  const uuids: string[] = [];
  const withUuidTokens = input.replace(UUID_REGEX, (match) => {
    const token = `__RENTMATE_UUID_${uuids.length}__`;
    uuids.push(match);
    return token;
  });

  const redacted = withUuidTokens
    .replace(EMAIL_REGEX, '[EMAIL_REDACTED]')
    .replace(VN_PHONE_REGEX, '[PHONE_REDACTED]')
    .replace(CCCD_12_DIGIT_REGEX, '[ID_REDACTED]');

  return redacted.replace(/__RENTMATE_UUID_(\d+)__/g, (_, index) => uuids[Number(index)] ?? '');
}

function sanitizePiiDeepInternal(value: unknown, seen: WeakSet<object>): unknown {
  if (typeof value === 'string') {
    return sanitizePiiText(value);
  }
  if (value === null || typeof value !== 'object') {
    return value;
  }
  if (value instanceof Date) {
    return value;
  }
  if (seen.has(value)) {
    return '[CIRCULAR_REF]';
  }

  seen.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => sanitizePiiDeepInternal(item, seen));
    }
    if (!isPlainObject(value)) {
      return value;
    }

    const sanitized: Record<string, unknown> = {};
    for (const [key, entryValue] of Object.entries(value)) {
      if (isSensitiveKey(key)) {
        continue;
      }
      sanitized[key] = sanitizePiiDeepInternal(entryValue, seen);
    }
    return sanitized;
  } finally {
    seen.delete(value);
  }
}

/**
 * Làm sạch PII đệ quy cho object/JSON (ví dụ AuditLog.oldData, newData) trước khi đưa vào prompt.
 */
export function sanitizePiiDeep<T>(value: T): T {
  return sanitizePiiDeepInternal(value, new WeakSet<object>()) as T;
}

/**
 * Bọc dữ liệu người dùng không tin cậy bằng delimiter rõ ràng để hạn chế prompt injection.
 */
export function wrapUntrustedUserInput(label: string, content?: string): string {
  const resolvedLabel = content === undefined ? 'USER_INPUT' : label;
  const resolvedContent = content === undefined ? label : content;
  const tagName = `UNTRUSTED_${resolvedLabel.replace(/[^A-Za-z0-9_]/g, '_').toUpperCase()}`;
  const closingTagRegex = new RegExp(`</?\\s*${tagName}(?:\\s[^>]*)?>`, 'gi');
  const escapedContent = resolvedContent.replace(closingTagRegex, '[TAG_STRIPPED]');
  return `<${tagName}>\n${escapedContent}\n</${tagName}>`;
}

/**
 * Kiểm tra dữ liệu JSON trả về từ AI bằng Zod schema; trả về null nếu sai cấu trúc.
 */
export function parseAndValidateAiJson<T>(raw: unknown, schema: z.ZodType<T>): T | null {
  const parsed = schema.safeParse(raw);
  return parsed.success ? parsed.data : null;
}

function sweepExpiredBuckets(state: RateLimitState, now: number): void {
  if (now - state.lastSweepAt < RATE_LIMIT_SWEEP_INTERVAL_MS) {
    return;
  }
  state.lastSweepAt = now;
  for (const [key, bucket] of state.buckets.entries()) {
    if (bucket.resetAt <= now) {
      state.buckets.delete(key);
    }
  }
}

/**
 * Tạo middleware giới hạn tần suất gọi các endpoint AI (mặc định 15 requests / 60s theo userId hoặc ip).
 */
export function createAiRateLimitMiddleware(options: AiRateLimitOptions = {}): RequestHandler {
  const maxRequests =
    options.maxRequests !== undefined && options.maxRequests > 0
      ? Math.floor(options.maxRequests)
      : DEFAULT_RATE_LIMIT_MAX_REQUESTS;
  const windowMs =
    options.windowMs !== undefined && options.windowMs > 0
      ? Math.floor(options.windowMs)
      : DEFAULT_RATE_LIMIT_WINDOW_MS;
  const enabled = options.enabled ?? true;

  const state: RateLimitState = {
    buckets: new Map<string, RateLimitBucket>(),
    lastSweepAt: 0,
  };
  registeredRateLimiters.add(state);

  return (req, res, next) => {
    if (!enabled) {
      next();
      return;
    }

    const now = Date.now();
    sweepExpiredBuckets(state, now);

    const currentUserId = res.locals?.currentUser?.id || res.locals?.userId;
    const key = currentUserId
      ? `user:${currentUserId}`
      : `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;

    const existing = state.buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (!state.buckets.has(key) && state.buckets.size >= MAX_RATE_LIMIT_BUCKETS) {
        const oldestKey = state.buckets.keys().next().value;
        if (oldestKey !== undefined) {
          state.buckets.delete(oldestKey);
        }
      }
      state.buckets.set(key, {
        count: 1,
        resetAt: now + windowMs,
      });
      next();
      return;
    }

    if (existing.count >= maxRequests) {
      const retryAfterMs = Math.max(1, existing.resetAt - now);
      const retryAfterSeconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
      res.setHeader('Retry-After', String(retryAfterSeconds));
      next(
        new ApiError(
          429,
          'RATE_LIMITED',
          'Bạn đã gửi quá nhiều yêu cầu AI. Vui lòng thử lại sau.',
        ),
      );
      return;
    }

    existing.count += 1;
    next();
  };
}

/**
 * Xóa toàn bộ state rate limiter trong bộ nhớ phục vụ kiểm thử tự động.
 */
export function resetAiRateLimiterForTest(): void {
  for (const state of registeredRateLimiters) {
    state.buckets.clear();
    state.lastSweepAt = 0;
  }
}
