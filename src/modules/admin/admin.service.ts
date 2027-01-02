import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
} from '../../common/constants/admin-complaint.constants';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import {
  decryptIdCardNumber,
  maskIdCardNumber,
} from '../../common/utils/pii-crypto.util';
import { disconnectUserSockets } from '../../infrastructure/socket/socket.server';
import { AdminRepository } from './admin.repository';
import type {
  AdminAuditLogDTO,
  AdminAuditLogRow,
  AdminNotificationDTO,
  AdminNotificationRow,
  AdminRoomAmenityItemDTO,
  AdminRoomDTO,
  AdminRoomDetailDTO,
  AdminRoomDetailRow,
  AdminRoomListItemDTO,
  AdminRoomListItemRow,
  AdminRoomModerationResponseDTO,
  AdminRoomRow,
  AdminUserDTO,
  AdminUserDetailResponseDTO,
  AdminUserRow,
  AdminUserSummaryDTO,
  AdminUserSummaryRow,
  ListAdminAuditLogsQuery,
  ListAdminAuditLogsResponseDTO,
  ListAdminRoomsQuery,
  ListAdminRoomsResponseDTO,
  ListAdminUsersQuery,
  ListAdminUsersResponseDTO,
  LockAdminRoomInput,
  LockAdminUserInput,
  LockAdminUserResponseDTO,
  UnlockAdminRoomInput,
  UnlockAdminUserInput,
  UnlockAdminUserResponseDTO,
  WarnAdminUserInput,
  WarnAdminUserResponseDTO,
} from './admin.types';

function formatDateOnly(value: Date | null): string | null {
  if (!value) {
    return null;
  }
  return value.toISOString().slice(0, 10);
}

export { maskIdCardNumber };

