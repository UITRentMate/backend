import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { assistantService, type AssistantService } from './assistant.service';
import { validateAssistantQueryBody } from './assistant.validation';

/**
 * Tạo controller xử lý câu hỏi Trợ lý AI read-only (POST /api/v1/ai/assistant/query).
 */
export function createQueryAssistantController(
  service: AssistantService = assistantService,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const currentUser = res.locals.currentUser;
      if (!currentUser) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
      }

      const input = validateAssistantQueryBody(req.body);
      const result = await service.query(currentUser, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };
}

export const queryAssistantController: RequestHandler = createQueryAssistantController();
