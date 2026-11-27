import type {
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
    cccdFrontUrl: record.cccdFrontUrl,
    cccdBackUrl: record.cccdBackUrl,
    ownershipProofUrl: record.ownershipProofUrl,
    rejectionReason: record.rejectionReason ?? null,
    submittedAt: record.submittedAt.toISOString(),
    reviewedAt: record.reviewedAt ? record.reviewedAt.toISOString() : null,
  };
}
