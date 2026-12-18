import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import { parseAndValidateAiJson, sanitizePiiText } from './ai.shared';
import type {
  AiMatchNarrative,
  MatchExplanationRequestInput,
} from './match-explanation.types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const MAX_SUMMARY_LENGTH = 800;
const MAX_BULLET_LENGTH = 250;
const MAX_BULLET_ITEMS = 6;
const CONTROL_AND_BIDI_REGEX = /[\u0000-\u001F\u007F\u200B-\u200D\u202A-\u202E\u2066-\u2069\uFEFF]/g;

const matchExplanationBodySchema = z
  .object({
    candidateProfileId: z
      .string({ error: 'candidateProfileId là bắt buộc' })
      .trim()
      .regex(UUID_REGEX, 'candidateProfileId phải là UUID hợp lệ')
      .transform((val) => val.toLowerCase()),
  })
  .strict();

const rawAiNarrativeSchema = z.object({
  summary: z.string(),
  highlights: z.array(z.unknown()).nullish(),
  considerations: z.array(z.unknown()).nullish(),
});

function cleanText(input: string, maxLength: number): string {
  return sanitizePiiText(input)
    .replace(CONTROL_AND_BIDI_REGEX, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
    .trim();
}

function sanitizeBulletList(rawList: unknown): string[] {
  if (!Array.isArray(rawList)) {
    return [];
  }

  const unique = new Set<string>();
  for (const item of rawList) {
    if (typeof item !== 'string') {
      continue;
    }
    const cleaned = cleanText(item, MAX_BULLET_LENGTH);
    if (cleaned) {
      unique.add(cleaned);
    }
    if (unique.size >= MAX_BULLET_ITEMS) {
      break;
    }
  }
  return Array.from(unique);
}

/**
 * Kiểm tra và chuẩn hóa payload đầu vào cho POST /api/v1/ai/roommate-match-explanation.
 */
export function validateMatchExplanationBody(body: unknown): MatchExplanationRequestInput {
  const parsed = matchExplanationBodySchema.safeParse(body);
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

/**
 * Sanitize phản hồi JSON từ Gemini AI cho MATCH-10.
 * Trả về null nếu sai cấu trúc hoặc summary rỗng để service fallback an toàn.
 */
export function sanitizeAiMatchExplanationOutput(raw: unknown): AiMatchNarrative | null {
  const parsed = parseAndValidateAiJson(raw, rawAiNarrativeSchema);
  if (!parsed) {
    return null;
  }

  const summary = cleanText(parsed.summary, MAX_SUMMARY_LENGTH);
  if (summary.length < 5) {
    return null;
  }

  return {
    summary,
    highlights: sanitizeBulletList(parsed.highlights),
    considerations: sanitizeBulletList(parsed.considerations),
  };
}
