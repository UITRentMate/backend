import { z } from 'zod';
import { AI_LIMITS } from '../../common/constants/ai.constants';
import { ApiError } from '../../common/errors/api-error';
import { isSafeInternalAssistantPath } from './assistant.tools';
import type { AssistantQueryInput, UpdateMessageActionStatusInput } from './assistant.types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MIN_QUESTION_LENGTH = 3;
const MIN_HISTORY_CONTENT_LENGTH = 1;

const assistantHistoryMessageSchema = z
  .object({
    role: z.enum(['user', 'assistant'], {
      error: 'Vai trò tin nhắn lịch sử phải là Người dùng hoặc Trợ lý',
    }),
    content: z
      .string({ error: 'Nội dung tin nhắn lịch sử phải là chuỗi' })
      .trim()
      .min(
        MIN_HISTORY_CONTENT_LENGTH,
        `Nội dung tin nhắn lịch sử phải có từ ${MIN_HISTORY_CONTENT_LENGTH} đến ${AI_LIMITS.MAX_QUESTION_LENGTH} ký tự`,
      )
      .max(
        AI_LIMITS.MAX_QUESTION_LENGTH,
        `Nội dung tin nhắn lịch sử phải có từ ${MIN_HISTORY_CONTENT_LENGTH} đến ${AI_LIMITS.MAX_QUESTION_LENGTH} ký tự`,
      ),
  })
  .strict();

const assistantQueryBodySchema = z
  .object({
    question: z
      .string({ error: 'Câu hỏi là bắt buộc' })
      .trim()
      .min(
        MIN_QUESTION_LENGTH,
        `Câu hỏi phải có từ ${MIN_QUESTION_LENGTH} đến ${AI_LIMITS.MAX_QUESTION_LENGTH} ký tự`,
      )
      .max(
        AI_LIMITS.MAX_QUESTION_LENGTH,
        `Câu hỏi phải có từ ${MIN_QUESTION_LENGTH} đến ${AI_LIMITS.MAX_QUESTION_LENGTH} ký tự`,
      ),
    history: z
      .array(assistantHistoryMessageSchema, {
        error: 'Lịch sử hội thoại phải là một mảng tin nhắn hợp lệ',
      })
      .max(
        AI_LIMITS.MAX_HISTORY_MESSAGES,
        `Lịch sử hội thoại chỉ được tối đa ${AI_LIMITS.MAX_HISTORY_MESSAGES} tin nhắn`,
      )
      .optional(),
  })
  .strict();

/**
 * Kiểm tra và chuẩn hóa payload đầu vào cho endpoint POST /api/v1/ai/assistant/query.
 */
export function validateAssistantQueryBody(body: unknown): AssistantQueryInput {
  const parsed = assistantQueryBodySchema.safeParse(body);
  if (parsed.success) {
    return parsed.data;
  }

  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors);
}

const updateActionStatusSchema = z
  .object({
    status: z.enum(['SUBMITTED', 'CANCELLED'], {
      error: 'Trạng thái thao tác phải là Đã xác nhận hoặc Đã hủy',
    }),
    resultId: z.string().trim().min(1).max(120).optional(),
    resultPath: z
      .string()
      .trim()
      .min(1)
      .max(240)
      .refine(
        (val) => isSafeInternalAssistantPath(val),
        'Đường dẫn kết quả phải là đường dẫn nội bộ hợp lệ',
      )
      .optional(),
  })
  .strict();

export function validateAssistantMessageId(rawId: unknown): string {
  if (typeof rawId !== 'string' || !UUID_REGEX.test(rawId.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã tin nhắn phải là UUID hợp lệ');
  }
  return rawId.trim().toLowerCase();
}

export function validateUpdateMessageActionStatusBody(
  body: unknown,
): UpdateMessageActionStatusInput {
  const parsed = updateActionStatusSchema.safeParse(body);
  if (parsed.success) {
    return parsed.data;
  }

  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors);
}
