import {
  LANDLORD_APPLICATION_STATUS,
  NOTIFICATION_EVENT_TYPE,
} from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import {
  buildLandlordVerificationPublicId,
  type LandlordVerificationDocType,
} from '../../common/utils/cloudinary.util';
import {
  createNotification,
  createNotificationsBatch,
} from '../../common/utils/notification.util';
import { getRetentionConfig } from '../../config/env';
import { prisma } from '../../infrastructure/database/prisma';
import { mediaService } from '../media/media.service';
import {
  countVerificationDocuments,
  toAdminLandlordVerificationDTO,
  toAdminLandlordVerificationListItemDTO,
  toLandlordVerificationDTO,
} from './landlord-verification.mapper';
import { LandlordVerificationRepository } from './landlord-verification.repository';
import type {
  AdminLandlordVerificationDTO,
  AdminLandlordVerificationListDTO,
  AdminLandlordVerificationListQuery,
  ApplicantEligibilityRecord,
  LandlordVerificationDTO,
  LandlordVerificationHistoryDTO,
  UploadedVerificationFiles,
} from './landlord-verification.types';

function assertEligibleApplicant(
  user: ApplicantEligibilityRecord | null,
): asserts user is ApplicantEligibilityRecord {
  if (!user) {
    throw new ApiError(
      401,
      'UNAUTHORIZED',
      'Tài khoản không tồn tại hoặc phiên đăng nhập không hợp lệ',
    );
  }
  if (user.accountStatus !== 'ACTIVE') {
    throw new ApiError(403, 'ACCOUNT_LOCKED', 'Tài khoản đã bị khóa hoặc chưa kích hoạt');
  }
  if (user.role === 'LANDLORD') {
    throw new ApiError(409, 'ALREADY_LANDLORD', 'Tài khoản của bạn đã là Chủ trọ');
  }
  if (user.role !== 'TENANT') {
    throw new ApiError(
      403,
      'FORBIDDEN',
      'Chỉ người thuê mới được nộp hồ sơ xác minh Chủ trọ',
    );
  }
}

const PENDING_APPLICATION_CONSTRAINT_TARGETS = [
  'uq_landlord_applications_pending_user',
  'user_id',
  'userid',
] as const;

function matchesPendingApplicationTarget(value: string): boolean {
  const normalized = value.toLowerCase();
  return PENDING_APPLICATION_CONSTRAINT_TARGETS.some((target) => normalized.includes(target));
}

