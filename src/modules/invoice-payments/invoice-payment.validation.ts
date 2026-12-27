import type { RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import multer from 'multer';
import { z } from 'zod';

import { OPEN_DEBT_INVOICE_STATUSES, PAYMENT_PROOF_STATUS } from '../../common/constants/billing.constants';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';

const uuidSchema = z.uuid();

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function validateInvoicePaymentId(value: unknown, field: 'invoiceId' | 'proofId'): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ', {
      [field]: ['Cần UUID hợp lệ'],
    });
  }
  return parsed.data;
}

export const validateInvoiceIdParam: RequestHandler = (req, _res, next) => {
  validateInvoicePaymentId(req.params.invoiceId, 'invoiceId');
  next();
};

const receivePaymentProof = multer({
  storage: multer.memoryStorage(),
  limits: { files: 1, fields: 1, fieldSize: 32, fileSize: 5 * 1024 * 1024 },
}).single('proof');

export const uploadPaymentProof: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(400, 'FILE_REQUIRED', 'Cần gửi ảnh chứng từ thanh toán qua multipart/form-data'));
  }
  receivePaymentProof(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, 'FILE_TOO_LARGE', 'Ảnh chứng từ phải có dung lượng tối đa 5 MiB'));
      }
      return next(new ApiError(400, 'VALIDATION_ERROR', 'Biểu mẫu chỉ nhận số tiền hợp lệ và một ảnh chứng từ'));
    }
    if (error) {
      return next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu tải lên không hợp lệ'));
    }
    if (!req.file) {
      return next(new ApiError(400, 'FILE_REQUIRED', 'Cần tải lên ảnh chứng từ thanh toán'));
    }
    const image = validateUploadedImageFile(req.file.mimetype, req.file.buffer);
    if (!image.valid) {
      return next(new ApiError(400, 'INVALID_FILE_UPLOAD', image.reason ?? 'Ảnh chứng từ không hợp lệ'));
    }
    next();
  });
};

const amountReportedSchema = z.strictObject({
  amountReported: z
    .union([z.string(), z.number()])
    .transform((val) => (typeof val === 'number' ? String(val) : val.trim()))
    .refine((val) => /^[0-9]{1,12}(\.[0-9]{1,2})?$/.test(val), {
      message: 'Số tiền phải dương, tối đa 12 chữ số phần nguyên và 2 chữ số thập phân',
    })
    .transform((val) => new Prisma.Decimal(val))
    .refine((val) => val.gt(0), { message: 'Số tiền báo chuyển phải lớn hơn 0' }),
});

export function validateAmountReported(body: unknown): Prisma.Decimal {
  const parsed = amountReportedSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Số tiền báo chuyển không hợp lệ', toFieldErrors(parsed.error));
  }
  return parsed.data.amountReported;
}

const confirmProofSchema = z.strictObject({
  confirmedAmount: z.number().finite().min(0.01).max(999999999999.99).optional(),
});

export function validateConfirmProof(proofId: unknown, body: unknown) {
  const validProofId = validateInvoicePaymentId(proofId, 'proofId');
  const parsed = confirmProofSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Số tiền xác nhận không hợp lệ', toFieldErrors(parsed.error));
  }
  return {
    proofId: validProofId,
    confirmedAmount: parsed.data.confirmedAmount !== undefined
      ? new Prisma.Decimal(parsed.data.confirmedAmount.toFixed(2))
      : null,
  };
}

const rejectProofSchema = z.strictObject({
  rejectionReason: z.string().trim().min(5).max(500),
});

export function validateRejectProof(proofId: unknown, body: unknown) {
  const validProofId = validateInvoicePaymentId(proofId, 'proofId');
  const parsed = rejectProofSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Cần lý do từ chối từ 5 đến 500 ký tự', toFieldErrors(parsed.error));
  }
  return { proofId: validProofId, rejectionReason: parsed.data.rejectionReason };
}

const debtStatusValues = OPEN_DEBT_INVOICE_STATUSES as unknown as [string, ...string[]];
const listDebtsQuerySchema = z.strictObject({
  status: z.enum(debtStatusValues).optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export function validateListDebtsQuery(query: unknown) {
  const parsed = listDebtsQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số lọc công nợ không hợp lệ', toFieldErrors(parsed.error));
  }
  return parsed.data;
}

const proofStatusValues = Object.values(PAYMENT_PROOF_STATUS) as [string, ...string[]];
const listFlatProofsQuerySchema = z.strictObject({
  status: z.enum(proofStatusValues).optional(),
  invoiceId: z.uuid().optional(),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).optional(),
  limit: z.coerce.number().int().min(1).max(50).optional(),
});

export function validateListFlatProofsQuery(query: unknown) {
  const parsed = listFlatProofsQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số lọc chứng từ thanh toán không hợp lệ', toFieldErrors(parsed.error));
  }
  return {
    status: parsed.data.status,
    invoiceId: parsed.data.invoiceId,
    page: parsed.data.page,
    pageSize: parsed.data.pageSize ?? parsed.data.limit ?? 20,
  };
}
