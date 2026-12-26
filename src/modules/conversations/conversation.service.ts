import {
  CONVERSATION_RELATED_TYPE,
  type ConversationRelatedType,
} from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import { conversationEvents } from './conversation.events';
import {
  buildMessagePreview,
  toConversationDetailDto,
  toConversationSummaryDto,
  toMessageDto,
} from './conversation.mapper';
import {
  conversationRepository,
  getConversationContextKey,
  type ConversationRepository,
} from './conversation.repository';
import type {
  ConversationDetailDto,
  ConversationListResultDto,
  DeleteConversationResultDto,
  ListConversationsQuery,
  ListMessagesQuery,
  MarkReadResultDto,
  MessageDto,
  MessageHistoryResultDto,
  OpenConversationInput,
  OpenConversationResultDto,
  RawConversation,
  UploadedConversationAttachment,
} from './conversation.types';
import {
  cleanupConversationAttachments,
  uploadConversationAttachment,
} from './conversation.upload';

function assertParticipantOrNotFound(
  conversation: RawConversation | null,
  userId: string,
): RawConversation {
  if (!conversation) {
    throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
  }
  const isMember = conversation.participants.some(
    (p) => p.userId === userId && p.deletedAt === null,
  );
  if (!isMember) {
    throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
  }
  return conversation;
}

export class ConversationService {
  constructor(private readonly repository: ConversationRepository = conversationRepository) {}

