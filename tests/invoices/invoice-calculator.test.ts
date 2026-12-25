import assert from 'node:assert/strict';
import { test } from 'node:test';

import { INVOICE_ITEM_TYPE } from '../../src/common/constants/billing.constants';
import { ApiError } from '../../src/common/errors/api-error';
import {
  calculateMeterUsage,
  calculateMonthlyRent,
  calculateWaterEstimate,
  formatBillingMonth,
  parseBillingMonthToDate,
} from '../../src/modules/invoices/invoice.calculator';

test('parseBillingMonthToDate & formatBillingMonth chuyển đổi chuẩn UTC YYYY-MM <-> YYYY-MM-01', () => {
  const date = parseBillingMonthToDate('2026-04');
  assert.equal(date.toISOString(), '2026-04-01T00:00:00.000Z');
  assert.equal(formatBillingMonth(date), '2026-04');

  assert.throws(
    () => parseBillingMonthToDate('2026-13'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => parseBillingMonthToDate('2026-00'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
  assert.throws(
    () => parseBillingMonthToDate('26-04'),
    (err: unknown) => err instanceof ApiError && err.statusCode === 400,
  );
});

test('calculateMeterUsage tính chính xác tiêu thụ, làm tròn 3 chữ số thập phân & VND', () => {
  const normal = calculateMeterUsage(100, 155, 3500);
  assert.deepEqual(normal, {
    previousValue: 100,
    currentValue: 155,
    usage: 55,
    unitPrice: 3500,
    amount: 192500,
  });

  const zero = calculateMeterUsage(120.5, 120.5, 3500);
  assert.equal(zero.usage, 0);
  assert.equal(zero.amount, 0);

  const decimal = calculateMeterUsage(10.1, 10.2, 3500);
  assert.equal(decimal.usage, 0.1);
  assert.equal(decimal.amount, 350);

  const roundingVnd = calculateMeterUsage(100.123, 123.456, 3511);
  assert.equal(roundingVnd.usage, 23.333);
  assert.equal(roundingVnd.amount, Math.round(23.333 * 3511));
});

test('calculateMeterUsage ném lỗi 422 khi chỉ số mới nhỏ hơn chỉ số kỳ trước', () => {
  assert.throws(
    () => calculateMeterUsage(150, 149.999, 3500),
    (err: unknown) =>
      err instanceof ApiError &&
      err.statusCode === 422 &&
      err.code === 'METER_READING_REGRESSION',
  );
});

test('calculateWaterEstimate tính đúng mức khoán 5m3/tháng', () => {
  const result = calculateWaterEstimate(18500);
  assert.deepEqual(result, {
    itemType: INVOICE_ITEM_TYPE.WATER_ESTIMATED,
    quantity: 5,
    unitPrice: 18500,
    amount: 92500,
  });
});

test('calculateMonthlyRent xử lý trọn tháng và chia tỷ lệ giữa tháng (kể cả tháng 2 nhuận/không nhuận, 30/31 ngày)', () => {
  // Hợp đồng kích hoạt từ tháng trước -> trọn tháng
  const fullPrior = calculateMonthlyRent(3_000_000, '2026-04', new Date('2026-03-15T03:00:00.000Z'));
  assert.deepEqual(fullPrior, {
    itemType: INVOICE_ITEM_TYPE.RENT,
    daysBilled: 30,
    daysInMonth: 30,
    amount: 3_000_000,
  });

  // Hợp đồng kích hoạt đúng ngày 1 -> trọn tháng
  const day1 = calculateMonthlyRent(3_000_000, '2026-04', new Date('2026-04-01T02:00:00.000Z'));
  assert.deepEqual(day1, {
    itemType: INVOICE_ITEM_TYPE.RENT,
    daysBilled: 30,
    daysInMonth: 30,
    amount: 3_000_000,
  });

  // Tháng 30 ngày, kích hoạt ngày 16 -> 15 ngày
  const prorated30 = calculateMonthlyRent(3_000_000, '2026-04', new Date('2026-04-16T03:00:00.000Z'));
  assert.deepEqual(prorated30, {
    itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
    daysBilled: 15,
    daysInMonth: 30,
    amount: 1_500_000,
  });

  // Tháng 31 ngày, kích hoạt ngày 20 -> 12 ngày
  const prorated31 = calculateMonthlyRent(3_100_000, '2026-05', new Date('2026-05-20T03:00:00.000Z'));
  assert.deepEqual(prorated31, {
    itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
    daysBilled: 12,
    daysInMonth: 31,
    amount: 1_200_000,
  });

  // Tháng 2 năm không nhuận (2026: 28 ngày), kích hoạt ngày 15 -> 14 ngày
  const febNonLeap = calculateMonthlyRent(2_800_000, '2026-02', new Date('2026-02-15T03:00:00.000Z'));
  assert.deepEqual(febNonLeap, {
    itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
    daysBilled: 14,
    daysInMonth: 28,
    amount: 1_400_000,
  });

  // Tháng 2 năm nhuận (2024: 29 ngày), kích hoạt ngày 15 -> 15 ngày
  const febLeap = calculateMonthlyRent(2_900_000, '2024-02', new Date('2024-02-15T03:00:00.000Z'));
  assert.deepEqual(febLeap, {
    itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
    daysBilled: 15,
    daysInMonth: 29,
    amount: 1_500_000,
  });
});
