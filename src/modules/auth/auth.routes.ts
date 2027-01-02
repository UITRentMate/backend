import { Router, type RequestHandler } from 'express';
import { ApiError } from '../../common/errors/api-error';
import {
  createRateLimitMiddleware,
  normalizeIdentifierKey,
  normalizeIpKey,
} from '../../common/middleware/rate-limit.middleware';
import { getAllowedCorsOrigins } from '../../config/env';
import { defaultEmailSender, type EmailSender } from '../../infrastructure/mail/email.service';
import {
  createForgotPasswordController,
  loginController,
  logoutController,
  refreshController,
  registerController,
  resetPasswordController,
} from './auth.controller';

const AUTH_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const AUTH_RATE_LIMIT_MESSAGE = 'Bạn đã gửi quá nhiều yêu cầu xác thực. Vui lòng thử lại sau.';

export interface AuthRoutesDependencies {
  emailSender?: EmailSender;
  rateLimitEnabled?: boolean;
}

/**
 * Bảo vệ các endpoint dùng cookie refresh khỏi yêu cầu CSRF cross-origin không nằm trong CORS_ORIGINS.
 */
export const requireAllowedOrigin: RequestHandler = (req, _res, next) => {
  const origin = req.header('Origin')?.trim();
  if (!origin) {
    next();
    return;
  }
  if (!getAllowedCorsOrigins().has(origin)) {
    next(new ApiError(403, 'FORBIDDEN_ORIGIN', 'Nguồn yêu cầu không được phép'));
    return;
  }
  next();
};

function ipAndAccountKey(
  req: Parameters<typeof normalizeIpKey>[0],
  field: 'email' | 'username',
): string {
  return `ip:${normalizeIpKey(req)}:${field}:${normalizeIdentifierKey(req.body, field)}`;
}

/**
 * Khởi tạo router cho phân hệ Auth, cho phép inject EmailSender và bật/tắt rate limit khi kiểm thử.
 */
export function createAuthRoutes(deps: AuthRoutesDependencies = {}): Router {
  const router = Router();
  const enabled = deps.rateLimitEnabled ?? true;
  const forgotPasswordHandler = createForgotPasswordController(deps.emailSender ?? defaultEmailSender);

  const registerIpLimiter = createRateLimitMiddleware({
    maxRequests: 10,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });
  const loginIpLimiter = createRateLimitMiddleware({
    maxRequests: 30,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });
  const loginUsernameLimiter = createRateLimitMiddleware({
    maxRequests: 10,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
    keyGenerator: (req) => ipAndAccountKey(req, 'username'),
  });
  const refreshIpLimiter = createRateLimitMiddleware({
    maxRequests: 60,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });
  const logoutIpLimiter = createRateLimitMiddleware({
    maxRequests: 60,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });
  const forgotPasswordIpLimiter = createRateLimitMiddleware({
    maxRequests: 15,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });
  const forgotPasswordEmailLimiter = createRateLimitMiddleware({
    maxRequests: 5,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
    keyGenerator: (req) => ipAndAccountKey(req, 'email'),
  });
  const resetPasswordIpLimiter = createRateLimitMiddleware({
    maxRequests: 10,
    windowMs: AUTH_RATE_LIMIT_WINDOW_MS,
    enabled,
    message: AUTH_RATE_LIMIT_MESSAGE,
  });

  router.post('/register', registerIpLimiter, registerController);
  router.post('/login', loginIpLimiter, loginUsernameLimiter, loginController);
  router.post('/refresh', requireAllowedOrigin, refreshIpLimiter, refreshController);
  router.post('/logout', requireAllowedOrigin, logoutIpLimiter, logoutController);
  router.post(
    '/forgot-password',
    forgotPasswordIpLimiter,
    forgotPasswordEmailLimiter,
    forgotPasswordHandler,
  );
  router.post('/reset-password', resetPasswordIpLimiter, resetPasswordController);

  return router;
}

export const authRoutes = createAuthRoutes();
