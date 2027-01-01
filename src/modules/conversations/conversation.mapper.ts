import {
  CHAT_LIMITS,
  type ConversationCategory,
  type ConversationRelatedType,
} from '../../common/constants/chat.constants';
import { resolveAssetUrl } from '../media/media.service';
import type {
  ConversationDetailDto,
  ConversationSummaryDto,
  MessageDto,
  RawConversation,
  RawMessage,
  ResolvedConversationContext,
} from './conversation.types';

export const IMAGE_MESSAGE_PREVIEW = '[Hình ảnh]';

/**
 * Rút gọn nội dung tin nhắn cho lastMessagePreview (<= 120 ký tự Unicode an toàn).
 * Nếu không có text (chỉ gửi ảnh) -> trả về "[Hình ảnh]".
 */
export function buildMessagePreview(content: string, hasAttachment: boolean): string {
  const normalized = content.replace(/\s+/g, ' ').trim();
  if (normalized.length === 0) {
    return hasAttachment ? IMAGE_MESSAGE_PREVIEW : '';
  }

  const chars = Array.from(normalized);
  if (chars.length <= CHAT_LIMITS.MAX_PREVIEW_LENGTH) {
    return normalized;
  }

  return `${chars.slice(0, CHAT_LIMITS.MAX_PREVIEW_LENGTH - 1).join('')}…`;
}

export function toMessageDto(message: RawMessage, viewerUserId: string): MessageDto {
  return {
    id: message.id,
    conversationId: message.conversationId,
    senderId: message.senderId,
    senderName: message.sender.fullName,
    senderAvatarUrl: message.sender.avatarUrl,
    content: message.content,
    direction: message.senderId === viewerUserId ? 'outgoing' : 'incoming',
    attachment: message.attachmentUrl
      ? {
          url: resolveAssetUrl(message.attachmentUrl) ?? '',
          name: message.attachmentName,
        }
      : null,
    createdAt: message.createdAt.toISOString(),
  };
}

export function toConversationSummaryDto(
  conversation: RawConversation,
  context: ResolvedConversationContext,
  unreadCount: number,
): ConversationSummaryDto {
  const isLocked = context.isLocked;
  return {
    id: conversation.id,
    category: conversation.category as ConversationCategory,
    relatedType: conversation.relatedType as ConversationRelatedType,
    relatedId: conversation.relatedId,
    roomId: conversation.roomId ?? context.roomId,
    roommateGroupId: conversation.roommateGroupId ?? context.roommateGroupId,
    title: conversation.title ?? context.defaultTitle,
    lastMessagePreview: conversation.lastMessagePreview,
    lastMessageAt: conversation.lastMessageAt ? conversation.lastMessageAt.toISOString() : null,
    unreadCount,
    isLocked,
    canSend: !isLocked,
    canDelete: isLocked,
    lockReason: isLocked ? context.lockReason : null,
    participants: conversation.participants.map((p) => ({
      userId: p.userId,
      fullName: p.user.fullName,
      role: p.user.role,
      avatarUrl: p.user.avatarUrl,
      lastReadAt: p.lastReadAt ? p.lastReadAt.toISOString() : null,
    })),
    metadata: {
      roomId: conversation.roomId ?? context.roomId,
      roomCode: context.roomCode,
      propertyName: context.propertyName,
      roommateGroupId: conversation.roommateGroupId ?? context.roommateGroupId,
      roommateGroupName: context.roommateGroupName,
      relatedStatus: context.relatedStatus,
    },
    createdAt: conversation.createdAt.toISOString(),
    updatedAt: conversation.updatedAt.toISOString(),
  };
}

export function toConversationDetailDto(
  summary: ConversationSummaryDto,
  messages: MessageDto[],
  nextBefore: string | null,
  hasMore: boolean,
): ConversationDetailDto {
  return {
    ...summary,
    messages,
    nextBefore,
    hasMore,
  };
}
