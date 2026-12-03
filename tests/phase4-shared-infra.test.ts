import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import {
  ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE,
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../src/common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  BILLING_RULES,
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  PAYMENT_PROOF_STATUS,
} from '../src/common/constants/billing.constants';
import {
  CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE,
  CONTRACT_RENEWED_STATUS,
  LIQUIDATION_STATUS,
  LIQUIDATION_TARGET_ROOM_STATUS,
  RENEWAL_STATUS,
  TERMINATION_NOTICE_STATUS,
} from '../src/common/constants/contract-lifecycle.constants';
import {
  getNotificationCategory,
  LIVE_CONTRACT_STATUSES,
  NOTIFICATION_CATEGORY,
  NOTIFICATION_CATEGORY_BY_EVENT,
  NOTIFICATION_EVENT_TYPE,
} from '../src/common/constants/phase3-status';
import {
  calculateDailyLateFee,
  calculateOverdueDays,
  calculateProratedRent,
  getDaysInMonth,
} from '../src/common/utils/billing.util';

describe('Phase 4 Domain Constants (Kiểu B) & PostgreSQL VARCHAR compatibility', () => {
  test('mọi hằng số trạng thái đều vừa khít kích thước VARCHAR trong PostgreSQL', () => {
    assert.ok(CONTRACT_RENEWED_STATUS.length <= 32);
    assert.equal(LIVE_CONTRACT_STATUSES.includes(CONTRACT_RENEWED_STATUS as never), false);

    for (const val of Object.values(INVOICE_TYPE)) {
      assert.ok(val.length <= 25, `INVOICE_TYPE "${val}" vượt quá VARCHAR(25)`);
    }
    for (const val of Object.values(INVOICE_STATUS)) {
      assert.ok(val.length <= 25, `INVOICE_STATUS "${val}" vượt quá VARCHAR(25)`);
    }
    for (const val of Object.values(INVOICE_ITEM_TYPE)) {
      assert.ok(val.length <= 25, `INVOICE_ITEM_TYPE "${val}" vượt quá VARCHAR(25)`);
    }
    for (const val of Object.values(METER_TYPE)) {
      assert.ok(val.length <= 12, `METER_TYPE "${val}" vượt quá VARCHAR(12)`);
    }
    for (const val of Object.values(PAYMENT_PROOF_STATUS)) {
      assert.ok(val.length <= 20, `PAYMENT_PROOF_STATUS "${val}" vượt quá VARCHAR(20)`);
    }
    for (const val of Object.values(RENEWAL_STATUS)) {
      assert.ok(val.length <= 20, `RENEWAL_STATUS "${val}" vượt quá VARCHAR(20)`);
    }
    for (const val of Object.values(TERMINATION_NOTICE_STATUS)) {
      assert.ok(val.length <= 20, `TERMINATION_NOTICE_STATUS "${val}" vượt quá VARCHAR(20)`);
    }
    for (const val of Object.values(LIQUIDATION_STATUS)) {
      assert.ok(val.length <= 40, `LIQUIDATION_STATUS "${val}" vượt quá VARCHAR(40)`);
    }
    for (const val of Object.values(LIQUIDATION_TARGET_ROOM_STATUS)) {
      assert.ok(val.length <= 25, `LIQUIDATION_TARGET_ROOM_STATUS "${val}" vượt quá VARCHAR(25)`);
    }
    for (const val of Object.values(COMPLAINT_STATUS)) {
      assert.ok(val.length <= 25, `COMPLAINT_STATUS "${val}" vượt quá VARCHAR(25)`);
    }
    for (const val of Object.values(COMPLAINT_REASON_CODE)) {
      assert.ok(val.length <= 60, `COMPLAINT_REASON_CODE "${val}" vượt quá VARCHAR(60)`);
    }
    for (const val of Object.values(AUDIT_ENTITY_TYPE)) {
      assert.ok(val.length <= 60, `AUDIT_ENTITY_TYPE "${val}" vượt quá VARCHAR(60)`);
    }
    for (const val of Object.values(AUDIT_ACTION)) {
      assert.ok(val.length <= 60, `AUDIT_ACTION "${val}" vượt quá VARCHAR(60)`);
    }
  });

  test('mọi Notification Event Type mới đều <= 40 ký tự và được ánh xạ category chính xác', () => {
    const allNewEvents = [
      ...Object.values(BILLING_NOTIFICATION_EVENT_TYPE),
      ...Object.values(CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE),
      ...Object.values(ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE),
    ];

    for (const eventType of allNewEvents) {
      assert.ok(eventType.length <= 40, `Event "${eventType}" vượt quá VARCHAR(40)`);
      assert.ok(eventType in NOTIFICATION_EVENT_TYPE, `Event "${eventType}" thiếu trong NOTIFICATION_EVENT_TYPE`);
      assert.ok(
        eventType in NOTIFICATION_CATEGORY_BY_EVENT,
        `Event "${eventType}" chưa được ánh xạ category`,
      );
    }

    assert.equal(
      getNotificationCategory(BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_ISSUED),
      NOTIFICATION_CATEGORY.FINANCE,
    );
    assert.equal(
      getNotificationCategory(CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.RENEWAL_ACCEPTED),
      NOTIFICATION_CATEGORY.BOOKING_CONTRACT,
    );
    assert.equal(
      getNotificationCategory(ADMIN_COMPLAINT_NOTIFICATION_EVENT_TYPE.COMPLAINT_RESOLVED),
      NOTIFICATION_CATEGORY.SYSTEM,
    );
  });
});

