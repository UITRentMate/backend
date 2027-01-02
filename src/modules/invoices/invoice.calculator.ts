import { BILLING_RULES, INVOICE_ITEM_TYPE } from '../../common/constants/billing.constants';
import { ApiError } from '../../common/errors/api-error';
import { calculateProratedRent, getDaysInMonth } from '../../common/utils/billing.util';
import type {
  MeterUsageCalculation,
  MonthlyRentCalculation,
  WaterEstimateCalculation,
} from './invoice.types';

const BILLING_MONTH_REGEX = /^(\d{4})-(0[1-9]|1[0-2])$/;
const VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;

/**
 * Làm tròn số thực về tối đa 3 chữ số thập phân (khớp kiểu Decimal(12, 3) của chỉ số điện nước).
 */
export function roundTo3Decimals(value: number): number {
  if (!Number.isFinite(value)) {
    throw new RangeError('Giá trị số không hợp lệ để làm tròn');
  }
  const rounded = Math.round((value + Number.EPSILON) * 1000) / 1000;
  return rounded === 0 ? 0 : rounded;
}

/**
 * Chuyển chuỗi YYYY-MM thành UTC Date đầu tháng (YYYY-MM-01T00:00:00.000Z) cho cột @db.Date.
 */
export function parseBillingMonthToDate(billingMonth: string): Date {
  const match = BILLING_MONTH_REGEX.exec(billingMonth);
  if (!match) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tháng lập hóa đơn phải có định dạng YYYY-MM', {
      billingMonth: ['Tháng lập hóa đơn phải có định dạng YYYY-MM'],
    });
  }

  const year = Number(match[1]);
  const month1To12 = Number(match[2]);
  return new Date(Date.UTC(year, month1To12 - 1, 1, 0, 0, 0, 0));
}

/**
 * Định dạng UTC Date thành chuỗi YYYY-MM.
 */
export function formatBillingMonth(date: Date): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new RangeError('Ngày tháng lập hóa đơn không hợp lệ');
  }
  const year = date.getUTCFullYear();
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

/**
 * Kiểm tra tháng lập hóa đơn có sớm hơn tháng kích hoạt hợp đồng theo giờ Việt Nam (UTC+7) hay không.
 */
export function isBillingMonthBeforeActivation(
  billingMonth: string,
  contractActivatedAt: Date | null,
): boolean {
  if (!contractActivatedAt || Number.isNaN(contractActivatedAt.getTime())) {
    return false;
  }

  const monthStart = parseBillingMonthToDate(billingMonth);
  const targetYm = monthStart.getUTCFullYear() * 12 + (monthStart.getUTCMonth() + 1);

  const vnActivated = new Date(contractActivatedAt.getTime() + VN_TIMEZONE_OFFSET_MS);
  const activatedYm = vnActivated.getUTCFullYear() * 12 + (vnActivated.getUTCMonth() + 1);

  return targetYm < activatedYm;
}

/**
 * Tính lượng tiêu thụ điện/nước và thành tiền làm tròn đơn vị đồng (VND).
 * Chặn chỉ số mới nhỏ hơn chỉ số kỳ trước (422 METER_READING_REGRESSION).
 */
export function calculateMeterUsage(
  previousValue: number,
  currentValue: number,
  unitPrice: number,
): MeterUsageCalculation {
  if (!Number.isFinite(previousValue) || previousValue < 0) {
    throw new RangeError('Chỉ số kỳ trước không hợp lệ');
  }
  if (!Number.isFinite(currentValue) || currentValue < 0) {
    throw new RangeError('Chỉ số hiện tại không hợp lệ');
  }
  if (!Number.isFinite(unitPrice) || unitPrice < 0) {
    throw new RangeError('Đơn giá điện/nước không hợp lệ');
  }

  if (currentValue < previousValue) {
    throw new ApiError(
      422,
      'METER_READING_REGRESSION',
      'Chỉ số đồng hồ mới không được nhỏ hơn chỉ số kỳ trước',
    );
  }

  const usage = roundTo3Decimals(currentValue - previousValue);
  const amount = Math.round(usage * unitPrice);

  return {
    previousValue: roundTo3Decimals(previousValue),
    currentValue: roundTo3Decimals(currentValue),
    usage,
    unitPrice,
    amount,
  };
}

/**
 * Tính tiền nước khoán 5m³/tháng khi chưa ghi nhận được chỉ số nước thực tế.
 */
export function calculateWaterEstimate(waterRate: number): WaterEstimateCalculation {
  if (!Number.isFinite(waterRate) || waterRate < 0) {
    throw new RangeError('Đơn giá nước không hợp lệ');
  }

  const quantity = BILLING_RULES.ESTIMATED_WATER_M3;
  return {
    itemType: INVOICE_ITEM_TYPE.WATER_ESTIMATED,
    quantity,
    unitPrice: waterRate,
    amount: Math.round(quantity * waterRate),
  };
}

/**
 * Tính tiền thuê phòng hàng tháng: chia tỷ lệ theo ngày ở thực tế nếu hợp đồng kích hoạt giữa tháng
 * hoặc kết thúc giữa tháng (khi gia hạn), ngược lại tính trọn tháng.
 */
export function calculateMonthlyRent(
  rentSnapshot: number,
  billingMonth: string,
  contractActivatedAt: Date | null,
  contractEndDate?: Date | null,
): MonthlyRentCalculation {
  if (!Number.isFinite(rentSnapshot) || rentSnapshot < 0) {
    throw new RangeError('Giá thuê phòng không hợp lệ');
  }

  const monthStart = parseBillingMonthToDate(billingMonth);
  const year = monthStart.getUTCFullYear();
  const month1To12 = monthStart.getUTCMonth() + 1;
  const daysInMonth = getDaysInMonth(year, month1To12);

  let startDay = 1;
  if (contractActivatedAt && !Number.isNaN(contractActivatedAt.getTime())) {
    const vnActivated = new Date(contractActivatedAt.getTime() + VN_TIMEZONE_OFFSET_MS);
    const activatedYear = vnActivated.getUTCFullYear();
    const activatedMonth = vnActivated.getUTCMonth() + 1;
    const activatedDay = vnActivated.getUTCDate();

    if (activatedYear === year && activatedMonth === month1To12 && activatedDay > 1) {
      startDay = activatedDay;
    }
  }

  let endDay = daysInMonth;
  if (contractEndDate && !Number.isNaN(contractEndDate.getTime())) {
    const endYear = contractEndDate.getUTCFullYear();
    const endMonth = contractEndDate.getUTCMonth() + 1;
    const endUtcDay = contractEndDate.getUTCDate();

    if (endYear === year && endMonth === month1To12) {
      endDay = Math.min(daysInMonth, Math.max(1, endUtcDay));
    }
  }

  if (startDay === 1 && endDay === daysInMonth) {
    return {
      itemType: INVOICE_ITEM_TYPE.RENT,
      daysBilled: daysInMonth,
      daysInMonth,
      amount: Math.round(rentSnapshot),
    };
  }

  const daysBilled = Math.max(0, endDay - startDay + 1);
  return {
    itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
    daysBilled,
    daysInMonth,
    amount: calculateProratedRent(rentSnapshot, daysInMonth, daysBilled),
  };
}
