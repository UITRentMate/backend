import { Router } from 'express';
import { requireActiveUser } from '../../common/middleware/require-role';
import { createAiRateLimitMiddleware } from './ai.shared';
import { queryAssistantController } from './assistant.controller';

/**
 * Router dùng chung cho phân hệ Trợ lý AI (/api/v1/ai).
 * - BE-P5-08 (#114): POST /assistant/query (UC-33 / AI-02)
 * - Slot mở rộng cho BE-P5-06 (#112): POST /room-search (AI-01, dùng chung createAiRateLimitMiddleware & RateLimited 429)
 * - Slot mở rộng cho BE-P5-07 (#113): POST /roommate-match-explanation (MATCH-10, dùng chung createAiRateLimitMiddleware & RateLimited 429)
 */
export const aiRouter = Router();

aiRouter.post(
  '/assistant/query',
  requireActiveUser,
  createAiRateLimitMiddleware(),
  queryAssistantController,
);