describe('billing.util.ts — Proration (BR-17) & Phạt quá hạn 50k/ngày (UC-23)', () => {
  test('getDaysInMonth trả đúng số ngày cho tháng 2 năm nhuận, không nhuận và tháng 30/31 ngày', () => {
    assert.equal(getDaysInMonth(2024, 2), 29);
    assert.equal(getDaysInMonth(2026, 2), 28);
    assert.equal(getDaysInMonth(2026, 11), 30);
    assert.equal(getDaysInMonth(2026, 12), 31);
    assert.throws(() => getDaysInMonth(2026, 13), RangeError);
  });

  test('calculateProratedRent tính đúng tiền phòng kỳ lẻ, trọn tháng và bằng 0', () => {
    assert.equal(calculateProratedRent(3_000_000, 30, 30), 3_000_000);
    assert.equal(calculateProratedRent(3_000_000, 30, 15), 1_500_000);
    assert.equal(calculateProratedRent(3_500_000, 31, 17), 1_919_355);
    assert.equal(calculateProratedRent(3_000_000, 30, 0), 0);
    assert.throws(() => calculateProratedRent(3_000_000, 30, 31), RangeError);
    assert.throws(() => calculateProratedRent(-1000, 30, 10), RangeError);
  });

  test('calculateProratedRent làm tròn chính xác các trường hợp chia lẻ (/ 30, / 31) và tránh sai số chia trước nhân sau', () => {
    // Chia lẻ theo tháng 30 ngày
    assert.equal(calculateProratedRent(1_000_000, 30, 1), 33_333);
    assert.equal(calculateProratedRent(1_000_000, 30, 2), 66_667);

    // Chia lẻ theo tháng 31 ngày
    assert.equal(calculateProratedRent(3_000_000, 31, 1), 96_774);
    assert.equal(calculateProratedRent(3_000_000, 31, 10), 967_742);

    // Trường hợp biên làm tròn 0.5: (1_966_105 * 15) / 30 = 983_052.5 -> 983_053
    // (Nếu chia trước (1_966_105 / 30) * 15 sẽ ra 983_052.4999999999 -> làm tròn sai xuống 983_052)
    assert.equal(calculateProratedRent(1_966_105, 30, 15), 983_053);
  });

  test('calculateOverdueDays & calculateDailyLateFee tính đúng 50k/ngày theo ngày dương lịch VN (UTC+7)', () => {
    // Hết hạn 23:59:59 ngày 03/11/2026 giờ VN (= 16:59:59Z 03/11/2026)
    const dueAt = new Date('2026-11-03T16:59:59.000Z');

    // Nộp trước hoặc đúng hạn -> 0 ngày, phạt 0đ
    assert.equal(calculateOverdueDays(dueAt, new Date('2026-11-03T10:00:00.000Z')), 0);
    assert.equal(calculateDailyLateFee(dueAt, dueAt), 0);

    // Đúng ví dụ nghiệp vụ: hạn ngày 3, ngày 7 mới đóng (08:00 sáng VN = 01:00Z ngày 7) -> 4 ngày = 200.000đ
    const paidOnDay7Morning = new Date('2026-11-07T01:00:00.000Z');
    assert.equal(calculateOverdueDays(dueAt, paidOnDay7Morning), 4);
    assert.equal(calculateDailyLateFee(dueAt, paidOnDay7Morning), 200_000);
    assert.equal(BILLING_RULES.DAILY_LATE_FEE_VND, 50_000);
  });

  test('calculateOverdueDays xử lý đúng ranh giới cùng ngày VN (UTC+7) và nửa đêm 17:00:00Z', () => {
    // (a) Quá hạn trong cùng một ngày dương lịch VN (12:00+07:00 -> 23:59:59.999+07:00 ngày 03/11/2026) -> 0 ngày
    const dueAtNoonVn = new Date('2026-11-03T05:00:00.000Z');
    const beforeMidnightVn = new Date('2026-11-03T16:59:59.999Z');
    assert.equal(calculateOverdueDays(dueAtNoonVn, beforeMidnightVn), 0);
    assert.equal(calculateDailyLateFee(dueAtNoonVn, beforeMidnightVn), 0);

    // (b) Vượt ranh giới nửa đêm giờ VN (17:00:00Z = 00:00:00+07:00 ngày 04/11/2026) -> +1 ngày
    const atMidnightVn = new Date('2026-11-03T17:00:00.000Z');
    const dueAtEndOfDayVn = new Date('2026-11-03T16:59:59.000Z');
    assert.equal(calculateOverdueDays(dueAtNoonVn, atMidnightVn), 1);
    assert.equal(calculateOverdueDays(dueAtEndOfDayVn, atMidnightVn), 1);
    assert.equal(calculateDailyLateFee(dueAtEndOfDayVn, atMidnightVn), 50_000);
  });
});
