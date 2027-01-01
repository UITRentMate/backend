import { resolveAssetUrl } from '../media/media.service';
import type {
  AdminLandlordVerificationDTO,
  AdminLandlordVerificationRecord,
  LandlordVerificationDTO,
  LandlordVerificationRecord,
} from './landlord-verification.types';

/**
 * Chuyển đổi bản ghi LandlordApplication từ Prisma sang LandlordVerificationDTO an toàn.
 * Chỉ expose các trường thuộc API contract, không lộ thông tin nội bộ như reviewerId.
 */
export function toLandlordVerificationDTO(
  record: LandlordVerificationRecord,
): LandlordVerificationDTO {
  return {
    id: record.id,
    userId: record.userId,
    status: record.status,
    cccdFrontUrl: resolveAssetUrl(record.cccdFrontUrl) ?? '',
    cccdBackUrl: resolveAssetUrl(record.cccdBackUrl) ?? '',
    ownershipProofUrl: resolveAssetUrl(record.ownershipProofUrl) ?? '',
    rejectionReason: record.rejectionReason ?? null,
    submittedAt: record.submittedAt.toISOString(),
    reviewedAt: record.reviewedAt ? record.reviewedAt.toISOString() : null,
  };
}

/**
 * Chuyển đổi bản ghi LandlordApplication kèm thông tin người nộp và người duyệt sang DTO dành cho Admin.
 */
export function toAdminLandlordVerificationDTO(
  record: AdminLandlordVerificationRecord,
): AdminLandlordVerificationDTO {
  return {
    ...toLandlordVerificationDTO(record),
    applicant: {
      id: record.user.id,
      fullName: record.user.fullName,
      email: record.user.email,
      phone: record.user.phone,
      role: record.user.role,
      accountStatus: record.user.accountStatus,
    },
    reviewer: record.reviewer
      ? {
          id: record.reviewer.id,
          fullName: record.reviewer.fullName,
        }
      : null,
  };
}
