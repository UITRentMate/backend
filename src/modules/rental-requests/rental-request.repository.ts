import { Prisma } from '@prisma/client';
import {
  ROOMMATE_GROUP_STATUS,
} from '../../common/constants/roommate.constants';
import { prisma } from '../../infrastructure/database/prisma';
import type { RentalRequestFilterQuery } from './rental-request.types';

export class RentalRequestRepository {
  public static findRoomForApproval(requestId: string, landlordId: string) {
    return prisma.rentalRequest.findFirst({
      where: { id: requestId, room: { property: { landlordId } } },
      select: { roomId: true },
    });
  }

  public static findRequestForApproval(
    requestId: string,
    landlordId: string,
    client: Prisma.TransactionClient,
  ) {
    return client.rentalRequest.findFirst({
      where: { id: requestId, room: { property: { landlordId } } },
      include: {
        room: {
          include: {
            property: { select: { status: true } },
            serviceFees: { select: { feeName: true, monthlyAmount: true } },
          },
        },
      },
    });
  }

  public static approvePendingRequest(tx: Prisma.TransactionClient, requestId: string, reviewedAt: Date) {
    return tx.rentalRequest.updateMany({
      where: { id: requestId, status: 'PENDING' },
      data: { status: 'APPROVED', reviewedAt },
    });
  }

  public static rejectCompetingRequests(
    tx: Prisma.TransactionClient, roomId: string, approvedId: string, reviewedAt: Date, rejectionReason: string,
  ) {
    return tx.rentalRequest.updateManyAndReturn({
      where: { roomId, id: { not: approvedId }, status: 'PENDING' },
      data: { status: 'REJECTED', reviewedAt, rejectionReason },
      select: { id: true, tenantId: true, roommateGroupId: true },
    });
  }

  public static async findGroupForRentalRequest(
    tx: Prisma.TransactionClient,
    groupId: string,
    callerUserId: string,
  ) {
    const locked = await tx.$queryRaw<
      Array<{
        id: string;
        status: string;
        maxMembers: number;
        leaderProfileId: string;
      }>
    >`
      SELECT
        id,
        status,
        max_members AS "maxMembers",
        leader_profile_id AS "leaderProfileId"
      FROM roommate_groups
      WHERE id = ${groupId}::uuid
      FOR UPDATE
    `;
    const group = locked[0];
    if (!group || group.status === ROOMMATE_GROUP_STATUS.DISSOLVED) {
      return null;
    }

    const activeMembers = await tx.roommateGroupMember.findMany({
      where: { groupId, leftAt: null },
      select: {
        role: true,
        profileId: true,
        profile: { select: { userId: true } },
      },
    });

    const callerMember = activeMembers.find((member) => member.profile.userId === callerUserId);

    return {
      ...group,
      activeMemberCount: activeMembers.length,
      callerMember: callerMember ?? null,
    };
  }

  public static lockGroupForRentalRequest(tx: Prisma.TransactionClient, groupId: string) {
    return tx.roommateGroup.update({
      where: { id: groupId },
      data: { status: ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL },
    });
  }

  public static async unlockGroupIfNoActiveRentalRequests(
    tx: Prisma.TransactionClient,
    groupId: string,
  ): Promise<void> {
    const locked = await tx.$queryRaw<
      Array<{ id: string; status: string; maxMembers: number }>
    >`
      SELECT
        id,
        status,
        max_members AS "maxMembers"
      FROM roommate_groups
      WHERE id = ${groupId}::uuid
      FOR UPDATE
    `;
    const group = locked[0];
    if (!group || group.status !== ROOMMATE_GROUP_STATUS.LOCKED_IN_RENTAL) {
      return;
    }

    const activeRequestCount = await tx.rentalRequest.count({
      where: {
        roommateGroupId: groupId,
        status: { in: ['PENDING', 'APPROVED'] },
      },
    });
    if (activeRequestCount > 0) {
      return;
    }

    const activeMemberCount = await tx.roommateGroupMember.count({
      where: { groupId, leftAt: null },
    });

    const nextStatus =
      activeMemberCount >= group.maxMembers
        ? ROOMMATE_GROUP_STATUS.FULL
        : ROOMMATE_GROUP_STATUS.OPEN;

    await tx.roommateGroup.update({
      where: { id: groupId },
      data: { status: nextStatus },
    });
  }

  public static holdRoom(tx: Prisma.TransactionClient, roomId: string) {
    return tx.room.update({ where: { id: roomId }, data: { occupancyStatus: 'HELD' } });
  }

  /**
   * Kiểm tra điều kiện phòng công khai đủ điều kiện gửi yêu cầu (Room Discovery Phase 1)
   */
  public static async findEligiblePublicRoom(
    roomId: string,
    client: Prisma.TransactionClient | typeof prisma = prisma,
  ) {
    return client.room.findFirst({
      where: {
        id: roomId,
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
        isArchived: false,
        adminLocked: false,
        property: {
          status: 'ACTIVE',
          landlord: {
            accountStatus: 'ACTIVE',
          },
        },
      },
      select: {
        id: true,
        roomCode: true,
        maxOccupants: true,
        property: { select: { name: true, landlordId: true } },
      },
    });
  }

  /**
   * Kiểm tra người thuê đã có yêu cầu PENDING cho phòng này hay chưa
   */
  public static async findPendingByTenantAndRoom(
    tenantId: string,
    roomId: string,
    client: Prisma.TransactionClient | typeof prisma = prisma,
  ) {
    return client.rentalRequest.findFirst({
      where: {
        tenantId,
        roomId,
        status: 'PENDING',
      },
      select: {
        id: true,
      },
    });
  }

