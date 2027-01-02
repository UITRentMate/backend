import { z } from 'zod';
import {
  LANDLORD_APPLICATION_STATUS,
  type LandlordApplicationStatus,
} from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import type {
  AdminLandlordVerificationListQuery,
  RejectLandlordApplicationInput,
  UploadedVerificationFile,
  UploadedVerificationFiles,
} from './landlord-verification.types';

export const MAX_ADMIN_VERIFICATION_PAGE = 10_000;
export const MAX_ADMIN_VERIFICATION_LIMIT = 50;
export const DEFAULT_ADMIN_VERIFICATION_LIMIT = 20;

const applicationIdSchema = z.string().uuid('Mã hồ sơ xác minh không đúng định dạng UUID');

const positiveIntFromQuery = (field: string, min: number, max: number) =>
  z.preprocess(
    (value) => {
      if (value === undefined || value === '') {
        return undefined;
      }
      if (typeof value === 'number') {
        return value;
      }
      if (typeof value === 'string' && /^\d+$/.test(value)) {
        return Number(value);
      }
      return value;
    },
    z
      .number({ message: `${field} phải là số nguyên` })
      .refine((n) => Number.isSafeInteger(n), {
        message: `${field} phải là số nguyên hợp lệ`,
      })
      .min(min, `${field} phải lớn hơn hoặc bằng ${min}`)
      .max(max, `${field} không được vượt quá ${max}`)
      .optional(),
  );

const landlordApplicationStatusValues = Object.values(LANDLORD_APPLICATION_STATUS) as [
  LandlordApplicationStatus,
  ...LandlordApplicationStatus[],
];

const adminVerificationListQuerySchema = z.object({
  status: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z
      .enum(landlordApplicationStatusValues, {
        message: 'Trạng thái hồ sơ xác minh phải là Chờ duyệt, Đã duyệt hoặc Đã từ chối',
      })
      .optional(),
  ),
  applicantId: z.preprocess(
    (value) => (value === '' ? undefined : value),
    z.string().uuid('Mã ứng viên không đúng định dạng UUID').optional(),
  ),
  page: positiveIntFromQuery('page', 1, MAX_ADMIN_VERIFICATION_PAGE),
  limit: positiveIntFromQuery('limit', 1, MAX_ADMIN_VERIFICATION_LIMIT),
  pageSize: positiveIntFromQuery('pageSize', 1, MAX_ADMIN_VERIFICATION_LIMIT),
});

function formatZodIssues(issues: z.ZodIssue[]): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of issues) {
    const key = issue.path.length > 0 ? issue.path.join('.') : '_';
    if (!errors[key]) {
      errors[key] = [];
    }
    errors[key].push(issue.message);
  }
  return errors;
}

/**
 * Xác thực query phân trang và lọc trạng thái cho API danh sách hồ sơ xác minh của Admin (LAND-04).
 */
export function validateAdminVerificationListQuery(
  query: unknown,
): AdminLandlordVerificationListQuery {
  const parsed = adminVerificationListQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn danh sách hồ sơ xác minh không hợp lệ',
      formatZodIssues(parsed.error.issues),
    );
  }

  const data = parsed.data;
  const result: AdminLandlordVerificationListQuery = {
    page: data.page ?? 1,
    limit: data.limit ?? data.pageSize ?? DEFAULT_ADMIN_VERIFICATION_LIMIT,
  };

  if (data.status !== undefined) {
    result.status = data.status;
  }

  if (data.applicantId !== undefined) {
    result.applicantId = data.applicantId.toLowerCase();
  }

  return result;
}

/**
 * Xác thực UUID của applicationId trên route parameter (LAND-05).
 */
export function validateApplicationId(applicationId: unknown): string {
  const parsed = applicationIdSchema.safeParse(applicationId);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Mã hồ sơ xác minh không đúng định dạng UUID',
      {
        applicationId: parsed.error.issues.map((issue) => issue.message),
      },
    );
  }
  return parsed.data;
}

const rejectApplicationBodySchema = z
  .object({
    rejectionReason: z
      .string({ error: 'Lý do từ chối phải là chuỗi ký tự' })
      .trim()
      .min(10, 'Lý do từ chối phải có ít nhất 10 ký tự')
      .max(1000, 'Lý do từ chối không được vượt quá 1000 ký tự'),
  })
  .strict();

/**
 * Xác thực payload từ chối hồ sơ xác minh Chủ trọ (LAND-07).
 */
export function validateRejectApplicationBody(body: unknown): RejectLandlordApplicationInput {
  const parsed = rejectApplicationBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu từ chối hồ sơ không hợp lệ',
      formatZodIssues(parsed.error.issues),
    );
  }
  return parsed.data;
}

function isExplicitConsentRejection(value: unknown): boolean {
  if (value === false || value === 0) {
    return true;
  }
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'false' || normalized === '0' || normalized === 'no';
  }
  return false;
}

/**
 * Kiểm tra trường đồng ý chính sách bảo mật dữ liệu (kycConsent / privacyConsent) khi nộp hồ sơ KYC.
 * Cho phép vắng mặt để tương thích ngược với frontend hiện tại; từ chối nếu người dùng chủ động truyền false/0.
 */
export function parseKycConsentField(body: unknown): void {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    return;
  }
  const record = body as Record<string, unknown>;
  if (
    isExplicitConsentRejection(record.kycConsent) ||
    isExplicitConsentRejection(record.privacyConsent)
  ) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Bạn cần đồng ý chính sách bảo mật dữ liệu để nộp hồ sơ xác minh',
    );
  }
}

export const VERIFICATION_FILE_FIELDS = ['cccdFront', 'cccdBack', 'ownershipProof'] as const;
export type VerificationFileField = (typeof VERIFICATION_FILE_FIELDS)[number];

const FIELD_LABELS: Readonly<Record<VerificationFileField, string>> = {
  cccdFront: 'Ảnh CCCD mặt trước',
  cccdBack: 'Ảnh CCCD mặt sau',
  ownershipProof: 'Giấy tờ chứng minh quyền sở hữu/cho thuê',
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
      `Thiếu tài liệu xác minh bắt buộc: ${missingFields.map((field) => FIELD_LABELS[field]).join(', ')}`,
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
      invalidMessages.push(`${FIELD_LABELS[field]}: ${reason}`);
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
