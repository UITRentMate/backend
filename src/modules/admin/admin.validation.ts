import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import {
  ADMIN_ROOM_OCCUPANCY_STATUSES,
  ADMIN_ROOM_VISIBILITY_STATUSES,
  ADMIN_USER_ACCOUNT_STATUSES,
  ADMIN_USER_ROLES,
  type ListAdminAuditLogsQuery,
  type ListAdminRoomsQuery,
  type ListAdminUsersQuery,
  type LockAdminRoomInput,
  type LockAdminUserInput,
  type UnlockAdminRoomInput,
  type UnlockAdminUserInput,
  type WarnAdminUserInput,
} from './admin.types';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const DEFAULT_ADMIN_USERS_PAGE = 1;
export const DEFAULT_ADMIN_USERS_LIMIT = 20;
export const MAX_ADMIN_USERS_LIMIT = 100;
export const MIN_ADMIN_REASON_LENGTH = 5;
export const MAX_ADMIN_REASON_LENGTH = 1000;

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

function parseZod<T>(schema: z.ZodType<T>, data: unknown): T {
  const result = schema.safeParse(data);
  if (result.success) {
    return result.data;
  }
  throw new ApiError(
    400,
    'VALIDATION_ERROR',
    'Dữ liệu đầu vào không hợp lệ',
    toFieldErrors(result.error),
  );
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

function strictIntQueryField(
  fieldLabel: string,
  min: number,
  max?: number,
) {
  let numSchema = z
    .number({ error: `${fieldLabel} phải là số nguyên` })
    .int(`${fieldLabel} phải là số nguyên`)
    .min(min, `${fieldLabel} phải lớn hơn hoặc bằng ${min}`);

  if (max !== undefined) {
    numSchema = numSchema.max(max, `${fieldLabel} không được vượt quá ${max}`);
  }

  return z.preprocess((val) => {
    const normalized = emptyStringToUndefined(val);
    if (normalized === undefined) {
      return undefined;
    }
    if (typeof normalized === 'string') {
      const trimmed = normalized.trim();
      if (!/^\d+$/.test(trimmed)) {
        return normalized;
      }
      const parsed = Number(trimmed);
      return Number.isSafeInteger(parsed) ? parsed : normalized;
    }
    return normalized;
  }, numSchema.optional());
}

function booleanQueryField(fieldLabel: string) {
  return z.preprocess((val) => {
    const normalized = emptyStringToUndefined(val);
    if (normalized === undefined) {
      return undefined;
    }
    if (normalized === 'true') {
      return true;
    }
    if (normalized === 'false') {
      return false;
    }
    return normalized;
  }, z.boolean({ error: `${fieldLabel} phải là true hoặc false` }).optional());
}

function uuidParamSchema(paramName: string) {
  return z
    .string({ error: `${paramName} phải là UUID hợp lệ` })
    .trim()
    .regex(UUID_REGEX, `${paramName} phải là UUID hợp lệ`)
    .transform((val) => val.toLowerCase());
}

const userIdParamSchema = uuidParamSchema('userId');
const roomIdParamSchema = uuidParamSchema('roomId');
const logIdParamSchema = uuidParamSchema('logId');

const DATE_ONLY_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function isValidCalendarDate(dateStr: string): boolean {
  if (!DATE_ONLY_REGEX.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

function parseDateFilterField(fieldLabel: string, bound: 'start' | 'end') {
  return z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: `${fieldLabel} phải là chuỗi ngày YYYY-MM-DD hoặc ISO datetime` })
      .trim()
      .refine(
        (val) => {
          if (DATE_ONLY_REGEX.test(val)) {
            return isValidCalendarDate(val);
          }
          if (ISO_DATETIME_REGEX.test(val)) {
            return (
              isValidCalendarDate(val.slice(0, 10)) &&
              !Number.isNaN(new Date(val).getTime())
            );
          }
          return false;
        },
        `${fieldLabel} phải là ngày YYYY-MM-DD hợp lệ hoặc ISO datetime`,
      )
      .transform((val) => {
        if (DATE_ONLY_REGEX.test(val)) {
          return bound === 'start'
            ? new Date(`${val}T00:00:00.000Z`)
            : new Date(`${val}T23:59:59.999Z`);
        }
        return new Date(val);
      })
      .optional(),
  );
}

