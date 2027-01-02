import { randomBytes } from 'node:crypto';
import bcrypt from 'bcrypt';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog as defaultRecordAuditLog } from '../../common/utils/audit-log.util';
import { decryptIdCardNumber as defaultDecryptIdCardNumber } from '../../common/utils/pii-crypto.util';
import { getRetentionConfig as defaultGetRetentionConfig } from '../../config/env';
import { prisma } from '../../infrastructure/database/prisma';
import { disconnectUserSockets as defaultDisconnectUserSockets } from '../../infrastructure/socket/socket.server';
import { mediaService } from '../media/media.service';
import {
  EXPORT_COLLECTION_LIMIT,
  UsersPrivacyRepository,
  type UsersPrivacyDbClient,
} from './users-privacy.repository';

export interface UsersPrivacyDeps {
  db?: UsersPrivacyDbClient;
  recordAuditLog?: typeof defaultRecordAuditLog;
  decryptIdCardNumber?: typeof defaultDecryptIdCardNumber;
  disconnectUserSockets?: typeof defaultDisconnectUserSockets;
  deleteResource?: (publicIdOrRef: string) => Promise<boolean>;
  getRetentionConfig?: typeof defaultGetRetentionConfig;
  now?: () => Date;
}

const ANONYMIZE_BCRYPT_ROUNDS = 12;

function capCollection<T>(rows: T[], limit = EXPORT_COLLECTION_LIMIT): {
  items: T[];
  truncated: boolean;
} {
  if (rows.length > limit) {
    return { items: rows.slice(0, limit), truncated: true };
  }
  return { items: rows, truncated: false };
}

function collectNonEmptyRefs(values: Array<string | null | undefined>): string[] {
  const refs: string[] = [];
  for (const raw of values) {
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (trimmed.length > 0) {
        refs.push(trimmed);
      }
    }
  }
  return refs;
}

/**
 * Xuất dữ liệu cá nhân theo NĐ 13/2023/NĐ-CP (GET /api/v1/users/me/export).
 * Ghi AuditLog USER_DATA_EXPORTED fail-closed trước khi trả dữ liệu.
 */
