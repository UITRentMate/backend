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
