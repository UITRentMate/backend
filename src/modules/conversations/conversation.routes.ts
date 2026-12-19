import { Router, type NextFunction, type Request, type Response } from 'express';
import { ApiError } from '../../common/errors/api-error';
import { requireActiveUser } from '../../common/middleware/require-role';
import { ConversationController } from './conversation.controller';
import { conversationService } from './conversation.service';
import { uploadConversationAttachmentMiddleware } from './conversation.upload';
import { validateConversationIdParam } from './conversation.validation';

export const conversationRouter = Router();

async function precheckSendMessageMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
): Promise<void> {
  try {
    const userId = res.locals.currentUser?.id;
    if (!userId) {
      throw new ApiError(401, 'UNAUTHORIZED', 'Cần access token');
    }
    const conversationId = validateConversationIdParam(req.params.conversationId);
    await conversationService.assertCanSendMessagePreCheck(userId, conversationId);
    next();
  } catch (error) {
    next(error);
  }
}

conversationRouter.get(
  '/api/v1/conversations',
  requireActiveUser(),
  ConversationController.listConversations,
);

conversationRouter.post(
  '/api/v1/conversations',
  requireActiveUser(),
  ConversationController.openOrGetConversation,
);

conversationRouter.get(
  '/api/v1/conversations/:conversationId',
  requireActiveUser(),
  ConversationController.getConversationDetail,
);

conversationRouter.get(
  '/api/v1/conversations/:conversationId/messages',
  requireActiveUser(),
  ConversationController.listMessages,
);

conversationRouter.post(
  '/api/v1/conversations/:conversationId/messages',
  requireActiveUser(),
  precheckSendMessageMiddleware,
  uploadConversationAttachmentMiddleware(),
  ConversationController.sendMessage,
);

conversationRouter.patch(
  '/api/v1/conversations/:conversationId/read',
  requireActiveUser(),
  ConversationController.markAsRead,
);

conversationRouter.delete(
  '/api/v1/conversations/:conversationId',
  requireActiveUser(),
  ConversationController.deleteConversation,
);
