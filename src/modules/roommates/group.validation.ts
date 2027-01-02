import { z } from 'zod';
import {
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_RULES,
  type RoommateGroupInvitationStatus,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  GROUP_INVITATION_DIRECTION,
  GROUP_INVITATION_RESPOND_STATUS,
  MAX_GROUP_DESCRIPTION_LENGTH,
  MAX_GROUP_DISTRICT_LENGTH,
  MAX_GROUP_INVITATION_MESSAGE_LENGTH,
  MAX_GROUP_INVITATION_PAGE,
  MAX_GROUP_NAME_LENGTH,
  type CreateGroupInvitationInput,
  type CreateRoommateGroupInput,
  type GroupInvitationDirection,
  type GroupInvitationRespondStatus,
  type JoinGroupByCodeInput,
  type ListGroupInvitationsQuery,
  type RespondGroupInvitationInput,
  type TransferGroupLeaderInput,
} from './group.types';
import { ROOMMATE_PAGINATION } from './roommate.types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const GROUP_CODE_REGEX = new RegExp(`^[A-Z0-9]{${ROOMMATE_RULES.GROUP_CODE_LENGTH}}$`);

const DIRECTION_VALUES = Object.values(GROUP_INVITATION_DIRECTION) as [
  GroupInvitationDirection,
  ...GroupInvitationDirection[],
];

const INVITATION_STATUS_VALUES = Object.values(ROOMMATE_GROUP_INVITATION_STATUS) as [
  RoommateGroupInvitationStatus,
  ...RoommateGroupInvitationStatus[],
];

