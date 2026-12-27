import type {
  ConversationCategory,
  ConversationRelatedType,
} from '../../common/constants/chat.constants';

export type MessageDirection = 'incoming' | 'outgoing';

export interface ParticipantSummaryDto {
  userId: string;
  fullName: string;
  role: string;
  avatarUrl: string | null;
  lastReadAt: string | null;
}

export interface ConversationMetadataDto {
  roomId: string | null;
  roomCode: string | null;
  propertyName: string | null;
  roommateGroupId: string | null;
  roommateGroupName: string | null;
  relatedStatus: string | null;
}

export interface ConversationSummaryDto {
  id: string;
  category: ConversationCategory;
  relatedType: ConversationRelatedType;
  relatedId: string;
  roomId: string | null;
  roommateGroupId: string | null;
  title: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  unreadCount: number;
  isLocked: boolean;
  canSend: boolean;
  canDelete: boolean;
  lockReason: string | null;
  participants: ParticipantSummaryDto[];
  metadata: ConversationMetadataDto;
  createdAt: string;
  updatedAt: string;
}

export interface MessageAttachmentDto {
  url: string;
  name: string | null;
}

export interface MessageDto {
  id: string;
  conversationId: string;
  senderId: string;
  senderName: string;
  senderAvatarUrl: string | null;
  content: string;
  direction: MessageDirection;
  attachment: MessageAttachmentDto | null;
  createdAt: string;
}

export interface ConversationPaginationDto {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface CategoryCountsDto {
  ROOM_TOUR: number;
  ROOM_RENTAL: number;
  ROOMMATE: number;
}

export interface ConversationListResultDto {
  items: ConversationSummaryDto[];
  totalUnreadCount: number;
  categoryCounts: CategoryCountsDto;
  pagination: ConversationPaginationDto;
}

export interface MessageHistoryResultDto {
  items: MessageDto[];
  nextBefore: string | null;
  hasMore: boolean;
}

export interface ConversationDetailDto extends ConversationSummaryDto {
  messages: MessageDto[];
  nextBefore: string | null;
  hasMore: boolean;
}

export interface OpenConversationResultDto {
  conversation: ConversationSummaryDto;
  created: boolean;
}

export interface MarkReadResultDto {
  conversationId: string;
  lastReadAt: string;
  unreadCount: 0;
}

export interface DeleteConversationResultDto {
  conversationId: string;
  deleted: true;
}

// ==========================================
// Query & Command Inputs
// ==========================================

export interface ListConversationsQuery {
  category?: ConversationCategory;
  search?: string;
  page: number;
  limit: number;
}

export interface OpenConversationInput {
  relatedType: ConversationRelatedType;
  relatedId: string;
}

export interface ListMessagesQuery {
  before?: string;
  limit: number;
  direction?: MessageDirection;
  attachment?: boolean;
}

export interface SendMessageInput {
  content: string;
}

export interface UploadedConversationAttachment {
  url: string;
  name: string;
  publicId: string;
}

// ==========================================
// Internal DB / Context Resolution Types
// ==========================================

export interface RawConversationParticipant {
  conversationId: string;
  userId: string;
  lastReadAt: Date | null;
  deletedAt: Date | null;
  joinedAt: Date;
  user: {
    id: string;
    fullName: string;
    role: string;
    avatarUrl: string | null;
  };
}

export interface RawConversation {
  id: string;
  category: string;
  relatedType: string;
  relatedId: string;
  inquiryTenantId?: string | null;
  roomId: string | null;
  roommateGroupId: string | null;
  title: string | null;
  lastMessagePreview: string | null;
  lastMessageAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  participants: RawConversationParticipant[];
}

export interface RawMessage {
  id: string;
  conversationId: string;
  senderId: string;
  content: string;
  attachmentUrl: string | null;
  attachmentName: string | null;
  attachmentPublicId: string | null;
  createdAt: Date;
  sender: {
    id: string;
    fullName: string;
    avatarUrl: string | null;
  };
}

export interface ResolvedConversationContext {
  exists: boolean;
  category: ConversationCategory;
  relatedType: ConversationRelatedType;
  relatedId: string;
  relatedStatus: string | null;
  eligibleToOpen: boolean;
  isLocked: boolean;
  lockReason: string | null;
  participantIds: string[];
  roomId: string | null;
  roomCode: string | null;
  propertyName: string | null;
  roommateGroupId: string | null;
  roommateGroupName: string | null;
  defaultTitle: string | null;
}

// ==========================================
// Realtime Hook Event Payloads (BE-P5-05)
// ==========================================

export interface MessageCreatedEvent {
  conversationId: string;
  participantIds: string[];
  message: MessageDto;
  lastMessagePreview: string;
  lastMessageAt: string;
}

export interface MessagesReadEvent {
  conversationId: string;
  userId: string;
  participantIds: string[];
  lastReadAt: string;
  unreadCount: 0;
}

export interface ConversationUpdatedEvent {
  conversationId: string;
  participantIds: string[];
  lastMessagePreview: string | null;
  lastMessageAt: string | null;
  isLocked: boolean;
  canSend: boolean;
  canDelete: boolean;
  updatedAt: string;
}

export interface ConversationDeletedEvent {
  conversationId: string;
  participantIds: string[];
  deletedAt: string;
  removedUserId?: string;
  hardDeleted?: boolean;
}

export interface ConversationEventHooks {
  onMessageCreated: (payload: MessageCreatedEvent) => void | Promise<void>;
  onMessagesRead: (payload: MessagesReadEvent) => void | Promise<void>;
  onConversationUpdated: (payload: ConversationUpdatedEvent) => void | Promise<void>;
  onConversationDeleted: (payload: ConversationDeletedEvent) => void | Promise<void>;
}
