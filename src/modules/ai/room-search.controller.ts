import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { verifyAccessToken } from '../auth/auth.security';
import { roomSearchService, type RoomSearchService } from './room-search.service';
import { validateRoomSearchBody } from './room-search.validation';

/**
 * Middleware xác thực mềm (optionalAuth) cho endpoint công khai AI-01:
 * - Không bắt buộc Authorization header.
 * - Nếu có Bearer token hợp lệ: chỉ gắn res.locals.userId để rate-limit cô lập theo user:<id>
 *   (tuyệt đối không giả lập res.locals.currentUser để tránh ảnh hưởng invariant của requireRole).
 * - Nếu thiếu token hoặc token lỗi/hết hạn: tiếp tục như khách (rate-limit theo ip:<ip>).
 */
export const optionalAiAuthMiddleware: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const match = /^Bearer (\S+)$/i.exec(req.header('Authorization') ?? '');
  if (match) {
    try {
      const userId = verifyAccessToken(match[1]).trim();
      if (userId) {
        res.locals.userId = userId;
      }
    } catch {
      // Bỏ qua token không hợp lệ để khách vẫn tìm phòng công khai bình thường
    }
  }
  next();
};

/**
 * Tạo controller xử lý tìm phòng bằng ngôn ngữ tự nhiên AI NLP (POST /api/v1/ai/room-search).
 */
export function createRoomSearchController(
  service: RoomSearchService = roomSearchService,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const input = validateRoomSearchBody(req.body);
      const result = await service.search(input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };
}

export const roomSearchController: RequestHandler = createRoomSearchController();
