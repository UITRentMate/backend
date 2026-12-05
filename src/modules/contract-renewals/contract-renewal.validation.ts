import { Prisma } from '@prisma/client';
import { z } from 'zod';

import { ApiError } from '../../common/errors/api-error';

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

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function validateContractId(contractId: unknown): string {
  const parsed = uuidSchema.safeParse(contractId);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã hợp đồng phải là UUID hợp lệ', {
      contractId: parsed.error.issues.map((issue) => issue.message),
    });
  }
  return parsed.data;
}

export function validateRenewalParams(contractId: unknown, renewalId: unknown) {
  const validContractId = validateContractId(contractId);
  const parsedRenewalId = uuidSchema.safeParse(renewalId);
  if (!parsedRenewalId.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã đề xuất gia hạn phải là UUID hợp lệ', {
      renewalId: parsedRenewalId.error.issues.map((issue) => issue.message),
    });
  }
  return { contractId: validContractId, renewalId: parsedRenewalId.data };
}

const createRenewalSchema = z.strictObject({
  proposedEndDate: dateStringSchema,
  proposedRent: z.number().finite().positive().max(999999999999.99).optional(),
  note: z.string().trim().min(1).max(1000).optional(),
});

export function validateCreateRenewal(contractId: unknown, body: unknown) {
  const validContractId = validateContractId(contractId);
  const parsed = createRenewalSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đề xuất gia hạn không hợp lệ', toFieldErrors(parsed.error));
  }
  return {
    contractId: validContractId,
    proposedEndDate: parseCalendarDate(parsed.data.proposedEndDate, 'proposedEndDate'),
    proposedRent: parsed.data.proposedRent !== undefined ? new Prisma.Decimal(parsed.data.proposedRent.toFixed(2)) : null,
    note: parsed.data.note ?? null,
  };
}

const respondRenewalSchema = z.strictObject({
  decision: z.enum(['ACCEPTED', 'REJECTED']),
  responseNote: z.string().trim().min(1).max(1000).optional(),
});

export function validateRespondRenewal(contractId: unknown, renewalId: unknown, body: unknown) {
  const params = validateRenewalParams(contractId, renewalId);
  const parsed = respondRenewalSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu phản hồi gia hạn không hợp lệ', toFieldErrors(parsed.error));
  }
  return {
    ...params,
    decision: parsed.data.decision,
    responseNote: parsed.data.responseNote ?? null,
  };
}