function optionalUuidQueryField(fieldLabel: string) {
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

const listAuditLogsQuerySchema = z
  .strictObject({
    entityType: z.preprocess(
      emptyStringToUndefined,
      z
        .string({ error: 'entityType phải là chuỗi' })
        .trim()
        .min(1, 'entityType không được để trống')
        .max(60, 'entityType tối đa 60 ký tự')
        .optional(),
    ),
    entityId: optionalUuidQueryField('entityId'),
    action: z.preprocess(
      emptyStringToUndefined,
      z
        .string({ error: 'action phải là chuỗi' })
        .trim()
        .min(1, 'action không được để trống')
        .max(60, 'action tối đa 60 ký tự')
        .optional(),
    ),
    actorId: optionalUuidQueryField('actorId'),
    from: parseDateFilterField('from', 'start'),
    to: parseDateFilterField('to', 'end'),
    page: strictIntQueryField('page', 1),
    limit: strictIntQueryField('limit', 1, MAX_ADMIN_USERS_LIMIT),
  })
  .superRefine((data, ctx) => {
    if (data.from && data.to && data.from.getTime() > data.to.getTime()) {
      ctx.addIssue({
        code: 'custom',
        path: ['from'],
        message: 'from không được lớn hơn to',
      });
    }
  });

const listUsersQuerySchema = z.strictObject({
  role: z.preprocess(
    emptyStringToUndefined,
    z
      .enum(ADMIN_USER_ROLES, {
        error: 'Vai trò phải là Người thuê, Chủ trọ hoặc Quản trị viên',
      })
      .optional(),
  ),
  accountStatus: z.preprocess(
    emptyStringToUndefined,
    z
      .enum(ADMIN_USER_ACCOUNT_STATUSES, {
        error: 'Trạng thái tài khoản phải là Đang hoạt động, Đã khóa, Không hoạt động hoặc Đã xóa',
      })
      .optional(),
  ),
  hasBadDebt: booleanQueryField('hasBadDebt'),
  keyword: z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: 'keyword phải là chuỗi' })
      .trim()
      .max(200, 'keyword tối đa 200 ký tự')
      .optional(),
  ),
  page: strictIntQueryField('page', 1),
  limit: strictIntQueryField('limit', 1, MAX_ADMIN_USERS_LIMIT),
});

const lockUserBodySchema = z.strictObject({
  reason: z
    .string({ error: 'reason là bắt buộc và phải là chuỗi' })
    .trim()
    .min(
      MIN_ADMIN_REASON_LENGTH,
      `reason phải có ít nhất ${MIN_ADMIN_REASON_LENGTH} ký tự`,
    )
    .max(
      MAX_ADMIN_REASON_LENGTH,
      `reason không được vượt quá ${MAX_ADMIN_REASON_LENGTH} ký tự`,
    ),
});

const unlockUserBodySchema = z.strictObject({
  reason: z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: 'reason phải là chuỗi' })
      .trim()
      .max(
        MAX_ADMIN_REASON_LENGTH,
        `reason không được vượt quá ${MAX_ADMIN_REASON_LENGTH} ký tự`,
      )
      .optional(),
  ),
});

const warnUserBodySchema = z.strictObject({
  message: z
    .string({ error: 'message là bắt buộc và phải là chuỗi' })
    .trim()
    .min(
      MIN_ADMIN_REASON_LENGTH,
      `message phải có ít nhất ${MIN_ADMIN_REASON_LENGTH} ký tự`,
    )
    .max(
      MAX_ADMIN_REASON_LENGTH,
      `message không được vượt quá ${MAX_ADMIN_REASON_LENGTH} ký tự`,
    ),
  relatedComplaintId: z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: 'relatedComplaintId phải là UUID hợp lệ' })
      .trim()
      .regex(UUID_REGEX, 'relatedComplaintId phải là UUID hợp lệ')
      .transform((val) => val.toLowerCase())
      .optional(),
  ),
});

