import { createHash } from 'node:crypto';
import type { Request, RequestHandler, Response } from 'express';
import { ApiError } from '../errors/api-error';

export interface RateLimitOptions {
  maxRequests: number;
  windowMs: number;
  message: string;
  code?: string;
  enabled?: boolean;
  keyGenerator?: (req: Request, res: Response) => string;
}

interface RateLimitBucket {
  count: number;
  resetAt: number;
}

interface RateLimitState {
  buckets: Map<string, RateLimitBucket>;
  lastSweepAt: number;
}

const RATE_LIMIT_SWEEP_INTERVAL_MS = 60_000;
export const MAX_RATE_LIMIT_BUCKETS = 10_000;

const registeredRateLimiters = new Set<RateLimitState>();

/**
 * Chuẩn hóa khóa IP từ Express request để dùng cho rate limiter.
 */
export function normalizeIpKey(req: Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

/**
 * Băm SHA-256 định danh (email hoặc username) đã chuẩn hóa để tránh lưu dữ liệu thô trong khóa Map của rate limiter.
 */
export function normalizeIdentifierKey(body: unknown, field: 'email' | 'username' = 'email'): string {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return '';
  }
  const value = (body as Record<string, unknown>)[field];
  if (typeof value !== 'string') {
    return '';
  }
  const normalized = value.trim().toLowerCase();
  if (!normalized) {
    return '';
  }
  return createHash('sha256').update(normalized).digest('hex');
}

/**
 * Băm SHA-256 địa chỉ email đã chuẩn hóa để tránh lưu email thô trong khóa Map của rate limiter.
 */
export function normalizeEmailKey(body: unknown): string {
  return normalizeIdentifierKey(body, 'email');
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
 * Tạo middleware giới hạn tần suất theo cửa sổ cố định trong bộ nhớ, tự dọn bucket hết hạn và trả 429 kèm Retry-After.
 */
export function createRateLimitMiddleware(options: RateLimitOptions): RequestHandler {
  const maxRequests = Math.max(1, Math.floor(options.maxRequests));
  const windowMs = Math.max(1, Math.floor(options.windowMs));
  const code = options.code ?? 'RATE_LIMITED';
  const enabled = options.enabled ?? true;
  const keyGenerator = options.keyGenerator ?? ((req) => `ip:${normalizeIpKey(req)}`);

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

    const key = keyGenerator(req, res);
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
      next(new ApiError(429, code, options.message));
      return;
    }

    existing.count += 1;
    next();
  };
}

/**
 * Xóa toàn bộ state rate limiter trong bộ nhớ phục vụ kiểm thử tự động.
 */
export function resetAllRateLimitersForTest(): void {
  for (const state of registeredRateLimiters) {
    state.buckets.clear();
    state.lastSweepAt = 0;
  }
}
