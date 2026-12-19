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
  /\b(?:khong|cam|ko|k)\s+(?:cho\s+)?(?:duoc\s+)?(?:nuoi\s+)?(?:thu cung|cho meo|cho|meo|pet)\b/i;

const UNIT_PRICE_RANGE_REGEX =
  /\b(\d+(?:[.,]\d+)?)(?:\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?)?\s*(?:-|–|den|toi)\s*(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_RANGE_REGEX =
  /\b(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?\s*(?:-|–|den|toi)\s*(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?\b/i;

const UNIT_PRICE_MAX_REGEX =
  /(?:duoi|toi da|khong qua|nho hon|<=|<|tam|khoang|gia)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_MAX_REGEX =
  /(?:duoi|toi da|khong qua|nho hon|<=|<|tam|khoang|gia)\s+(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?\b/i;

const UNIT_PRICE_MIN_REGEX =
  /(?:tren|tu|toi thieu|it nhat|lon hon|>=|>)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_MIN_REGEX =
  /(?:tren|tu|toi thieu|it nhat|lon hon|>=|>)\s+(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?\b/i;

const UNIT_PRICE_STANDALONE_REGEX = /\b(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_STANDALONE_REGEX = /\b(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?\b/i;

const INVALID_LOCATION_START_REGEX =
  /^(?:duoi\s+\d|tren\s+\d|tu\s+\d|toi da\s+\d|khong qua\s+\d|khoang\s+\d|tam\s+\d|gia\s+\d|gia re\b|co\s+(?:may|wifi|wi-fi|gac|ban cong|tu lanh|cho de xe|bai|dieu hoa|noi that)\b|cho\s+\d|cho\s+nuoi\b|ghep\b|o ghep\b|dien tich\b|khong\s+(?:nuoi|thu cung)\b|\d)/i;

const LOCATION_CLAUSE_BOUNDARIES: RegExp[] = [
  /\s+(?:dưới|duoi|trên|tren|từ|tu|tối đa|toi da|không quá|khong qua|khoảng|khoang|tầm|tam|giá|gia|<=|<|>=|>)\s+\d/i,
  /\s+(?:giá rẻ|gia re|diện tích|dien tich|không nuôi|khong nuoi|không thú|khong thu)\b/i,
  /\s+(?:có|co)\s+(?:máy|may|wifi|wi-fi|gác|gac|ban công|ban cong|tủ|tu|chỗ để xe|cho de xe|bãi|bai|điều hòa|dieu hoa|nội thất|noi that)/i,
  /\s+(?:cho)\s+(?:\d+\s*(?:người|nguoi|bạn|ban|sinh viên|sv)|nuôi|nuoi)/i,
  /\s+\d+(?:[.,]\d+)?\s*(?:tr|triệu|trieu|k|nghìn|nghin|ngàn|ngan|đ|d|đồng|dong|vnd|m2|m\u00b2|người|nguoi)\b/i,
  /\s+(?:\d{1,3}(?:[.,]\d{3})+|\d{6,9})\b/i,
];

function clampReasonablePrice(value: number | null): number | null {
  if (value === null || !Number.isFinite(value) || value < 0 || value > MAX_REASONABLE_PRICE) {
    return null;
  }
  return value;
}

function parseUnitPriceToken(
  rawNumber: string,
  unitRaw?: string,
  shorthandDecimal?: string,
): number | null {
  const unit = (unitRaw ?? '').toLowerCase();
  if (!unit) {
    return null;
  }

  if (unit === 'tr' || unit === 'trieu') {
    const combined = shorthandDecimal
      ? Number(`${rawNumber.replace(',', '.')}.${shorthandDecimal}`)
      : Number(rawNumber.replace(',', '.'));
    return clampReasonablePrice(Number.isFinite(combined) ? Math.round(combined * 1_000_000) : null);
  }

  if (unit === 'k' || unit === 'nghin' || unit === 'ngan') {
    if (shorthandDecimal) {
      return null;
    }
    const cleaned = rawNumber.replace(/[.,](?=\d{3}\b)/g, '').replace(',', '.');
    const parsed = Number(cleaned);
    return clampReasonablePrice(Number.isFinite(parsed) ? Math.round(parsed * 1_000) : null);
  }

  return null;
}

function parseFullVndToken(rawNumber: string): number | null {
  const digitsOnly = rawNumber.replace(/[.,]/g, '');
  const parsed = Number(digitsOnly);
  if (!Number.isFinite(parsed) || parsed < 100_000) {
    return null;
  }
  return clampReasonablePrice(Math.round(parsed));
}

function extractPriceRange(queryWithoutAreas: string): { minPrice: number; maxPrice: number } | null {
  const unitMatch = UNIT_PRICE_RANGE_REGEX.exec(queryWithoutAreas);
  if (unitMatch) {
    const leftUnit = unitMatch[2] || unitMatch[5];
    const leftVal = parseUnitPriceToken(unitMatch[1], leftUnit, unitMatch[3]);
    const rightVal = parseUnitPriceToken(unitMatch[4], unitMatch[5], unitMatch[6]);
    if (leftVal !== null && rightVal !== null) {
      return { minPrice: Math.min(leftVal, rightVal), maxPrice: Math.max(leftVal, rightVal) };
    }
  }

  const vndMatch = VND_PRICE_RANGE_REGEX.exec(queryWithoutAreas);
  if (vndMatch) {
    const leftVal = parseFullVndToken(vndMatch[1]);
    const rightVal = parseFullVndToken(vndMatch[2]);
    if (leftVal !== null && rightVal !== null) {
      return { minPrice: Math.min(leftVal, rightVal), maxPrice: Math.max(leftVal, rightVal) };
    }
  }

  return null;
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

  const maxUnit = UNIT_PRICE_MAX_REGEX.exec(queryWithoutAreas);
  if (maxUnit) {
    maxPrice = parseUnitPriceToken(maxUnit[1], maxUnit[2], maxUnit[3]);
  } else {
    const maxVnd = VND_PRICE_MAX_REGEX.exec(queryWithoutAreas);
    if (maxVnd) {
      maxPrice = parseFullVndToken(maxVnd[1]);
    }
  }

  const minUnit = UNIT_PRICE_MIN_REGEX.exec(queryWithoutAreas);
  if (minUnit) {
    minPrice = parseUnitPriceToken(minUnit[1], minUnit[2], minUnit[3]);
  } else {
    const minVnd = VND_PRICE_MIN_REGEX.exec(queryWithoutAreas);
    if (minVnd) {
      minPrice = parseFullVndToken(minVnd[1]);
    }
  }

  if (minPrice === null && maxPrice === null) {
    const standaloneUnit = UNIT_PRICE_STANDALONE_REGEX.exec(queryWithoutAreas);
    if (standaloneUnit) {
      maxPrice = parseUnitPriceToken(standaloneUnit[1], standaloneUnit[2], standaloneUnit[3]);
    } else {
      const standaloneVnd = VND_PRICE_STANDALONE_REGEX.exec(queryWithoutAreas);
      if (standaloneVnd) {
        maxPrice = parseFullVndToken(standaloneVnd[1]);
      }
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

function trimLocationClause(clause: string): string {
  let cutIndex = clause.length;
  for (const boundary of LOCATION_CLAUSE_BOUNDARIES) {
    const match = boundary.exec(clause);
    if (match && match.index < cutIndex) {
      cutIndex = match.index;
    }
  }
  return clause.slice(0, cutIndex).trim();
}

function extractLocationByPreposition(originalQuery: string): string | null {
  const cleanedOriginal = originalQuery
    .replace(/[\u0000-\u001F\u007F]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const prepRegex = /(?:^|[\s,.;!?])(?:khu vực|khu vuc|gần|gan|tại|tai|ở|o)\s+/gi;
  let match: RegExpExecArray | null;

  while ((match = prepRegex.exec(cleanedOriginal)) !== null) {
    const tail = cleanedOriginal.slice(match.index + match[0].length);
    const clause = tail.split(/[,.;!?]/)[0]?.trim() ?? '';
    if (!clause || INVALID_LOCATION_START_REGEX.test(normalizeVietnameseText(clause))) {
      continue;
    }

    const rawLocation = trimLocationClause(clause);
    const sanitized = sanitizeLocationKeyword(rawLocation);
    if (sanitized && sanitized.length >= 2) {
      return sanitized;
    }
  }

  return null;
}

function extractLocationKeyword(originalQuery: string, normalizedQuery: string): string | null {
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

  return extractLocationByPreposition(originalQuery);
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
  const locationKeyword = extractLocationKeyword(boundedQuery, normalizedQuery);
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
