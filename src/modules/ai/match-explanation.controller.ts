import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import {
  matchExplanationService,
  type MatchExplanationService,
} from './match-explanation.service';
import { validateMatchExplanationBody } from './match-explanation.validation';

/**
 * Tạo controller xử lý giải thích kết quả ghép đôi ở ghép (POST /api/v1/ai/roommate-match-explanation).
 */
export function createExplainRoommateMatchController(
  service: MatchExplanationService = matchExplanationService,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const currentUser = res.locals.currentUser;
      if (!currentUser) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
      }

      const input = validateMatchExplanationBody(req.body);
      const result = await service.explain(currentUser.id, input);
      res.status(200).json(result);
    } catch (error) {
      next(error);
    }
  };
}

export const explainRoommateMatchController: RequestHandler =
  createExplainRoommateMatchController();
