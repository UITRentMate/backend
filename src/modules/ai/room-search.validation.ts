import { z } from 'zod';
import { AI_LIMITS } from '../../common/constants/ai.constants';
import { ApiError } from '../../common/errors/api-error';
import { parseAndValidateAiJson } from './ai.shared';
import type {
  AmenityCatalogItem,
  ParsedRoomCriteria,
  RoomSearchRequestInput,
} from './room-search.types';

export const MIN_SEARCH_QUERY_LENGTH = 3;
export const DEFAULT_SEARCH_PAGE = 1;
export const MAX_SEARCH_PAGE = 1000;
export const DEFAULT_SEARCH_PAGE_SIZE = 10;
export const MAX_SEARCH_PAGE_SIZE = 30;
export const MAX_LOCATION_KEYWORD_LENGTH = 100;
export const MAX_REASONABLE_PRICE = 1_000_000_000;
const MAX_REASONABLE_AREA = 10_000;
const MAX_REASONABLE_CAPACITY = 50;

const EXPECTED_AI_CRITERIA_KEYS = new Set([
  'minPrice',
  'maxPrice',
  'minArea',
  'capacity',
  'locationKeyword',
  'amenities',
  'petFriendlyHint',
]);

const roomSearchBodySchema = z
  .object({
    query: z
      .string({ error: 'Nội dung tìm kiếm là bắt buộc' })
      .transform((val) => val.replace(/[\u0000-\u001F\u007F]/g, ' ').replace(/\s+/g, ' ').trim())
      .pipe(
        z
          .string()
          .min(
            MIN_SEARCH_QUERY_LENGTH,
            `Nội dung tìm kiếm phải có từ ${MIN_SEARCH_QUERY_LENGTH} đến ${AI_LIMITS.MAX_SEARCH_QUERY_LENGTH} ký tự`,
          )
          .max(
            AI_LIMITS.MAX_SEARCH_QUERY_LENGTH,
            `Nội dung tìm kiếm phải có từ ${MIN_SEARCH_QUERY_LENGTH} đến ${AI_LIMITS.MAX_SEARCH_QUERY_LENGTH} ký tự`,
          ),
      ),
    page: z
      .number({ error: 'page phải là số nguyên hợp lệ' })
      .int('page phải là số nguyên hợp lệ')
      .min(1, 'page phải lớn hơn hoặc bằng 1')
      .max(MAX_SEARCH_PAGE, `page không được vượt quá ${MAX_SEARCH_PAGE}`)
      .optional(),
    pageSize: z
      .number({ error: 'pageSize phải là số nguyên hợp lệ' })
      .int('pageSize phải là số nguyên hợp lệ')
      .min(1, 'pageSize phải lớn hơn hoặc bằng 1')
      .max(MAX_SEARCH_PAGE_SIZE, `pageSize không được vượt quá ${MAX_SEARCH_PAGE_SIZE}`)
      .optional(),
  })
  .strict();

const rawAiCriteriaObjectSchema = z.record(z.string(), z.unknown());

/**
 * Chuẩn hóa văn bản tiếng Việt để so khớp không phân biệt hoa/thường và dấu.
 */
export function normalizeVietnameseText(input: string): string {
  return input
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

function normalizeCompactKey(input: string): string {
  return normalizeVietnameseText(input).replace(/[^a-z0-9]/g, '');
}

/**
 * Kiểm tra và chuẩn hóa payload đầu vào cho POST /api/v1/ai/room-search.
 */
export function validateRoomSearchBody(body: unknown): RoomSearchRequestInput {
  const parsed = roomSearchBodySchema.safeParse(body);
  if (parsed.success) {
    return {
      query: parsed.data.query,
      page: parsed.data.page ?? DEFAULT_SEARCH_PAGE,
      pageSize: parsed.data.pageSize ?? DEFAULT_SEARCH_PAGE_SIZE,
    };
  }

  const errors: Record<string, string[]> = {};
  for (const issue of parsed.error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors);
}

function sanitizeFiniteNumber(
  value: unknown,
  min: number,
  max: number,
  options?: { integer?: boolean; exclusiveMin?: boolean },
): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return null;
  }
  if (options?.exclusiveMin ? value <= min : value < min) {
    return null;
  }
  if (value > max) {
    return null;
  }
  if (options?.integer && !Number.isInteger(value)) {
    return null;
  }
  return value;
}

/**
 * Làm sạch chuỗi từ khóa vị trí: loại ký tự điều khiển, ký tự HTML/backtick và cắt tối đa 100 ký tự.
 */
export function sanitizeLocationKeyword(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const cleaned = value
    .replace(/[\u0000-\u001F\u007F<>`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!cleaned) {
    return null;
  }
  return cleaned.slice(0, MAX_LOCATION_KEYWORD_LENGTH).trim() || null;
}

/**
 * Đối chiếu danh sách tên tiện ích từ AI với danh mục Amenity thực tế trong DB.
 */
export function matchAmenityNamesFromCatalog(
  rawAmenities: unknown,
  catalog: AmenityCatalogItem[],
): string[] {
  if (!Array.isArray(rawAmenities) || catalog.length === 0) {
    return [];
  }

  const byNormalized = new Map<string, string>();
  const byCompact = new Map<string, string>();
  for (const item of catalog) {
    byNormalized.set(normalizeVietnameseText(item.name), item.name);
    byCompact.set(normalizeCompactKey(item.name), item.name);
  }

  const matched = new Set<string>();
  for (const entry of rawAmenities) {
    if (typeof entry !== 'string') {
      continue;
    }
    const normalized = normalizeVietnameseText(entry);
    if (!normalized) {
      continue;
    }
    const exactMatch = byNormalized.get(normalized) ?? byCompact.get(normalizeCompactKey(entry));
    if (exactMatch) {
      matched.add(exactMatch);
    }
  }

  return Array.from(matched);
}

/**
 * Sanitize nghiêm ngặt JSON trả về từ Gemini AI trước khi truy vấn DB (BR-03).
 * Trả về null nếu phản hồi không phải object JSON hợp lệ hoặc chứa toàn bộ khóa lạ không khớp schema.
 */
export function sanitizeAiRoomSearchCriteria(
  raw: unknown,
  catalog: AmenityCatalogItem[],
): ParsedRoomCriteria | null {
  const record = parseAndValidateAiJson(raw, rawAiCriteriaObjectSchema);
  if (!record) {
    return null;
  }

  const keys = Object.keys(record);
  if (keys.length > 0 && !keys.some((key) => EXPECTED_AI_CRITERIA_KEYS.has(key))) {
    return null;
  }

  let minPrice = sanitizeFiniteNumber(record.minPrice, 0, MAX_REASONABLE_PRICE);
  let maxPrice = sanitizeFiniteNumber(record.maxPrice, 0, MAX_REASONABLE_PRICE);
  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    const temp = minPrice;
    minPrice = maxPrice;
    maxPrice = temp;
  }

  const minArea = sanitizeFiniteNumber(record.minArea, 0, MAX_REASONABLE_AREA, {
    exclusiveMin: true,
  });
  const capacity = sanitizeFiniteNumber(record.capacity, 1, MAX_REASONABLE_CAPACITY, {
    integer: true,
  });
  const locationKeyword = sanitizeLocationKeyword(record.locationKeyword);
  const amenities = matchAmenityNamesFromCatalog(record.amenities, catalog);
  const petFriendlyHint = record.petFriendlyHint === true;

  return {
    minPrice,
    maxPrice,
    minArea,
    capacity,
    locationKeyword,
    amenities,
    petFriendlyHint,
  };
}
