import { z } from 'zod';
import {
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
  type ComplaintReasonCode,
  type ComplaintStatus,
} from '../../common/constants/admin-complaint.constants';
import { ApiError } from '../../common/errors/api-error';
import type {
  CreateComplaintInput,
  ListComplaintsQuery,
  RequestComplaintEvidenceInput,
  ResolveComplaintInput,
  SubmitComplaintEvidenceInput,
} from './complaint.types';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const MAX_COMPLAINT_PAGE = 10_000;
export const MAX_COMPLAINT_LIMIT = 50;
export const DEFAULT_COMPLAINT_LIMIT = 20;

const COMPLAINT_REASON_VALUES = Object.values(COMPLAINT_REASON_CODE) as [
  ComplaintReasonCode,
  ...ComplaintReasonCode[],
];

const COMPLAINT_STATUS_VALUES = Object.values(COMPLAINT_STATUS) as [
  ComplaintStatus,
  ...ComplaintStatus[],
];

function parseZod<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) {
    return result.data;
  }

  const errors: Record<string, string[]> = {};
  for (const issue of result.error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', errors);
}

function emptyStringToUndefined(val: unknown): unknown {
  if (val === undefined || val === null) {
    return undefined;
  }
  if (typeof val === 'string' && val.trim() === '') {
    return undefined;
  }
  return val;
}

function optionalUuidBodyField(fieldLabel: string) {
  return z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: `${fieldLabel} phải là UUID hợp lệ` })
      .trim()
      .regex(UUID_REGEX, `${fieldLabel} phải là UUID hợp lệ`)
      .transform((val) => val.toLowerCase())
      .optional(),
  );
}

function strictUuidField(fieldLabel: string) {
  return z
    .string({ error: `${fieldLabel} phải là UUID hợp lệ` })
    .trim()
    .regex(UUID_REGEX, `${fieldLabel} phải là UUID hợp lệ`)
    .transform((val) => val.toLowerCase());
}

function strictIntQueryField(fieldLabel: string, min: number, max: number) {
  return z.preprocess(
    (val) => {
      if (val === undefined) {
        return undefined;
      }
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!/^\d+$/.test(trimmed)) {
          return val;
        }
        const parsed = Number(trimmed);
        return Number.isSafeInteger(parsed) ? parsed : val;
      }
      return val;
    },
    z
      .number({ error: `${fieldLabel} phải là số nguyên` })
      .int(`${fieldLabel} phải là số nguyên`)
      .min(min, `${fieldLabel} phải lớn hơn hoặc bằng ${min}`)
      .max(max, `${fieldLabel} không được vượt quá ${max}`)
      .optional(),
  );
}

const complaintIdSchema = strictUuidField('Mã khiếu nại');

const createComplaintSchema = z
  .object({
    originTicketId: optionalUuidBodyField('Mã phiếu sự cố'),
    contractId: optionalUuidBodyField('Mã hợp đồng'),
    targetRoomId: optionalUuidBodyField('Mã phòng trọ'),
    targetUserId: optionalUuidBodyField('Mã người dùng bị khiếu nại'),
    reason: z.enum(COMPLAINT_REASON_VALUES, {
      error: 'Lý do khiếu nại không hợp lệ theo COMPLAINT_REASON_CODE',
    }),
    subject: z
      .string({ error: 'Tiêu đề khiếu nại là bắt buộc' })
      .trim()
      .min(5, 'Tiêu đề khiếu nại phải có ít nhất 5 ký tự')
      .max(150, 'Tiêu đề khiếu nại không được vượt quá 150 ký tự'),
    description: z
      .string({ error: 'Nội dung mô tả khiếu nại là bắt buộc' })
      .trim()
      .min(10, 'Nội dung mô tả khiếu nại phải có ít nhất 10 ký tự')
      .max(2000, 'Nội dung mô tả khiếu nại không được vượt quá 2000 ký tự'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (!data.originTicketId && !data.contractId && !data.targetRoomId && !data.targetUserId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['target'],
        message:
          'Cần cung cấp ít nhất một đối tượng khiếu nại (originTicketId, contractId, targetRoomId hoặc targetUserId)',
      });
    }

    if (data.originTicketId && data.contractId) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['contractId'],
        message: 'Không được truyền đồng thời originTicketId và contractId trong cùng một khiếu nại',
      });
    }
  });