export async function exportMyData(userId: string, deps: UsersPrivacyDeps = {}) {
  const db = deps.db ?? prisma;
  const audit = deps.recordAuditLog ?? defaultRecordAuditLog;
  const decrypt = deps.decryptIdCardNumber ?? defaultDecryptIdCardNumber;
  const retentionConfig = (deps.getRetentionConfig ?? defaultGetRetentionConfig)();
  const now = (deps.now ?? (() => new Date()))();

  const [
    user,
    rawLandlordApplications,
    rawContracts,
    rawInvoices,
    rawViewingAppointments,
    rawComplaints,
    rawAiMessages,
  ] = await Promise.all([
    UsersPrivacyRepository.findExportUser(db, userId),
    UsersPrivacyRepository.findExportLandlordApplications(db, userId),
    UsersPrivacyRepository.findExportContracts(db, userId),
    UsersPrivacyRepository.findExportInvoices(db, userId),
    UsersPrivacyRepository.findExportViewingAppointments(db, userId),
    UsersPrivacyRepository.findExportComplaints(db, userId),
    UsersPrivacyRepository.findExportAiMessages(db, userId),
  ]);

  if (!user) {
    throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
  }

  const landlordAppsCapped = capCollection(rawLandlordApplications);
  const contractsCapped = capCollection(rawContracts);
  const invoicesCapped = capCollection(rawInvoices);
  const viewingsCapped = capCollection(rawViewingAppointments);
  const complaintsCapped = capCollection(rawComplaints);
  const aiMessagesCapped = capCollection(rawAiMessages);

  const truncated = {
    landlordApplications: landlordAppsCapped.truncated,
    contracts: contractsCapped.truncated,
    invoices: invoicesCapped.truncated,
    viewingAppointments: viewingsCapped.truncated,
    complaints: complaintsCapped.truncated,
    aiMessages: aiMessagesCapped.truncated,
  };

  const counts = {
    landlordApplications: landlordAppsCapped.items.length,
    contracts: contractsCapped.items.length,
    invoices: invoicesCapped.items.length,
    viewingAppointments: viewingsCapped.items.length,
    complaints: complaintsCapped.items.length,
    aiMessages: aiMessagesCapped.items.length,
  };

  // Fail-closed: ghi audit log thành công trước khi trả dữ liệu xuất
  await audit(db as Parameters<typeof defaultRecordAuditLog>[0], {
    actorId: userId,
    entityType: 'USER',
    entityId: userId,
    action: 'USER_DATA_EXPORTED',
    oldData: null,
    newData: { counts, truncated },
  });

  const profile = {
    id: user.id,
    fullName: user.fullName,
    email: user.email,
    phone: user.phone,
    role: user.role,
    accountStatus: user.accountStatus,
    avatarUrl: user.avatarUrl,
    dateOfBirth: user.dateOfBirth,
    address: user.address,
    idCardNumber: decrypt(user.idCardNumber),
    idCardIssuedDate: user.idCardIssuedDate,
    idCardIssuedPlace: user.idCardIssuedPlace,
    hasBadDebt: user.hasBadDebt,
    termsAcceptedAt: user.termsAcceptedAt,
    privacyConsentVersion: user.privacyConsentVersion,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };

  const landlordApplications = landlordAppsCapped.items.map((app) => ({
    id: app.id,
    status: app.status,
    rejectionReason: app.rejectionReason,
    submittedAt: app.submittedAt,
    reviewedAt: app.reviewedAt,
    kycConsentAt: app.kycConsentAt,
    kycConsentVersion: app.kycConsentVersion,
    documentsDeletedAt: app.documentsDeletedAt,
    hasDocuments:
      app.documentsDeletedAt === null &&
      collectNonEmptyRefs([app.cccdFrontUrl, app.cccdBackUrl, app.ownershipProofUrl]).length > 0,
  }));

  const contracts = contractsCapped.items.map((c) => ({
    id: c.id,
    startDate: c.startDate,
    endDate: c.endDate,
    status: c.status,
    pendingMoveout: c.pendingMoveout,
    rentSnapshot: c.rentSnapshot,
    depositSnapshot: c.depositSnapshot,
    electricityRate: c.electricityRate,
    waterRate: c.waterRate,
    depositCarried: c.depositCarried,
    acceptedAt: c.acceptedAt,
    activatedAt: c.activatedAt,
    room: c.room
      ? {
          roomCode: c.room.roomCode,
          property: c.room.property ? { name: c.room.property.name } : null,
        }
      : null,
  }));

  return {
    exportedAt: now.toISOString(),
    policyVersion: retentionConfig.policyVersion,
    profile,
    landlordApplications,
    contracts,
    invoices: invoicesCapped.items,
    viewingAppointments: viewingsCapped.items,
    complaints: complaintsCapped.items,
    aiMessages: aiMessagesCapped.items,
    truncated,
  };
}

/**
 * Xóa/ẩn danh tài khoản cá nhân theo NĐ 13/2023/NĐ-CP (DELETE /api/v1/users/me).
 * Thực hiện khóa hàng FOR UPDATE, xác thực mật khẩu, kiểm tra các guard 409, ẩn danh PII,
 * ẩn/lưu trữ tài sản chủ trọ, xóa toàn bộ tài liệu KYC (PENDING/APPROVED/REJECTED),
 * ghi AuditLog và dọn tài nguyên Cloudinary/socket sau khi commit.
 */
