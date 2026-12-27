import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { AiRequestAbortedError } from '../../infrastructure/ai/gemini.client';
import { assistantService, type AssistantService } from './assistant.service';
import {
  validateAssistantMessageId,
  validateAssistantQueryBody,
  validateUpdateMessageActionStatusBody,
} from './assistant.validation';

function writeSseEvent(res: Response, event: string, data: unknown): void {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
}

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

/**
 * Controller SSE streaming cho khung chat Trợ lý AI (POST /api/v1/ai/assistant/stream).
 */
export function createStreamAssistantController(
  service: AssistantService = assistantService,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    const currentUser = res.locals.currentUser;
    if (!currentUser) {
      next(new ApiError(401, 'UNAUTHORIZED', 'Cần access token'));
      return;
    }

    let input;
    try {
      input = validateAssistantQueryBody(req.body);
    } catch (error) {
      next(error);
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.flushHeaders?.();

    const abortController = new AbortController();
    const handleClose = () => {
      if (!res.writableEnded) {
        abortController.abort();
      }
    };
    res.on('close', handleClose);

    try {
      const result = await service.streamQuery(currentUser, input, {
        signal: abortController.signal,
        onStart: (payload) => writeSseEvent(res, 'start', payload),
        onTextDelta: (delta) => writeSseEvent(res, 'delta', { text: delta }),
      });
      if (!abortController.signal.aborted && !res.destroyed) {
        writeSseEvent(res, 'done', result);
      }
    } catch (error) {
      if (error instanceof AiRequestAbortedError || abortController.signal.aborted || res.destroyed) {
        return;
      }
      const message =
        error instanceof ApiError
          ? error.message
          : 'Không thể xử lý câu hỏi lúc này. Vui lòng thử lại sau.';
      const code = error instanceof ApiError ? error.code : 'INTERNAL_ERROR';
      writeSseEvent(res, 'error', { code, message });
    } finally {
      res.off('close', handleClose);
      if (!res.writableEnded) {
        res.end();
      }
    }
  };
}

export function createGetAssistantHistoryController(
  service: AssistantService = assistantService,
): RequestHandler {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const currentUser = res.locals.currentUser;
      if (!currentUser) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
      }
      const messages = await service.getHistory(currentUser);
      res.status(200).json({ messages });
    } catch (error) {
      next(error);
    }
  };
}

export function createClearAssistantHistoryController(
  service: AssistantService = assistantService,
): RequestHandler {
  return async (_req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const currentUser = res.locals.currentUser;
      if (!currentUser) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
      }
      await service.clearHistory(currentUser);
      res.status(200).json({ cleared: true });
    } catch (error) {
      next(error);
    }
  };
}

export function createUpdateAssistantActionStatusController(
  service: AssistantService = assistantService,
): RequestHandler {
  return async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const currentUser = res.locals.currentUser;
      if (!currentUser) {
        throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
      }
      const messageId = validateAssistantMessageId(req.params.messageId);
      const input = validateUpdateMessageActionStatusBody(req.body);
      const message = await service.updateActionStatus(currentUser, messageId, input);
      res.status(200).json({ message });
    } catch (error) {
      next(error);
    }
  };
}

export const queryAssistantController: RequestHandler = createQueryAssistantController();
export const streamAssistantController: RequestHandler = createStreamAssistantController();
export const getAssistantHistoryController: RequestHandler = createGetAssistantHistoryController();
export const clearAssistantHistoryController: RequestHandler =
  createClearAssistantHistoryController();
export const updateAssistantActionStatusController: RequestHandler =
  createUpdateAssistantActionStatusController();
