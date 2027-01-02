import type { Prisma } from '@prisma/client';
import { AI_TOOL_LOOP_LIMITS } from '../../common/constants/ai.constants';
import { ApiError } from '../../common/errors/api-error';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  AssistantHistoryMessageDTO,
  AssistantHistoryRole,
  AssistantMessageMetadata,
  UpdateMessageActionStatusInput,
} from './assistant.types';

export interface AppendAiMessageInput {
  userId: string;
  role: AssistantHistoryRole;
  content: string;
  metadata?: AssistantMessageMetadata | null;
}

export interface AssistantHistoryRepositoryPort {
  listRecentMessages(userId: string, limit?: number): Promise<AssistantHistoryMessageDTO[]>;
  appendMessage(input: AppendAiMessageInput): Promise<AssistantHistoryMessageDTO>;
  hasMessage(userId: string, messageId: string): Promise<boolean>;
  clearHistory(userId: string): Promise<void>;
  updateMessageActionStatus(
    userId: string,
    messageId: string,
    input: UpdateMessageActionStatusInput,
  ): Promise<AssistantHistoryMessageDTO>;
}

function parseMetadata(raw: Prisma.JsonValue | null): AssistantMessageMetadata | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  return raw as unknown as AssistantMessageMetadata;
}

function mapAiMessageRow(row: {
  id: string;
  role: string;
  content: string;
  metadata: Prisma.JsonValue | null;
  createdAt: Date;
}): AssistantHistoryMessageDTO {
  return {
    id: row.id,
    role: row.role === 'user' ? 'user' : 'assistant',
    content: row.content,
    metadata: parseMetadata(row.metadata),
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Repository quản lý lịch sử hội thoại Trợ lý AI trong PostgreSQL (1 luồng / user).
 */
export function createAssistantHistoryRepository(
  db: typeof prisma = prisma,
): AssistantHistoryRepositoryPort {
  async function getOrCreateConversation(userId: string) {
    return db.aiConversation.upsert({
      where: { userId },
      create: { userId },
      update: {},
      select: { id: true },
    });
  }

  return {
    async listRecentMessages(userId: string, limit = AI_TOOL_LOOP_LIMITS.CHAT_HISTORY_LIMIT) {
      const safeLimit = Math.max(1, Math.min(100, Math.floor(limit)));
      const conversation = await db.aiConversation.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (!conversation) {
        return [];
      }

      const rows = await db.aiMessage.findMany({
        where: { conversationId: conversation.id },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: safeLimit,
        select: {
          id: true,
          role: true,
          content: true,
          metadata: true,
          createdAt: true,
        },
      });

      return rows.reverse().map(mapAiMessageRow);
    },

    async appendMessage(input: AppendAiMessageInput) {
      const conversation = await getOrCreateConversation(input.userId);
      const created = await db.aiMessage.create({
        data: {
          conversationId: conversation.id,
          role: input.role,
          content: input.content,
          metadata: input.metadata
            ? (input.metadata as unknown as Prisma.InputJsonValue)
            : undefined,
        },
        select: {
          id: true,
          role: true,
          content: true,
          metadata: true,
          createdAt: true,
        },
      });

      await db.aiConversation.update({
        where: { id: conversation.id },
        data: { updatedAt: new Date() },
      });

      return mapAiMessageRow(created);
    },

    async hasMessage(userId: string, messageId: string) {
      const found = await db.aiMessage.findFirst({
        where: {
          id: messageId,
          conversation: { userId },
        },
        select: { id: true },
      });
      return Boolean(found);
    },

    async clearHistory(userId: string) {
      const conversation = await db.aiConversation.findUnique({
        where: { userId },
        select: { id: true },
      });
      if (!conversation) {
        return;
      }
      await db.aiMessage.deleteMany({
        where: { conversationId: conversation.id },
      });
    },

    async updateMessageActionStatus(userId, messageId, input) {
      return db.$transaction(async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT m.id
          FROM ai_messages m
          INNER JOIN ai_conversations c ON c.id = m.conversation_id
          WHERE m.id = ${messageId}::uuid
            AND c.user_id = ${userId}::uuid
          FOR UPDATE OF m
        `;
        if (locked.length === 0) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy tin nhắn trợ lý AI');
        }
        const existing = await tx.aiMessage.findUnique({
          where: { id: locked[0].id },
          select: {
            id: true,
            role: true,
            content: true,
            metadata: true,
            createdAt: true,
          },
        });

        if (!existing) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy tin nhắn trợ lý AI');
        }

        const currentMeta = parseMetadata(existing.metadata);
        if (!currentMeta?.pendingAction) {
          throw new ApiError(400, 'BAD_REQUEST', 'Tin nhắn này không chứa thao tác chờ xác nhận');
        }

        const currentAction = currentMeta.pendingAction;
        if (currentAction.status !== 'DRAFT') {
          if (currentAction.status === input.status) {
            return mapAiMessageRow(existing);
          }
          throw new ApiError(
            409,
            'CONFLICT',
            'Thẻ xác nhận này đã được xử lý trước đó.',
          );
        }

        // Xóa SĐT cá nhân khỏi metadata sau khi thẻ không còn là DRAFT
        const sanitizedPayload =
          currentAction.type === 'CREATE_VIEWING_APPOINTMENT' &&
          currentAction.payload &&
          typeof currentAction.payload === 'object'
            ? { ...currentAction.payload, contactPhone: '' }
            : currentAction.payload;

        const nextMeta: AssistantMessageMetadata = {
          ...currentMeta,
          pendingAction: {
            ...currentAction,
            payload: sanitizedPayload,
            status: input.status,
            ...(input.resultId ? { resultId: input.resultId } : {}),
            ...(input.resultPath ? { resultPath: input.resultPath } : {}),
          },
        };

        const updated = await tx.aiMessage.update({
          where: { id: existing.id },
          data: {
            metadata: nextMeta as unknown as Prisma.InputJsonValue,
          },
          select: {
            id: true,
            role: true,
            content: true,
            metadata: true,
            createdAt: true,
          },
        });

        return mapAiMessageRow(updated);
      });
    },
  };
}

export const AssistantHistoryRepository: AssistantHistoryRepositoryPort =
  createAssistantHistoryRepository(prisma);
