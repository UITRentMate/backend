/**
 * Hằng số và kiểu dữ liệu chuẩn cho Kênh Trò chuyện nội bộ & Socket.IO (BE-P5-04, BE-P5-05).
 */

export const CONVERSATION_CATEGORY = {
  ROOM_TOUR: 'ROOM_TOUR',
  ROOM_RENTAL: 'ROOM_RENTAL',
  ROOMMATE: 'ROOMMATE',
} as const;

export type ConversationCategory =
  (typeof CONVERSATION_CATEGORY)[keyof typeof CONVERSATION_CATEGORY];

export const CONVERSATION_RELATED_TYPE = {
  ROOM_INQUIRY: 'ROOM_INQUIRY',
  VIEWING_APPOINTMENT: 'VIEWING_APPOINTMENT',
  RENTAL_REQUEST: 'RENTAL_REQUEST',
  CONTRACT: 'CONTRACT',
  REPAIR_TICKET: 'REPAIR_TICKET',
  ROOMMATE_CONNECTION: 'ROOMMATE_CONNECTION',
  ROOMMATE_GROUP: 'ROOMMATE_GROUP',
} as const;

export type ConversationRelatedType =
  (typeof CONVERSATION_RELATED_TYPE)[keyof typeof CONVERSATION_RELATED_TYPE];

export const CHAT_LIMITS = {
  MAX_MESSAGE_LENGTH: 2000,
  MAX_PREVIEW_LENGTH: 120,
  MAX_ATTACHMENT_BYTES: 5 * 1024 * 1024,
} as const;

export const SOCKET_EVENTS = {
  MESSAGE_NEW: 'message:new',
  MESSAGES_READ: 'messages:read',
  CONVERSATION_UPDATED: 'conversation:updated',
  CONVERSATION_DELETED: 'conversation:deleted',
  CONVERSATION_JOIN: 'conversation:join',
  CONVERSATION_LEAVE: 'conversation:leave',
  CONVERSATION_TYPING: 'conversation:typing',
  NOTIFICATION_NEW: 'notification:new',
} as const;

export type SocketEventName = (typeof SOCKET_EVENTS)[keyof typeof SOCKET_EVENTS];
