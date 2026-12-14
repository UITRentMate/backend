import { z } from 'zod';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_GENDER,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
  type CookingFrequency,
  type NoiseLevel,
  type PreferredGender,
  type RoommateGender,
  type RoommateProfileStatus,
  type SleepSchedule,
} from '../../common/constants/roommate.constants';
import { ApiError } from '../../common/errors/api-error';
import {
  MAX_ROOMMATE_BUDGET,
  ROOMMATE_PAGINATION,
  type ListRoommateCandidatesQuery,
  type UpdateRoommateVisibilityInput,
  type UpsertRoommateProfileInput,
} from './roommate.types';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const GENDER_VALUES = Object.values(ROOMMATE_GENDER) as [RoommateGender, ...RoommateGender[]];
const PREFERRED_GENDER_VALUES = Object.values(PREFERRED_GENDER) as [
  PreferredGender,
  ...PreferredGender[],
];
const SLEEP_SCHEDULE_VALUES = Object.values(SLEEP_SCHEDULE) as [
  SleepSchedule,
  ...SleepSchedule[],
];
const COOKING_FREQUENCY_VALUES = Object.values(COOKING_FREQUENCY) as [
  CookingFrequency,
  ...CookingFrequency[],
];
const NOISE_LEVEL_VALUES = Object.values(NOISE_LEVEL) as [NoiseLevel, ...NoiseLevel[]];
const PROFILE_STATUS_VALUES = Object.values(ROOMMATE_PROFILE_STATUS) as [
  RoommateProfileStatus,
  ...RoommateProfileStatus[],
];

