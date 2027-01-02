import { resolveAssetUrl } from '../media/media.service';
import type {
  AdminLandlordVerificationDTO,
  AdminLandlordVerificationListItemDTO,
  AdminLandlordVerificationRecord,
  LandlordVerificationDTO,
  LandlordVerificationRecord,
} from './landlord-verification.types';

/**
 * Đếm số lượng chuỗi tham chiếu giấy tờ KYC không rỗng (sau khi trim) lưu trong DB.
 */
export function countVerificationDocuments(
  record: Pick<
    LandlordVerificationRecord,
    'cccdFrontUrl' | 'cccdBackUrl' | 'ownershipProofUrl'
  >,
): number {
  return [record.cccdFrontUrl, record.cccdBackUrl, record.ownershipProofUrl].filter(
    (value) => typeof value === 'string' && value.trim().length > 0,
  ).length;
}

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
    documentsDeletedAt: record.documentsDeletedAt
      ? record.documentsDeletedAt.toISOString()
      : null,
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

/**
 * Chuyển đổi bản ghi LandlordApplication sang DTO danh sách dành cho Admin (không trả về URL tài liệu KYC).
 * Tuyệt đối không gọi resolveAssetUrl() trên danh sách để tránh rò rỉ và lãng phí ký URL.
 */
export function toAdminLandlordVerificationListItemDTO(
  record: AdminLandlordVerificationRecord,
): AdminLandlordVerificationListItemDTO {
  const documentCount = countVerificationDocuments(record);
  return {
    id: record.id,
    userId: record.userId,
    status: record.status,
    documentCount,
    hasDocuments: documentCount > 0,
    rejectionReason: record.rejectionReason ?? null,
    submittedAt: record.submittedAt.toISOString(),
    reviewedAt: record.reviewedAt ? record.reviewedAt.toISOString() : null,
    documentsDeletedAt: record.documentsDeletedAt
      ? record.documentsDeletedAt.toISOString()
      : null,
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
