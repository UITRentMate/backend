import { ApiError } from '../../common/errors/api-error';
import {
  buildLandlordVerificationPublicId,
  type LandlordVerificationDocType,
} from '../../common/utils/cloudinary.util';
import { prisma } from '../../infrastructure/database/prisma';
import { mediaService } from '../media/media.service';
import {
  toAdminLandlordVerificationDTO,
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
      'Chỉ người thuê (TENANT) mới được nộp hồ sơ xác minh Chủ trọ',
    );
  }
}

function isPendingApplicationUniqueViolation(error: unknown): boolean {
  return Boolean(error && typeof error === 'object' && 'code' in error && error.code === 'P2002');
}

async function rollbackCloudinaryAssets(publicIds: readonly string[]): Promise<void> {
  if (publicIds.length === 0) {
    return;
  }

  const results = await Promise.allSettled(
    publicIds.map(async (publicId) => {
      const deleted = await mediaService.deleteResource(publicId);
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
        const result = await mediaService.uploadStream(item.buffer, { publicId });
        uploadedPublicIds.push(result.publicId);
        uploadedUrls[item.field] = result.secureUrl;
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

        return LandlordVerificationRepository.createApplicationInTx(tx, {
          userId,
          cccdFrontUrl: uploadedUrls.cccdFront!,
          cccdBackUrl: uploadedUrls.cccdBack!,
          ownershipProofUrl: uploadedUrls.ownershipProof!,
        });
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
      items: items.map(toAdminLandlordVerificationDTO),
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
   */
  public static async getAdminLandlordVerificationDetail(
    applicationId: string,
  ): Promise<AdminLandlordVerificationDTO> {
    const record = await LandlordVerificationRepository.findAdminApplicationById(applicationId);
    if (!record) {
      throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hồ sơ xác minh Chủ trọ');
    }
    return toAdminLandlordVerificationDTO(record);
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
