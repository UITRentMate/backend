import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import type {
  ExportResidenceReportInput,
  RemindResidenceInfoInput,
  ResidenceReportQuery,
} from './residence-report.types';

export const MAX_FILTER_IDS = 200;
export const MAX_NEW_RESIDENTS_DAYS = 3650;
export const MAX_CUSTOM_MESSAGE_LENGTH = 300;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const uuidSchema = z
  .string({ error: 'Giá trị phải là chuỗi UUID hợp lệ' })
  .trim()
  .regex(UUID_REGEX, 'Giá trị phải là UUID hợp lệ')
  .transform((value) => value.toLowerCase());

function deduplicate(values: readonly string[]): string[] {
  return Array.from(new Set(values));
}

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

function normalizeQueryIdArray(raw: unknown): unknown {
  if (raw === undefined || raw === null || raw === '') {
    return undefined;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') {
      return undefined;
    }
    return trimmed.split(',').map((item) => item.trim());
  }
  if (Array.isArray(raw)) {
    const flattened: unknown[] = [];
    for (const entry of raw) {
      if (typeof entry === 'string') {
        const trimmed = entry.trim();
        if (trimmed.includes(',')) {
          for (const part of trimmed.split(',')) {
            flattened.push(part.trim());
          }
        } else {
          flattened.push(trimmed);
        }
      } else {
        flattened.push(entry);
      }
    }
    return flattened;
  }
  return raw;
}

const queryIdListSchema = (fieldLabel: string) =>
  z.preprocess(
    normalizeQueryIdArray,
    z
      .array(uuidSchema, { error: `${fieldLabel} phải là danh sách UUID hợp lệ` })
      .max(MAX_FILTER_IDS, `${fieldLabel} không được vượt quá ${MAX_FILTER_IDS} phần tử`)
      .transform(deduplicate)
      .optional(),
  );

const bodyIdListSchema = (fieldLabel: string, minItems = 0) => {
  let arraySchema = z.array(uuidSchema, {
    error: `${fieldLabel} phải là danh sách UUID hợp lệ`,
  });
  if (minItems > 0) {
    arraySchema = arraySchema.min(
      minItems,
      `${fieldLabel} phải có ít nhất ${minItems} phần tử nếu được cung cấp`,
    );
  }
  return arraySchema
    .max(MAX_FILTER_IDS, `${fieldLabel} không được vượt quá ${MAX_FILTER_IDS} phần tử`)
    .transform(deduplicate)
    .optional();
};

const optionalPositiveDaysQuerySchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null || val === '') {
      return undefined;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') {
        return undefined;
      }
      if (!/^-?\d+$/.test(trimmed)) {
        return val;
      }
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : val;
    }
    return val;
  },
  z
    .number({ error: 'newResidentsWithinDays phải là số nguyên' })
    .int('newResidentsWithinDays phải là số nguyên')
    .min(1, 'newResidentsWithinDays phải từ 1 đến 3650')
    .max(MAX_NEW_RESIDENTS_DAYS, `newResidentsWithinDays không được vượt quá ${MAX_NEW_RESIDENTS_DAYS}`)
    .optional(),
);

const onlyMissingDataQuerySchema = z.preprocess(
  (val) => {
    if (val === undefined || val === null || val === '') {
      return false;
    }
    if (typeof val === 'boolean') {
      return val;
    }
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true') return true;
      if (normalized === 'false') return false;
    }
    return val;
  },
  z.boolean({ error: 'onlyMissingData phải là boolean (true hoặc false)' }),
);

const residenceReportQuerySchema = z.object({
  roomIds: queryIdListSchema('roomIds'),
  residentUserIds: queryIdListSchema('residentUserIds'),
  newResidentsWithinDays: optionalPositiveDaysQuerySchema,
  onlyMissingData: onlyMissingDataQuerySchema,
});

const exportResidenceReportBodySchema = z
  .object({
    format: z
      .enum(['CSV', 'XLSX'], { error: 'Định dạng xuất file chỉ hỗ trợ CSV hoặc XLSX' })
      .default('CSV'),
    roomIds: bodyIdListSchema('roomIds', 1),
    residentUserIds: bodyIdListSchema('residentUserIds', 1),
    newResidentsWithinDays: z
      .number({ error: 'newResidentsWithinDays phải là số nguyên' })
      .int('newResidentsWithinDays phải là số nguyên')
      .min(1, 'newResidentsWithinDays phải từ 1 đến 3650')
      .max(MAX_NEW_RESIDENTS_DAYS, `newResidentsWithinDays không được vượt quá ${MAX_NEW_RESIDENTS_DAYS}`)
      .optional(),
  })
  .strict();

const remindResidenceReportBodySchema = z
  .object({
    residentUserIds: bodyIdListSchema('residentUserIds', 1),
    customMessage: z
      .string({ error: 'customMessage phải là chuỗi ký tự' })
      .trim()
      .min(1, 'customMessage không được để trống nếu được cung cấp')
      .max(
        MAX_CUSTOM_MESSAGE_LENGTH,
        `customMessage không được vượt quá ${MAX_CUSTOM_MESSAGE_LENGTH} ký tự`,
      )
      .optional(),
  })
  .strict();

export function validatePropertyId(propertyId: unknown): string {
  if (typeof propertyId !== 'string' || !UUID_REGEX.test(propertyId.trim())) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      propertyId: ['Mã khu trọ phải là UUID hợp lệ'],
    });
  }
  return propertyId.trim().toLowerCase();
}

export function validateResidenceReportQuery(query: unknown): ResidenceReportQuery {
  const normalized = query && typeof query === 'object' ? query : {};
  const parsed = parseZod(residenceReportQuerySchema, normalized);
  return {
    roomIds: parsed.roomIds,
    residentUserIds: parsed.residentUserIds,
    newResidentsWithinDays: parsed.newResidentsWithinDays,
    onlyMissingData: parsed.onlyMissingData,
  };
}

export function validateExportResidenceReportBody(body: unknown): ExportResidenceReportInput {
  if (body === undefined || body === null) {
    return { format: 'CSV' };
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      _: ['Body JSON không hợp lệ'],
    });
  }
  return parseZod(exportResidenceReportBodySchema, body);
}

export function validateRemindResidenceReportBody(body: unknown): RemindResidenceInfoInput {
  if (body === undefined || body === null) {
    return {};
  }
  if (typeof body !== 'object' || Array.isArray(body)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      _: ['Body JSON không hợp lệ'],
    });
  }
  return parseZod(remindResidenceReportBodySchema, body);
}
