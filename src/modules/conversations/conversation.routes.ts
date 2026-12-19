import { Router } from 'express';
import { requireActiveUser } from '../../common/middleware/require-role';
import { ConversationController } from './conversation.controller';
import { uploadConversationAttachmentMiddleware } from './conversation.upload';

export const conversationRouter = Router();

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
