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

// Loại bỏ các cụm số không phải tiền thuê phòng (mã phòng, SĐT, tiền cọc) trước khi parse giá
const NON_RENT_NUMBER_PHRASES_REGEX =
  /\b(?:ma phong|ma|so phong|so|lien he|sdt|dt|hotline|zalo|dat coc|tien coc|coc)\s+[\d.,]+(?:\s*(?:d|dong|vnd|k|tr|trieu))?\b/gi;
const PHONE_LIKE_DOTTED_REGEX = /\b0\d{2}[.,]\d{3}[.,]\d{3,4}\b/g;

// Hỗ trợ khoảng giá cùng đơn vị, VNĐ đầy đủ hoặc trộn định dạng (VD: "2.500.000 - 3tr5", "2-4 triệu")
const MIXED_PRICE_RANGE_REGEX =
  /(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{6,9}|\d+(?:[.,]\d+)?)(?:\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?|\s*(d|dong|vnd))?\s*(?:-|–|den|toi)\s*(\d{1,3}(?:[.,]\d{3})+|\d{6,9}|\d+(?:[.,]\d+)?)(?:\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?|\s*(d|dong|vnd))?(?![\d.,])/i;

const UNIT_PRICE_MAX_REGEX =
  /(?:duoi|toi da|khong qua|nho hon|<=|<|tam|khoang|gia)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_MAX_REGEX =
  /(?:duoi|toi da|khong qua|nho hon|<=|<|tam|khoang|gia)\s+(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?(?![\d.,])/i;

const UNIT_PRICE_MIN_REGEX =
  /(?:tren|tu|toi thieu|it nhat|lon hon|>=|>)\s+(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_MIN_REGEX =
  /(?:tren|tu|toi thieu|it nhat|lon hon|>=|>)\s+(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(?:d|dong|vnd))?(?![\d.,])/i;

const UNIT_PRICE_STANDALONE_REGEX =
  /(?<![\d.,])(\d+(?:[.,]\d+)?)\s*(tr|trieu|k|nghin|ngan)(\d{1,3})?\b/i;
const VND_PRICE_STANDALONE_REGEX =
  /(?<![\d.,])(\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?:\s*(d|dong|vnd))?(?![\d.,])/i;

const FULL_VND_SHAPE_REGEX = /^(?:\d{1,3}(?:[.,]\d{3})+|\d{6,9})$/;

const INVALID_LOCATION_START_REGEX =
  /^(?:duoi\s+\d|tren\s+\d|tu\s+\d|toi da\s+\d|khong qua\s+\d|khoang\s+\d|tam\s+\d|gia\s+\d|gia re(?=$|\s)|co\s+(?:may|wifi|wi-fi|gac|ban cong|tu lanh|cho de xe|bai|dieu hoa|noi that)(?=$|\s)|cho\s+\d|cho\s+nuoi(?=$|\s)|ghep(?=$|\s)|o ghep(?=$|\s)|dien tich(?=$|\s)|khong\s+(?:cho|nuoi|thu cung)(?=$|\s)|\d)/i;

const LOCATION_CLAUSE_BOUNDARIES: RegExp[] = [
  /\s+(?:dưới|duoi|trên|tren|từ|tu|tối đa|toi da|không quá|khong qua|khoảng|khoang|tầm|tam|giá|gia|<=|<|>=|>)\s+\d/i,
  /\s+(?:giá rẻ|gia re|diện tích|dien tich|không cho|khong cho|không nuôi|khong nuoi|không thú|khong thu)(?=$|[\s,.;!?])/i,
  /\s+(?:có|co)\s+(?:máy|may|wifi|wi-fi|gác|gac|ban công|ban cong|tủ|tu|chỗ để xe|cho de xe|bãi|bai|điều hòa|dieu hoa|nội thất|noi that)(?=$|[\s,.;!?])/i,
  /\s+(?:wifi|wi-fi|máy lạnh|may lanh|máy giặt|may giat|gác lửng|gac lung|ban công|ban cong|đặt cọc|dat coc)(?=$|[\s,.;!?])/i,
  /\s+(?:cho)\s+(?:\d+\s*(?:người|nguoi|bạn|ban|sinh viên|sv)|nuôi|nuoi)(?=$|[\s,.;!?])/i,
  /\s+\d+(?:[.,]\d+)?\s*(?:tr|triệu|trieu|k|nghìn|nghin|ngàn|ngan|đ|d|đồng|dong|vnd|m2|m\u00b2|người|nguoi)(?=$|[\s,.;!?])/i,
  /\s+(?:\d{1,3}(?:[.,]\d{3})+|\d{6,9})(?=$|[\s,.;!?])/i,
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

function parseFullVndToken(rawNumber: string, minAllowed = 100_000): number | null {
  if (/^0\d/.test(rawNumber)) {
    return null;
  }
  const digitsOnly = rawNumber.replace(/[.,]/g, '');
  const parsed = Number(digitsOnly);
  if (!Number.isFinite(parsed) || parsed < minAllowed) {
    return null;
  }
  return clampReasonablePrice(Math.round(parsed));
}

function parseRangeSide(
  rawNumber: string,
  unitRaw: string | undefined,
  shorthandDecimal: string | undefined,
  vndUnit: string | undefined,
  inheritedUnit?: string,
): number | null {
  if (unitRaw) {
    return parseUnitPriceToken(rawNumber, unitRaw, shorthandDecimal);
  }
  if (vndUnit || FULL_VND_SHAPE_REGEX.test(rawNumber)) {
    return parseFullVndToken(rawNumber);
  }
  if (inheritedUnit) {
    return parseUnitPriceToken(rawNumber, inheritedUnit);
  }
  return null;
}

function extractPriceRange(priceSearchText: string): { minPrice: number; maxPrice: number } | null {
  const match = MIXED_PRICE_RANGE_REGEX.exec(priceSearchText);
  if (!match) {
    return null;
  }

  const [, leftNum, leftUnit, leftShort, leftVnd, rightNum, rightUnit, rightShort, rightVnd] =
    match;

  // Phải có ít nhất một vế mang đơn vị tiền hoặc định dạng VNĐ đầy đủ để tránh bắt nhầm số thường
  const hasMoneySignal = Boolean(
    leftUnit ||
      leftVnd ||
      rightUnit ||
      rightVnd ||
      FULL_VND_SHAPE_REGEX.test(leftNum) ||
      FULL_VND_SHAPE_REGEX.test(rightNum),
  );
  if (!hasMoneySignal) {
    return null;
  }

  const leftVal = parseRangeSide(leftNum, leftUnit, leftShort, leftVnd, rightUnit);
  const rightVal = parseRangeSide(rightNum, rightUnit, rightShort, rightVnd, leftUnit);
  if (leftVal === null || rightVal === null) {
    return null;
  }

  return {
    minPrice: Math.min(leftVal, rightVal),
    maxPrice: Math.max(leftVal, rightVal),
  };
}

function extractPrices(normalizedQuery: string): { minPrice: number | null; maxPrice: number | null } {
  // Loại bỏ cụm diện tích, mã phòng, SĐT và tiền cọc trước khi nhận diện giá thuê
  const priceSearchText = normalizedQuery
    .replace(AREA_TOKEN_REGEX, ' ')
    .replace(NON_RENT_NUMBER_PHRASES_REGEX, ' ')
    .replace(PHONE_LIKE_DOTTED_REGEX, ' ');

  const range = extractPriceRange(priceSearchText);
  if (range) {
    return range;
  }

  let maxPrice: number | null = null;
  let minPrice: number | null = null;

  const maxUnit = UNIT_PRICE_MAX_REGEX.exec(priceSearchText);
  if (maxUnit) {
    maxPrice = parseUnitPriceToken(maxUnit[1], maxUnit[2], maxUnit[3]);
  } else {
    const maxVnd = VND_PRICE_MAX_REGEX.exec(priceSearchText);
    if (maxVnd) {
      maxPrice = parseFullVndToken(maxVnd[1]);
    }
  }

  const minUnit = UNIT_PRICE_MIN_REGEX.exec(priceSearchText);
  if (minUnit) {
    minPrice = parseUnitPriceToken(minUnit[1], minUnit[2], minUnit[3]);
  } else {
    const minVnd = VND_PRICE_MIN_REGEX.exec(priceSearchText);
    if (minVnd) {
      minPrice = parseFullVndToken(minVnd[1]);
    }
  }

  if (minPrice === null && maxPrice === null) {
    const standaloneUnit = UNIT_PRICE_STANDALONE_REGEX.exec(priceSearchText);
    if (standaloneUnit) {
      maxPrice = parseUnitPriceToken(standaloneUnit[1], standaloneUnit[2], standaloneUnit[3]);
    } else {
      const standaloneVnd = VND_PRICE_STANDALONE_REGEX.exec(priceSearchText);
      if (standaloneVnd) {
        const hasCurrencyUnit = Boolean(standaloneVnd[2]);
        maxPrice = parseFullVndToken(standaloneVnd[1], hasCurrencyUnit ? 100_000 : 500_000);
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
  const prepRegex =
    /(?:^|[\s,.;!?])(?:ở khu vực|o khu vuc|tại khu vực|tai khu vuc|gần khu vực|gan khu vuc|khu vực|khu vuc|gần|gan|tại|tai|ở|o)\s+/gi;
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
