import {
  DEFAULT_OVERVIEW_DAYS,
  TRENDS_DAILY_THRESHOLD_DAYS,
  VN_OFFSET_MS,
  type AdminDashboardOverviewQuery,
  type AdminDashboardTrendsQuery,
  type ComplaintAndRepairTrendPointDTO,
  type DashboardTrendGranularity,
  type DashboardTrendPeriod,
  type ResolvedDateRange,
  type ResolvedTrendsRange,
  type TimeSeriesBucketRow,
  type TrendCountPointDTO,
} from './admin-dashboard.types';

const CALENDAR_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const MS_PER_DAY = 24 * 60 * 60 * 1000;

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function formatUtcDateParts(date: Date): string {
  return `${date.getUTCFullYear()}-${pad2(date.getUTCMonth() + 1)}-${pad2(date.getUTCDate())}`;
}

/**
 * Kiểm tra chuỗi có khớp định dạng YYYY-MM-DD và là ngày lịch dương hợp lệ hay không.
 */
export function isValidCalendarDate(dateStr: string): boolean {
  if (!CALENDAR_DATE_REGEX.test(dateStr)) {
    return false;
  }
  const [y, m, d] = dateStr.split('-').map(Number);
  const utc = new Date(Date.UTC(y, m - 1, d));
  return utc.getUTCFullYear() === y && utc.getUTCMonth() === m - 1 && utc.getUTCDate() === d;
}

/**
 * Quy đổi ngày lịch YYYY-MM-DD sang chỉ số ngày nguyên tính từ Unix Epoch.
 */
export function calendarDateToDayIndex(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / MS_PER_DAY);
}

/**
 * Định dạng một mốc thời gian Date sang ngày lịch YYYY-MM-DD theo múi giờ Việt Nam (UTC+7).
 */
export function formatVietnamDate(date: Date): string {
  const vnDate = new Date(date.getTime() + VN_OFFSET_MS);
  return formatUtcDateParts(vnDate);
}

/**
 * Cộng hoặc trừ số ngày lịch dương trên chuỗi YYYY-MM-DD (độc lập múi giờ OS).
 */
export function shiftCalendarDate(dateStr: string, deltaDays: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  return formatUtcDateParts(new Date(Date.UTC(y, m - 1, d + deltaDays)));
}

/**
 * Quy đổi cặp ngày lịch UTC+7 (from..to inclusive) sang nửa khoảng UTC đóng-mở [fromStartUtc, toEndExclusiveUtc).
 */
export function toVnHalfOpenUtcRange(
  from: string,
  to: string,
): { fromStartUtc: Date; toEndExclusiveUtc: Date } {
  return {
    fromStartUtc: new Date(`${from}T00:00:00.000+07:00`),
    toEndExclusiveUtc: new Date(`${shiftCalendarDate(to, 1)}T00:00:00.000+07:00`),
  };
}

/**
 * Giải quyết khoảng thời gian lọc cho endpoint tổng quan (mặc định 30 ngày UTC+7 gần nhất).
 */
export function resolveOverviewDateRange(
  query: Pick<AdminDashboardOverviewQuery, 'from' | 'to'>,
  now: Date = new Date(),
): ResolvedDateRange {
  const to = query.to ?? formatVietnamDate(now);
  const from = query.from ?? shiftCalendarDate(to, -(DEFAULT_OVERVIEW_DAYS - 1));
  const spanDays = calendarDateToDayIndex(to) - calendarDateToDayIndex(from) + 1;
  const { fromStartUtc, toEndExclusiveUtc } = toVnHalfOpenUtcRange(from, to);

  return {
    from,
    to,
    fromStartUtc,
    toEndExclusiveUtc,
    spanDays,
  };
}

/**
 * Giải quyết khoảng thời gian và độ phân giải DAY/MONTH cho endpoint xu hướng (mặc định LAST_30_DAYS).
 */
