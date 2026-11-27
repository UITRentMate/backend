import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import type {
  UploadedVerificationFile,
  UploadedVerificationFiles,
} from './landlord-verification.types';

export const VERIFICATION_FILE_FIELDS = ['cccdFront', 'cccdBack', 'ownershipProof'] as const;
export type VerificationFileField = (typeof VERIFICATION_FILE_FIELDS)[number];

const FIELD_LABELS: Readonly<Record<VerificationFileField, string>> = {
  cccdFront: 'Ảnh CCCD mặt trước (cccdFront)',
  cccdBack: 'Ảnh CCCD mặt sau (cccdBack)',
  ownershipProof: 'Giấy tờ chứng minh quyền sở hữu/cho thuê (ownershipProof)',
};

type MulterFileMap = Partial<Record<string, UploadedVerificationFile[]>>;

function isMulterFileMap(files: unknown): files is MulterFileMap {
  return typeof files === 'object' && files !== null && !Array.isArray(files);
}

/**
 * Trích xuất và xác thực đủ 3 file ảnh tài liệu xác minh từ multipart upload (không chấp nhận URL chuỗi từ body).
 */
export function extractAndValidateVerificationFiles(files: unknown): UploadedVerificationFiles {
  const fileMap = isMulterFileMap(files) ? files : {};
  const missingFields: VerificationFileField[] = [];
  const missingErrors: Record<string, string[]> = {};
  const extracted: Partial<Record<VerificationFileField, UploadedVerificationFile>> = {};

  for (const field of VERIFICATION_FILE_FIELDS) {
    const entries = fileMap[field];
    const file = Array.isArray(entries) ? entries[0] : undefined;
    if (!file || !Buffer.isBuffer(file.buffer)) {
      missingFields.push(field);
      missingErrors[field] = [`Vui lòng tải lên ${FIELD_LABELS[field]}`];
    } else {
      extracted[field] = file;
    }
  }

  if (missingFields.length > 0) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      `Thiếu tài liệu xác minh bắt buộc: ${missingFields.join(', ')}`,
      missingErrors,
    );
  }

  const formatErrors: Record<string, string[]> = {};
  const invalidMessages: string[] = [];

  for (const field of VERIFICATION_FILE_FIELDS) {
    const file = extracted[field]!;
    const check = validateUploadedImageFile(file.mimetype, file.buffer);
    if (!check.valid) {
      const reason =
        check.reason ??
        'Nội dung file không đúng định dạng ảnh hợp lệ (chỉ hỗ trợ JPEG, PNG, WebP)';
      formatErrors[field] = [reason];
      invalidMessages.push(`${field}: ${reason}`);
    }
  }

  if (invalidMessages.length > 0) {
    throw new ApiError(
      400,
      'INVALID_IMAGE_FORMAT',
      `Định dạng ảnh tài liệu không hợp lệ (${invalidMessages.join('; ')})`,
      formatErrors,
    );
  }

  return {
    cccdFront: extracted.cccdFront!,
    cccdBack: extracted.cccdBack!,
    ownershipProof: extracted.ownershipProof!,
  };
}
