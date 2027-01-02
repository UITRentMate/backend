import type { Prisma } from '@prisma/client';
import { recordAuditLog, type RecordAuditLogInput } from '../../common/utils/audit-log.util';
import {
  createNotification,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  AdminAuditLogRow,
  AdminNotificationRow,
  AdminRoomDetailRow,
  AdminRoomListItemRow,
  AdminRoomRow,
  AdminUserOverviewStatsDTO,
  AdminUserRow,
  AdminUserSummaryRow,
  ListAdminAuditLogsQuery,
  ListAdminRoomsQuery,
  ListAdminUsersQuery,
  PrismaDbClient,
} from './admin.types';

/**
 * Minimal allow-list for user listing: omits passwordHash and sensitive PII
 * (idCardNumber, idCardIssuedDate, idCardIssuedPlace, dateOfBirth, address, avatarCloudinaryPublicId).
 */
export const ADMIN_USER_SUMMARY_SELECT = {
  id: true,
  fullName: true,
  email: true,
  phone: true,
  role: true,
  accountStatus: true,
  avatarUrl: true,
  hasBadDebt: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.UserSelect;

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

export const ADMIN_ROOM_PROPERTY_SELECT = {
  id: true,
  name: true,
  address: true,
  status: true,
  landlordId: true,
  landlord: {
    select: {
      id: true,
      fullName: true,
      email: true,
      phone: true,
      accountStatus: true,
    },
  },
} satisfies Prisma.PropertySelect;

export const ADMIN_ROOM_LIST_SELECT = {
  id: true,
  propertyId: true,
  roomCode: true,
  floor: true,
  areaM2: true,
  maxOccupants: true,
  monthlyRent: true,
  depositRequired: true,
  occupancyStatus: true,
  visibilityStatus: true,
  isArchived: true,
  adminLocked: true,
  adminLockReason: true,
  adminLockedAt: true,
  createdAt: true,
  property: {
    select: ADMIN_ROOM_PROPERTY_SELECT,
  },
  images: {
    select: { imageUrl: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
    take: 1,
  },
  _count: {
    select: { complaints: true },
  },
} satisfies Prisma.RoomSelect;

export const ADMIN_ROOM_DETAIL_SELECT = {
  id: true,
  propertyId: true,
  roomCode: true,
  description: true,
  floor: true,
  areaM2: true,
  maxOccupants: true,
  monthlyRent: true,
  depositRequired: true,
  electricityRate: true,
  waterRate: true,
  occupancyStatus: true,
  visibilityStatus: true,
  isArchived: true,
  adminLocked: true,
  adminLockReason: true,
  adminLockedAt: true,
  createdAt: true,
  roomAmenities: {
    select: { amenity: { select: { id: true, name: true } } },
  },
  property: {
    select: {
      ...ADMIN_ROOM_PROPERTY_SELECT,
      propertyAmenities: {
        select: { amenity: { select: { id: true, name: true } } },
      },
    },
  },
  images: {
    select: { id: true, imageUrl: true, sortOrder: true },
    orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }],
  },
  _count: {
    select: { complaints: true },
  },
} satisfies Prisma.RoomSelect;

export const ADMIN_AUDIT_ACTOR_SELECT = {
  id: true,
  fullName: true,
  email: true,
  role: true,
  accountStatus: true,
} satisfies Prisma.UserSelect;

export const ADMIN_AUDIT_LOG_SELECT = {
  id: true,
  actorId: true,
  entityType: true,
  entityId: true,
  action: true,
  oldData: true,
  newData: true,
  createdAt: true,
  actor: {
    select: ADMIN_AUDIT_ACTOR_SELECT,
  },
} satisfies Prisma.AuditLogSelect;

