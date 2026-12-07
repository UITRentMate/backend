import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
} from '../../common/constants/admin-complaint.constants';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { prisma } from '../../infrastructure/database/prisma';
import { AdminRepository } from './admin.repository';
import type {
  AdminNotificationDTO,
  AdminNotificationRow,
  AdminUserDTO,
  AdminUserDetailResponseDTO,
  AdminUserRow,
  ListAdminUsersQuery,
  ListAdminUsersResponseDTO,
  LockAdminUserInput,
  LockAdminUserResponseDTO,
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
    idCardNumber: row.idCardNumber,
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

export const AdminService = {
  async listUsers(query: ListAdminUsersQuery): Promise<ListAdminUsersResponseDTO> {
    const { rows, total } = await AdminRepository.listUsers(query);
    return {
      items: rows.map(mapAdminUser),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  },

  async getUserDetail(userId: string): Promise<AdminUserDetailResponseDTO> {
    const user = await AdminRepository.findUserById(prisma, userId);
    if (!user) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
    }

    const stats = await AdminRepository.getUserOverviewStats(prisma, userId);
    return {
      user: mapAdminUser(user),
      stats,
    };
  },

  async lockUser(
    userId: string,
    input: LockAdminUserInput,
    actor: CurrentUser,
    now: Date = new Date(),
  ): Promise<LockAdminUserResponseDTO> {
    if (userId.toLowerCase() === actor.id.toLowerCase()) {
      throw new ApiError(
        422,
        'CANNOT_LOCK_SELF',
        'Không thể tự khóa tài khoản của chính mình',
      );
    }

    return AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockUserRowForUpdate(tx, userId);

      const targetUser = await AdminRepository.findUserById(tx, userId);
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

      const updatedUser = await AdminRepository.updateUserAccountStatus(
        tx,
        userId,
        'LOCKED',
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
        payload: { reason: input.reason },
      });

      return {
        user: mapAdminUser(updatedUser),
        revokedSessionsCount,
      };
    });
  },

  async unlockUser(
    userId: string,
    input: UnlockAdminUserInput,
    actor: CurrentUser,
  ): Promise<UnlockAdminUserResponseDTO> {
    return AdminRepository.runInTransaction(async (tx) => {
      await AdminRepository.lockUserRowForUpdate(tx, userId);

      const targetUser = await AdminRepository.findUserById(tx, userId);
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
        payload: input.reason ? { reason: input.reason } : {},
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
      const targetUser = await AdminRepository.findUserById(tx, userId);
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

      const payloadData = {
        message: input.message,
        ...(input.relatedComplaintId
          ? { relatedComplaintId: input.relatedComplaintId }
          : {}),
      };

      const notification = await AdminRepository.createNotification(tx, {
        recipientId: userId,
        title: 'Cảnh báo từ quản trị viên',
        eventType: ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.ADMIN_WARNING,
        payload: payloadData,
      });

      await AdminRepository.createAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.USER,
        entityId: userId,
        action: AUDIT_ACTION.USER_WARNED,
        oldData: null,
        newData: payloadData,
      });

      return {
        notification: mapAdminNotification(notification),
        userId,
        message: input.message,
        relatedComplaintId: input.relatedComplaintId ?? null,
      };
    });
  },
};
