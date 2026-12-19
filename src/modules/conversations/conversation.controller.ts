import type { NextFunction, Request, Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { conversationService } from './conversation.service';
import {
  validateConversationIdParam,
  validateListConversationsQuery,
  validateListMessagesQuery,
  validateOpenConversationBody,
  validateSendMessageBody,
} from './conversation.validation';

function requireCurrentUserId(res: Response): string {
  const userId = res.locals.currentUser?.id;
  if (!userId) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
  }
  return userId;
}

export class ConversationController {
  static async listConversations(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const query = validateListConversationsQuery(req.query);
      const data = await conversationService.listConversations(userId, query);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async openOrGetConversation(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const body = validateOpenConversationBody(req.body);
      const result = await conversationService.openOrGetConversation(userId, body);
      res.status(result.created ? 201 : 200).json({
        success: true,
        data: result.conversation,
      });
    } catch (error) {
      next(error);
    }
  }

  static async getConversationDetail(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const conversationId = validateConversationIdParam(req.params.conversationId);
      const query = validateListMessagesQuery(req.query);
      const data = await conversationService.getConversationDetail(userId, conversationId, query);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async listMessages(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const conversationId = validateConversationIdParam(req.params.conversationId);
      const query = validateListMessagesQuery(req.query);
      const data = await conversationService.listMessages(userId, conversationId, query);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async sendMessage(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const conversationId = validateConversationIdParam(req.params.conversationId);
      const content = validateSendMessageBody(req.body, Boolean(req.file));
      const data = await conversationService.sendMessage(
        userId,
        conversationId,
        content,
        req.file,
      );
      res.status(201).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async markAsRead(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const conversationId = validateConversationIdParam(req.params.conversationId);
      const data = await conversationService.markAsRead(userId, conversationId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }

  static async deleteConversation(
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> {
    try {
      const userId = requireCurrentUserId(res);
      const conversationId = validateConversationIdParam(req.params.conversationId);
      const data = await conversationService.deleteConversation(userId, conversationId);
      res.status(200).json({ success: true, data });
    } catch (error) {
      next(error);
    }
  }
}
