import type { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma';
import {
  PUBLIC_ROOM_VISIBILITY_WHERE,
  ROOM_CARD_SELECT,
  RoomRepository,
  type PrismaRoomCardRecord,
} from '../rooms/room.repository';
import type { AmenityCatalogItem } from './room-search.types';

export interface RoomSearchRepositoryCriteria {
  locationKeyword?: string | null;
  minPrice?: number | null;
  maxPrice?: number | null;
  minArea?: number | null;
  capacity?: number | null;
  amenityIds?: string[];
  excludePetForbiddenHouseRules?: boolean;
}

export interface RoomSearchRepositoryPageResult {
  records: PrismaRoomCardRecord[];
  totalItems: number;
}

export interface RoomSearchRepository {
  findAllAmenities(): Promise<AmenityCatalogItem[]>;
  searchPublicRooms(
    criteria: RoomSearchRepositoryCriteria,
    pagination: { page: number; pageSize: number },
  ): Promise<RoomSearchRepositoryPageResult>;
}

const PET_FORBIDDEN_PHRASES = [
  'không thú cưng',
  'cấm thú cưng',
  'không nuôi thú cưng',
  'không nuôi chó mèo',
  'no pets',
] as const;

/**
 * Xây dựng Prisma RoomWhereInput luôn khóa chặt 6 điều kiện công khai PUBLIC_ROOM_VISIBILITY_WHERE (BR-05).
 */
export function buildAiRoomSearchWhere(
  criteria: RoomSearchRepositoryCriteria,
): Prisma.RoomWhereInput {
  const baseWhere = RoomRepository.buildSearchWhere({
    keyword: criteria.locationKeyword ?? undefined,
    minPrice: criteria.minPrice ?? undefined,
    maxPrice: criteria.maxPrice ?? undefined,
    minArea: criteria.minArea ?? undefined,
    capacity: criteria.capacity ?? undefined,
    amenities: criteria.amenityIds && criteria.amenityIds.length > 0 ? criteria.amenityIds : undefined,
  });

  if (!criteria.excludePetForbiddenHouseRules) {
    return baseWhere;
  }

  const petSoftFilter: Prisma.RoomWhereInput = {
    property: {
      OR: [
        { houseRules: null },
        {
          AND: PET_FORBIDDEN_PHRASES.map((phrase) => ({
            NOT: {
              houseRules: {
                contains: phrase,
                mode: 'insensitive' as const,
              },
            },
          })),
        },
      ],
    },
  };

  return {
    AND: [PUBLIC_ROOM_VISIBILITY_WHERE, baseWhere, petSoftFilter],
  };
}

export class PrismaRoomSearchRepository implements RoomSearchRepository {
  async findAllAmenities(): Promise<AmenityCatalogItem[]> {
    return prisma.amenity.findMany({
      select: {
        id: true,
        name: true,
      },
      orderBy: {
        name: 'asc',
      },
    });
  }

  async searchPublicRooms(
    criteria: RoomSearchRepositoryCriteria,
    pagination: { page: number; pageSize: number },
  ): Promise<RoomSearchRepositoryPageResult> {
    const where = buildAiRoomSearchWhere(criteria);
    const orderBy = RoomRepository.buildSearchOrderBy('newest');
    const skip = (pagination.page - 1) * pagination.pageSize;
    const take = pagination.pageSize;

    const [records, totalItems] = await Promise.all([
      prisma.room.findMany({
        where,
        orderBy,
        skip,
        take,
        select: ROOM_CARD_SELECT,
      }),
      prisma.room.count({ where }),
    ]);

    return {
      records: records as unknown as PrismaRoomCardRecord[],
      totalItems,
    };
  }
}

export const roomSearchRepository: RoomSearchRepository = new PrismaRoomSearchRepository();
