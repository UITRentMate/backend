import { AI_LIMITS } from '../../common/constants/ai.constants';
import type { AmenityCatalogItem, ParsedRoomCriteria } from './room-search.types';
import {
  MAX_REASONABLE_PRICE,
  normalizeVietnameseText,
  sanitizeLocationKeyword,
} from './room-search.validation';

const AMENITY_SYNONYM_REGEXES: Record<string, RegExp[]> = {
  'may lanh': [/\bdieu hoa\b/i, /\bmay dieu hoa\b/i, /\bac\b/i],
  'wi-fi': [/\bwifi\b/i, /\bwi fi\b/i, /\binternet\b/i],
  'gac lung': [/\bco gac\b/i, /\bgac xep\b/i],
  'may giat': [/\bgiat do\b/i],
  'bai giu xe': [/\bgiu xe\b/i, /\bcho de xe\b/i, /\bde xe\b/i, /\bham xe\b/i, /\bbai xe\b/i],
  'ban cong': [/\bcua so lon\b/i],
  'thu cung': [/\bnuoi meo\b/i, /\bnuoi cho\b/i, /\bpet\b/i],
};

const KNOWN_LOCATION_PATTERNS: Array<{ pattern: RegExp; canonical?: string }> = [
  { pattern: /\b(?:tp\.?\s*)?thu duc\b/i, canonical: 'Thủ Đức' },
  { pattern: /\bbinh thanh\b/i, canonical: 'Bình Thạnh' },
  { pattern: /\bgo vap\b/i, canonical: 'Gò Vấp' },
  { pattern: /\btan binh\b/i, canonical: 'Tân Bình' },
  { pattern: /\btan phu\b/i, canonical: 'Tân Phú' },
  { pattern: /\bphu nhuan\b/i, canonical: 'Phú Nhuận' },
  { pattern: /\bbinh tan\b/i, canonical: 'Bình Tân' },
  { pattern: /\bbinh chanh\b/i, canonical: 'Bình Chánh' },
  { pattern: /\bnha be\b/i, canonical: 'Nhà Bè' },
  { pattern: /\bhoc mon\b/i, canonical: 'Hóc Môn' },
  { pattern: /\bcu chi\b/i, canonical: 'Củ Chi' },
  { pattern: /\bdi an\b/i, canonical: 'Dĩ An' },
  { pattern: /\blinh trung\b/i, canonical: 'Linh Trung' },
  { pattern: /\blang dai hoc\b/i, canonical: 'Làng Đại Học' },
  { pattern: /\bquan\s*(\d{1,2})\b/i },
  { pattern: /\bq\.?\s*(\d{1,2})\b/i },
];

const AREA_TOKEN_REGEX = /\b(\d+(?:[.,]\d+)?)\s*(?:m2|m\u00b2|met vuong)\b/gi;
const CAPACITY_REGEX = /(?:cho\s+|o\s+)?\b(\d{1,2})\s*(?:nguoi|ban|sinh vien|sv)\b/i;
const PET_POSITIVE_REGEX =
  /\b(?:thu cung|nuoi meo|nuoi cho|nuoi pet|cho nuoi|pet friendly|pet-friendly)\b/i;
const PET_NEGATIVE_REGEX =
  /\b(?:khong|cam|ko|k)\s+(?:duoc\s+)?(?:nuoi\s+)?(?:thu cung|cho meo|cho|meo|pet)\b/i;

const PRICE_RANGE_REGEX =
  /\b(\d+(?:[.,]\d+)?)(?:\s*(tr|trieu|k|nghin|ngan)(\d{1,2})?)?\s*(?:-|–|den|toi)\s*(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,2})?\b/i;
const PRICE_MAX_REGEX =
  /(?:duoi|toi da|khong qua|nho hon|<=|<|tam|khoang)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,2})?\b/i;
const PRICE_MIN_REGEX =
  /(?:tren|tu|toi thieu|it nhat|lon hon|>=|>)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,2})?\b/i;
const PRICE_STANDALONE_REGEX = /\b(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,2})?\b/i;

const INVALID_LOCATION_START_REGEX =
  /^(?:duoi|tren|tu|toi da|khong qua|khoang|tam|gia|co|cho|ghep|o ghep|dien tich|\d)/i;
const LOCATION_STOP_WORDS_REGEX =
  /\b(?:duoi|tren|tu|toi da|khong qua|khoang|tam|gia|co|cho|dien tich|\d+\s*(?:tr|trieu|k|nghin|ngan|m2|nguoi))\b/i;

function parsePriceToken(
  rawNumber: string,
  unitRaw?: string,
  shorthandDecimal?: string,
): number | null {
  const unit = (unitRaw ?? '').toLowerCase();
  if (!unit) {
    return null;
  }

  let value: number | null = null;
  if (unit === 'tr' || unit === 'trieu') {
    const combined = shorthandDecimal
      ? Number(`${rawNumber.replace(',', '.')}.${shorthandDecimal}`)
      : Number(rawNumber.replace(',', '.'));
    value = Number.isFinite(combined) ? Math.round(combined * 1_000_000) : null;
  } else if (unit === 'k' || unit === 'nghin' || unit === 'ngan') {
    if (shorthandDecimal) {
      return null;
    }
    const cleaned = rawNumber.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.');
    const parsed = Number(cleaned);
    value = Number.isFinite(parsed) ? Math.round(parsed * 1_000) : null;
  }

  if (value === null || !Number.isFinite(value) || value < 0 || value > MAX_REASONABLE_PRICE) {
    return null;
  }
  return value;
}

