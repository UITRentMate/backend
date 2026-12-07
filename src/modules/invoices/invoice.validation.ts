import type { RequestHandler } from 'express';
import { z } from 'zod';

import { METER_TYPE } from '../../common/constants/billing.constants';
import { ApiError } from '../../common/errors/api-error';
import type { ListRoomMeterReadingsQuery, RecordMeterReadingInput } from './invoice.types';

const uuidSchema = z.uuid();
const BILLING_MONTH_REGEX = /^\d{4}-(0[1-9]|1[0-2])$/;
const DECIMAL_3_REGEX = /^\d{1,9}(\.\d{1,3})?$/;

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function validateUuidParam(value: unknown, field: 'contractId' | 'roomId'): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ', {
      [field]: ['Cần UUID hợp lệ'],
    });
  }
  return parsed.data;
}

export const validateContractIdParam: RequestHandler = (req, _res, next) => {
  validateUuidParam(req.params.contractId, 'contractId');
  next();
};

export const validateRoomIdParam: RequestHandler = (req, _res, next) => {
  validateUuidParam(req.params.roomId, 'roomId');
  next();
};

const meterTypeValues = [METER_TYPE.ELECTRICITY, METER_TYPE.WATER] as const;

const recordMeterReadingSchema = z.strictObject({
  billingMonth: z
    .string({ error: 'Tháng lập hóa đơn là bắt buộc' })
    .trim()
    .regex(BILLING_MONTH_REGEX, 'Tháng lập hóa đơn phải có định dạng YYYY-MM'),
  meterType: z.enum(meterTypeValues, {
    error: 'Loại đồng hồ chỉ chấp nhận ELECTRICITY hoặc WATER',
  }),
  currentValue: z
    .union([z.string(), z.number()], { error: 'Chỉ số đồng hồ hiện tại là bắt buộc' })
    .transform((val) => (typeof val === 'number' ? (Number.isFinite(val) ? String(val) : 'NaN') : val.trim()))
    .refine((val) => DECIMAL_3_REGEX.test(val), {
      message: 'Chỉ số đồng hồ phải là số không âm, tối đa 9 chữ số nguyên và 3 chữ số thập phân',
    })
    .transform((val) => Number(val))
    .refine((val) => Number.isFinite(val) && val >= 0, {
      message: 'Chỉ số đồng hồ phải lớn hơn hoặc bằng 0',
    }),
});

export function validateRecordMeterReadingBody(body: unknown): RecordMeterReadingInput {
  const parsed = recordMeterReadingSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu ghi nhận chỉ số đồng hồ không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const listRoomMeterReadingsQuerySchema = z.strictObject({
  meterType: z.enum(meterTypeValues).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function validateListRoomMeterReadingsQuery(query: unknown): ListRoomMeterReadingsQuery {
  const parsed = listRoomMeterReadingsQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn lịch sử chỉ số đồng hồ không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}