  /**
   * Tạo yêu cầu thuê mới
   */
  public static async createRentalRequest(
    data: {
      roomId: string;
      tenantId: string;
      roommateGroupId?: string | null;
      desiredStartDate: Date;
      durationMonths?: number | null;
      message?: string | null;
    },
    client: Prisma.TransactionClient | typeof prisma = prisma,
  ) {
    return client.rentalRequest.create({
      data: {
        roomId: data.roomId,
        tenantId: data.tenantId,
        roommateGroupId: data.roommateGroupId ?? null,
        desiredStartDate: data.desiredStartDate,
        durationMonths: data.durationMonths ?? null,
        message: data.message ?? null,
        status: 'PENDING',
      },
    });
  }

  /**
   * Lấy danh sách yêu cầu thuê của Người thuê (Tenant)
   */
  public static async findRequestsByTenant(
    tenantId: string,
    query: RentalRequestFilterQuery,
  ) {
    const where: Prisma.RentalRequestWhereInput = {
      tenantId,
      ...(query.status ? { status: query.status } : {}),
      ...(query.roomId ? { roomId: query.roomId } : {}),
    };

    const [items, totalItems] = await Promise.all([
      prisma.rentalRequest.findMany({
        where,
        select: {
          id: true,
          roomId: true,
          tenantId: true,
          roommateGroupId: true,
          desiredStartDate: true,
          durationMonths: true,
          message: true,
          status: true,
          rejectionReason: true,
          reviewedAt: true,
          createdAt: true,
          room: {
            select: {
              id: true,
              roomCode: true,
              property: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
          tenant: {
            select: {
              id: true,
              fullName: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.rentalRequest.count({ where }),
    ]);

    return { items, totalItems };
  }

  /**
   * Lấy danh sách yêu cầu thuê của Chủ trọ (Landlord) thuộc các khu trọ do mình sở hữu
   */
  public static async findRequestsByLandlord(
    landlordId: string,
    query: RentalRequestFilterQuery,
  ) {
    const where: Prisma.RentalRequestWhereInput = {
      room: {
        property: {
          landlordId,
        },
      },
      ...(query.status ? { status: query.status } : {}),
      ...(query.roomId ? { roomId: query.roomId } : {}),
    };

    const [items, totalItems] = await Promise.all([
      prisma.rentalRequest.findMany({
        where,
        select: {
          id: true,
          roomId: true,
          tenantId: true,
          roommateGroupId: true,
          desiredStartDate: true,
          durationMonths: true,
          message: true,
          status: true,
          rejectionReason: true,
          reviewedAt: true,
          createdAt: true,
          room: {
            select: {
              id: true,
              roomCode: true,
              property: {
                select: {
                  id: true,
                  name: true,
                },
              },
            },
          },
          tenant: {
            select: {
              id: true,
              fullName: true,
            },
          },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (query.page - 1) * query.pageSize,
        take: query.pageSize,
      }),
      prisma.rentalRequest.count({ where }),
    ]);

    return { items, totalItems };
  }

  /**
   * Xem chi tiết yêu cầu thuê với phân quyền scoped
   */
  public static async findDetailById(
    requestId: string,
    user: { id: string; role: string },
  ) {
    const where: Prisma.RentalRequestWhereInput =
      user.role === 'LANDLORD'
        ? { id: requestId, room: { property: { landlordId: user.id } } }
        : { id: requestId, tenantId: user.id };

    return prisma.rentalRequest.findFirst({
      where,
      select: {
        id: true,
        roomId: true,
        tenantId: true,
        roommateGroupId: true,
        desiredStartDate: true,
        durationMonths: true,
        message: true,
        status: true,
        rejectionReason: true,
        reviewedAt: true,
        createdAt: true,
        room: {
          select: {
            id: true,
            roomCode: true,
            monthlyRent: true,
            property: {
              select: {
                id: true,
                name: true,
                address: true,
              },
            },
          },
        },
        tenant: {
          select: {
            id: true,
            fullName: true,
          },
        },
      },
    });
  }

  /**
   * Tìm yêu cầu thuê của chủ trọ (dùng cho kiểm tra phân quyền & race condition)
   */
  public static async findLandlordRentalRequestById(
    requestId: string,
    landlordId: string,
  ) {
    return prisma.rentalRequest.findFirst({
      where: {
        id: requestId,
        room: {
          property: {
            landlordId,
          },
        },
      },
      select: {
        id: true,
        status: true,
        rejectionReason: true,
        reviewedAt: true,
      },
    });
  }

  /**
   * Atomic conditional update: chuyển trạng thái PENDING -> REJECTED kèm lý do
   */
  public static async rejectPendingRequest(
    requestId: string,
    landlordId: string,
    reason: string,
    tx: Prisma.TransactionClient,
  ) {
    const now = new Date();
    const result = await tx.rentalRequest.updateManyAndReturn({
      where: {
        id: requestId,
        status: 'PENDING',
        room: {
          property: {
            landlordId,
          },
        },
      },
      data: {
        status: 'REJECTED',
        rejectionReason: reason,
        reviewedAt: now,
      },
      select: { tenantId: true, roommateGroupId: true },
    });

    return {
      count: result.length,
      tenantId: result[0]?.tenantId,
      roommateGroupId: result[0]?.roommateGroupId ?? null,
      reviewedAt: now,
    };
  }
}