function hasValidDistrictToken(raw: string): boolean {
  return raw
    .split(',')
    .map((part) =>
      part
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .replace(/[đĐ]/g, 'd')
        .toLowerCase()
        .replace(/\s+/g, ' ')
        .trim(),
    )
    .some((token) => token.length >= 2);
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

function optionalNullableTrimmedString(maxLength: number, label: string) {
  return z
    .union([
      z
        .string({ error: `${label} phải là chuỗi ký tự` })
        .trim()
        .max(maxLength, `${label} tối đa ${maxLength} ký tự`)
        .transform((val) => (val === '' ? null : val)),
      z.null(),
    ])
    .optional();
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

function strictNumberQueryField(label: string) {
  return z.preprocess((val) => {
    if (val === undefined) {
      return undefined;
    }
    if (typeof val === 'number') {
      return val;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (trimmed === '') {
        return NaN;
      }
      const parsed = Number(trimmed);
      return Number.isFinite(parsed) ? parsed : NaN;
    }
    return val;
  }, z.number({ error: `${label} phải là số hợp lệ` }).finite(`${label} phải là số hữu hạn`));
}

function strictBooleanQueryField(label: string) {
  return z.preprocess((val) => {
    if (val === undefined) {
      return undefined;
    }
    if (typeof val === 'boolean') {
      return val;
    }
    if (typeof val === 'string') {
      const normalized = val.trim().toLowerCase();
      if (normalized === 'true') {
        return true;
      }
      if (normalized === 'false') {
        return false;
      }
    }
    return val;
  }, z.boolean({ error: `${label} phải là true hoặc false` }).optional());
}

const upsertRoommateProfileSchema = z
  .object({
    gender: z.enum(GENDER_VALUES, { error: 'Giới tính phải là MALE hoặc FEMALE' }),
    preferredGender: z.enum(PREFERRED_GENDER_VALUES, {
      error: 'Giới tính mong muốn phải là MALE, FEMALE hoặc ANY',
    }),
    districtKeyword: z
      .string({ error: 'Khu vực mong muốn phải là chuỗi ký tự' })
      .trim()
      .min(2, 'Khu vực mong muốn phải có ít nhất 2 ký tự')
      .max(180, 'Khu vực mong muốn tối đa 180 ký tự')
      .refine(hasValidDistrictToken, 'Khu vực mong muốn phải có ít nhất 1 từ khóa dài từ 2 ký tự'),
    maxBudget: z
      .number({ error: 'Ngân sách tối đa phải là số hợp lệ' })
      .finite('Ngân sách tối đa phải là số hữu hạn')
      .gt(0, 'Ngân sách tối đa phải lớn hơn 0')
      .max(MAX_ROOMMATE_BUDGET, `Ngân sách tối đa không vượt quá ${MAX_ROOMMATE_BUDGET}`),
    sleepSchedule: z.enum(SLEEP_SCHEDULE_VALUES, {
      error: 'Giờ giấc sinh hoạt phải là EARLY, FLEXIBLE hoặc LATE',
    }),
    smoking: z.boolean({ error: 'Trường smoking phải là boolean' }),
    hasPets: z.boolean({ error: 'Trường hasPets phải là boolean' }),
    cookingFrequency: z.enum(COOKING_FREQUENCY_VALUES, {
      error: 'Tần suất nấu ăn phải là RARELY, OCCASIONALLY hoặc FREQUENTLY',
    }),
    noiseLevel: z.enum(NOISE_LEVEL_VALUES, {
      error: 'Mức độ ồn ào phải là QUIET, MODERATE hoặc LIVELY',
    }),
    university: optionalNullableTrimmedString(150, 'Trường đại học'),
    major: optionalNullableTrimmedString(150, 'Chuyên ngành'),
    hometown: optionalNullableTrimmedString(150, 'Quê quán'),
    bio: optionalNullableTrimmedString(2000, 'Giới thiệu bản thân'),
    status: z
      .enum(PROFILE_STATUS_VALUES, {
        error: 'Trạng thái hồ sơ phải là SEARCHING hoặc PAUSED',
      })
      .optional(),
  })
  .strict();

const updateRoommateVisibilitySchema = z
  .object({
    status: z.enum(PROFILE_STATUS_VALUES, {
      error: 'Trạng thái hồ sơ phải là SEARCHING hoặc PAUSED',
    }),
  })
  .strict();

const listRoommateCandidatesQuerySchema = z
  .object({
    page: strictIntQueryField('page', 1).default(ROOMMATE_PAGINATION.DEFAULT_PAGE),
    pageSize: strictIntQueryField('pageSize', 1, ROOMMATE_PAGINATION.MAX_PAGE_SIZE).default(
      ROOMMATE_PAGINATION.DEFAULT_PAGE_SIZE,
    ),
    district: z
      .string({ error: 'district phải là chuỗi ký tự' })
      .trim()
      .min(2, 'district phải có ít nhất 2 ký tự')
      .max(180, 'district tối đa 180 ký tự')
      .optional(),
    university: z
      .string({ error: 'university phải là chuỗi ký tự' })
      .trim()
      .min(1, 'university không được rỗng')
      .max(150, 'university tối đa 150 ký tự')
      .optional(),
    minBudget: strictNumberQueryField('minBudget')
      .pipe(z.number().min(0, 'minBudget phải >= 0').max(MAX_ROOMMATE_BUDGET))
      .optional(),
    maxBudget: strictNumberQueryField('maxBudget')
      .pipe(z.number().gt(0, 'maxBudget phải lớn hơn 0').max(MAX_ROOMMATE_BUDGET))
      .optional(),
    preferredGender: z
      .enum(GENDER_VALUES, { error: 'preferredGender phải là MALE hoặc FEMALE' })
      .optional(),
    sleepSchedule: z
      .enum(SLEEP_SCHEDULE_VALUES, {
        error: 'sleepSchedule phải là EARLY, FLEXIBLE hoặc LATE',
      })
      .optional(),
    smoking: strictBooleanQueryField('smoking'),
    hasPets: strictBooleanQueryField('hasPets'),
  })
  .strict()
  .superRefine((data, ctx) => {
    if (
      data.minBudget !== undefined &&
      data.maxBudget !== undefined &&
      data.minBudget > data.maxBudget
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['minBudget'],
        message: 'minBudget không được lớn hơn maxBudget',
      });
    }
  });

const profileIdParamSchema = z
  .string({ error: 'profileId phải là UUID hợp lệ' })
  .trim()
  .regex(UUID_REGEX, 'profileId phải là UUID hợp lệ')
  .transform((val) => val.toLowerCase());

export function validateUpsertRoommateProfileBody(body: unknown): UpsertRoommateProfileInput {
  return parseZod(upsertRoommateProfileSchema, body);
}

export function validateUpdateRoommateVisibilityBody(
  body: unknown,
): UpdateRoommateVisibilityInput {
  return parseZod(updateRoommateVisibilitySchema, body);
}

export function validateListRoommateCandidatesQuery(
  query: unknown,
): ListRoommateCandidatesQuery {
  return parseZod(listRoommateCandidatesQuerySchema, query);
}

export function validateProfileIdParam(profileId: unknown): string {
  const result = profileIdParamSchema.safeParse(profileId);
  if (!result.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      profileId: ['profileId phải là UUID hợp lệ'],
    });
  }
  return result.data;
}
