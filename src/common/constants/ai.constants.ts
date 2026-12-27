/**
 * Hằng số cấu hình và giới hạn đầu vào cho các tính năng Trợ lý AI Gemini (BE-P5-06, BE-P5-07, BE-P5-08).
 */

export const DEFAULT_GEMINI_MODEL = 'gemini-3.5-flash-lite';
export const AI_DEGRADED_STATUS = 'DEGRADED';

export const AI_LIMITS = {
  MAX_QUESTION_LENGTH: 500,
  MAX_HISTORY_MESSAGES: 6,
  MAX_SEARCH_QUERY_LENGTH: 300,
  MAX_CONTEXT_RECORDS: 15,
  DEFAULT_TIMEOUT_MS: 12000,
} as const;

export const AI_TOOL_LOOP_LIMITS = {
  MAX_TOOL_ROUNDS: 3,
  TOOL_LOOP_TIMEOUT_MS: 20000,
  CHAT_HISTORY_LIMIT: 30,
  MAX_ROOM_CARDS: 6,
  MAX_SUGGESTED_LINKS: 4,
} as const;