export function resolveTrendsDateRange(
  query: Pick<AdminDashboardTrendsQuery, 'period' | 'from' | 'to'>,
  now: Date = new Date(),
): ResolvedTrendsRange {
  if (query.from !== undefined && query.to !== undefined) {
    const spanDays = calendarDateToDayIndex(query.to) - calendarDateToDayIndex(query.from) + 1;
    const granularity: DashboardTrendGranularity =
      spanDays <= TRENDS_DAILY_THRESHOLD_DAYS ? 'DAY' : 'MONTH';
    const { fromStartUtc, toEndExclusiveUtc } = toVnHalfOpenUtcRange(query.from, query.to);

    return {
      period: null,
      from: query.from,
      to: query.to,
      granularity,
      fromStartUtc,
      toEndExclusiveUtc,
      spanDays,
    };
  }

  const period: DashboardTrendPeriod = query.period ?? 'LAST_30_DAYS';
  const to = formatVietnamDate(now);
  let from: string;
  let granularity: DashboardTrendGranularity;

  if (period === 'LAST_7_DAYS') {
    from = shiftCalendarDate(to, -6);
    granularity = 'DAY';
  } else if (period === 'LAST_30_DAYS') {
    from = shiftCalendarDate(to, -29);
    granularity = 'DAY';
  } else {
    const [toYear, toMonth] = to.split('-').map(Number);
    const startMonth = new Date(Date.UTC(toYear, toMonth - 1 - 5, 1));
    from = `${startMonth.getUTCFullYear()}-${pad2(startMonth.getUTCMonth() + 1)}-01`;
    granularity = 'MONTH';
  }

  const spanDays = calendarDateToDayIndex(to) - calendarDateToDayIndex(from) + 1;
  const { fromStartUtc, toEndExclusiveUtc } = toVnHalfOpenUtcRange(from, to);

  return {
    period,
    from,
    to,
    granularity,
    fromStartUtc,
    toEndExclusiveUtc,
    spanDays,
  };
}

/**
 * Sinh danh sách nhãn thời gian liên tục (DAY: YYYY-MM-DD, MONTH: YYYY-MM) từ from đến to.
 */
export function buildContinuousLabels(
  from: string,
  to: string,
  granularity: DashboardTrendGranularity,
): string[] {
  if (granularity === 'DAY') {
    const startIdx = calendarDateToDayIndex(from);
    const endIdx = calendarDateToDayIndex(to);
    const labels: string[] = [];
    for (let idx = startIdx; idx <= endIdx; idx += 1) {
      labels.push(formatUtcDateParts(new Date(idx * MS_PER_DAY)));
    }
    return labels;
  }

  const [fromYear, fromMonth] = from.split('-').map(Number);
  const [toYear, toMonth] = to.split('-').map(Number);
  const startTotalMonths = fromYear * 12 + (fromMonth - 1);
  const endTotalMonths = toYear * 12 + (toMonth - 1);
  const labels: string[] = [];

  for (let total = startTotalMonths; total <= endTotalMonths; total += 1) {
    const year = Math.floor(total / 12);
    const month = (total % 12) + 1;
    labels.push(`${year}-${pad2(month)}`);
  }
  return labels;
}

function toLabelCountMap(rows: readonly TimeSeriesBucketRow[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const row of rows) {
    map.set(row.label, (map.get(row.label) ?? 0) + Number(row.count));
  }
  return map;
}

/**
 * Lấp đầy giá trị 0 cho các mốc thời gian không có dữ liệu trong chuỗi đếm đơn.
 */
export function fillCountTrendSeries(
  labels: readonly string[],
  rows: readonly TimeSeriesBucketRow[],
): TrendCountPointDTO[] {
  const countsByLabel = toLabelCountMap(rows);
  return labels.map((label) => ({
    label,
    count: countsByLabel.get(label) ?? 0,
  }));
}

/**
 * Lấp đầy giá trị 0 và hợp nhất chuỗi khiếu nại & phiếu sự cố theo trục thời gian chung.
 */
export function fillComplaintAndRepairSeries(
  labels: readonly string[],
  complaintRows: readonly TimeSeriesBucketRow[],
  repairRows: readonly TimeSeriesBucketRow[],
): ComplaintAndRepairTrendPointDTO[] {
  const complaintMap = toLabelCountMap(complaintRows);
  const repairMap = toLabelCountMap(repairRows);

  return labels.map((label) => ({
    label,
    complaintsCount: complaintMap.get(label) ?? 0,
    repairTicketsCount: repairMap.get(label) ?? 0,
  }));
}

/**
 * Tính tỷ lệ lấp đầy phòng (%) trong khoảng 0..100, làm tròn 2 chữ số thập phân; trả 0 khi totalRooms <= 0.
 */
export function calculateOccupancyRate(rentedRooms: number, totalRooms: number): number {
  if (totalRooms <= 0) {
    return 0;
  }
  return Math.round((rentedRooms / totalRooms) * 10000) / 100;
}

/**
 * Escape các ký tự đại diện SQL LIKE/ILIKE (\, %, _) với ký tự thoát '\'.
 */
export function escapeSqlLike(keyword: string): string {
  return keyword.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

/**
 * Tạo mẫu tìm kiếm chứa chuỗi cho SQL ILIKE ... ESCAPE '\'.
 */
export function buildSqlLikePattern(keyword: string): string {
  return `%${escapeSqlLike(keyword)}%`;
}
