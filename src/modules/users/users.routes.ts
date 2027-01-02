import { Router } from 'express';
import { requireAuth } from '../../common/require-auth';
import { createRateLimitMiddleware } from '../../common/middleware/rate-limit.middleware';
import { requireActiveUser } from '../../common/middleware/require-role';
import { uploadSingleImage } from '../media/media.middleware';
import {
  changePasswordController,
  deleteMeController,
  exportMyDataController,
  getMeController,
  updateMeController,
  uploadAvatarController,
} from './users.controller';

export const exportMyDataRateLimiter = createRateLimitMiddleware({
  maxRequests: 5,
  windowMs: 60 * 60 * 1000,
  message: 'Bạn đã xuất dữ liệu quá số lần cho phép. Vui lòng thử lại sau 60 phút',
  keyGenerator: (_req, res) => `privacy-export:${String(res.locals.userId ?? 'anon')}`,
});

export const deleteMeRateLimiter = createRateLimitMiddleware({
  maxRequests: 5,
  windowMs: 15 * 60 * 1000,
  message: 'Bạn đã gửi yêu cầu xóa tài khoản quá nhiều lần. Vui lòng thử lại sau 15 phút',
  keyGenerator: (_req, res) => `privacy-delete:${String(res.locals.userId ?? 'anon')}`,
});

export const usersRoutes = Router();

usersRoutes.get('/me', requireAuth, requireActiveUser, getMeController);
usersRoutes.get(
  '/me/export',
  requireAuth,
  requireActiveUser,
  exportMyDataRateLimiter,
  exportMyDataController,
);
usersRoutes.delete(
  '/me',
  requireAuth,
  requireActiveUser,
  deleteMeRateLimiter,
  deleteMeController,
);
usersRoutes.put('/me', requireAuth, requireActiveUser, updateMeController);
usersRoutes.post(
  '/me/avatar',
  requireAuth,
  requireActiveUser,
  uploadSingleImage('avatar'),
  uploadAvatarController,
);
usersRoutes.patch('/me/password', requireAuth, requireActiveUser, changePasswordController);