const listComplaintsQuerySchema = z
  .object({
    status: z
      .enum(COMPLAINT_STATUS_VALUES, {
        error: 'Trạng thái khiếu nại không hợp lệ',
      })
      .optional(),
    contractId: strictUuidField('Mã hợp đồng').optional(),
    originTicketId: strictUuidField('Mã phiếu sự cố').optional(),
    keyword: z
      .string({ error: 'Từ khóa tìm kiếm không hợp lệ' })
      .trim()
      .min(1, 'Từ khóa tìm kiếm không được để trống')
      .max(100, 'Từ khóa tìm kiếm không được vượt quá 100 ký tự')
      .optional(),
    page: strictIntQueryField('Số trang', 1, MAX_COMPLAINT_PAGE),
    limit: strictIntQueryField('Giới hạn bản ghi mỗi trang', 1, MAX_COMPLAINT_LIMIT),
    pageSize: strictIntQueryField('Giới hạn bản ghi mỗi trang', 1, MAX_COMPLAINT_LIMIT),
  })
  .strict();

const submitComplaintEvidenceSchema = z
  .object({
    evidenceNote: z.preprocess(
      emptyStringToUndefined,
      z
        .string({ error: 'Ghi chú bằng chứng phải là chuỗi ký tự' })
        .trim()
        .min(5, 'Ghi chú bằng chứng phải có ít nhất 5 ký tự')
        .max(2000, 'Ghi chú bằng chứng không được vượt quá 2000 ký tự')
        .optional(),
    ),
  })
  .strict();

const requestComplaintEvidenceSchema = z
  .object({
    recipientUserId: strictUuidField('Mã người nhận yêu cầu bổ sung bằng chứng'),
    message: z
      .string({ error: 'Nội dung yêu cầu bổ sung bằng chứng là bắt buộc' })
      .trim()
      .min(10, 'Nội dung yêu cầu phải có ít nhất 10 ký tự')
      .max(1000, 'Nội dung yêu cầu không được vượt quá 1000 ký tự'),
  })
  .strict();

const resolveComplaintSchema = z
  .object({
    status: z.enum([COMPLAINT_STATUS.RESOLVED, COMPLAINT_STATUS.REJECTED], {
      error: 'Trạng thái kết luận chỉ chấp nhận RESOLVED hoặc REJECTED',
    }),
    resolution: z
      .string({ error: 'Nội dung kết luận xử lý là bắt buộc' })
      .trim()
      .min(10, 'Nội dung kết luận phải có ít nhất 10 ký tự')
      .max(2000, 'Nội dung kết luận không được vượt quá 2000 ký tự'),
  })
  .strict();

export function validateComplaintId(complaintId: unknown): string {
  return parseZod(complaintIdSchema, complaintId);
}

export function validateCreateComplaintBody(body: unknown): CreateComplaintInput {
  return parseZod(createComplaintSchema, body ?? {});
}

export function validateListComplaintsQuery(query: unknown): ListComplaintsQuery {
  const parsed = parseZod(listComplaintsQuerySchema, query ?? {});
  return {
    status: parsed.status,
    contractId: parsed.contractId,
    originTicketId: parsed.originTicketId,
    keyword: parsed.keyword,
    page: parsed.page ?? 1,
    limit: parsed.limit ?? parsed.pageSize ?? DEFAULT_COMPLAINT_LIMIT,
  };
}

export function validateSubmitComplaintEvidenceBody(
  body: unknown,
  hasFile: boolean,
): SubmitComplaintEvidenceInput {
  const parsed = parseZod(submitComplaintEvidenceSchema, body ?? {});
  if (!hasFile && parsed.evidenceNote === undefined) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      evidenceNote: ['Cần cung cấp ít nhất ảnh bằng chứng (evidence) hoặc nội dung giải trình (evidenceNote)'],
    });
  }
  return {
    evidenceNote: parsed.evidenceNote,
  };
}

export function validateRequestComplaintEvidenceBody(
  body: unknown,
): RequestComplaintEvidenceInput {
  return parseZod(requestComplaintEvidenceSchema, body ?? {});
}

export function validateResolveComplaintBody(body: unknown): ResolveComplaintInput {
  return parseZod(resolveComplaintSchema, body ?? {});
}
