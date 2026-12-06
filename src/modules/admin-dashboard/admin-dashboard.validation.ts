import { z } from 'zod';
import { ApiError } from '../../common/errors/api-error';
import {
  DASHBOARD_TREND_PERIODS,
  MAX_DATE_RANGE_DAYS,
  MAX_LOCATION_KEYWORD_LENGTH,
  type AdminDashboardOverviewQuery,
  type AdminDashboardTrendsQuery,
} from './admin-dashboard.types';

const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function isValidCalendarDate(dateStr: string): boolean {
  if (!CALENDAR_DATE_REGEX.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

function calendarDateToDayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

function parseQueryWithSchema<T>(schema: z.ZodType<T>, query: unknown): T {
  const normalized = query === undefined ? {} : query;
  const parsed = schema.safeParse(normalized);
  if (!parsed.success) {
    throw new ApiError(
      400,
      'VALIDATION_ERROR',
      'Dữ liệu đầu vào không hợp lệ',
      toFieldErrors(parsed.error),
    );
  }
  return parsed.data;
}

const dateFieldSchema = (label: string) =>
  z
    .string({ error: `${label} phải là chuỗi ngày YYYY-MM-DD` })
    .regex(CALENDAR_DATE_REGEX, `${label} phải có định dạng YYYY-MM-DD`)
    .refine(isValidCalendarDate, `${label} không phải ngày lịch hợp lệ`)
    .optional();

const locationKeywordSchema = z
  .string({ error: 'Từ khóa khu vực (locationKeyword) phải là chuỗi' })
  .trim()
  .min(1, 'Từ khóa khu vực (locationKeyword) không được để trống')
  .max(
    MAX_LOCATION_KEYWORD_LENGTH,
    `Từ khóa khu vực (locationKeyword) tối đa ${MAX_LOCATION_KEYWORD_LENGTH} ký tự`,
  )
  .optional();

function validateDateRangePair(
  data: { from?: string; to?: string },
  ctx: z.RefinementCtx,
): void {
  if (data.from !== undefined && data.to === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: 'Bắt buộc truyền kèm ngày kết thúc (to) khi có from',
    });
    return;
  }

  if (data.to !== undefined && data.from === undefined) {
    ctx.addIssue({
      code: 'custom',
      path: ['from'],
      message: 'Bắt buộc truyền kèm ngày bắt đầu (from) khi có to',
    });
    return;
  }

  if (data.from !== undefined && data.to !== undefined) {
    const fromIndex = calendarDateToDayIndex(data.from);
    const toIndex = calendarDateToDayIndex(data.to);
    if (fromIndex > toIndex) {
      ctx.addIssue({
        code: 'custom',
        path: ['from'],
        message: 'Ngày bắt đầu (from) không được lớn hơn ngày kết thúc (to)',
      });
      return;
    }

    const spanDays = toIndex - fromIndex + 1;
    if (spanDays > MAX_DATE_RANGE_DAYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['to'],
        message: `Khoảng thời gian thống kê tối đa ${MAX_DATE_RANGE_DAYS} ngày`,
      });
    }
  }
}

const overviewQuerySchema = z
  .strictObject({
    from: dateFieldSchema('Ngày bắt đầu (from)'),
    to: dateFieldSchema('Ngày kết thúc (to)'),
    locationKeyword: locationKeywordSchema,
  })
  .superRefine((data, ctx) => {
    validateDateRangePair(data, ctx);
  });

const trendsQuerySchema = z
  .strictObject({
    period: z
      .enum(DASHBOARD_TREND_PERIODS, {
        error: `period phải thuộc ${DASHBOARD_TREND_PERIODS.join(' | ')}`,
      })
      .optional(),
    from: dateFieldSchema('Ngày bắt đầu (from)'),
    to: dateFieldSchema('Ngày kết thúc (to)'),
    locationKeyword: locationKeywordSchema,
  })
  .superRefine((data, ctx) => {
    if (data.period !== undefined && (data.from !== undefined || data.to !== undefined)) {
      ctx.addIssue({
        code: 'custom',
        path: ['period'],
        message: 'Không thể truyền đồng thời period và from/to',
      });
    }
    validateDateRangePair(data, ctx);
  });

/**
 * Validate tham số truy vấn cho endpoint tổng quan Admin Dashboard (DASH-01).
 */
export function validateAdminDashboardOverviewQuery(
  query: unknown,
): AdminDashboardOverviewQuery {
  return parseQueryWithSchema(overviewQuerySchema, query);
}

/**
 * Validate tham số truy vấn cho endpoint xu hướng Admin Dashboard (DASH-02).
 */
export function validateAdminDashboardTrendsQuery(
  query: unknown,
): AdminDashboardTrendsQuery {
  return parseQueryWithSchema(trendsQuerySchema, query);
}