function extractPriceRange(queryWithoutAreas: string): { minPrice: number; maxPrice: number } | null {
  const match = PRICE_RANGE_REGEX.exec(queryWithoutAreas);
  if (!match) {
    return null;
  }

  const leftUnit = match[2] || match[5];
  const leftVal = parsePriceToken(match[1], leftUnit, match[3]);
  const rightVal = parsePriceToken(match[4], match[5], match[6]);
  if (leftVal === null || rightVal === null) {
    return null;
  }

  return {
    minPrice: Math.min(leftVal, rightVal),
    maxPrice: Math.max(leftVal, rightVal),
  };
}

function extractPrices(normalizedQuery: string): { minPrice: number | null; maxPrice: number | null } {
  // Loại bỏ cụm diện tích (20m2, 25m²) trước khi nhận diện giá để tránh nhầm đơn vị
  const queryWithoutAreas = normalizedQuery.replace(AREA_TOKEN_REGEX, ' ');

  const range = extractPriceRange(queryWithoutAreas);
  if (range) {
    return range;
  }

  let maxPrice: number | null = null;
  let minPrice: number | null = null;

  const maxMatch = PRICE_MAX_REGEX.exec(queryWithoutAreas);
  if (maxMatch) {
    maxPrice = parsePriceToken(maxMatch[1], maxMatch[2], maxMatch[3]);
  }

  const minMatch = PRICE_MIN_REGEX.exec(queryWithoutAreas);
  if (minMatch) {
    minPrice = parsePriceToken(minMatch[1], minMatch[2], minMatch[3]);
  }

  if (minPrice === null && maxPrice === null) {
    const standaloneMatch = PRICE_STANDALONE_REGEX.exec(queryWithoutAreas);
    if (standaloneMatch) {
      maxPrice = parsePriceToken(standaloneMatch[1], standaloneMatch[2], standaloneMatch[3]);
    }
  }

  if (minPrice !== null && maxPrice !== null && minPrice > maxPrice) {
    return { minPrice: maxPrice, maxPrice: minPrice };
  }
  return { minPrice, maxPrice };
}

function extractMinArea(normalizedQuery: string): number | null {
  AREA_TOKEN_REGEX.lastIndex = 0;
  const match = AREA_TOKEN_REGEX.exec(normalizedQuery);
  if (!match) {
    return null;
  }
  const value = Number(match[1].replace(',', '.'));
  return Number.isFinite(value) && value > 0 && value <= 10_000 ? value : null;
}

function extractCapacity(normalizedQuery: string): number | null {
  const match = CAPACITY_REGEX.exec(normalizedQuery);
  if (!match) {
    return null;
  }
  const value = Number(match[1]);
  return Number.isInteger(value) && value >= 1 && value <= 50 ? value : null;
}

function extractAmenities(normalizedQuery: string, catalog: AmenityCatalogItem[]): string[] {
  const compactQuery = normalizedQuery.replace(/[^a-z0-9\s]/g, ' ');
  const tightQuery = compactQuery.replace(/\s+/g, '');
  const matched = new Set<string>();

  for (const item of catalog) {
    const normName = normalizeVietnameseText(item.name);
    const compactName = normName.replace(/[^a-z0-9]/g, '');

    if (
      normalizedQuery.includes(normName) ||
      (compactName.length >= 3 && tightQuery.includes(compactName))
    ) {
      matched.add(item.name);
      continue;
    }

    const synonymRegexes = AMENITY_SYNONYM_REGEXES[normName] ?? [];
    if (synonymRegexes.some((regex) => regex.test(compactQuery))) {
      matched.add(item.name);
    }
  }

  return Array.from(matched);
}

function extractLocationByPreposition(normalizedQuery: string): string | null {
  const prepRegex = /\b(?:khu vuc|gan|tai|o)\s+/gi;
  let match: RegExpExecArray | null;

  while ((match = prepRegex.exec(normalizedQuery)) !== null) {
    const tail = normalizedQuery.slice(match.index + match[0].length);
    const clause = tail.split(/[,.;!?]/)[0]?.trim() ?? '';
    if (!clause || INVALID_LOCATION_START_REGEX.test(clause)) {
      continue;
    }

    const stopMatch = LOCATION_STOP_WORDS_REGEX.exec(clause);
    const rawLocation = (stopMatch ? clause.slice(0, stopMatch.index) : clause).trim();
    const sanitized = sanitizeLocationKeyword(rawLocation);
    if (sanitized && sanitized.length >= 2) {
      return sanitized;
    }
  }

  return null;
}

function extractLocationKeyword(normalizedQuery: string): string | null {
  for (const entry of KNOWN_LOCATION_PATTERNS) {
    const match = entry.pattern.exec(normalizedQuery);
    if (match) {
      if (entry.canonical) {
        return entry.canonical;
      }
      if (match[1]) {
        return `Quận ${match[1]}`;
      }
    }
  }

  return extractLocationByPreposition(normalizedQuery);
}

/**
 * Bộ phân tích dự phòng deterministic bằng Regex/Keyword tiếng Việt khi Gemini AI gián đoạn (BR-20).
 */
export function parseRoomSearchFallback(
  query: string,
  catalog: AmenityCatalogItem[],
): ParsedRoomCriteria {
  const boundedQuery = query.slice(0, AI_LIMITS.MAX_SEARCH_QUERY_LENGTH);
  const normalizedQuery = normalizeVietnameseText(boundedQuery);
  const { minPrice, maxPrice } = extractPrices(normalizedQuery);
  const minArea = extractMinArea(normalizedQuery);
  const capacity = extractCapacity(normalizedQuery);
  const amenities = extractAmenities(normalizedQuery, catalog);
  const locationKeyword = extractLocationKeyword(normalizedQuery);
  const petFriendlyHint =
    PET_POSITIVE_REGEX.test(normalizedQuery) && !PET_NEGATIVE_REGEX.test(normalizedQuery);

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