export async function anonymizeMyAccount(
  userId: string,
  currentPassword: string,
  deps: UsersPrivacyDeps = {},
): Promise<{ anonymized: true }> {
  const db = deps.db ?? prisma;
  const audit = deps.recordAuditLog ?? defaultRecordAuditLog;
  const disconnect = deps.disconnectUserSockets ?? defaultDisconnectUserSockets;
  const deleteResource = deps.deleteResource ?? ((ref: string) => mediaService.deleteResource(ref));
  const now = (deps.now ?? (() => new Date()))();

  const cleanupRefs: string[] = [];

  await db.$transaction(async (tx) => {
    const locked = await UsersPrivacyRepository.lockUserForUpdate(tx, userId);
    if (!locked) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
    }

    const user = await UsersPrivacyRepository.findUserForAnonymize(tx, userId);
    if (!user) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy người dùng');
    }

    if (user.accountStatus === 'LOCKED') {
      throw new ApiError(403, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khóa');
    }
    if (user.accountStatus === 'DELETED') {
      throw new ApiError(403, 'ACCOUNT_DELETED', 'Tài khoản đã bị xóa');
    }

    const passwordMatches = await bcrypt.compare(currentPassword, user.passwordHash);
    if (!passwordMatches) {
      throw new ApiError(401, 'INVALID_PASSWORD', 'Mật khẩu hiện tại không chính xác');
    }

    if (user.hasBadDebt) {
      throw new ApiError(
        409,
        'ACCOUNT_HAS_BAD_DEBT',
        'Tài khoản đang có nợ xấu, không thể xóa',
      );
    }

    const liveContractCount = await UsersPrivacyRepository.countBlockingContracts(tx, userId);
    if (liveContractCount > 0) {
      throw new ApiError(
        409,
        'ACTIVE_CONTRACT_BLOCKS_DELETION',
        'Không thể xóa tài khoản khi vẫn còn hợp đồng đang hoạt động',
      );
    }

    const unpaidInvoiceCount = await UsersPrivacyRepository.countOpenDebtInvoices(tx, userId);
    if (unpaidInvoiceCount > 0) {
      throw new ApiError(
        409,
        'UNPAID_INVOICE_BLOCKS_DELETION',
        'Không thể xóa tài khoản khi vẫn còn hóa đơn chưa thanh toán',
      );
    }

    if (user.role === 'ADMIN') {
      const otherActiveAdmins = await UsersPrivacyRepository.countOtherActiveAdmins(tx, userId);
      if (otherActiveAdmins === 0) {
        throw new ApiError(
          409,
          'LAST_ADMIN_BLOCKS_DELETION',
          'Không thể xóa tài khoản quản trị viên hoạt động cuối cùng',
        );
      }
    }

    if (user.avatarCloudinaryPublicId) {
      cleanupRefs.push(user.avatarCloudinaryPublicId);
    }

    const shortTag = userId.replace(/-/g, '').slice(0, 12);
    const anonymizedEmail = `deleted-${shortTag}@deleted.rentmate.invalid`;
    const anonymizedPhone = `DEL-${shortTag}`;
    const randomPasswordHash = await bcrypt.hash(
      randomBytes(32).toString('hex'),
      ANONYMIZE_BCRYPT_ROUNDS,
    );

    await UsersPrivacyRepository.anonymizeUserRow(
      tx,
      userId,
      anonymizedEmail,
      anonymizedPhone,
      randomPasswordHash,
    );

    await UsersPrivacyRepository.deleteEphemeralUserData(tx, userId);
    await UsersPrivacyRepository.pauseAndScrubRoommateProfile(tx, userId);
    const { archivedPropertiesCount } = await UsersPrivacyRepository.archiveLandlordAssets(
      tx,
      userId,
    );

    const kycApps = await UsersPrivacyRepository.findAllUnpurgedKycApplications(tx, userId);
    for (const app of kycApps) {
      cleanupRefs.push(
        ...collectNonEmptyRefs([app.cccdFrontUrl, app.cccdBackUrl, app.ownershipProofUrl]),
      );
    }
    const purgedKycApplicationsCount = await UsersPrivacyRepository.purgeKycApplications(
      tx,
      kycApps.map((app) => app.id),
      now,
    );

    await audit(tx, {
      actorId: userId,
      entityType: 'USER',
      entityId: userId,
      action: 'USER_ACCOUNT_ANONYMIZED',
      oldData: null,
      newData: {
        accountStatus: 'DELETED',
        purgedKycApplicationsCount,
        archivedPropertiesCount,
      },
    });
  });

  // Post-commit: ngắt kết nối socket & xóa tài nguyên Cloudinary best-effort
  disconnect(userId);

  let failedCount = 0;
  for (const ref of cleanupRefs) {
    try {
      const deleted = await deleteResource(ref);
      if (!deleted) {
        failedCount += 1;
      }
    } catch {
      failedCount += 1;
    }
  }
  if (failedCount > 0) {
    console.warn(
      JSON.stringify({
        scope: 'privacy',
        action: 'post_delete_media_cleanup',
        failedCount,
      }),
    );
  }

  return { anonymized: true };
}
