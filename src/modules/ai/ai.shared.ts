import type { RequestHandler } from 'express';
import { z } from 'zod';
import { AI_DEGRADED_STATUS } from '../../common/constants/ai.constants';
import {
  createRateLimitMiddleware,
  MAX_RATE_LIMIT_BUCKETS,
  normalizeIpKey,
  resetAllRateLimitersForTest,
} from '../../common/middleware/rate-limit.middleware';
import { createDefaultGeminiClient, type AiClient } from '../../infrastructure/ai/gemini.client';

export { MAX_RATE_LIMIT_BUCKETS };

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

const DEFAULT_RATE_LIMIT_MAX_REQUESTS = 15;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const AI_RATE_LIMIT_MESSAGE = 'Bạn đã gửi quá nhiều yêu cầu AI. Vui lòng thử lại sau.';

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
  'guestname',
  'permanentaddress',
  'avatarurl',
  'attachmenturl',
  'photourl',
  'fileurl',
  'bankaccount',
  'accountnumber',
  'taxcode',
  'dateofbirth',
  'token',
  'accesstoken',
  'refreshtoken',
  'secret',
]);

const EMAIL_REGEX = /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g;
const UUID_REGEX = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const VN_PHONE_REGEX = /(?<![0-9a-fA-F])(?:\+84[\s.-]?|0)[1-9](?:[\s.-]?\d){8,9}(?![0-9a-fA-F:])/g;
// Single-line separators ([ \t-]) keep 4-4-4 CCCD formats (e.g. 0790 9912 3456 / 0790-9912-3456)
// while preventing digits separated by newlines from merging into one ID match.
const CCCD_12_DIGIT_REGEX =
  /(?<![0-9a-fA-F-])(?:\d{12}|\d{3}[ \t-]\d{3}[ \t-]\d{3}[ \t-]\d{3}|\d{3}[ \t-]\d{3}[ \t-]\d{6}|\d{4}[ \t-]\d{4}[ \t-]\d{4}|\d{6}[ \t-]\d{6})(?![0-9a-fA-F-])/g;
const CMND_9_DIGIT_CONTEXT_REGEX =
  /(?<![\p{L}\p{N}])((?:cmnd|cccd|căn cước|can cuoc|chứng minh|chung minh|số định danh|so dinh danh|id card|identity)(?:[ \t:#-]|số|so){0,16})(?:\d{9}|\d{3}[ \t-]\d{3}[ \t-]\d{3})(?![0-9a-fA-F-])/giu;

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
    .replace(CCCD_12_DIGIT_REGEX, '[ID_REDACTED]')
    .replace(CMND_9_DIGIT_CONTEXT_REGEX, '$1[ID_REDACTED]');

  return redacted.replace(/__RENTMATE_UUID_(\d+)__/g, (_, index) => uuids[Number(index)] ?? '');
}

/**
 * Che tên người dùng bên thứ ba theo dạng ký tự đầu + `***` (an toàn với ký tự Unicode tiếng Việt).
 */
export function maskPersonName(fullName: string | null | undefined): string | null {
  if (fullName === null || fullName === undefined) {
    return null;
  }
  const trimmed = fullName.trim();
  if (!trimmed) {
    return null;
  }
  return trimmed
    .split(/\s+/)
    .map((token) => `${Array.from(token)[0]}***`)
    .join(' ');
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

  return createRateLimitMiddleware({
    maxRequests,
    windowMs,
    enabled,
    code: 'RATE_LIMITED',
    message: AI_RATE_LIMIT_MESSAGE,
    keyGenerator: (req, res) => {
      const currentUserId = res.locals?.currentUser?.id || res.locals?.userId;
      return currentUserId ? `user:${currentUserId}` : `ip:${normalizeIpKey(req)}`;
    },
  });
}

/**
 * Xóa toàn bộ state rate limiter trong bộ nhớ phục vụ kiểm thử tự động.
 */
export function resetAiRateLimiterForTest(): void {
  resetAllRateLimitersForTest();
}
