import { z } from 'zod';
import {
  ROOMMATE_CONNECTION_STATUS,
  type RoommateConnectionStatus,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  MAX_CONNECTION_MESSAGE_LENGTH,
  MAX_CONNECTION_PAGE,
  ROOMMATE_CONNECTION_DIRECTION,
  type CreateRoommateConnectionInput,
  type ListRoommateConnectionsQuery,
  type RoommateConnectionDirection,
} from './connection.types';
import { ROOMMATE_PAGINATION } from './roommate.types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const DIRECTION_VALUES = Object.values(ROOMMATE_CONNECTION_DIRECTION) as [
  RoommateConnectionDirection,
  ...RoommateConnectionDirection[],
];

const CONNECTION_STATUS_VALUES = Object.values(ROOMMATE_CONNECTION_STATUS) as [
  RoommateConnectionStatus,
  ...RoommateConnectionStatus[],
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

function strictIntQueryField(label: string, min: number, max?: number) {
  return z.preprocess(
    (val) => {
      if (val === undefined) {
        return undefined;
      }
      if (typeof val === 'number') {
        return val;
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
    max !== undefined
      ? z
          .number({ error: `${label} phải là số nguyên hợp lệ` })
          .int(`${label} phải là số nguyên`)
          .min(min, `${label} phải >= ${min}`)
          .max(max, `${label} phải <= ${max}`)
          .optional()
      : z
          .number({ error: `${label} phải là số nguyên hợp lệ` })
          .int(`${label} phải là số nguyên`)
          .min(min, `${label} phải >= ${min}`)
          .optional(),
  );
}

const createConnectionSchema = z
  .object({
    receiverProfileId: z
      .string({ error: 'receiverProfileId phải là UUID hợp lệ' })
      .trim()
      .regex(UUID_REGEX, 'receiverProfileId phải là UUID hợp lệ')
      .transform((val) => val.toLowerCase()),
    message: z
      .union([
        z
          .string({ error: 'Lời nhắn phải là chuỗi ký tự' })
          .trim()
          .max(
            MAX_CONNECTION_MESSAGE_LENGTH,
            `Lời nhắn tối đa ${MAX_CONNECTION_MESSAGE_LENGTH} ký tự`,
          )
          .transform((val) => (val === '' ? null : val)),
        z.null(),
      ])
      .optional()
      .transform((val) => val ?? null),
  })
  .strict();

const listConnectionsQuerySchema = z
  .object({
    direction: z
      .enum(DIRECTION_VALUES, {
        error: 'Hướng lời mời chỉ chấp nhận Đã gửi, Đã nhận hoặc Tất cả',
      })
      .default(ROOMMATE_CONNECTION_DIRECTION.ALL),
    status: z
      .enum(CONNECTION_STATUS_VALUES, {
        error: 'Trạng thái lời mời chỉ chấp nhận Chờ phản hồi, Đã chấp nhận, Đã từ chối hoặc Đã hủy',
      })
      .optional(),
    page: strictIntQueryField('page', 1, MAX_CONNECTION_PAGE).default(
      ROOMMATE_PAGINATION.DEFAULT_PAGE,
    ),
    pageSize: strictIntQueryField('pageSize', 1, ROOMMATE_PAGINATION.MAX_PAGE_SIZE).default(
      ROOMMATE_PAGINATION.DEFAULT_PAGE_SIZE,
    ),
  })
  .strict();

const connectionIdParamSchema = z
  .string({ error: 'connectionId phải là UUID hợp lệ' })
  .trim()
  .regex(UUID_REGEX, 'connectionId phải là UUID hợp lệ')
  .transform((val) => val.toLowerCase());

export function validateCreateConnectionBody(body: unknown): CreateRoommateConnectionInput {
  return parseZod(createConnectionSchema, body);
}

export function validateListConnectionsQuery(query: unknown): ListRoommateConnectionsQuery {
  return parseZod(listConnectionsQuerySchema, query);
}

export function validateConnectionIdParam(connectionId: unknown): string {
  const result = connectionIdParamSchema.safeParse(connectionId);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      connectionId: ['connectionId phải là UUID hợp lệ'],
    });
  }
  return result.data;
}