function mapAdminUserSummary(row: AdminUserSummaryRow): AdminUserSummaryDTO {
  return {
    id: row.id,
    email: row.email,
    phone: row.phone,
    fullName: row.fullName,
    role: row.role,
    accountStatus: row.accountStatus,
    hasBadDebt: row.hasBadDebt,
    avatarUrl: row.avatarUrl,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapAdminUser(row: AdminUserRow): AdminUserDTO {
  return {
    id: row.id,
    fullName: row.fullName,
    email: row.email,
    phone: row.phone,
    role: row.role,
    accountStatus: row.accountStatus,
    avatarUrl: row.avatarUrl,
    dateOfBirth: formatDateOnly(row.dateOfBirth),
    address: row.address,
    idCardNumber: maskIdCardNumber(decryptIdCardNumber(row.idCardNumber)),
    idCardIssuedDate: formatDateOnly(row.idCardIssuedDate),
    idCardIssuedPlace: row.idCardIssuedPlace,
    hasBadDebt: row.hasBadDebt,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

function mapAdminNotification(row: AdminNotificationRow): AdminNotificationDTO {
  return {
    id: row.id,
    recipientId: row.recipientId,
    title: row.title,
    eventType: row.eventType,
    payload: row.payload,
    isRead: row.isRead,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAdminRoom(row: AdminRoomRow): AdminRoomDTO {
  return {
    id: row.id,
    propertyId: row.propertyId,
    roomCode: row.roomCode,
    occupancyStatus: row.occupancyStatus,
    visibilityStatus: row.visibilityStatus,
    isArchived: row.isArchived,
    adminLocked: row.adminLocked,
    adminLockReason: row.adminLockReason,
    adminLockedAt: row.adminLockedAt ? row.adminLockedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAdminRoomListItem(row: AdminRoomListItemRow): AdminRoomListItemDTO {
  return {
    id: row.id,
    propertyId: row.propertyId,
    roomCode: row.roomCode,
    floor: row.floor,
    areaM2: Number(row.areaM2),
    maxOccupants: row.maxOccupants,
    monthlyRent: Number(row.monthlyRent),
    depositRequired: Number(row.depositRequired),
    occupancyStatus: row.occupancyStatus,
    visibilityStatus: row.visibilityStatus,
    isArchived: row.isArchived,
    adminLocked: row.adminLocked,
    adminLockReason: row.adminLockReason,
    adminLockedAt: row.adminLockedAt ? row.adminLockedAt.toISOString() : null,
    thumbnailUrl: row.images[0]?.imageUrl ?? null,
    complaintsCount: row._count.complaints,
    property: row.property,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAdminRoomDetail(
  row: AdminRoomDetailRow,
  activeComplaintsCount: number,
): AdminRoomDetailDTO {
  const roomAmenities: AdminRoomAmenityItemDTO[] = row.roomAmenities
    .map((ra) => ({
      id: ra.amenity.id,
      name: ra.amenity.name,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  const { propertyAmenities: rawPropertyAmenities, ...property } = row.property;
  const propertyAmenities: AdminRoomAmenityItemDTO[] = rawPropertyAmenities
    .map((pa) => ({
      id: pa.amenity.id,
      name: pa.amenity.name,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, 'vi'));

  return {
    id: row.id,
    propertyId: row.propertyId,
    roomCode: row.roomCode,
    description: row.description,
    floor: row.floor,
    areaM2: Number(row.areaM2),
    maxOccupants: row.maxOccupants,
    monthlyRent: Number(row.monthlyRent),
    depositRequired: Number(row.depositRequired),
    electricityRate: Number(row.electricityRate),
    waterRate: Number(row.waterRate),
    occupancyStatus: row.occupancyStatus,
    visibilityStatus: row.visibilityStatus,
    isArchived: row.isArchived,
    adminLocked: row.adminLocked,
    adminLockReason: row.adminLockReason,
    adminLockedAt: row.adminLockedAt ? row.adminLockedAt.toISOString() : null,
    thumbnailUrl: row.images[0]?.imageUrl ?? null,
    images: row.images,
    amenities: {
      roomAmenities,
      propertyAmenities,
    },
    complaintsCount: row._count.complaints,
    activeComplaintsCount,
    property,
    createdAt: row.createdAt.toISOString(),
  };
}

function mapAdminAuditLog(row: AdminAuditLogRow): AdminAuditLogDTO {
  return {
    id: row.id,
    actorId: row.actorId,
    actor: row.actor
      ? {
          id: row.actor.id,
          fullName: row.actor.fullName,
          email: row.actor.email,
          role: row.actor.role,
          accountStatus: row.actor.accountStatus,
        }
      : null,
    entityType: row.entityType,
    entityId: row.entityId,
    action: row.action,
    oldData: row.oldData,
    newData: row.newData,
    createdAt: row.createdAt.toISOString(),
  };
}

export const AdminService = {
  async listUsers(query: ListAdminUsersQuery): Promise<ListAdminUsersResponseDTO> {
    const { rows, total } = await AdminRepository.listUsers(query);
    return {
      items: rows.map(mapAdminUserSummary),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  },

  async getUserDetail(userId: string): Promise<AdminUserDetailResponseDTO> {
    const user = await AdminRepository.findUserById(userId);
    if (!user) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
    }

    const [stats, latestLandlordApplicationId] = await Promise.all([
      AdminRepository.getUserOverviewStats(userId),
      AdminRepository.findLatestLandlordApplicationId(userId),
    ]);
    return {
      user: mapAdminUser(user),
      stats,
      latestLandlordApplicationId,
    };
  },

  async lockUser(
    userId: string,
    input: LockAdminUserInput,
    actor: CurrentUser,
    now: Date = new Date(),
    disconnectSockets: (targetUserId: string) => void = disconnectUserSockets,
  ): Promise<LockAdminUserResponseDTO> {
    if (userId.toLowerCase() === actor.id.toLowerCase()) {
      throw new ApiError(
        422,
        'CANNOT_LOCK_SELF',
        'Không thể tự khóa tài khoản của chính mình',
      );
    }

    const result = await AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockUserRowForUpdate(tx, userId);

      const targetUser = await AdminRepository.findUserById(userId, tx);
      if (!targetUser) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
      }

      if (targetUser.role === 'ADMIN') {
        throw new ApiError(
          403,
          'CANNOT_LOCK_ADMIN',
          'Không thể khóa tài khoản quản trị viên',
        );
      }

      if (targetUser.accountStatus === 'LOCKED') {
        throw new ApiError(
          409,
          'USER_ALREADY_LOCKED',
          'Tài khoản đã bị khóa trước đó',
        );
      }

      if (targetUser.accountStatus === 'DELETED') {
        throw new ApiError(
          409,
          'ACCOUNT_DELETED',
          'Tài khoản đã được xóa ẩn danh, không thể khóa',
        );
      }

      const updatedUser = await AdminRepository.updateUserAccountStatus(
        tx,
        userId,
        'LOCKED',
        { incrementTokenVersion: true },
      );
      const revokedSessionsCount =
        await AdminRepository.revokeActiveRefreshSessions(tx, userId, now);

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.USER,
        entityId: userId,
        action: AUDIT_ACTION.USER_LOCKED,
        oldData: { accountStatus: targetUser.accountStatus },
        newData: {
          accountStatus: 'LOCKED',
          reason: input.reason,
          revokedSessionsCount,
        },
      });

      await AdminRepository.createNotification(tx, {
        recipientId: userId,
        title: 'Tài khoản của bạn đã bị khóa',
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ACCOUNT_LOCKED,
        payload: {
          content: `Tài khoản của bạn đã bị quản trị viên khóa. Lý do: ${input.reason}`,
          relatedEntityType: AUDIT_ENTITY_TYPE.USER,
          relatedEntityId: userId,
          reason: input.reason,
        },
      });

      return {
        user: mapAdminUser(updatedUser),
        revokedSessionsCount,
      };
    });

    disconnectSockets(userId);
    return result;
  },

  async unlockUser(
    userId: string,
    input: UnlockAdminUserInput,
    actor: CurrentUser,
  ): Promise<UnlockAdminUserResponseDTO> {
    return AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockUserRowForUpdate(tx, userId);

      const targetUser = await AdminRepository.findUserById(userId, tx);
      if (!targetUser) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
      }

      if (targetUser.accountStatus !== 'LOCKED') {
        throw new ApiError(
          409,
          'USER_NOT_LOCKED',
          'Tài khoản hiện không ở trạng thái bị khóa',
        );
      }

      const updatedUser = await AdminRepository.updateUserAccountStatus(
        tx,
        userId,
        'ACTIVE',
      );

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.USER,
        entityId: userId,
        action: AUDIT_ACTION.USER_UNLOCKED,
        oldData: { accountStatus: 'LOCKED' },
        newData: {
          accountStatus: 'ACTIVE',
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });

      await AdminRepository.createNotification(tx, {
        recipientId: userId,
        title: 'Tài khoản của bạn đã được mở khóa',
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ACCOUNT_UNLOCKED,
        payload: {
          content: input.reason
            ? `Tài khoản của bạn đã được mở khóa. Ghi chú: ${input.reason}`
            : 'Tài khoản của bạn đã được quản trị viên mở khóa.',
          relatedEntityType: AUDIT_ENTITY_TYPE.USER,
          relatedEntityId: userId,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });

      return {
        user: mapAdminUser(updatedUser),
      };
    });
  },

  async warnUser(
    userId: string,
    input: WarnAdminUserInput,
    actor: CurrentUser,
  ): Promise<WarnAdminUserResponseDTO> {
    return AdminRepository.runInTransaction(async (tx) => {
      const targetUser = await AdminRepository.findUserById(userId, tx);
      if (!targetUser) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
      }

      if (input.relatedComplaintId) {
        const exists = await AdminRepository.complaintExists(
          tx,
          input.relatedComplaintId,
        );
        if (!exists) {
          throw new ApiError(
            404,
            'NOT_FOUND',
            'Không tìm thấy khiếu nại liên quan',
          );
        }
      }

      const auditData = {
        message: input.message,
        ...(input.relatedComplaintId
          ? { relatedComplaintId: input.relatedComplaintId }
          : {}),
      };

      const notification = await AdminRepository.createNotification(tx, {
        recipientId: userId,
        title: 'Cảnh báo từ quản trị viên',
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ADMIN_WARNING,
        payload: {
          content: input.message,
          relatedEntityType: input.relatedComplaintId
            ? AUDIT_ENTITY_TYPE.COMPLAINT
            : AUDIT_ENTITY_TYPE.USER,
          relatedEntityId: input.relatedComplaintId ?? userId,
          ...auditData,
        },
      });

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.USER,
        entityId: userId,
        action: AUDIT_ACTION.USER_WARNED,
        oldData: null,
        newData: auditData,
      });

      return {
        notification: mapAdminNotification(notification),
        userId,
        message: input.message,
        relatedComplaintId: input.relatedComplaintId ?? null,
      };
    });
  },

  async listRooms(query: ListAdminRoomsQuery): Promise<ListAdminRoomsResponseDTO> {
    const { rows, total } = await AdminRepository.listRooms(query);
    return {
      items: rows.map(mapAdminRoomListItem),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  },

  async getRoomDetail(roomId: string): Promise<AdminRoomDetailDTO> {
    const found = await AdminRepository.findRoomDetailById(roomId);
    if (!found) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng');
    }
    return mapAdminRoomDetail(found.row, found.activeComplaintsCount);
  },

  async lockRoom(
    roomId: string,
    input: LockAdminRoomInput,
    actor: CurrentUser,
    now: Date = new Date(),
  ): Promise<AdminRoomModerationResponseDTO> {
    return AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockRoomRowForUpdate(tx, roomId);

      const room = await AdminRepository.findRoomById(roomId, tx);
      if (!room) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng');
      }

      if (room.adminLocked) {
        throw new ApiError(
          409,
          'ROOM_ALREADY_LOCKED',
          'Phòng đã bị quản trị viên khóa trước đó',
        );
      }

      const updatedRoom = await AdminRepository.updateRoomAdminLock(tx, roomId, {
        adminLocked: true,
        adminLockReason: input.reason,
        adminLockedAt: now,
      });

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.ROOM,
        entityId: roomId,
        action: AUDIT_ACTION.ROOM_ADMIN_LOCKED,
        oldData: {
          adminLocked: false,
          adminLockReason: room.adminLockReason,
          adminLockedAt: room.adminLockedAt ? room.adminLockedAt.toISOString() : null,
        },
        newData: {
          adminLocked: true,
          adminLockReason: input.reason,
          adminLockedAt: now.toISOString(),
        },
      });

      await AdminRepository.createNotification(tx, {
        recipientId: room.property.landlordId,
        title: `Phòng ${room.roomCode} đã bị quản trị viên khóa`,
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ROOM_ADMIN_LOCKED,
        payload: {
          content: `Phòng ${room.roomCode} thuộc khu trọ ${room.property.name} đã bị khóa. Lý do: ${input.reason}`,
          relatedEntityType: AUDIT_ENTITY_TYPE.ROOM,
          relatedEntityId: roomId,
          roomId,
          propertyId: room.property.id,
          reason: input.reason,
        },
      });

      return {
        room: mapAdminRoom(updatedRoom),
      };
    });
  },

  async unlockRoom(
    roomId: string,
    input: UnlockAdminRoomInput,
    actor: CurrentUser,
  ): Promise<AdminRoomModerationResponseDTO> {
    return AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockRoomRowForUpdate(tx, roomId);

      const room = await AdminRepository.findRoomById(roomId, tx);
      if (!room) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng');
      }

      if (!room.adminLocked) {
        throw new ApiError(
          409,
          'ROOM_NOT_LOCKED',
          'Phòng hiện không ở trạng thái bị quản trị viên khóa',
        );
      }

      const updatedRoom = await AdminRepository.updateRoomAdminLock(tx, roomId, {
        adminLocked: false,
        adminLockReason: null,
        adminLockedAt: null,
      });

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.ROOM,
        entityId: roomId,
        action: AUDIT_ACTION.ROOM_ADMIN_UNLOCKED,
        oldData: {
          adminLocked: true,
          adminLockReason: room.adminLockReason,
          adminLockedAt: room.adminLockedAt ? room.adminLockedAt.toISOString() : null,
        },
        newData: {
          adminLocked: false,
          adminLockReason: null,
          adminLockedAt: null,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });

      await AdminRepository.createNotification(tx, {
        recipientId: room.property.landlordId,
        title: `Phòng ${room.roomCode} đã được mở khóa`,
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ROOM_ADMIN_UNLOCKED,
        payload: {
          content: input.reason
            ? `Phòng ${room.roomCode} thuộc khu trọ ${room.property.name} đã được mở khóa. Ghi chú: ${input.reason}`
            : `Phòng ${room.roomCode} thuộc khu trọ ${room.property.name} đã được quản trị viên mở khóa.`,
          relatedEntityType: AUDIT_ENTITY_TYPE.ROOM,
          relatedEntityId: roomId,
          roomId,
          propertyId: room.property.id,
          ...(input.reason ? { reason: input.reason } : {}),
        },
      });

      return {
        room: mapAdminRoom(updatedRoom),
      };
    });
  },

  async listAuditLogs(
    query: ListAdminAuditLogsQuery,
  ): Promise<ListAdminAuditLogsResponseDTO> {
    const { rows, total } = await AdminRepository.listAuditLogs(query);
    return {
      items: rows.map(mapAdminAuditLog),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  },

  async getAuditLogDetail(logId: string): Promise<AdminAuditLogDTO> {
    const log = await AdminRepository.findAuditLogById(logId);
    if (!log) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy bản ghi nhật ký');
    }
    return mapAdminAuditLog(log);
  },
};
