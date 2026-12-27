import type { RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import multer from 'multer';
import { z } from 'zod';

import { CONTRACT_RENEWED_STATUS } from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS, type ContractStatus } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';

const uuidSchema = z.uuid();
const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có định dạng YYYY-MM-DD');

function parseCalendarDate(value: string, field: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày không hợp lệ', { [field]: ['Ngày không hợp lệ theo lịch'] });
  }
  return date;
}

function addOneMonth(start: Date): Date {
  const target = new Date(start);
  target.setUTCMonth(target.getUTCMonth() + 1, 1);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return target;
}

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function validateContractId(contractId: unknown): string {
  const id = uuidSchema.safeParse(contractId);
  if (!id.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã hợp đồng phải là UUID hợp lệ', {
      contractId: id.error.issues.map((issue) => issue.message),
    });
  }
  return id.data;
}

export const validateContractIdParam: RequestHandler = (req, _res, next) => {
  validateContractId(req.params.contractId);
  next();
};

const cancelHoldSchema = z.strictObject({
  reason: z.string().trim().min(10).max(500),
});

export function validateCancelContractHold(contractId: unknown, body: unknown) {
  const validId = validateContractId(contractId);
  const input = cancelHoldSchema.safeParse(body);
  if (!input.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Cần cung cấp lý do hủy giữ chỗ từ 10 đến 500 ký tự', toFieldErrors(input.error));
  }
  return { contractId: validId, reason: input.data.reason };
}

const contractStatusValues = [
  CONTRACT_RENEWED_STATUS,
  ...Object.values(CONTRACT_STATUS),
] as const;
const listContractsQuerySchema = z.strictObject({
  status: z.enum(contractStatusValues).optional(),
  search: z
    .string()
    .trim()
    .max(100, 'Từ khóa tìm kiếm không được vượt quá 100 ký tự')
    .optional()
    .transform((val) => (val && val.length > 0 ? val : undefined)),
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(50).default(10),
});

export function validateListContractsQuery(query: unknown) {
  const parsed = listContractsQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số lọc danh sách hợp đồng không hợp lệ', toFieldErrors(parsed.error));
  }
  return parsed.data;
}

const serviceFeeItemSchema = z.strictObject({
  feeName: z.string().trim().min(1).max(100),
  monthlyAmount: z.number().finite().min(0).max(999999999999.99),
});

const updateContractDraftSchema = z.strictObject({
  startDate: dateStringSchema,
  endDate: dateStringSchema,
  serviceFees: z.array(serviceFeeItemSchema).max(50),
});

export function validateUpdateContractDraft(contractId: unknown, body: unknown) {
  const validId = validateContractId(contractId);
  const parsed = updateContractDraftSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu cập nhật hợp đồng không hợp lệ', toFieldErrors(parsed.error));
  }
  const startDate = parseCalendarDate(parsed.data.startDate, 'startDate');
  const endDate = parseCalendarDate(parsed.data.endDate, 'endDate');
  if (endDate <= startDate || endDate < addOneMonth(startDate)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày kết thúc phải sau ngày bắt đầu ít nhất 1 tháng', {
      endDate: ['Ngày kết thúc phải sau ngày bắt đầu ít nhất 1 tháng'],
    });
  }
  const seenFees = new Set<string>();
  for (const fee of parsed.data.serviceFees) {
    const normalized = fee.feeName.trim().toLowerCase();
    if (seenFees.has(normalized)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Tên phí dịch vụ không được trùng lặp', {
        serviceFees: [`Phí dịch vụ "${fee.feeName}" bị trùng lặp`],
      });
    }
    seenFees.add(normalized);
  }
  return {
    contractId: validId,
    startDate,
    endDate,
    serviceFees: parsed.data.serviceFees.map((fee) => ({
      feeName: fee.feeName,
      monthlyAmount: new Prisma.Decimal(fee.monthlyAmount.toFixed(2)),
    })),
  };
}

const revisionSchema = z.strictObject({
  note: z.string().trim().min(5).max(1000),
});

export function validateRequestRevision(contractId: unknown, body: unknown) {
  const validId = validateContractId(contractId);
  const parsed = revisionSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ghi chú yêu cầu chỉnh sửa phải từ 5 đến 1000 ký tự', toFieldErrors(parsed.error));
  }
  return { contractId: validId, note: parsed.data.note };
}

const meterDecimalSchema = z
  .union([z.string(), z.number()])
  .transform((val) => (typeof val === 'number' ? String(val) : val.trim()))
  .refine((val) => /^[0-9]{1,9}(\.[0-9]{1,3})?$/.test(val), {
    message: 'Chỉ số công tơ phải >= 0, tối đa 9 chữ số nguyên và 3 chữ số thập phân',
  })
  .transform((val) => new Prisma.Decimal(val));

const handoverBodySchema = z.strictObject({
  electricityE0: meterDecimalSchema,
  waterW0: meterDecimalSchema,
});

const receiveHandoverPhotos = multer({
  storage: multer.memoryStorage(),
  limits: { files: 2, fields: 4, fieldSize: 64, fileSize: 5 * 1024 * 1024 },
}).fields([
  { name: 'electricPhoto', maxCount: 1 },
  { name: 'waterPhoto', maxCount: 1 },
]);

export const uploadHandoverPhotos: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return next(new ApiError(400, 'FILE_REQUIRED', 'Cần gửi ảnh công tơ qua multipart/form-data'));
  }
  receiveHandoverPhotos(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(new ApiError(413, 'FILE_TOO_LARGE', 'Mỗi ảnh công tơ phải có dung lượng tối đa 5 MiB'));
      }
      return next(new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu bàn giao không hợp lệ'));
    }
    if (error) {
      return next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu tải lên không hợp lệ'));
    }
    const files = req.files as Record<string, Express.Multer.File[]> | undefined;
    const electricFile = files?.electricPhoto?.[0];
    const waterFile = files?.waterPhoto?.[0];
    if (!electricFile || !waterFile) {
      return next(new ApiError(400, 'FILE_REQUIRED', 'Cần tải lên đủ cả 2 ảnh công tơ điện và nước'));
    }
    for (const file of [electricFile, waterFile]) {
      const check = validateUploadedImageFile(file.mimetype, file.buffer);
      if (!check.valid) {
        return next(new ApiError(400, 'INVALID_FILE_UPLOAD', check.reason ?? 'Ảnh công tơ không hợp lệ'));
      }
    }
    next();
  });
};

export function validateHandoverBody(contractId: unknown, body: unknown, files: unknown) {
  const validId = validateContractId(contractId);
  const parsed = handoverBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Chỉ số điện nước bàn giao không hợp lệ', toFieldErrors(parsed.error));
  }
  const uploaded = files as Record<string, Express.Multer.File[]> | undefined;
  const electricPhoto = uploaded?.electricPhoto?.[0]?.buffer;
  const waterPhoto = uploaded?.waterPhoto?.[0]?.buffer;
  if (!electricPhoto || !waterPhoto) {
    throw new ApiError(400, 'FILE_REQUIRED', 'Cần tải lên đủ cả 2 ảnh công tơ điện và nước');
  }
  return {
    contractId: validId,
    electricityE0: parsed.data.electricityE0,
    waterW0: parsed.data.waterW0,
    electricPhoto,
    waterPhoto,
  };
}
