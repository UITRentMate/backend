import { BILLING_RULES, INVOICE_STATUS } from '../constants/billing.constants';

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;
const NON_OVERDUE_INVOICE_STATUSES = new Set<string>([
  INVOICE_STATUS.PAID,
  INVOICE_STATUS.CANCELLED,
  INVOICE_STATUS.DRAFT,
]);

/**
 * Lấy số ngày dương lịch của một tháng bất kỳ (hỗ trợ chính xác năm nhuận).
 */
export function getDaysInMonth(year: number, month1To12: number): number {
  if (!Number.isInteger(year) || !Number.isInteger(month1To12) || month1To12 < 1 || month1To12 > 12) {
    throw new RangeError('Tháng hoặc năm không hợp lệ để tính số ngày trong tháng');
  }
  return new Date(Date.UTC(year, month1To12, 0)).getUTCDate();
}

/**
 * Tính tiền phòng theo tỷ lệ ngày ở thực tế (BR-17).
 * Trả nguyên mức thuê tháng nếu ở trọn tháng, ngược lại làm tròn về đơn vị đồng.
 */
export function calculateProratedRent(
  monthlyRent: number,
  totalDaysInMonth: number,
  activeDays: number,
): number {
  if (!Number.isFinite(monthlyRent) || monthlyRent < 0) {
    throw new RangeError('Giá thuê tháng không hợp lệ');
  }
  if (!Number.isInteger(totalDaysInMonth) || totalDaysInMonth <= 0) {
    throw new RangeError('Tổng số ngày trong tháng phải là số nguyên dương');
  }
  if (!Number.isInteger(activeDays) || activeDays < 0 || activeDays > totalDaysInMonth) {
    throw new RangeError('Số ngày ở thực tế phải nằm trong [0, totalDaysInMonth]');
  }

  if (activeDays === 0) return 0;
  if (activeDays === totalDaysInMonth) return Math.round(monthlyRent);

  return Math.round((monthlyRent * activeDays) / totalDaysInMonth);
}

function getVietnamCalendarDayIndex(date: Date): number {
  const vnTime = new Date(date.getTime() + VN_TIMEZONE_OFFSET_MS);
  const utcDayTimestamp = Date.UTC(
    vnTime.getUTCFullYear(),
    vnTime.getUTCMonth(),
    vnTime.getUTCDate(),
  );
  return Math.floor(utcDayTimestamp / DAY_MS);
}

/**
 * Trả về thời điểm bắt đầu ngày dương lịch Việt Nam (00:00:00.000 UTC+7) chứa `date`.
 */
export function getStartOfVietnamDay(date: Date = new Date()): Date {
  return new Date(getVietnamCalendarDayIndex(date) * DAY_MS - VN_TIMEZONE_OFFSET_MS);
}

/**
 * Tính số ngày quá hạn theo ngày dương lịch Việt Nam (UTC+7).
 * Ví dụ: hạn đóng ngày 3, thời điểm kiểm tra/nộp ngày 7 -> trả đúng 4 ngày.
 */
export function calculateOverdueDays(dueAt: Date, atDate: Date = new Date()): number {
  if (Number.isNaN(dueAt.getTime()) || Number.isNaN(atDate.getTime())) {
    throw new RangeError('Thời điểm tính quá hạn không hợp lệ');
  }

  if (atDate.getTime() <= dueAt.getTime()) {
    return 0;
  }

  const diffDays = getVietnamCalendarDayIndex(atDate) - getVietnamCalendarDayIndex(dueAt);
  return Math.max(0, diffDays);
}

function validateStoredLateFee(storedLateFee: number): void {
  if (!Number.isFinite(storedLateFee)) {
    throw new RangeError('Phí phạt trễ hạn đã lưu không hợp lệ');
  }
}

function validateDailyLateFeeRate(dailyRate: number): void {
  if (!Number.isFinite(dailyRate) || dailyRate < 0) {
    throw new RangeError('Đơn giá phạt quá hạn không hợp lệ');
  }
}

/**
 * Tính tiền phạt trễ hạn mặc định 50.000đ / ngày kể từ sau ngày hết hạn.
 */
export function calculateDailyLateFee(
  dueAt: Date,
  atDate: Date = new Date(),
  dailyRate: number = BILLING_RULES.DAILY_LATE_FEE_VND,
): number {
  validateDailyLateFeeRate(dailyRate);

  const overdueDays = calculateOverdueDays(dueAt, atDate);
  return overdueDays * dailyRate;
}

/**
 * Kiểm tra hóa đơn đã quá hạn theo ngày dương lịch Việt Nam (UTC+7) hay chưa.
 * Hạn đóng trong ngày D chỉ trở thành quá hạn từ 00:00:00.000+07:00 của ngày D+1.
 */
export function isOverdueByVietnamDay(
  dueAt: Date | null | undefined,
  atDate: Date = new Date(),
): boolean {
  if (!dueAt) return false;
  return calculateOverdueDays(dueAt, atDate) >= 1;
}

export interface InvoiceLateFeeInput {
  status: string;
  dueAt: Date | null | undefined;
  storedLateFee: number;
  atDate?: Date;
  dailyRate?: number;
}

export interface InvoiceLateState {
  overdueDays: number;
  effectiveLateFee: number;
  isOverdue: boolean;
  effectiveStatus: string;
}

/**
 * Tính phí phạt trễ hạn hiệu lực: giữ nguyên phí đã lưu với hóa đơn terminal/draft hoặc thiếu dueAt;
 * với hóa đơn đang mở, lấy max(storedLateFee, phí phạt live theo ngày dương lịch Việt Nam).
 */
export function computeEffectiveLateFee(input: InvoiceLateFeeInput): number {
  validateStoredLateFee(input.storedLateFee);
  if (NON_OVERDUE_INVOICE_STATUSES.has(input.status) || !input.dueAt) {
    return input.storedLateFee;
  }

  const liveLateFee = calculateDailyLateFee(
    input.dueAt,
    input.atDate ?? new Date(),
    input.dailyRate,
  );
  return Math.max(input.storedLateFee, liveLateFee);
}

/**
 * Tổng hợp trạng thái quá hạn hiệu lực của hóa đơn theo quy tắc ngày dương lịch Việt Nam (UTC+7).
 */
export function computeInvoiceLateState(input: InvoiceLateFeeInput): InvoiceLateState {
  validateStoredLateFee(input.storedLateFee);
  if (NON_OVERDUE_INVOICE_STATUSES.has(input.status) || !input.dueAt) {
    return {
      overdueDays: 0,
      effectiveLateFee: input.storedLateFee,
      isOverdue: false,
      effectiveStatus: input.status,
    };
  }

  const dailyRate = input.dailyRate ?? BILLING_RULES.DAILY_LATE_FEE_VND;
  validateDailyLateFeeRate(dailyRate);
  const atDate = input.atDate ?? new Date();
  const overdueDays = calculateOverdueDays(input.dueAt, atDate);
  const liveLateFee = overdueDays * dailyRate;
  const effectiveLateFee = Math.max(input.storedLateFee, liveLateFee);
  const isOverdue = input.status === INVOICE_STATUS.OVERDUE || overdueDays >= 1;
  const effectiveStatus = isOverdue ? INVOICE_STATUS.OVERDUE : input.status;

  return {
    overdueDays,
    effectiveLateFee,
    isOverdue,
    effectiveStatus,
  };
}