function isPendingApplicationUniqueViolation(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error) || error.code !== 'P2002') {
    return false;
  }

  const meta =
    'meta' in error && error.meta && typeof error.meta === 'object'
      ? (error.meta as Record<string, unknown>)
      : undefined;
  const target = meta?.target;

  if (typeof target === 'string' && target.trim().length > 0) {
    return matchesPendingApplicationTarget(target);
  }

  if (Array.isArray(target) && target.length > 0) {
    return target.some(
      (entry) => typeof entry === 'string' && matchesPendingApplicationTarget(entry),
    );
  }

  const message = 'message' in error && typeof error.message === 'string' ? error.message : '';
  const driverAdapterError =
    meta?.driverAdapterError && typeof meta.driverAdapterError === 'object'
      ? JSON.stringify(meta.driverAdapterError)
      : '';
  const diagnosticText = `${message} ${driverAdapterError}`.trim();

  if (matchesPendingApplicationTarget(diagnosticText)) {
    return true;
  }

  // If Prisma omitted meta.target, only fall back to true when no other constraint/field is named
  const hasOtherNamedConstraint =
    /unique constraint failed on the (?:fields|constraint):\s*\(?[`"']?[\w-]+/i.test(
      diagnosticText,
    ) || /violates unique constraint\s+["'][^"']+["']/i.test(diagnosticText);

  return !hasOtherNamedConstraint;
}

async function rollbackCloudinaryAssets(publicIds: readonly string[]): Promise<void> {
  if (publicIds.length === 0) {
    return;
  }

  const results = await Promise.allSettled(
    publicIds.map(async (publicId) => {
      const deleted = await mediaService.deleteResource(publicId, { type: 'authenticated' });
      if (!deleted) {
        console.warn(
          `[LandlordVerificationService] Failed to rollback Cloudinary asset ${publicId}`,
        );
      }
    }),
  );

  for (const [index, result] of results.entries()) {
    if (result.status === 'rejected') {
      console.warn(
        `[LandlordVerificationService] Error rolling back Cloudinary asset ${publicIds[index]}:`,
        result.reason,
      );
    }
  }
}

export class LandlordVerificationService {
  /**
   * Nộp hồ sơ xác minh Chủ trọ (LAND-01):
   * - Pre-check điều kiện người nộp & hồ sơ PENDING trước khi upload lên Cloudinary.
   * - Upload 3 ảnh giấy tờ không crop phá hủy để giữ nguyên độ rõ nét pháp lý.
   * - Rollback xóa toàn bộ ảnh đã upload nếu upload dở dang hoặc DB transaction thất bại.
   */
  public static async submitLandlordVerification(
    userId: string,
    files: UploadedVerificationFiles,
  ): Promise<LandlordVerificationDTO> {
    const applicant = await LandlordVerificationRepository.findApplicantById(userId);
    assertEligibleApplicant(applicant);

    const hasPending = await LandlordVerificationRepository.hasPendingApplication(userId);
    if (hasPending) {
      throw new ApiError(
        409,
        'VERIFICATION_ALREADY_PENDING',
        'Bạn đang có một hồ sơ xác minh Chủ trọ chờ duyệt',
      );
    }

    const uploadedPublicIds: string[] = [];
    const uploadedUrls: Partial<Record<keyof UploadedVerificationFiles, string>> = {};

    const uploadQueue: ReadonlyArray<{
      field: keyof UploadedVerificationFiles;
      docType: LandlordVerificationDocType;
      buffer: Buffer;
    }> = [
      { field: 'cccdFront', docType: 'cccd_front', buffer: files.cccdFront.buffer },
      { field: 'cccdBack', docType: 'cccd_back', buffer: files.cccdBack.buffer },
      { field: 'ownershipProof', docType: 'ownership_proof', buffer: files.ownershipProof.buffer },
    ];

    try {
      for (const item of uploadQueue) {
        const publicId = buildLandlordVerificationPublicId(userId, item.docType);
        const result = await mediaService.uploadStream(item.buffer, { publicId, preset: 'kyc' });
        uploadedPublicIds.push(result.publicId);
        uploadedUrls[item.field] = result.assetRef;
      }
    } catch (uploadError) {
      await rollbackCloudinaryAssets(uploadedPublicIds);
      throw uploadError;
    }

    try {
      const created = await prisma.$transaction(async (tx) => {
        const lockedApplicant = await LandlordVerificationRepository.lockApplicantForUpdate(
          tx,
          userId,
        );
        assertEligibleApplicant(lockedApplicant);

        const pendingInTx = await LandlordVerificationRepository.hasPendingApplication(userId, tx);
        if (pendingInTx) {
          throw new ApiError(
            409,
            'VERIFICATION_ALREADY_PENDING',
            'Bạn đang có một hồ sơ xác minh Chủ trọ chờ duyệt',
          );
        }

        const createdApp = await LandlordVerificationRepository.createApplicationInTx(tx, {
          userId,
          cccdFrontUrl: uploadedUrls.cccdFront!,
          cccdBackUrl: uploadedUrls.cccdBack!,
          ownershipProofUrl: uploadedUrls.ownershipProof!,
          kycConsentAt: new Date(),
          kycConsentVersion: getRetentionConfig().policyVersion,
        });

        const adminIds = await LandlordVerificationRepository.findActiveAdminIdsInTx(tx);
        if (adminIds.length > 0) {
          await createNotificationsBatch(
            tx,
            adminIds.map((recipientId) => ({
              recipientId,
              title: 'Hồ sơ xác minh chủ trọ mới chờ duyệt',
              eventType: NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_SUBMITTED,
              payload: {
                content: 'Có hồ sơ xác minh chủ trọ mới cần thẩm định.',
                actionUrl: `/admin/landlord-kyc/${createdApp.id}`,
              },
            })),
          );
        }

        return createdApp;
      });

      return toLandlordVerificationDTO(created);
    } catch (dbError) {
      await rollbackCloudinaryAssets(uploadedPublicIds);

      if (isPendingApplicationUniqueViolation(dbError)) {
        throw new ApiError(
          409,
          'VERIFICATION_ALREADY_PENDING',
          'Bạn đang có một hồ sơ xác minh Chủ trọ chờ duyệt',
        );
      }

      throw dbError;
    }
  }

  /**
   * Lấy lịch sử hồ sơ xác minh Chủ trọ của người dùng hiện tại, mới nhất lên đầu (LAND-02).
   */
  public static async getMyLandlordVerifications(
    userId: string,
  ): Promise<LandlordVerificationHistoryDTO> {
    const records = await LandlordVerificationRepository.findApplicationsByUserId(userId);
    return {
      items: records.map(toLandlordVerificationDTO),
    };
  }

  /**
   * Admin lấy danh sách hồ sơ xác minh Chủ trọ có lọc trạng thái và phân trang (LAND-04).
   */
  public static async listAdminLandlordVerifications(
    query: AdminLandlordVerificationListQuery,
  ): Promise<AdminLandlordVerificationListDTO> {
    const { items, total } = await LandlordVerificationRepository.findAdminApplications(query);
    return {
      items: items.map(toAdminLandlordVerificationListItemDTO),
      pagination: {
        page: query.page,
        limit: query.limit,
        total,
        totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
      },
    };
  }

  /**
   * Admin xem chi tiết một hồ sơ xác minh Chủ trọ (LAND-05).
   * Ghi audit log fail-closed trước khi trả về URL tài liệu KYC nhạy cảm.
   */
  public static async getAdminLandlordVerificationDetail(
    applicationId: string,
    adminId: string,
  ): Promise<AdminLandlordVerificationDTO> {
    const record = await LandlordVerificationRepository.findAdminApplicationById(applicationId);
    if (!record) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
    }

    await recordAuditLog(prisma, {
      actorId: adminId,
      entityType: 'LandlordApplication',
      entityId: record.id,
      action: 'LANDLORD_VERIFICATION_VIEWED',
      oldData: null,
      newData: {
        applicationId: record.id,
        applicantUserId: record.userId,
        status: record.status,
        documentCount: countVerificationDocuments(record),
      },
    });

    return toAdminLandlordVerificationDTO(record);
  }

  /**
   * Admin phê duyệt hồ sơ xác minh Chủ trọ và nâng quyền user lên LANDLORD (LAND-06).
   */
  public static async approveLandlordVerification(
    applicationId: string,
    adminId: string,
  ): Promise<AdminLandlordVerificationDTO> {
    return prisma.$transaction(async (tx) => {
      const lockedApp = await LandlordVerificationRepository.lockApplicationForUpdate(
        tx,
        applicationId,
      );
      if (!lockedApp) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
      }
      if (lockedApp.status !== LANDLORD_APPLICATION_STATUS.PENDING) {
        throw new ApiError(
          409,
          'INVALID_APPLICATION_STATUS',
          'Hồ sơ xác minh đã được xử lý trước đó',
        );
      }

      const lockedUser = await LandlordVerificationRepository.lockApplicantForUpdate(
        tx,
        lockedApp.userId,
      );
      if (!lockedUser || lockedUser.role !== 'TENANT' || lockedUser.accountStatus !== 'ACTIVE') {
        throw new ApiError(
          409,
          'APPLICANT_NOT_ELIGIBLE',
          'Tài khoản người nộp không còn là người thuê đang hoạt động nên không thể phê duyệt',
        );
      }

      const now = new Date();
      const updatedCount = await LandlordVerificationRepository.markApplicationApprovedInTx(tx, {
        applicationId,
        reviewerId: adminId,
        reviewedAt: now,
      });
      if (updatedCount !== 1) {
        throw new ApiError(
          409,
          'INVALID_APPLICATION_STATUS',
          'Hồ sơ xác minh đã được xử lý trước đó',
        );
      }

      await LandlordVerificationRepository.upgradeUserToLandlordInTx(tx, lockedApp.userId);

      await recordAuditLog(tx, {
        actorId: adminId,
        entityType: 'LandlordApplication',
        entityId: applicationId,
        action: 'LANDLORD_VERIFICATION_APPROVED',
        oldData: {
          status: LANDLORD_APPLICATION_STATUS.PENDING,
          userRole: lockedUser.role,
        },
        newData: {
          status: LANDLORD_APPLICATION_STATUS.APPROVED,
          userRole: 'LANDLORD',
          applicantId: lockedApp.userId,
          reviewedAt: now.toISOString(),
        },
      });

      await createNotification(tx, {
        recipientId: lockedApp.userId,
        title: 'Hồ sơ xác minh Chủ trọ đã được phê duyệt',
        eventType: NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_APPROVED,
        payload: {
          content:
            'Chúc mừng! Tài khoản của bạn đã được nâng quyền lên Chủ trọ và có thể tạo khu trọ ngay bây giờ.',
          actionUrl: '/landlord/properties',
          relatedEntityType: 'LandlordApplication',
          relatedEntityId: applicationId,
          applicationId,
        },
      });

      const updated = await LandlordVerificationRepository.findAdminApplicationById(
        applicationId,
        tx,
      );
      if (!updated) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
      }

      return toAdminLandlordVerificationDTO(updated);
    });
  }

  /**
   * Admin từ chối hồ sơ xác minh Chủ trọ kèm lý do cụ thể (LAND-07).
   */
  public static async rejectLandlordVerification(
    applicationId: string,
    adminId: string,
    rejectionReason: string,
  ): Promise<AdminLandlordVerificationDTO> {
    return prisma.$transaction(async (tx) => {
      const lockedApp = await LandlordVerificationRepository.lockApplicationForUpdate(
        tx,
        applicationId,
      );
      if (!lockedApp) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
      }
      if (lockedApp.status !== LANDLORD_APPLICATION_STATUS.PENDING) {
        throw new ApiError(
          409,
          'INVALID_APPLICATION_STATUS',
          'Hồ sơ xác minh đã được xử lý trước đó',
        );
      }

      const now = new Date();
      const updatedCount = await LandlordVerificationRepository.markApplicationRejectedInTx(tx, {
        applicationId,
        reviewerId: adminId,
        reviewedAt: now,
        rejectionReason,
      });
      if (updatedCount !== 1) {
        throw new ApiError(
          409,
          'INVALID_APPLICATION_STATUS',
          'Hồ sơ xác minh đã được xử lý trước đó',
        );
      }

      await recordAuditLog(tx, {
        actorId: adminId,
        entityType: 'LandlordApplication',
        entityId: applicationId,
        action: 'LANDLORD_VERIFICATION_REJECTED',
        oldData: {
          status: LANDLORD_APPLICATION_STATUS.PENDING,
        },
        newData: {
          status: LANDLORD_APPLICATION_STATUS.REJECTED,
          applicantId: lockedApp.userId,
          rejectionReason,
          reviewedAt: now.toISOString(),
        },
      });

      await createNotification(tx, {
        recipientId: lockedApp.userId,
        title: 'Hồ sơ xác minh Chủ trọ bị từ chối',
        eventType: NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_REJECTED,
        payload: {
          content: `Hồ sơ xác minh Chủ trọ của bạn chưa được phê duyệt. Lý do: ${rejectionReason}`,
          actionUrl: '/profile/landlord-verification',
          relatedEntityType: 'LandlordApplication',
          relatedEntityId: applicationId,
          applicationId,
          rejectionReason,
        },
      });

      const updated = await LandlordVerificationRepository.findAdminApplicationById(
        applicationId,
        tx,
      );
      if (!updated) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
      }

      return toAdminLandlordVerificationDTO(updated);
    });
  }
}

export const submitLandlordVerification =
  LandlordVerificationService.submitLandlordVerification.bind(LandlordVerificationService);
export const getMyLandlordVerifications =
  LandlordVerificationService.getMyLandlordVerifications.bind(LandlordVerificationService);
export const listAdminLandlordVerifications =
  LandlordVerificationService.listAdminLandlordVerifications.bind(LandlordVerificationService);
export const getAdminLandlordVerificationDetail =
  LandlordVerificationService.getAdminLandlordVerificationDetail.bind(LandlordVerificationService);
export const approveLandlordVerification =
  LandlordVerificationService.approveLandlordVerification.bind(LandlordVerificationService);
export const rejectLandlordVerification =
  LandlordVerificationService.rejectLandlordVerification.bind(LandlordVerificationService);