export function validateAdminUserIdParam(userId: unknown): string {
  return parseZod(userIdParamSchema, userId);
}

export function validateListAdminUsersQuery(query: unknown): ListAdminUsersQuery {
  const parsed = parseZod(listUsersQuerySchema, query ?? {});
  return {
    role: parsed.role,
    accountStatus: parsed.accountStatus,
    hasBadDebt: parsed.hasBadDebt,
    keyword: parsed.keyword,
    page: parsed.page ?? DEFAULT_ADMIN_USERS_PAGE,
    limit: parsed.limit ?? DEFAULT_ADMIN_USERS_LIMIT,
  };
}

export function validateLockAdminUserBody(body: unknown): LockAdminUserInput {
  return parseZod(lockUserBodySchema, body ?? {});
}

export function validateUnlockAdminUserBody(body: unknown): UnlockAdminUserInput {
  return parseZod(unlockUserBodySchema, body ?? {});
}

export function validateWarnAdminUserBody(body: unknown): WarnAdminUserInput {
  return parseZod(warnUserBodySchema, body ?? {});
}

const listRoomsQuerySchema = z.strictObject({
  adminLocked: booleanQueryField('adminLocked'),
  visibilityStatus: z.preprocess(
    emptyStringToUndefined,
    z
      .enum(ADMIN_ROOM_VISIBILITY_STATUSES, {
        error: 'Trạng thái hiển thị phải là Đang hiển thị hoặc Đang ẩn',
      })
      .optional(),
  ),
  occupancyStatus: z.preprocess(
    emptyStringToUndefined,
    z
      .enum(ADMIN_ROOM_OCCUPANCY_STATUSES, {
        error: 'Trạng thái vận hành phải là Còn trống, Đang giữ chỗ, Đang cho thuê hoặc Đang bảo trì',
      })
      .optional(),
  ),
  keyword: z.preprocess(
    emptyStringToUndefined,
    z
      .string({ error: 'keyword phải là chuỗi' })
      .trim()
      .max(200, 'keyword tối đa 200 ký tự')
      .optional(),
  ),
  page: strictIntQueryField('page', 1),
  limit: strictIntQueryField('limit', 1, MAX_ADMIN_USERS_LIMIT),
});

export function validateAdminRoomIdParam(roomId: unknown): string {
  return parseZod(roomIdParamSchema, roomId);
}

export function validateListAdminRoomsQuery(query: unknown): ListAdminRoomsQuery {
  const parsed = parseZod(listRoomsQuerySchema, query ?? {});
  return {
    adminLocked: parsed.adminLocked,
    visibilityStatus: parsed.visibilityStatus,
    occupancyStatus: parsed.occupancyStatus,
    keyword: parsed.keyword,
    page: parsed.page ?? DEFAULT_ADMIN_USERS_PAGE,
    limit: parsed.limit ?? DEFAULT_ADMIN_USERS_LIMIT,
  };
}

export function validateLockAdminRoomBody(body: unknown): LockAdminRoomInput {
  return parseZod(lockUserBodySchema, body ?? {});
}

export function validateUnlockAdminRoomBody(body: unknown): UnlockAdminRoomInput {
  return parseZod(unlockUserBodySchema, body ?? {});
}

export function validateAdminLogIdParam(logId: unknown): string {
  return parseZod(logIdParamSchema, logId);
}

export function validateListAdminAuditLogsQuery(
  query: unknown,
): ListAdminAuditLogsQuery {
  const parsed = parseZod(listAuditLogsQuerySchema, query ?? {});
  return {
    entityType: parsed.entityType,
    entityId: parsed.entityId,
    action: parsed.action,
    actorId: parsed.actorId,
    from: parsed.from,
    to: parsed.to,
    page: parsed.page ?? DEFAULT_ADMIN_USERS_PAGE,
    limit: parsed.limit ?? DEFAULT_ADMIN_USERS_LIMIT,
  };
}
