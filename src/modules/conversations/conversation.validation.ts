import { z } from 'zod';
import {
  CHAT_LIMITS,
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
} from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import type {
  ListConversationsQuery,
  ListMessagesQuery,
  OpenConversationInput,
} from './conversation.types';

const categoryValues = Object.values(CONVERSATION_CATEGORY) as [
  (typeof CONVERSATION_CATEGORY)[keyof typeof CONVERSATION_CATEGORY],
  ...(typeof CONVERSATION_CATEGORY)[keyof typeof CONVERSATION_CATEGORY][],
];

const relatedTypeValues = Object.values(CONVERSATION_RELATED_TYPE) as [
  (typeof CONVERSATION_RELATED_TYPE)[keyof typeof CONVERSATION_RELATED_TYPE],
  ...(typeof CONVERSATION_RELATED_TYPE)[keyof typeof CONVERSATION_RELATED_TYPE][],
];

const uuidSchema = z.string().uuid('ID phải là định dạng UUID hợp lệ');
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;

function isValidBeforeCursor(value: string): boolean {
  if (UUID_REGEX.test(value)) {
    return true;
  }
  if (!ISO_DATETIME_REGEX.test(value)) {
    return false;
  }
  return !Number.isNaN(new Date(value).getTime());
}

const listConversationsQuerySchema = z.object({
  category: z.enum(categoryValues).optional(),
  search: z.string().trim().max(120, 'Từ khóa tìm kiếm tối đa 120 ký tự').optional(),
  page: z.coerce
    .number()
    .int()
    .min(1, 'Trang phải lớn hơn hoặc bằng 1')
    .max(10_000, 'Trang tối đa là 10000')
    .default(1),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Giới hạn phải lớn hơn hoặc bằng 1')
    .max(50, 'Giới hạn tối đa là 50')
    .default(20),
});

const openConversationBodySchema = z
  .object({
    relatedType: z.enum(relatedTypeValues, {
      message:
        'relatedType không hợp lệ. Chỉ chấp nhận: ROOM_INQUIRY, VIEWING_APPOINTMENT, RENTAL_REQUEST, CONTRACT, REPAIR_TICKET, ROOMMATE_CONNECTION, ROOMMATE_GROUP',
    }),
    relatedId: uuidSchema,
  })
  .strict();

const listMessagesQuerySchema = z.object({
  before: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .refine(isValidBeforeCursor, {
      message: 'before phải là UUID tin nhắn hoặc chuỗi ISO datetime hợp lệ',
    })
    .optional(),
  limit: z.coerce
    .number()
    .int()
    .min(1, 'Giới hạn phải lớn hơn hoặc bằng 1')
    .max(100, 'Giới hạn tối đa là 100')
    .default(30),
  direction: z.enum(['incoming', 'outgoing']).optional(),
  attachment: z
    .enum(['true', 'false'])
    .transform((val) => val === 'true')
    .optional(),
});

const sendMessageBodySchema = z.object({
  content: z
    .string()
    .trim()
    .max(
      CHAT_LIMITS.MAX_MESSAGE_LENGTH,
      `Nội dung tin nhắn không được vượt quá ${CHAT_LIMITS.MAX_MESSAGE_LENGTH} ký tự`,
    )
    .optional(),
  text: z
    .string()
    .trim()
    .max(
      CHAT_LIMITS.MAX_MESSAGE_LENGTH,
      `Nội dung tin nhắn không được vượt quá ${CHAT_LIMITS.MAX_MESSAGE_LENGTH} ký tự`,
    )
    .optional(),
});

function formatZodErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : 'body';
    if (!errors[key]) {
      errors[key] = [];
    }
    errors[key].push(issue.message);
  }
  return errors;
}

export function validateConversationIdParam(conversationId: unknown): string {
  const parsed = uuidSchema.safeParse(conversationId);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'conversationId không hợp lệ', {
      conversationId: ['conversationId phải là định dạng UUID hợp lệ'],
    });
  }
  return parsed.data;
}

export function validateListConversationsQuery(query: unknown): ListConversationsQuery {
  const parsed = listConversationsQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn danh sách hội thoại không hợp lệ',
      formatZodErrors(parsed.error),
    );
  }
  return {
    category: parsed.data.category,
    search: parsed.data.search && parsed.data.search.length > 0 ? parsed.data.search : undefined,
    page: parsed.data.page,
    limit: parsed.data.limit,
  };
}

export function validateOpenConversationBody(body: unknown): OpenConversationInput {
  const parsed = openConversationBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu tạo/mở hội thoại không hợp lệ',
      formatZodErrors(parsed.error),
    );
  }
  return parsed.data;
}

export function validateListMessagesQuery(query: unknown): ListMessagesQuery {
  const parsed = listMessagesQuerySchema.safeParse(query);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn lịch sử tin nhắn không hợp lệ',
      formatZodErrors(parsed.error),
    );
  }
  return parsed.data;
}

export function validateSendMessageBody(body: unknown, hasFile: boolean): string {
  const normalizedBody = body && typeof body === 'object' ? body : {};
  const parsed = sendMessageBodySchema.safeParse(normalizedBody);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Nội dung tin nhắn không hợp lệ',
      formatZodErrors(parsed.error),
    );
  }

  const contentCandidate =
    parsed.data.content && parsed.data.content.length > 0
      ? parsed.data.content
      : (parsed.data.text ?? '');
  const content = contentCandidate.trim();
  if (!hasFile && content.length === 0) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tin nhắn phải có nội dung văn bản hoặc 1 ảnh đính kèm', {
      content: ['Vui lòng nhập nội dung tin nhắn hoặc đính kèm 1 hình ảnh'],
    });
  }

  return content;
}
