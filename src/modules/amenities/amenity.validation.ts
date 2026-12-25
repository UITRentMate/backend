import { ApiError } from '../../common/errors/api-error';

export const AMENITY_SCOPES = ['PROPERTY', 'ROOM', 'BOTH'] as const;
export type AmenityScope = (typeof AMENITY_SCOPES)[number];

const AMENITY_SCOPE_SET = new Set<string>(AMENITY_SCOPES);

export function validateAmenityScopeQuery(
  query: Record<string, unknown>,
): AmenityScope | undefined {
  const raw = query.scope;
  if (raw === undefined || raw === null) {
    return undefined;
  }
  if (typeof raw !== 'string') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số scope không hợp lệ', {
      scope: ['scope chỉ chấp nhận PROPERTY, ROOM hoặc BOTH'],
    });
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return undefined;
  }
  if (!AMENITY_SCOPE_SET.has(trimmed)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số scope không hợp lệ', {
      scope: ['scope chỉ chấp nhận PROPERTY, ROOM hoặc BOTH'],
    });
  }
  return trimmed as AmenityScope;
}
