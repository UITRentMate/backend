import type { RequestHandler } from 'express';
import { z } from 'zod';

import {
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
} from '../../common/constants/billing.constants';
import { ApiError } from '../../common/errors/api-error';
import type {
  CancelInvoiceInput,
  CreateInvoiceInput,
  IssueInvoiceInput,
  ListInvoicesQuery,
  ListRoomMeterReadingsQuery,
  RecordMeterReadingInput,
  UpdateDraftInvoiceInput,
} from './invoice.types';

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

export function validateUuidParam(value: unknown, field: 'contractId' | 'roomId' | 'invoiceId'): string {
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

export const validateInvoiceIdParam: RequestHandler = (req, _res, next) => {
  validateUuidParam(req.params.invoiceId, 'invoiceId');
  next();
};

const meterTypeValues = [METER_TYPE.ELECTRICITY, METER_TYPE.WATER] as const;

const recordMeterReadingSchema = z.strictObject({
  billingMonth: z
    .string({ error: 'Tháng lập hóa đơn là bắt buộc' })
    .trim()
    .regex(BILLING_MONTH_REGEX, 'Tháng lập hóa đơn phải có định dạng YYYY-MM'),
  meterType: z.enum(meterTypeValues, {
    error: 'Loại đồng hồ chỉ chấp nhận Điện hoặc Nước',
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
  meterType: z
    .enum(meterTypeValues, {
      error: 'Loại đồng hồ chỉ chấp nhận Điện hoặc Nước',
    })
    .optional(),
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

const optionalDueAtSchema = z
  .union([z.string().datetime({ offset: true }), z.null()])
  .optional()
  .transform((val) => {
    if (val === undefined) return undefined;
    if (val === null) return null;
    return new Date(val);
  });

const positiveLineItemSchema = z.strictObject({
  description: z.string().trim().min(1, 'Mô tả khoản mục không được để trống').max(500),
  quantity: z.number().finite().gt(0, 'Số lượng phải lớn hơn 0').max(999999999),
  unitPrice: z.number().finite().gt(0, 'Đơn giá phải lớn hơn 0').max(999999999999),
});

const createMonthlyInvoiceSchema = z.strictObject({
  invoiceType: z.literal(INVOICE_TYPE.MONTHLY),
  billingMonth: z
    .string({ error: 'Tháng lập hóa đơn là bắt buộc' })
    .trim()
    .regex(BILLING_MONTH_REGEX, 'Tháng lập hóa đơn phải có định dạng YYYY-MM'),
  dueAt: optionalDueAtSchema,
  useWaterEstimate: z.boolean().optional(),
  additionalItems: z.array(positiveLineItemSchema).max(50).optional(),
});

const createAdjustmentInvoiceSchema = z.strictObject({
  invoiceType: z.literal(INVOICE_TYPE.ADJUSTMENT),
  adjustsInvoiceId: z.uuid({ error: 'adjustsInvoiceId phải là UUID hợp lệ' }),
  reason: z.string().trim().min(3, 'Lý do điều chỉnh phải từ 3 ký tự').max(1000),
  evidenceUrl: z.union([z.string().trim().url('evidenceUrl không hợp lệ').max(2048), z.null()]).optional(),
  dueAt: optionalDueAtSchema,
  items: z.array(positiveLineItemSchema).min(1, 'Hóa đơn điều chỉnh cần ít nhất 1 khoản mục').max(50),
});

const createInvoiceSchema = z.discriminatedUnion('invoiceType', [
  createMonthlyInvoiceSchema,
  createAdjustmentInvoiceSchema,
]);

export function validateCreateInvoiceBody(body: unknown): CreateInvoiceInput {
  const parsed = createInvoiceSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu tạo hóa đơn không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const editableItemTypeValues = Object.values(INVOICE_ITEM_TYPE).filter(
  (t) => t !== INVOICE_ITEM_TYPE.OLD_DEBT,
);
type EditableInvoiceItemType = Exclude<
  (typeof INVOICE_ITEM_TYPE)[keyof typeof INVOICE_ITEM_TYPE],
  typeof INVOICE_ITEM_TYPE.OLD_DEBT
>;

const editableInvoiceItemSchema = z.strictObject({
  itemType: z.enum(
    editableItemTypeValues as [EditableInvoiceItemType, ...EditableInvoiceItemType[]],
    {
      error:
        'Loại khoản mục chỉ chấp nhận Tiền phòng, Tiền thuê theo ngày, Tiền điện, Tiền nước, Nước tạm tính, Phí dịch vụ, Sửa chữa, Hư hỏng, Phạt, Điều chỉnh hoặc Khác',
    },
  ),
  description: z.string().trim().min(1, 'Mô tả khoản mục không được để trống').max(500),
  quantity: z.number().finite().gt(0, 'Số lượng phải lớn hơn 0').max(999999999),
  unitPrice: z.number().finite().gt(0, 'Đơn giá phải lớn hơn 0').max(999999999999),
  reason: z.union([z.string().trim().max(1000), z.null()]).optional(),
  evidenceUrl: z.union([z.string().trim().url('evidenceUrl không hợp lệ').max(2048), z.null()]).optional(),
});

const updateDraftInvoiceSchema = z
  .strictObject({
    dueAt: optionalDueAtSchema,
    items: z.array(editableInvoiceItemSchema).min(1, 'Hóa đơn phải có ít nhất 1 khoản mục').max(100).optional(),
  })
  .refine((data) => data.dueAt !== undefined || data.items !== undefined, {
    message: 'Cần cung cấp ít nhất dueAt hoặc items để cập nhật',
  });

export function validateUpdateDraftInvoiceBody(body: unknown): UpdateDraftInvoiceInput {
  const parsed = updateDraftInvoiceSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu cập nhật hóa đơn nháp không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const issueInvoiceSchema = z.strictObject({
  dueAt: z
    .string()
    .datetime({ offset: true })
    .optional()
    .transform((val) => (val !== undefined ? new Date(val) : undefined)),
});

export function validateIssueInvoiceBody(body: unknown): IssueInvoiceInput {
  const parsed = issueInvoiceSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu phát hành hóa đơn không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const cancelInvoiceSchema = z.strictObject({
  cancelledReason: z
    .string({ error: 'Lý do hủy hóa đơn là bắt buộc' })
    .trim()
    .min(3, 'Lý do hủy hóa đơn phải có ít nhất 3 ký tự')
    .max(1000, 'Lý do hủy hóa đơn tối đa 1000 ký tự'),
});

export function validateCancelInvoiceBody(body: unknown): CancelInvoiceInput {
  const parsed = cancelInvoiceSchema.safeParse(body ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu hủy hóa đơn không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const invoiceStatusValues = Object.values(INVOICE_STATUS) as [
  (typeof INVOICE_STATUS)[keyof typeof INVOICE_STATUS],
  ...Array<(typeof INVOICE_STATUS)[keyof typeof INVOICE_STATUS]>,
];
const invoiceTypeValues = Object.values(INVOICE_TYPE) as [
  (typeof INVOICE_TYPE)[keyof typeof INVOICE_TYPE],
  ...Array<(typeof INVOICE_TYPE)[keyof typeof INVOICE_TYPE]>,
];

const listInvoicesQuerySchema = z.strictObject({
  contractId: z.uuid().optional(),
  roomId: z.uuid().optional(),
  status: z
    .enum(invoiceStatusValues, {
      error:
        'Trạng thái hóa đơn phải là Bản nháp, Đã phát hành, Thanh toán một phần, Đã thanh toán, Quá hạn hoặc Đã hủy',
    })
    .optional(),
  invoiceType: z
    .enum(invoiceTypeValues, {
      error: 'Loại hóa đơn chỉ chấp nhận Hàng tháng, Điều chỉnh hoặc Thanh lý',
    })
    .optional(),
  billingMonth: z.string().trim().regex(BILLING_MONTH_REGEX, 'Định dạng YYYY-MM').optional(),
  search: z.string().trim().max(100, 'Từ khóa tìm kiếm tối đa 100 ký tự').optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export function validateListInvoicesQuery(query: unknown): ListInvoicesQuery {
  const parsed = listInvoicesQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Tham số truy vấn danh sách hóa đơn không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}