const RESPOND_STATUS_VALUES = Object.values(GROUP_INVITATION_RESPOND_STATUS) as [
  GroupInvitationRespondStatus,
  ...GroupInvitationRespondStatus[],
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
      if (val === undefined) return undefined;
      if (typeof val === 'number') return val;
      if (typeof val === 'string') {
        const trimmed = val.trim();
        if (!/^\d+$/.test(trimmed)) return val;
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

const uuidField = (fieldName: string) =>
  z
    .string({ error: `${fieldName} phải là UUID hợp lệ` })
    .trim()
    .regex(UUID_REGEX, `${fieldName} phải là UUID hợp lệ`)
    .transform((val) => val.toLowerCase());

const createGroupSchema = z
  .object({
    name: z
      .string({ error: 'Tên nhóm là bắt buộc' })
      .trim()
      .min(1, 'Tên nhóm không được để trống')
      .max(MAX_GROUP_NAME_LENGTH, `Tên nhóm tối đa ${MAX_GROUP_NAME_LENGTH} ký tự`),
    description: z
      .union([
        z
          .string({ error: 'Mô tả nhóm phải là chuỗi ký tự' })
          .trim()
          .max(
            MAX_GROUP_DESCRIPTION_LENGTH,
            `Mô tả nhóm tối đa ${MAX_GROUP_DESCRIPTION_LENGTH} ký tự`,
          )
          .transform((val) => (val === '' ? null : val)),
        z.null(),
      ])
      .optional()
      .transform((val) => val ?? null),
    districtKeyword: z
      .string({ error: 'Khu vực mong muốn là bắt buộc' })
      .trim()
      .min(1, 'Khu vực mong muốn không được để trống')
      .max(
        MAX_GROUP_DISTRICT_LENGTH,
        `Khu vực mong muốn tối đa ${MAX_GROUP_DISTRICT_LENGTH} ký tự`,
      ),
    budgetPerPerson: z
      .number({ error: 'Ngân sách mỗi người phải là số hợp lệ' })
      .finite('Ngân sách mỗi người phải là số hữu hạn')
      .positive('Ngân sách mỗi người phải lớn hơn 0'),
    maxMembers: z
      .number({ error: 'Số thành viên tối đa phải là số nguyên' })
      .int('Số thành viên tối đa phải là số nguyên')
      .min(
        ROOMMATE_RULES.MIN_GROUP_CAPACITY,
        `Số thành viên tối đa phải từ ${ROOMMATE_RULES.MIN_GROUP_CAPACITY} đến ${ROOMMATE_RULES.MAX_GROUP_CAPACITY}`,
      )
      .max(
        ROOMMATE_RULES.MAX_GROUP_CAPACITY,
        `Số thành viên tối đa phải từ ${ROOMMATE_RULES.MIN_GROUP_CAPACITY} đến ${ROOMMATE_RULES.MAX_GROUP_CAPACITY}`,
      ),
  })
  .strict();

const createInvitationSchema = z
  .object({
    invitedProfileId: uuidField('invitedProfileId'),
    message: z
      .union([
        z
          .string({ error: 'Lời nhắn phải là chuỗi ký tự' })
          .trim()
          .max(
            MAX_GROUP_INVITATION_MESSAGE_LENGTH,
            `Lời nhắn tối đa ${MAX_GROUP_INVITATION_MESSAGE_LENGTH} ký tự`,
          )
          .transform((val) => (val === '' ? null : val)),
        z.null(),
      ])
      .optional()
      .transform((val) => val ?? null),
  })
  .strict();

const listInvitationsQuerySchema = z
  .object({
    direction: z
      .enum(DIRECTION_VALUES, {
        error: 'Hướng lời mời nhóm chỉ chấp nhận Đã nhận, Đã gửi hoặc Tất cả',
      })
      .default(GROUP_INVITATION_DIRECTION.ALL),
    status: z
      .enum(INVITATION_STATUS_VALUES, {
        error: 'Trạng thái lời mời nhóm chỉ chấp nhận Chờ phản hồi, Đã chấp nhận, Đã từ chối hoặc Đã hủy',
      })
      .optional(),
    page: strictIntQueryField('page', 1, MAX_GROUP_INVITATION_PAGE).default(
      ROOMMATE_PAGINATION.DEFAULT_PAGE,
    ),
    pageSize: strictIntQueryField('pageSize', 1, ROOMMATE_PAGINATION.MAX_PAGE_SIZE).default(
      ROOMMATE_PAGINATION.DEFAULT_PAGE_SIZE,
    ),
  })
  .strict();

const respondInvitationSchema = z
  .object({
    status: z.enum(RESPOND_STATUS_VALUES, {
      error: 'Trạng thái phản hồi chỉ chấp nhận Đã chấp nhận, Đã từ chối hoặc Đã hủy',
    }),
  })
  .strict();

const joinByCodeSchema = z
  .object({
    groupCode: z
      .string({ error: 'Mã mời nhóm là bắt buộc' })
      .trim()
      .transform((val) => val.toUpperCase())
      .refine(
        (val) => GROUP_CODE_REGEX.test(val),
        `Mã mời nhóm phải gồm đúng ${ROOMMATE_RULES.GROUP_CODE_LENGTH} ký tự chữ in hoa hoặc số`,
      ),
  })
  .strict();

const transferLeaderSchema = z
  .object({
    targetProfileId: uuidField('targetProfileId'),
  })
  .strict();

function validateUuidParam(value: unknown, fieldName: string): string {
  const result = uuidField(fieldName).safeParse(value);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      [fieldName]: [`${fieldName} phải là UUID hợp lệ`],
    });
  }
  return result.data;
}

export function validateCreateGroupBody(body: unknown): CreateRoommateGroupInput {
  return parseZod(createGroupSchema, body);
}

export function validateCreateInvitationBody(body: unknown): CreateGroupInvitationInput {
  return parseZod(createInvitationSchema, body);
}

export function validateListInvitationsQuery(query: unknown): ListGroupInvitationsQuery {
  return parseZod(listInvitationsQuerySchema, query);
}

export function validateRespondInvitationBody(body: unknown): RespondGroupInvitationInput {
  return parseZod(respondInvitationSchema, body);
}

export function validateJoinByCodeBody(body: unknown): JoinGroupByCodeInput {
  return parseZod(joinByCodeSchema, body);
}

export function validateTransferLeaderBody(body: unknown): TransferGroupLeaderInput {
  return parseZod(transferLeaderSchema, body);
}

export function validateGroupIdParam(groupId: unknown): string {
  return validateUuidParam(groupId, 'groupId');
}

export function validateInvitationIdParam(invitationId: unknown): string {
  return validateUuidParam(invitationId, 'invitationId');
}

export function validateMemberIdParam(memberId: unknown): string {
  return validateUuidParam(memberId, 'memberId');
}
