import type { Prisma } from '@prisma/client';
import { recordAuditLog, type RecordAuditLogInput } from '../../common/utils/audit-log.util';
import {
  createNotification,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  AdminNotificationRow,
  AdminRoomRow,
  AdminUserOverviewStatsDTO,
  AdminUserRow,
  ListAdminUsersQuery,
  PrismaDbClient,
} from './admin.types';

/**
 * Explicit allow-list for User queries: NEVER includes passwordHash.
 */
export const ADMIN_USER_SELECT = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  role: true,
  accountStatus: true,
  avatarUrl: true,
  dateOfBirth: true,
  address: true,
  idCardNumber: true,
  idCardIssuedDate: true,
  idCardIssuedPlace: true,
  hasBadDebt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

export const ADMIN_ROOM_SELECT = {
  id: true,
  propertyId: true,
  roomCode: true,
  occupancyStatus: true,
  visibilityStatus: true,
  isArchived: true,
  adminLocked: true,
  adminLockReason: true,
  adminLockedAt: true,
  createdAt: true,
  property: {
    select: {
      id: true,
      name: true,
      landlordId: true,
    },
  },
} satisfies Prisma.RoomSelect;

export const AdminRepository = {
  runInTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction((tx) => fn(tx));
  },

  async lockUserRowForUpdate(tx: PrismaDbClient, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  },

  async listUsers(
    query: ListAdminUsersQuery,
  ): Promise<{ rows: AdminUserRow[]; total: number }> {
    const where: Prisma.UserWhereInput = {};

    if (query.role !== undefined) {
      where.role = query.role;
    }
    if (query.accountStatus !== undefined) {
      where.accountStatus = query.accountStatus;
    }
    if (query.hasBadDebt !== undefined) {
      where.hasBadDebt = query.hasBadDebt;
    }
    if (query.keyword !== undefined) {
      where.OR = [
        { fullName: { contains: query.keyword, mode: 'insensitive' } },
        { email: { contains: query.keyword, mode: 'insensitive' } },
        { phone: { contains: query.keyword, mode: 'insensitive' } },
      ];
    }

    const skip = (query.page - 1) * query.limit;

    const [rows, total] = await Promise.all([
      prisma.user.findMany({
        where,
        select: ADMIN_USER_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.limit,
      }),
      prisma.user.count({ where }),
    ]);

    return { rows, total };
  },

  async findUserById(
    userId: string,
    db: PrismaDbClient = prisma,
  ): Promise<AdminUserRow | null> {
    return db.user.findUnique({
      where: { id: userId },
      select: ADMIN_USER_SELECT,
    });
  },

  async getUserOverviewStats(
    userId: string,
    db: PrismaDbClient = prisma,
  ): Promise<AdminUserOverviewStatsDTO> {
    const contractPartyWhere: Prisma.ContractWhereInput = {
      OR: [
        { tenantId: userId },
        { room: { property: { landlordId: userId } } },
      ],
    };

    const [
      propertyCount,
      contractCount,
      activeContractCount,
      complaintsFiledCount,
      complaintsAgainstCount,
    ] = await Promise.all([
      db.property.count({ where: { landlordId: userId } }),
      db.contract.count({ where: contractPartyWhere }),
      db.contract.count({
        where: {
          status: 'ACTIVE',
          ...contractPartyWhere,
        },
      }),
      db.complaint.count({ where: { reporterId: userId } }),
      db.complaint.count({ where: { targetUserId: userId } }),
    ]);

    return {
      propertyCount,
      contractCount,
      activeContractCount,
      complaintsFiledCount,
      complaintsAgainstCount,
    };
  },

  async updateUserAccountStatus(
    db: PrismaDbClient,
    userId: string,
    accountStatus: string,
  ): Promise<AdminUserRow> {
    return db.user.update({
      where: { id: userId },
      data: { accountStatus },
      select: ADMIN_USER_SELECT,
    });
  },

  async revokeActiveRefreshSessions(
    db: PrismaDbClient,
    userId: string,
    revokedAt: Date,
  ): Promise<number> {
    const result = await db.refreshSession.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt },
    });
    return result.count;
  },

  async complaintExists(db: PrismaDbClient, complaintId: string): Promise<boolean> {
    const complaint = await db.complaint.findUnique({
      where: { id: complaintId },
      select: { id: true },
    });
    return Boolean(complaint);
  },

  createAuditLog(db: PrismaDbClient, input: RecordAuditLogInput) {
    return recordAuditLog(db, input);
  },

  createNotification(
    db: PrismaDbClient,
    input: CreateNotificationInput,
  ): Promise<AdminNotificationRow> {
    return createNotification(db, input);
  },

  async lockRoomRowForUpdate(tx: PrismaDbClient, roomId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM rooms WHERE id = ${roomId}::uuid FOR UPDATE`;
  },

  async findRoomById(
    roomId: string,
    db: PrismaDbClient = prisma,
  ): Promise<AdminRoomRow | null> {
    return db.room.findUnique({
      where: { id: roomId },
      select: ADMIN_ROOM_SELECT,
    });
  },

  async updateRoomAdminLock(
    db: PrismaDbClient,
    roomId: string,
    data: {
      adminLocked: boolean;
      adminLockReason: string | null;
      adminLockedAt: Date | null;
    },
  ): Promise<AdminRoomRow> {
    return db.room.update({
      where: { id: roomId },
      data,
      select: ADMIN_ROOM_SELECT,
    });
  },
};