export const AdminRepository = {
  runInTransaction<T>(fn: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
    return prisma.$transaction((tx) => fn(tx));
  },

  async lockUserRowForUpdate(tx: PrismaDbClient, userId: string): Promise<void> {
    await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId}::uuid FOR UPDATE`;
  },

  async listUsers(
    query: ListAdminUsersQuery,
  ): Promise<{ rows: AdminUserSummaryRow[]; total: number }> {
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
        select: ADMIN_USER_SUMMARY_SELECT,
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
    options?: { incrementTokenVersion?: boolean },
  ): Promise<AdminUserRow> {
    return db.user.update({
      where: { id: userId },
      data: {
        accountStatus,
        ...(options?.incrementTokenVersion ? { tokenVersion: { increment: 1 } } : {}),
      },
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

  async findLatestLandlordApplicationId(
    userId: string,
    db: PrismaDbClient = prisma,
  ): Promise<string | null> {
    const latest = await db.landlordApplication.findFirst({
      where: { userId },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      select: { id: true },
    });
    return latest?.id ?? null;
  },

  async listRooms(
    query: ListAdminRoomsQuery,
  ): Promise<{ rows: AdminRoomListItemRow[]; total: number }> {
    const where: Prisma.RoomWhereInput = {};

    if (query.adminLocked !== undefined) {
      where.adminLocked = query.adminLocked;
    }
    if (query.visibilityStatus !== undefined) {
      where.visibilityStatus = query.visibilityStatus;
    }
    if (query.occupancyStatus !== undefined) {
      where.occupancyStatus = query.occupancyStatus;
    }
    if (query.keyword !== undefined) {
      where.OR = [
        { roomCode: { contains: query.keyword, mode: 'insensitive' } },
        { property: { name: { contains: query.keyword, mode: 'insensitive' } } },
        { property: { address: { contains: query.keyword, mode: 'insensitive' } } },
        {
          property: {
            landlord: { fullName: { contains: query.keyword, mode: 'insensitive' } },
          },
        },
      ];
    }

    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await Promise.all([
      prisma.room.findMany({
        where,
        select: ADMIN_ROOM_LIST_SELECT,
        orderBy: [{ adminLocked: 'desc' }, { createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.limit,
      }),
      prisma.room.count({ where }),
    ]);

    return { rows, total };
  },

  async findRoomDetailById(
    roomId: string,
    db: PrismaDbClient = prisma,
  ): Promise<{ row: AdminRoomDetailRow; activeComplaintsCount: number } | null> {
    const row = await db.room.findUnique({
      where: { id: roomId },
      select: ADMIN_ROOM_DETAIL_SELECT,
    });
    if (!row) {
      return null;
    }
    const activeComplaintsCount = await db.complaint.count({
      where: {
        targetRoomId: roomId,
        status: { in: ['SUBMITTED', 'INVESTIGATING', 'NEED_MORE_INFO'] },
      },
    });
    return { row, activeComplaintsCount };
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

  async listAuditLogs(
    query: ListAdminAuditLogsQuery,
  ): Promise<{ rows: AdminAuditLogRow[]; total: number }> {
    const where: Prisma.AuditLogWhereInput = {};

    if (query.entityType !== undefined) {
      where.entityType = { equals: query.entityType, mode: 'insensitive' };
    }
    if (query.entityId !== undefined) {
      where.entityId = query.entityId;
    }
    if (query.action !== undefined) {
      where.action = { equals: query.action, mode: 'insensitive' };
    }
    if (query.actorId !== undefined) {
      where.actorId = query.actorId;
    }
    if (query.from !== undefined || query.to !== undefined) {
      where.createdAt = {
        ...(query.from !== undefined ? { gte: query.from } : {}),
        ...(query.to !== undefined ? { lte: query.to } : {}),
      };
    }

    const skip = (query.page - 1) * query.limit;

    const [rows, total] = await Promise.all([
      prisma.auditLog.findMany({
        where,
        select: ADMIN_AUDIT_LOG_SELECT,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take: query.limit,
      }),
      prisma.auditLog.count({ where }),
    ]);

    return { rows, total };
  },

  async findAuditLogById(
    logId: string,
    db: PrismaDbClient = prisma,
  ): Promise<AdminAuditLogRow | null> {
    return db.auditLog.findUnique({
      where: { id: logId },
      select: ADMIN_AUDIT_LOG_SELECT,
    });
  },
};
