import { BILLING_RULES } from '../constants/billing.constants';

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;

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

/**
 * Tính tiền phạt trễ hạn mặc định 50.000đ / ngày kể từ sau ngày hết hạn.
 */
export function calculateDailyLateFee(
  dueAt: Date,
  atDate: Date = new Date(),
  dailyRate: number = BILLING_RULES.DAILY_LATE_FEE_VND,
): number {
  if (!Number.isFinite(dailyRate) || dailyRate < 0) {
    throw new RangeError('Đơn giá phạt quá hạn không hợp lệ');
  }

  const overdueDays = calculateOverdueDays(dueAt, atDate);
  return overdueDays * dailyRate;
}
