import type { RoomCardDTO } from '../rooms/room.types';
import type { AiStatus, SuggestedLink } from './ai.shared';

export interface RoomSearchRequestInput {
  query: string;
  page: number;
  pageSize: number;
}

export interface AmenityCatalogItem {
  id: string;
  name: string;
}

export interface ParsedRoomCriteria {
  minPrice: number | null;
  maxPrice: number | null;
  minArea: number | null;
  capacity: number | null;
  locationKeyword: string | null;
  amenities: string[];
  petFriendlyHint: boolean;
}

export type RoomSearchMatchType = 'EXACT' | 'SIMILAR' | 'NONE';

export interface RoomSearchItemDTO extends RoomCardDTO {
  matchExplanation: string;
}

export interface RoomSearchPaginationDTO {
  page: number;
  pageSize: number;
  totalItems: number;
  totalPages: number;
}

export interface RoomSearchResponseDTO {
  aiStatus: AiStatus;
  fallbackUsed: boolean;
  fallbackNotice?: string;
  matchType: RoomSearchMatchType;
  parsedCriteria: ParsedRoomCriteria;
  rooms: RoomSearchItemDTO[];
  pagination: RoomSearchPaginationDTO;
  suggestedAdjustments: string[];
  suggestedLinks: SuggestedLink[];
}
