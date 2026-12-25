import { SOCKET_EVENTS } from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import { registerConversationEventHooks } from '../../modules/conversations/conversation.events';
import {
  conversationService as defaultConversationService,
  type ConversationService,
} from '../../modules/conversations/conversation.service';
import {
  conversationRoom,
  emitToRooms,
  forceLeaveConversationRoom,
  forceUserLeaveConversationRoom,
  onSocketServerClose,
  registerSocketHandlers,
  userRoom,
} from './socket.server';

/**
 * Đấu nối các event hooks của BE-P5-04 (ConversationService / conversation.events.ts)
 * sang Socket.IO rooms. Đặt ở bootstrap riêng để `socket.server.ts` không import ngược `src/modules/*`.
 */
export function wireConversationRealtimeHooks(
  service: ConversationService = defaultConversationService,
): () => void {
  const unsubscribeHooks = registerConversationEventHooks({
    onMessageCreated: (payload) => {
      const rooms = [
        conversationRoom(payload.conversationId),
        ...payload.participantIds.map(userRoom),
      ];
      // Bỏ `direction` trên broadcast vì người nhận cần tự suy từ `message.senderId === currentUserId`
      const { direction: _direction, ...broadcastMessage } = payload.message;
      emitToRooms(rooms, SOCKET_EVENTS.MESSAGE_NEW, {
        ...payload,
        message: broadcastMessage,
      });
    },
    onMessagesRead: (payload) => {
      const rooms = [
        conversationRoom(payload.conversationId),
        userRoom(payload.userId),
        ...payload.participantIds.map(userRoom),
      ];
      emitToRooms(rooms, SOCKET_EVENTS.MESSAGES_READ, payload);
    },
    onConversationUpdated: (payload) => {
      emitToRooms(payload.participantIds.map(userRoom), SOCKET_EVENTS.CONVERSATION_UPDATED, payload);
    },
    onConversationDeleted: (payload) => {
      if (payload.removedUserId) {
        forceUserLeaveConversationRoom(payload.conversationId, payload.removedUserId);
        emitToRooms([userRoom(payload.removedUserId)], SOCKET_EVENTS.CONVERSATION_DELETED, payload);
        return;
      }
      forceLeaveConversationRoom(payload.conversationId);
      emitToRooms(payload.participantIds.map(userRoom), SOCKET_EVENTS.CONVERSATION_DELETED, payload);
    },
  });

  registerSocketHandlers({
    canSendInConversation: async (conversationId, userId) => {
      try {
        await service.assertCanSendMessagePreCheck(userId, conversationId);
        return true;
      } catch (error) {
        if (error instanceof ApiError && error.code === 'CONVERSATION_LOCKED') {
          return false;
        }
        throw error;
      }
    },
    sendMessage: async (input) => {
      return service.sendMessage(input.senderId, input.conversationId, input.content);
    },
  });

  return onSocketServerClose(unsubscribeHooks);
}