  async listConversations(
    userId: string,
    query: ListConversationsQuery,
  ): Promise<ConversationListResultDto> {
    const [{ items, total }, allUnreadMap, categoryCounts] = await Promise.all([
      this.repository.listForUser(userId, query),
      this.repository.getAllUnreadCountsForUser(userId),
      this.repository.getCategoryCountsForUser(userId),
    ]);

    let totalUnreadCount = 0;
    for (const count of allUnreadMap.values()) {
      totalUnreadCount += count;
    }

    const contextMap = await this.repository.resolveContextMap(items);

    const mapped = items.map((conv) => {
      const ctx = contextMap.get(
        getConversationContextKey(conv.relatedType, conv.relatedId, conv.inquiryTenantId),
      );
      if (!ctx) {
        throw new ApiError(500, 'INTERNAL_ERROR', 'Không thể xác định ngữ cảnh cuộc trò chuyện');
      }
      return toConversationSummaryDto(conv, ctx, allUnreadMap.get(conv.id) ?? 0);
    });

    const totalPages = total === 0 ? 0 : Math.ceil(total / query.limit);

    return {
      items: mapped,
      totalUnreadCount,
      categoryCounts,
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages,
      },
    };
  }

  async openOrGetConversation(
    userId: string,
    input: OpenConversationInput,
  ): Promise<OpenConversationResultDto> {
    const inquiryTenantId =
      input.relatedType === CONVERSATION_RELATED_TYPE.ROOM_INQUIRY ? userId : null;
    const context = await this.repository.resolveContext(
      input.relatedType,
      input.relatedId,
      undefined,
      inquiryTenantId,
    );
    if (!context.exists) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy ngữ cảnh liên quan');
    }

    // Anti-IDOR: caller bắt buộc phải thuộc danh sách người tham gia của ngữ cảnh
    if (!context.participantIds.includes(userId)) {
      if (input.relatedType === CONVERSATION_RELATED_TYPE.ROOM_INQUIRY) {
        throw new ApiError(
          422,
          'CANNOT_INQUIRE_OWN_ROOM',
          'Chủ trọ không thể tự mở hội thoại hỏi thuê phòng của chính mình',
        );
      }
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy ngữ cảnh liên quan');
    }

    // Nếu hội thoại đã tồn tại thì trả về idempotent (200 OK)
    let existing = await this.repository.findByRelatedContext(
      input.relatedType,
      input.relatedId,
      inquiryTenantId,
    );
    if (existing) {
      let me = existing.participants.find((p) => p.userId === userId);
      if (!me) {
        // Người dùng đã xóa mềm 1 chiều trước đó: chặn mở lại nếu ngữ cảnh đã khóa,
        // ngược lại khôi phục khi ngữ cảnh mở lại (vd: EXPIRED -> LIQUIDATING).
        if (context.isLocked || !context.eligibleToOpen) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
        const restored = await this.repository.restoreParticipant(existing.id, userId);
        if (!restored) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
        existing = restored;
        me = existing.participants.find((p) => p.userId === userId);
        if (!me) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
      }
      const unreadMap = await this.repository.getUnreadCountsByConversation(userId, [
        { id: existing.id, lastReadAt: me.lastReadAt ?? null },
      ]);
      return {
        conversation: toConversationSummaryDto(
          existing,
          context,
          unreadMap.get(existing.id) ?? 0,
        ),
        created: false,
      };
    }

    // Kiểm tra điều kiện mở hội thoại mới theo trạng thái ngữ cảnh
    if (!context.eligibleToOpen) {
      if (input.relatedType === CONVERSATION_RELATED_TYPE.ROOM_INQUIRY) {
        throw new ApiError(
          404,
          'ROOM_NOT_FOUND',
          'Phòng trọ không tồn tại hoặc hiện không khả dụng để nhắn tin',
        );
      }
      throw new ApiError(
        422,
        'CONVERSATION_CONTEXT_NOT_ELIGIBLE',
        'Trạng thái hiện tại của ngữ cảnh chưa đủ điều kiện để mở cuộc trò chuyện',
      );
    }

    const { conversation: rawConversation, created } = await this.repository.createWithParticipants({
      category: context.category,
      relatedType: context.relatedType,
      relatedId: context.relatedId,
      inquiryTenantId,
      roomId: context.roomId,
      roommateGroupId: context.roommateGroupId,
      title: context.defaultTitle,
      participantIds: context.participantIds,
      creatorUserId: userId,
    });
    let conversation = rawConversation;
    if (!created && !conversation.participants.some((p) => p.userId === userId)) {
      const restored = await this.repository.restoreParticipant(conversation.id, userId);
      if (!restored || !restored.participants.some((p) => p.userId === userId)) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
      }
      conversation = restored;
    }

    const summary = toConversationSummaryDto(conversation, context, 0);

    if (created) {
      conversationEvents.emitConversationUpdated({
        conversationId: conversation.id,
        participantIds: conversation.participants.map((p) => p.userId),
        lastMessagePreview: summary.lastMessagePreview,
        lastMessageAt: summary.lastMessageAt,
        isLocked: summary.isLocked,
        canSend: summary.canSend,
        canDelete: summary.canDelete,
        updatedAt: summary.updatedAt,
      });
    }

    return { conversation: summary, created };
  }

  async getConversationDetail(
    userId: string,
    conversationId: string,
    query: ListMessagesQuery,
  ): Promise<ConversationDetailDto> {
    const conversation = assertParticipantOrNotFound(
      await this.repository.findById(conversationId),
      userId,
    );

    const me = conversation.participants.find((p) => p.userId === userId);
    const [context, unreadMap, history] = await Promise.all([
      this.repository.resolveContext(
        conversation.relatedType as ConversationRelatedType,
        conversation.relatedId,
        undefined,
        conversation.inquiryTenantId,
      ),
      this.repository.getUnreadCountsByConversation(userId, [
        { id: conversation.id, lastReadAt: me?.lastReadAt ?? null },
      ]),
      this.repository.listMessages(conversation.id, userId, query),
    ]);

    const summary = toConversationSummaryDto(
      conversation,
      context,
      unreadMap.get(conversation.id) ?? 0,
    );
    const messages = history.items.map((msg) => toMessageDto(msg, userId));

    return toConversationDetailDto(summary, messages, history.nextBefore, history.hasMore);
  }

  async listMessages(
    userId: string,
    conversationId: string,
    query: ListMessagesQuery,
  ): Promise<MessageHistoryResultDto> {
    assertParticipantOrNotFound(await this.repository.findById(conversationId), userId);

    const history = await this.repository.listMessages(conversationId, userId, query);
    return {
      items: history.items.map((msg) => toMessageDto(msg, userId)),
      nextBefore: history.nextBefore,
      hasMore: history.hasMore,
    };
  }

  async assertCanSendMessagePreCheck(userId: string, conversationId: string): Promise<void> {
    const conversation = assertParticipantOrNotFound(
      await this.repository.findById(conversationId),
      userId,
    );

    const context = await this.repository.resolveContext(
      conversation.relatedType as ConversationRelatedType,
      conversation.relatedId,
      undefined,
      conversation.inquiryTenantId,
    );

    if (context.isLocked) {
      throw new ApiError(
        409,
        'CONVERSATION_LOCKED',
        'Cuộc trò chuyện đã bị khóa vì ngữ cảnh liên quan đã kết thúc',
      );
    }
  }

  async sendMessage(
    userId: string,
    conversationId: string,
    content: string,
    file?: Express.Multer.File,
  ): Promise<MessageDto> {
    const conversation = assertParticipantOrNotFound(
      await this.repository.findById(conversationId),
      userId,
    );

    const context = await this.repository.resolveContext(
      conversation.relatedType as ConversationRelatedType,
      conversation.relatedId,
      undefined,
      conversation.inquiryTenantId,
    );

    if (context.isLocked) {
      throw new ApiError(
        409,
        'CONVERSATION_LOCKED',
        'Cuộc trò chuyện đã bị khóa vì ngữ cảnh liên quan đã kết thúc',
      );
    }

    let uploadedAttachment: UploadedConversationAttachment | null = null;
    if (file) {
      uploadedAttachment = await uploadConversationAttachment(conversationId, file);
    }

    const preview = buildMessagePreview(content, Boolean(uploadedAttachment));
    let messageRecord;
    let lastMessageAt: Date;

    try {
      const result = await this.repository.createMessageInTransaction({
        conversationId,
        senderId: userId,
        content,
        preview,
        attachment: uploadedAttachment,
      });
      messageRecord = result.message;
      lastMessageAt = result.lastMessageAt;
    } catch (error) {
      // Rollback ảnh Cloudinary nếu ghi DB thất bại
      if (uploadedAttachment) {
        await cleanupConversationAttachments([uploadedAttachment.publicId]);
      }
      throw error;
    }

    const dto = toMessageDto(messageRecord, userId);
    const participantIds = conversation.participants.map((p) => p.userId);
    const lastMessageAtIso = lastMessageAt.toISOString();

    conversationEvents.emitMessageCreated({
      conversationId,
      participantIds,
      message: dto,
      lastMessagePreview: preview,
      lastMessageAt: lastMessageAtIso,
    });

    conversationEvents.emitConversationUpdated({
      conversationId,
      participantIds,
      lastMessagePreview: preview,
      lastMessageAt: lastMessageAtIso,
      isLocked: false,
      canSend: true,
      canDelete: false,
      updatedAt: lastMessageAtIso,
    });

    return dto;
  }

  async markAsRead(userId: string, conversationId: string): Promise<MarkReadResultDto> {
    const conversation = assertParticipantOrNotFound(
      await this.repository.findById(conversationId),
      userId,
    );

    const lastReadAt = await this.repository.markAsRead(conversationId, userId);
    const lastReadAtIso = lastReadAt.toISOString();

    conversationEvents.emitMessagesRead({
      conversationId,
      userId,
      participantIds: conversation.participants.map((p) => p.userId),
      lastReadAt: lastReadAtIso,
      unreadCount: 0,
    });

    return {
      conversationId,
      lastReadAt: lastReadAtIso,
      unreadCount: 0,
    };
  }

  async deleteConversation(
    userId: string,
    conversationId: string,
  ): Promise<DeleteConversationResultDto> {
    const conversation = assertParticipantOrNotFound(
      await this.repository.findById(conversationId),
      userId,
    );

    const context = await this.repository.resolveContext(
      conversation.relatedType as ConversationRelatedType,
      conversation.relatedId,
      undefined,
      conversation.inquiryTenantId,
    );

    if (!context.isLocked) {
      throw new ApiError(
        409,
        'CONVERSATION_STILL_ACTIVE',
        'Không thể xóa cuộc trò chuyện khi ngữ cảnh liên quan vẫn đang hoạt động',
      );
    }

    const { hardDeleted, attachmentPublicIds, participantIds } =
      await this.repository.deleteConversationAndCollectAttachments(conversationId, userId);

    // Dọn ảnh đính kèm trên Cloudinary best-effort chỉ khi hội thoại bị xóa cứng (0 người dùng còn active)
    if (hardDeleted && attachmentPublicIds.length > 0) {
      void cleanupConversationAttachments(attachmentPublicIds);
    }

    conversationEvents.emitConversationDeleted({
      conversationId,
      participantIds,
      hardDeleted,
      ...(hardDeleted ? {} : { removedUserId: userId }),
      deletedAt: new Date().toISOString(),
    });

    return {
      conversationId,
      deleted: true,
    };
  }
}

export const conversationService = new ConversationService();
