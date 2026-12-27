import { Router } from 'express';
import { requireActiveUser, requireRole } from '../../common/middleware/require-role';
import { createAiRateLimitMiddleware } from './ai.shared';
import {
  clearAssistantHistoryController,
  getAssistantHistoryController,
  queryAssistantController,
  streamAssistantController,
  updateAssistantActionStatusController,
} from './assistant.controller';
import { explainRoommateMatchController } from './match-explanation.controller';
import { optionalAiAuthMiddleware, roomSearchController } from './room-search.controller';

/**
 * Router dùng chung cho phân hệ Trợ lý AI (/api/v1/ai).
 * - BE-P5-08 (#114): POST /assistant/query (UC-33 / AI-02)
 * - BE-15: POST /assistant/stream (SSE + Gemini function calling cho TENANT) + history CRUD
 * - BE-P5-06 (#112): POST /room-search (UC-34 / AI-01, dùng optionalAuth mềm + createAiRateLimitMiddleware)
 * - BE-P5-07 (#113): POST /roommate-match-explanation (UC-35 / MATCH-10, requireRole('TENANT') + createAiRateLimitMiddleware)
 */
export const aiRouter = Router();

aiRouter.post(
  '/assistant/query',
  requireActiveUser,
  createAiRateLimitMiddleware(),
  queryAssistantController,
);

aiRouter.post(
  '/assistant/stream',
  requireActiveUser,
  createAiRateLimitMiddleware(),
  streamAssistantController,
);

aiRouter.get('/assistant/history', requireActiveUser, getAssistantHistoryController);

aiRouter.delete('/assistant/history', requireActiveUser, clearAssistantHistoryController);

aiRouter.patch(
  '/assistant/messages/:messageId/action-status',
  requireActiveUser,
  updateAssistantActionStatusController,
);

aiRouter.post(
  '/room-search',
  optionalAiAuthMiddleware,
  createAiRateLimitMiddleware(),
  roomSearchController,
);

aiRouter.post(
  '/roommate-match-explanation',
  requireRole('TENANT'),
  createAiRateLimitMiddleware(),
  explainRoommateMatchController,
);
