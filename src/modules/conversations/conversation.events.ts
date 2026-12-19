import type {
  ConversationDeletedEvent,
  ConversationEventHooks,
  ConversationUpdatedEvent,
  MessageCreatedEvent,
  MessagesReadEvent,
} from './conversation.types';

const noop = (): void => {};

const defaultHooks: ConversationEventHooks = {
  onMessageCreated: noop,
  onMessagesRead: noop,
  onConversationUpdated: noop,
  onConversationDeleted: noop,
};

let activeHooks: ConversationEventHooks = { ...defaultHooks };

/**
 * Đăng ký các callback realtime (dành cho Socket.IO Gateway ở BE-P5-05).
 * Mặc định là no-op an toàn để các unit/HTTP test chạy không cần Socket server.
 */
export function registerConversationEventHooks(
  hooks: Partial<ConversationEventHooks>,
): void {
  activeHooks = {
    ...activeHooks,
    ...hooks,
  };
}

export function resetConversationEventHooks(): void {
  activeHooks = { ...defaultHooks };
}

function invokeSafely<T>(
  hookName: keyof ConversationEventHooks,
  handler: (payload: T) => void | Promise<void>,
  payload: T,
): void {
  try {
    const result = handler(payload);
    if (result && typeof (result as Promise<void>).catch === 'function') {
      (result as Promise<void>).catch((error: unknown) => {
        console.warn(`[ConversationEvents] Hook "${hookName}" rejected:`, error);
      });
    }
  } catch (error) {
    console.warn(`[ConversationEvents] Hook "${hookName}" threw synchronously:`, error);
  }
}

export const conversationEvents = {
  emitMessageCreated(payload: MessageCreatedEvent): void {
    invokeSafely('onMessageCreated', activeHooks.onMessageCreated, payload);
  },

  emitMessagesRead(payload: MessagesReadEvent): void {
    invokeSafely('onMessagesRead', activeHooks.onMessagesRead, payload);
  },

  emitConversationUpdated(payload: ConversationUpdatedEvent): void {
    invokeSafely('onConversationUpdated', activeHooks.onConversationUpdated, payload);
  },

  emitConversationDeleted(payload: ConversationDeletedEvent): void {
    invokeSafely('onConversationDeleted', activeHooks.onConversationDeleted, payload);
  },
};
