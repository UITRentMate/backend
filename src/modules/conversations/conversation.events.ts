import type {
  ConversationDeletedEvent,
  ConversationEventHooks,
  ConversationUpdatedEvent,
  MessageCreatedEvent,
  MessagesReadEvent,
} from './conversation.types';

type HookSets = {
  [K in keyof ConversationEventHooks]: Set<ConversationEventHooks[K]>;
};

const hookSets: HookSets = {
  onMessageCreated: new Set(),
  onMessagesRead: new Set(),
  onConversationUpdated: new Set(),
  onConversationDeleted: new Set(),
};

/**
 * Đăng ký các callback realtime (hỗ trợ nhiều subscriber, dành cho Socket.IO Gateway ở BE-P5-05).
 * Trả về hàm hủy đăng ký (unsubscribe) an toàn.
 */
export function registerConversationEventHooks(
  hooks: Partial<ConversationEventHooks>,
): () => void {
  const cleanups: (() => void)[] = [];

  if (hooks.onMessageCreated) {
    const fn = hooks.onMessageCreated;
    hookSets.onMessageCreated.add(fn);
    cleanups.push(() => hookSets.onMessageCreated.delete(fn));
  }
  if (hooks.onMessagesRead) {
    const fn = hooks.onMessagesRead;
    hookSets.onMessagesRead.add(fn);
    cleanups.push(() => hookSets.onMessagesRead.delete(fn));
  }
  if (hooks.onConversationUpdated) {
    const fn = hooks.onConversationUpdated;
    hookSets.onConversationUpdated.add(fn);
    cleanups.push(() => hookSets.onConversationUpdated.delete(fn));
  }
  if (hooks.onConversationDeleted) {
    const fn = hooks.onConversationDeleted;
    hookSets.onConversationDeleted.add(fn);
    cleanups.push(() => hookSets.onConversationDeleted.delete(fn));
  }

  return () => {
    for (const cleanup of cleanups) {
      cleanup();
    }
  };
}

export function resetConversationEventHooks(): void {
  hookSets.onMessageCreated.clear();
  hookSets.onMessagesRead.clear();
  hookSets.onConversationUpdated.clear();
  hookSets.onConversationDeleted.clear();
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
    for (const handler of hookSets.onMessageCreated) {
      invokeSafely('onMessageCreated', handler, payload);
    }
  },

  emitMessagesRead(payload: MessagesReadEvent): void {
    for (const handler of hookSets.onMessagesRead) {
      invokeSafely('onMessagesRead', handler, payload);
    }
  },

  emitConversationUpdated(payload: ConversationUpdatedEvent): void {
    for (const handler of hookSets.onConversationUpdated) {
      invokeSafely('onConversationUpdated', handler, payload);
    }
  },

  emitConversationDeleted(payload: ConversationDeletedEvent): void {
    for (const handler of hookSets.onConversationDeleted) {
      invokeSafely('onConversationDeleted', handler, payload);
    }
  },
};
