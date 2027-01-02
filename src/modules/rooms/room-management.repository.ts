import { Prisma } from '@prisma/client';
import { CONTRACT_STATUS, LIVE_CONTRACT_STATUSES } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  CreateRoomInput,
  UpdateRoomInput,
  LandlordRoomListQuery,
  RoomStatusSummary,
} from './room-management.types';

function isPrismaErrorCode(error: unknown, code: string): boolean {
  return Boolean(
    error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === code,
  );
}

async function withSerializableRetry<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  maxAttempts = 5,
): Promise<T> {
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    try {
      return await prisma.$transaction(work, {
        isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
      });
    } catch (error) {
      if (!isPrismaErrorCode(error, 'P2034') || attempt === maxAttempts - 1) {
        throw error;
      }
    }
  }
  throw new ApiError(409, 'CONCURRENCY_CONFLICT', 'Xung đột dữ liệu đồng thời, vui lòng thử lại');
}

const ROOM_DETAIL_INCLUDE: Prisma.RoomInclude = {
  roomAmenities: {
    include: { amenity: true },
  },
  serviceFees: {
    orderBy: { feeName: 'asc' },
  },
  images: {
    orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
  },
  property: {
    select: {
      id: true,
      name: true,
      address: true,
      status: true,
    },
  },
};

export class RoomManagementRepository {
  /**
   * Kiểm tra quyền sở hữu của chủ trọ đối với một khu trọ (Property)
   */
  public static async checkPropertyOwnership(
    propertyId: string,
    landlordId: string,
  ): Promise<boolean> {
    const count = await prisma.property.count({
      where: {
        id: propertyId,
        landlordId,
      },
    });
    return count > 0;
  }

  /**
   * Kiểm tra quyền sở hữu của chủ trọ đối với một phòng trọ (thông qua property.landlordId)
   */
  public static async checkRoomOwnership(
    roomId: string,
    landlordId: string,
  ): Promise<boolean> {
    const count = await prisma.room.count({
      where: {
        id: roomId,
        property: {
          landlordId,
        },
      },
    });
    return count > 0;
  }

  /**
   * Kiểm tra trùng lặp mã phòng trong cùng một khu trọ (hỗ trợ loại trừ phòng hiện tại khi update)
   */
  public static async checkDuplicateRoomCode(
    propertyId: string,
    roomCode: string,
    excludeRoomId?: string,
  ): Promise<boolean> {
    const where: Prisma.RoomWhereInput = {
      propertyId,
      roomCode: {
        equals: roomCode.trim(),
        mode: 'insensitive',
      },
    };

    if (excludeRoomId) {
      where.id = { not: excludeRoomId };
    }

    const count = await prisma.room.count({ where });
    return count > 0;
  }

  /**
   * Kiểm tra xem phòng có hợp đồng hiệu lực (LIVE_CONTRACT_STATUSES hoặc EXPIRED còn chờ trả phòng)
   * hoặc yêu cầu thuê đang chờ xử lý (PENDING) không.
   * Dùng để chặn cứng khi chuyển phòng sang trạng thái MAINTENANCE (bảo trì).
   */
  public static async checkActiveContractsOrRequests(roomId: string): Promise<boolean> {
    const [activeContractsCount, pendingRequestsCount] = await Promise.all([
      prisma.contract.count({
        where: {
          roomId,
          OR: [
            { status: { in: [...LIVE_CONTRACT_STATUSES] } },
            { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
          ],
        },
      }),
      prisma.rentalRequest.count({
        where: {
          roomId,
          status: 'PENDING',
        },
      }),
    ]);

    return activeContractsCount > 0 || pendingRequestsCount > 0;
  }

  /**
   * Đếm số người đang cư trú thực tế duy nhất trong phòng (tenantId + active co-residents chưa rời đi)
   * trên các hợp đồng ACTIVE, LIQUIDATING hoặc EXPIRED có pendingMoveout = true.
   */
  public static async countCurrentRoomOccupants(
    roomId: string,
    client: Prisma.TransactionClient | typeof prisma = prisma,
  ): Promise<number> {
    const contracts = await client.contract.findMany({
      where: {
        roomId,
        OR: [
          { status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] } },
          { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
        ],
      },
      select: {
        tenantId: true,
        contractResidents: {
          where: { leftAt: null },
          select: { userId: true },
        },
      },
    });

    const uniqueOccupantIds = new Set<string>();
    for (const contract of contracts) {
      uniqueOccupantIds.add(contract.tenantId);
      for (const resident of contract.contractResidents) {
        uniqueOccupantIds.add(resident.userId);
      }
    }

    return uniqueOccupantIds.size;
  }

  /**
   * Kiểm tra tính hợp lệ của danh sách amenityIds:
   * Tất cả UUID phải tồn tại trong DB và không mang scope là PROPERTY (phải là ROOM hoặc BOTH).
   */
  public static async validateAmenityIds(amenityIds: string[]): Promise<boolean> {
    if (!amenityIds || amenityIds.length === 0) return true;

    const uniqueIds = Array.from(new Set(amenityIds));
    const count = await prisma.amenity.count({
      where: {
        id: { in: uniqueIds },
        scope: { not: 'PROPERTY' },
      },
    });

    return count === uniqueIds.length;
  }

  /**
   * Tạo phòng trọ mới kèm danh sách tiện ích và phí dịch vụ trong 1 transaction Serializable an toàn
   */
  public static async createRoomTransaction(propertyId: string, data: CreateRoomInput) {
    try {
      return await withSerializableRetry(async (tx: Prisma.TransactionClient) => {
        // Kiểm tra trùng lặp mã phòng trong transaction Serializable để bảo vệ tính duy nhất khi có concurrent requests
        const duplicateCount = await tx.room.count({
          where: {
            propertyId,
            roomCode: {
              equals: data.roomCode.trim(),
              mode: 'insensitive',
            },
          },
        });
        if (duplicateCount > 0) {
          throw new ApiError(
            409,
            'DUPLICATE_ROOM_CODE',
            `Mã phòng '${data.roomCode}' đã tồn tại trong khu trọ này`,
          );
        }

        const room = await tx.room.create({
          data: {
            propertyId,
            roomCode: data.roomCode.trim(),
            description: data.description ?? null,
            floor: data.floor ?? null,
            areaM2: data.areaM2,
            maxOccupants: data.maxOccupants,
            monthlyRent: data.monthlyRent,
            depositRequired: data.depositRequired,
            electricityRate: data.electricityRate,
            waterRate: data.waterRate,
            occupancyStatus: 'VACANT',
            visibilityStatus: 'HIDDEN',
            isArchived: false,
          },
        });

        if (data.amenityIds && data.amenityIds.length > 0) {
          const uniqueAmenityIds = Array.from(new Set(data.amenityIds));
          await tx.roomAmenity.createMany({
            data: uniqueAmenityIds.map((amenityId) => ({
              roomId: room.id,
              amenityId,
            })),
            skipDuplicates: true,
          });
        }

        if (data.serviceFees && data.serviceFees.length > 0) {
          await tx.roomServiceFee.createMany({
            data: data.serviceFees.map((fee) => ({
              roomId: room.id,
              feeName: fee.feeName.trim(),
              monthlyAmount: fee.monthlyAmount,
              isRequired: fee.isRequired ?? false,
            })),
          });
        }

        return tx.room.findUniqueOrThrow({
          where: { id: room.id },
          include: {
            roomAmenities: {
              include: { amenity: true },
            },
            serviceFees: {
              orderBy: { feeName: 'asc' },
            },
            images: {
              orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
            },
            property: {
              select: {
                id: true,
                name: true,
                address: true,
                status: true,
              },
            },
          },
        });
      });
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) {
        throw new ApiError(
          409,
          'DUPLICATE_ROOM_CODE',
          `Mã phòng '${data.roomCode}' đã tồn tại trong khu trọ này`,
        );
      }
      throw error;
    }
  }

  /**
   * Cập nhật thông tin phòng và thay thế toàn bộ (Full Replace) danh sách tiện ích, phí dịch vụ trong transaction Serializable
   */
  public static async updateRoomTransaction(roomId: string, data: UpdateRoomInput) {
    try {
      return await withSerializableRetry(async (tx: Prisma.TransactionClient) => {
        // 1. Kiểm tra lại trạng thái lưu trữ, trùng mã phòng và sức chứa tối đa trong transaction Serializable
        const currentRoom = await tx.room.findUnique({
          where: { id: roomId },
          select: { propertyId: true, isArchived: true },
        });
        if (currentRoom) {
          if (currentRoom.isArchived === true) {
            throw new ApiError(
              409,
              'ROOM_ARCHIVED',
              'Không thể cập nhật thông tin phòng đã lưu trữ',
            );
          }

          const duplicateCount = await tx.room.count({
            where: {
              propertyId: currentRoom.propertyId,
              roomCode: {
                equals: data.roomCode.trim(),
                mode: 'insensitive',
              },
              id: { not: roomId },
            },
          });
          if (duplicateCount > 0) {
            throw new ApiError(
              409,
              'DUPLICATE_ROOM_CODE',
              `Mã phòng '${data.roomCode}' đã tồn tại trong khu trọ này`,
            );
          }
        }

        if (data.maxOccupants !== undefined) {
          const currentOccupantCount =
            await RoomManagementRepository.countCurrentRoomOccupants(roomId, tx);
          if (data.maxOccupants < currentOccupantCount) {
            throw new ApiError(
              409,
              'MAX_OCCUPANTS_BELOW_CURRENT',
              'Sức chứa tối đa không thể nhỏ hơn số người đang ở hiện tại',
            );
          }
        }

        // 2. Xóa các tiện ích và phí dịch vụ cũ
        await tx.roomAmenity.deleteMany({
          where: { roomId },
        });
        await tx.roomServiceFee.deleteMany({
          where: { roomId },
        });

        // 3. Tạo mới danh mục tiện ích
        if (data.amenityIds && data.amenityIds.length > 0) {
          const uniqueAmenityIds = Array.from(new Set(data.amenityIds));
          await tx.roomAmenity.createMany({
            data: uniqueAmenityIds.map((amenityId) => ({
              roomId,
              amenityId,
            })),
            skipDuplicates: true,
          });
        }

        // 4. Tạo mới danh mục phí dịch vụ
        if (data.serviceFees && data.serviceFees.length > 0) {
          await tx.roomServiceFee.createMany({
            data: data.serviceFees.map((fee) => ({
              roomId,
              feeName: fee.feeName.trim(),
              monthlyAmount: fee.monthlyAmount,
              isRequired: fee.isRequired ?? false,
            })),
          });
        }

        // 5. Cập nhật thông số phòng
        await tx.room.update({
          where: { id: roomId },
          data: {
            roomCode: data.roomCode.trim(),
            ...(data.description !== undefined ? { description: data.description } : {}),
            floor: data.floor ?? null,
            areaM2: data.areaM2,
            maxOccupants: data.maxOccupants,
            monthlyRent: data.monthlyRent,
            depositRequired: data.depositRequired,
            electricityRate: data.electricityRate,
            waterRate: data.waterRate,
          },
        });

        // 6. Trả về thông tin phòng chi tiết sau cập nhật
        return tx.room.findUniqueOrThrow({
          where: { id: roomId },
          include: ROOM_DETAIL_INCLUDE,
        });
      });
    } catch (error) {
      if (isPrismaErrorCode(error, 'P2002')) {
        throw new ApiError(
          409,
          'DUPLICATE_ROOM_CODE',
          `Mã phòng '${data.roomCode}' đã tồn tại trong khu trọ này`,
        );
      }
      throw error;
    }
  }

  /**
   * Truy vấn danh sách phòng thuộc khu trọ có phân trang, lọc và thống kê counters song song
   */
  public static async findLandlordRooms(
    propertyId: string,
    query: LandlordRoomListQuery,
  ): Promise<{ items: any[]; totalItems: number; summary: RoomStatusSummary }> {
    const where: Prisma.RoomWhereInput = {
      propertyId,
      isArchived: false,
    };

    if (query.occupancyStatus) {
      where.occupancyStatus = query.occupancyStatus;
    }

    if (query.visibilityStatus) {
      where.visibilityStatus = query.visibilityStatus;
    }

    if (query.search) {
      where.roomCode = {
        contains: query.search,
        mode: 'insensitive',
      };
    }

    const [allRoomsInProperty, totalItems, items] = await Promise.all([
      // Lấy toàn bộ phòng không bị archived trong khu trọ để tính summary counters
      prisma.room.findMany({
        where: { propertyId, isArchived: false },
        select: { occupancyStatus: true, visibilityStatus: true },
      }),
      // Đếm tổng số bản ghi khớp bộ lọc tìm kiếm
      prisma.room.count({ where }),
      // Lấy danh sách phòng theo phân trang
      prisma.room.findMany({
        where,
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
        orderBy: [{ floor: 'asc' }, { roomCode: 'asc' }, { id: 'asc' }],
        include: {
          images: {
            orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
          },
          roomAmenities: {
            include: { amenity: true },
          },
          serviceFees: true,
        },
      }),
    ]);

    const summary: RoomStatusSummary = {
      total: allRoomsInProperty.length,
      vacant: allRoomsInProperty.filter((r) => r.occupancyStatus === 'VACANT').length,
      maintenance: allRoomsInProperty.filter((r) => r.occupancyStatus === 'MAINTENANCE').length,
      rented: allRoomsInProperty.filter((r) => r.occupancyStatus === 'RENTED').length,
      held: allRoomsInProperty.filter((r) => r.occupancyStatus === 'HELD').length,
      visible: allRoomsInProperty.filter((r) => r.visibilityStatus === 'VISIBLE').length,
      hidden: allRoomsInProperty.filter((r) => r.visibilityStatus === 'HIDDEN').length,
    };

    return { items, totalItems, summary };
  }

  /**
   * Lấy chi tiết phòng toàn diện để quản lý kèm toàn bộ quan hệ
   */
  public static async findLandlordRoomById(roomId: string) {
    return prisma.room.findUnique({
      where: { id: roomId },
      include: {
        roomAmenities: {
          include: { amenity: true },
        },
        serviceFees: {
          orderBy: { feeName: 'asc' },
        },
        images: {
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
        property: {
          select: {
            id: true,
            landlordId: true,
            name: true,
            address: true,
            status: true,
            landlord: {
              select: {
                id: true,
                accountStatus: true,
              },
            },
          },
        },
      },
    });
  }

  /**
   * Chuyển trạng thái vận hành sang MAINTENANCE một cách nguyên tử ở mức cô lập Serializable
   * (Đồng bộ SSI với luồng tạo RentalRequest để không bao giờ phát sinh request PENDING trên phòng MAINTENANCE)
   * 1. Kiểm tra nguyên tử không có hợp đồng hiệu lực hoặc yêu cầu thuê đang xử lý.
   * 2. Cập nhật có điều kiện: chỉ phòng đang VACANT mới được chuyển sang MAINTENANCE.
   * 3. Tự động hạ visibilityStatus về HIDDEN.
   */
  public static async transitionToMaintenanceTransaction(roomId: string) {
    return withSerializableRetry(async (tx: Prisma.TransactionClient) => {
      // 1. Kiểm tra nguyên tử các blockers (hợp đồng hiệu lực hoặc yêu cầu thuê đang xử lý)
      const activeContractsCount = await tx.contract.count({
        where: {
          roomId,
          OR: [
            { status: { in: [...LIVE_CONTRACT_STATUSES] } },
            { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
          ],
        },
      });
      const pendingRequestsCount = await tx.rentalRequest.count({
        where: {
          roomId,
          status: 'PENDING',
        },
      });

      if (activeContractsCount > 0 || pendingRequestsCount > 0) {
        throw new ApiError(
          409,
          'CANNOT_MAINTAIN_ACTIVE_ROOM',
          'Không thể chuyển sang bảo trì khi phòng đang có hợp đồng hoặc yêu cầu thuê có hiệu lực',
        );
      }

      // 2. Cập nhật có điều kiện: chỉ đổi trạng thái nếu phòng đang VACANT, chưa lưu trữ và không bị admin khóa
      const updateResult = await tx.room.updateMany({
        where: {
          id: roomId,
          occupancyStatus: 'VACANT',
          isArchived: false,
          adminLocked: false,
        },
        data: {
          occupancyStatus: 'MAINTENANCE',
          visibilityStatus: 'HIDDEN',
        },
      });

      if (updateResult.count === 0) {
        const current = await tx.room.findUnique({
          where: { id: roomId },
          select: { isArchived: true, adminLocked: true },
        });
        if (current?.isArchived === true) {
          throw new ApiError(
            409,
            'ROOM_ARCHIVED',
            'Không thể thay đổi trạng thái phòng đã lưu trữ',
          );
        }
        if (current?.adminLocked === true) {
          throw new ApiError(
            409,
            'ROOM_ADMIN_LOCKED',
            'Không thể thay đổi trạng thái phòng đang bị quản trị viên khóa',
          );
        }
        throw new ApiError(
          409,
          'INVALID_STATUS_TRANSITION',
          'Không thể chuyển sang bảo trì vì trạng thái phòng đã bị thay đổi (chỉ áp dụng cho phòng còn trống)',
        );
      }

      return tx.room.findUniqueOrThrow({
        where: { id: roomId },
        include: ROOM_DETAIL_INCLUDE,
      });
    });
  }

  /**
   * Chuyển trạng thái vận hành từ MAINTENANCE về VACANT một cách nguyên tử ở mức cô lập Serializable
   * Giữ nguyên visibilityStatus hiện tại.
   */
  public static async transitionToVacantTransaction(roomId: string) {
    return withSerializableRetry(async (tx: Prisma.TransactionClient) => {
      // Cập nhật có điều kiện: chỉ phòng đang MAINTENANCE, chưa lưu trữ và không bị admin khóa mới được chuyển về VACANT
      const updateResult = await tx.room.updateMany({
        where: {
          id: roomId,
          occupancyStatus: 'MAINTENANCE',
          isArchived: false,
          adminLocked: false,
        },
        data: {
          occupancyStatus: 'VACANT',
        },
      });

      if (updateResult.count === 0) {
        const current = await tx.room.findUnique({
          where: { id: roomId },
          select: { isArchived: true, adminLocked: true },
        });
        if (current?.isArchived === true) {
          throw new ApiError(
            409,
            'ROOM_ARCHIVED',
            'Không thể thay đổi trạng thái phòng đã lưu trữ',
          );
        }
        if (current?.adminLocked === true) {
          throw new ApiError(
            409,
            'ROOM_ADMIN_LOCKED',
            'Không thể thay đổi trạng thái phòng đang bị quản trị viên khóa',
          );
        }
        throw new ApiError(
          409,
          'INVALID_STATUS_TRANSITION',
          'Không thể chuyển về trạng thái còn trống vì trạng thái phòng đã bị thay đổi (chỉ áp dụng cho phòng đang bảo trì)',
        );
      }

      return tx.room.findUniqueOrThrow({
        where: { id: roomId },
        include: ROOM_DETAIL_INCLUDE,
      });
    });
  }

  /**
   * Cập nhật trạng thái vận hành của phòng (và tự động chuyển visibilityStatus = 'HIDDEN' nếu có newVisibility)
   */
  public static async updateOperationalStatus(
    roomId: string,
    status: string,
    newVisibility?: string,
  ) {
    const data: Prisma.RoomUpdateInput = {
      occupancyStatus: status,
    };

    if (newVisibility) {
      data.visibilityStatus = newVisibility;
    }

    return prisma.room.update({
      where: { id: roomId },
      data,
      include: {
        roomAmenities: {
          include: { amenity: true },
        },
        serviceFees: {
          orderBy: { feeName: 'asc' },
        },
        images: {
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
        property: {
          select: {
            id: true,
            name: true,
            address: true,
            status: true,
          },
        },
      },
    });
  }

  /**
   * Cập nhật trạng thái hiển thị công khai (visibilityStatus) của phòng
   */
  public static async updateVisibility(roomId: string, visibility: string) {
    return prisma.room.update({
      where: { id: roomId },
      data: {
        visibilityStatus: visibility,
      },
      include: {
        roomAmenities: {
          include: { amenity: true },
        },
        serviceFees: {
          orderBy: { feeName: 'asc' },
        },
        images: {
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        },
        property: {
          select: {
            id: true,
            name: true,
            address: true,
            status: true,
          },
        },
      },
    });
  }

  /**
   * Đếm số lượng ảnh hiện có của một phòng trọ
   */
  public static async countRoomImages(roomId: string): Promise<number> {
    return prisma.roomImage.count({
      where: { roomId },
    });
  }

  /**
   * Lấy giá trị sortOrder lớn nhất hiện có của các ảnh trong phòng
   * Trả về -1 nếu phòng chưa có ảnh nào
   */
  public static async getMaxRoomImageSortOrder(roomId: string): Promise<number> {
    const aggregate = await prisma.roomImage.aggregate({
      where: { roomId },
      _max: { sortOrder: true },
    });
    return aggregate._max.sortOrder ?? -1;
  }

  /**
   * Tạo bản ghi ảnh phòng trọ mới
   */
  public static async createRoomImage(data: {
    id?: string;
    roomId: string;
    imageUrl: string;
    sortOrder: number;
  }) {
    return prisma.roomImage.create({
      data: {
        id: data.id,
        roomId: data.roomId,
        imageUrl: data.imageUrl,
        sortOrder: data.sortOrder,
      },
    });
  }

  /**
   * Tạo bản ghi ảnh phòng trọ trong transaction Serializable để bảo vệ trần tối đa 10 ảnh khi nhiều request upload đồng thời.
   * Tự động tính sortOrder = MAX(sortOrder) + 1 bên trong transaction.
   */
  public static async createRoomImageWithinLimit(data: {
    id?: string;
    roomId: string;
    imageUrl: string;
    maxImages?: number;
  }) {
    const maxImages = data.maxImages ?? 10;

    return withSerializableRetry(async (tx: Prisma.TransactionClient) => {
      const currentCount = await tx.roomImage.count({
        where: { roomId: data.roomId },
      });

      if (currentCount >= maxImages) {
        throw new ApiError(
          400,
          'ROOM_IMAGE_LIMIT_EXCEEDED',
          `Phòng trọ đã đạt giới hạn tối đa ${maxImages} ảnh`,
        );
      }

      const aggregate = await tx.roomImage.aggregate({
        where: { roomId: data.roomId },
        _max: { sortOrder: true },
      });
      const nextSortOrder = (aggregate._max.sortOrder ?? -1) + 1;

      const image = await tx.roomImage.create({
        data: {
          id: data.id,
          roomId: data.roomId,
          imageUrl: data.imageUrl,
          sortOrder: nextSortOrder,
        },
      });

      return {
        image,
        remainingSlots: Math.max(0, maxImages - (currentCount + 1)),
      };
    });
  }

  /**
   * Tìm ảnh phòng theo id và roomId
   */
  public static async findRoomImageById(roomId: string, imageId: string) {
    return prisma.roomImage.findFirst({
      where: {
        id: imageId,
        roomId,
      },
    });
  }

  /**
   * Xóa bản ghi ảnh phòng trong Database
   */
  public static async deleteRoomImage(imageId: string) {
    return prisma.roomImage.delete({
      where: { id: imageId },
    });
  }
}
