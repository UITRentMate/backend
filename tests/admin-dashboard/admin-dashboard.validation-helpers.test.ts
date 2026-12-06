import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ApiError } from '../../src/common/errors/api-error';
import {
  buildContinuousLabels,
  buildSqlLikePattern,
  calculateOccupancyRate,
  escapeSqlLike,
  fillComplaintAndRepairSeries,
  fillCountTrendSeries,
  formatVietnamDate,
  resolveOverviewDateRange,
  resolveTrendsDateRange,
  shiftCalendarDate,
  toVnHalfOpenUtcRange,
} from '../../src/modules/admin-dashboard/admin-dashboard.helpers';
import {
  validateAdminDashboardOverviewQuery,
  validateAdminDashboardTrendsQuery,
} from '../../src/modules/admin-dashboard/admin-dashboard.validation';
import { assertNoForbiddenDashboardKeys } from './admin-dashboard.test-helpers';

function assertValidationError(fn: () => unknown, expectedField?: string) {
  assert.throws(
    fn,
    (error: unknown) => {
      assert.ok(error instanceof ApiError, 'Expected ApiError');
      assert.equal(error.statusCode, 400);
      assert.equal(error.code, 'VALIDATION_ERROR');
      if (expectedField) {
        assert.ok(
          error.errors && Array.isArray(error.errors[expectedField]) && error.errors[expectedField].length > 0,
          `Expected validation errors for field "${expectedField}", got: ${JSON.stringify(error.errors)}`,
        );
      }
      return true;
    },
  );
}

describe('Admin Dashboard Validation', () => {
  describe('validateAdminDashboardOverviewQuery', () => {
    test('accepts empty query object', () => {
      assert.deepEqual(validateAdminDashboardOverviewQuery({}), {});
    });

    test('accepts valid date range and trims locationKeyword', () => {
      const result = validateAdminDashboardOverviewQuery({
        from: '2026-11-07',
        to: '2026-12-06',
        locationKeyword: '  Thủ Đức  ',
      });
      assert.deepEqual(result, {
        from: '2026-11-07',
        to: '2026-12-06',
        locationKeyword: 'Thủ Đức',
      });
    });

    test('accepts exact 365-day boundary and valid leap day 2024-02-29', () => {
      assert.deepEqual(
        validateAdminDashboardOverviewQuery({ from: '2026-01-01', to: '2026-12-31' }),
        { from: '2026-01-01', to: '2026-12-31' },
      );
      assert.deepEqual(
        validateAdminDashboardOverviewQuery({ from: '2024-02-29', to: '2024-02-29' }),
        { from: '2024-02-29', to: '2024-02-29' },
      );
    });

    test('rejects single-sided date range (from without to, or to without from)', () => {
      assertValidationError(() => validateAdminDashboardOverviewQuery({ from: '2026-11-07' }), 'to');
      assertValidationError(() => validateAdminDashboardOverviewQuery({ to: '2026-12-06' }), 'from');
    });

    test('rejects from > to', () => {
      assertValidationError(
        () => validateAdminDashboardOverviewQuery({ from: '2026-12-07', to: '2026-12-06' }),
        'from',
      );
    });

    test('rejects range exceeding 365 calendar days (366 days)', () => {
      assertValidationError(
        () => validateAdminDashboardOverviewQuery({ from: '2025-12-31', to: '2026-12-31' }),
        'to',
      );
    });

    test('rejects impossible calendar dates and invalid date formats', () => {
      for (const badDate of ['2026-02-30', '2026-04-31', '2026-13-01', '2025-02-29', '06-12-2026']) {
        assertValidationError(
          () => validateAdminDashboardOverviewQuery({ from: badDate, to: '2026-12-31' }),
          'from',
        );
        assertValidationError(
          () => validateAdminDashboardOverviewQuery({ from: '2026-01-01', to: badDate }),
          'to',
        );
      }

      assert.throws(
        () => validateAdminDashboardOverviewQuery({ from: '2026-02-30', to: '2026-02-28' }),
        (error: unknown) => {
          assert.ok(error instanceof ApiError);
          assert.equal(error.statusCode, 400);
          assert.equal(error.code, 'VALIDATION_ERROR');
          assert.deepEqual(error.errors?.from, ['Ngày bắt đầu (from) không phải ngày lịch hợp lệ']);
          assert.equal(error.errors?.to, undefined);
          return true;
        },
      );
    });

    test('rejects empty strings and whitespace-only locationKeyword', () => {
      assertValidationError(() => validateAdminDashboardOverviewQuery({ from: '', to: '2026-12-06' }), 'from');
      assertValidationError(() => validateAdminDashboardOverviewQuery({ from: '2026-11-07', to: '' }), 'to');
      assertValidationError(() => validateAdminDashboardOverviewQuery({ locationKeyword: '' }), 'locationKeyword');
      assertValidationError(() => validateAdminDashboardOverviewQuery({ locationKeyword: '   ' }), 'locationKeyword');
    });

    test('rejects locationKeyword exceeding 100 chars after trim', () => {
      assertValidationError(
        () => validateAdminDashboardOverviewQuery({ locationKeyword: 'a'.repeat(101) }),
        'locationKeyword',
      );
      const padded100 = `  ${'a'.repeat(100)}  `;
      assert.deepEqual(validateAdminDashboardOverviewQuery({ locationKeyword: padded100 }), {
        locationKeyword: 'a'.repeat(100),
      });
    });

    test('rejects unknown query params (.strict()) and repeated array params', () => {
      assertValidationError(() => validateAdminDashboardOverviewQuery({ location: 'Thủ Đức' }));
      assertValidationError(() => validateAdminDashboardOverviewQuery({ period: 'LAST_7_DAYS' }));
      assertValidationError(
        () =>
          validateAdminDashboardOverviewQuery({
            from: ['2026-11-01', '2026-11-02'],
            to: '2026-12-06',
          }),
        'from',
      );
    });
  });

  describe('validateAdminDashboardTrendsQuery', () => {
    test('accepts empty query, valid periods, and valid custom date range', () => {
      assert.deepEqual(validateAdminDashboardTrendsQuery({}), {});
      assert.deepEqual(validateAdminDashboardTrendsQuery({ period: 'LAST_7_DAYS' }), {
        period: 'LAST_7_DAYS',
      });
      assert.deepEqual(validateAdminDashboardTrendsQuery({ period: 'LAST_30_DAYS' }), {
        period: 'LAST_30_DAYS',
      });
      assert.deepEqual(
        validateAdminDashboardTrendsQuery({ period: 'LAST_6_MONTHS', locationKeyword: '  Quận 1  ' }),
        { period: 'LAST_6_MONTHS', locationKeyword: 'Quận 1' },
      );
      assert.deepEqual(validateAdminDashboardTrendsQuery({ from: '2026-01-01', to: '2026-06-30' }), {
        from: '2026-01-01',
        to: '2026-06-30',
      });
    });

    test('rejects simultaneous period and from/to in all 3 variants', () => {
      assertValidationError(
        () =>
          validateAdminDashboardTrendsQuery({
            period: 'LAST_7_DAYS',
            from: '2026-11-30',
            to: '2026-12-06',
          }),
        'period',
      );
      assertValidationError(
        () => validateAdminDashboardTrendsQuery({ period: 'LAST_7_DAYS', from: '2026-11-30' }),
        'period',
      );
      assertValidationError(
        () => validateAdminDashboardTrendsQuery({ period: 'LAST_7_DAYS', to: '2026-12-06' }),
        'period',
      );
    });

    test('rejects single-sided from/to, invalid period, bad ranges, and unknown params', () => {
      assertValidationError(() => validateAdminDashboardTrendsQuery({ from: '2026-11-07' }), 'to');
      assertValidationError(() => validateAdminDashboardTrendsQuery({ to: '2026-12-06' }), 'from');
      assertValidationError(() => validateAdminDashboardTrendsQuery({ period: 'LAST_90_DAYS' }), 'period');
      assertValidationError(() => validateAdminDashboardTrendsQuery({ period: '' }), 'period');
      assertValidationError(
        () => validateAdminDashboardTrendsQuery({ from: '2026-12-07', to: '2026-12-06' }),
        'from',
      );
      assertValidationError(
        () => validateAdminDashboardTrendsQuery({ from: '2025-12-31', to: '2026-12-31' }),
        'to',
      );
      assertValidationError(
        () => validateAdminDashboardTrendsQuery({ from: '2026-02-30', to: '2026-03-01' }),
        'from',
      );
      assertValidationError(() => validateAdminDashboardTrendsQuery({ granularity: 'DAY' }));
    });
  });
});

describe('Admin Dashboard Helpers & Privacy Guard', () => {
  test('formatVietnamDate & toVnHalfOpenUtcRange handle UTC+7 midnight boundaries', () => {
    assert.equal(formatVietnamDate(new Date('2026-12-05T16:59:59.999Z')), '2026-12-05');
    assert.equal(formatVietnamDate(new Date('2026-12-05T17:00:00.000Z')), '2026-12-06');

    assert.equal(shiftCalendarDate('2026-12-06', -29), '2026-11-07');
    assert.equal(shiftCalendarDate('2024-02-28', 1), '2024-02-29');

    const range = toVnHalfOpenUtcRange('2026-11-07', '2026-12-06');
    assert.equal(range.fromStartUtc.toISOString(), '2026-11-06T17:00:00.000Z');
    assert.equal(range.toEndExclusiveUtc.toISOString(), '2026-12-06T17:00:00.000Z');
  });

  test('resolveOverviewDateRange defaults to last 30 VN days inclusive', () => {
    const resolved = resolveOverviewDateRange({}, new Date('2026-12-06T03:00:00.000Z'));
    assert.equal(resolved.from, '2026-11-07');
    assert.equal(resolved.to, '2026-12-06');
    assert.equal(resolved.spanDays, 30);
    assert.equal(resolved.fromStartUtc.toISOString(), '2026-11-06T17:00:00.000Z');
    assert.equal(resolved.toEndExclusiveUtc.toISOString(), '2026-12-06T17:00:00.000Z');
  });

  test('resolveTrendsDateRange resolves default, LAST_7_DAYS, LAST_6_MONTHS cross-year, and 90/91d granularity threshold', () => {
    const now = new Date('2026-12-06T03:00:00.000Z');

    const defaultTrends = resolveTrendsDateRange({}, now);
    assert.equal(defaultTrends.period, 'LAST_30_DAYS');
    assert.equal(defaultTrends.granularity, 'DAY');
    assert.equal(defaultTrends.from, '2026-11-07');
    assert.equal(defaultTrends.to, '2026-12-06');
    assert.equal(buildContinuousLabels(defaultTrends.from, defaultTrends.to, defaultTrends.granularity).length, 30);

    const last7 = resolveTrendsDateRange({ period: 'LAST_7_DAYS' }, now);
    assert.equal(last7.period, 'LAST_7_DAYS');
    assert.equal(last7.granularity, 'DAY');
    assert.equal(last7.from, '2026-11-30');
    assert.equal(last7.to, '2026-12-06');
    assert.equal(buildContinuousLabels(last7.from, last7.to, last7.granularity).length, 7);

    const crossYearNow = new Date('2026-03-15T05:00:00.000Z');
    const last6Months = resolveTrendsDateRange({ period: 'LAST_6_MONTHS' }, crossYearNow);
    assert.equal(last6Months.period, 'LAST_6_MONTHS');
    assert.equal(last6Months.granularity, 'MONTH');
    assert.equal(last6Months.from, '2025-10-01');
    assert.equal(last6Months.to, '2026-03-15');
    assert.deepEqual(
      buildContinuousLabels(last6Months.from, last6Months.to, last6Months.granularity),
      ['2025-10', '2025-11', '2025-12', '2026-01', '2026-02', '2026-03'],
    );

    const custom90 = resolveTrendsDateRange({ from: '2026-09-08', to: '2026-12-06' }, now);
    assert.equal(custom90.period, null);
    assert.equal(custom90.spanDays, 90);
    assert.equal(custom90.granularity, 'DAY');
    assert.equal(buildContinuousLabels(custom90.from, custom90.to, custom90.granularity).length, 90);

    const custom91 = resolveTrendsDateRange({ from: '2026-09-07', to: '2026-12-06' }, now);
    assert.equal(custom91.period, null);
    assert.equal(custom91.spanDays, 91);
    assert.equal(custom91.granularity, 'MONTH');
    assert.deepEqual(
      buildContinuousLabels(custom91.from, custom91.to, custom91.granularity),
      ['2026-09', '2026-10', '2026-11', '2026-12'],
    );
  });

  test('buildContinuousLabels, fillCountTrendSeries & fillComplaintAndRepairSeries zero-fill missing buckets including leap days', () => {
    const leapLabels = buildContinuousLabels('2024-02-28', '2024-03-01', 'DAY');
    assert.deepEqual(leapLabels, ['2024-02-28', '2024-02-29', '2024-03-01']);

    assert.deepEqual(fillCountTrendSeries(leapLabels, []), [
      { label: '2024-02-28', count: 0 },
      { label: '2024-02-29', count: 0 },
      { label: '2024-03-01', count: 0 },
    ]);

    assert.deepEqual(fillCountTrendSeries(leapLabels, [{ label: '2024-02-29', count: 4 }]), [
      { label: '2024-02-28', count: 0 },
      { label: '2024-02-29', count: 4 },
      { label: '2024-03-01', count: 0 },
    ]);

    assert.deepEqual(
      fillComplaintAndRepairSeries(
        leapLabels,
        [{ label: '2024-02-28', count: 2 }],
        [{ label: '2024-03-01', count: 5 }],
      ),
      [
        { label: '2024-02-28', complaintsCount: 2, repairTicketsCount: 0 },
        { label: '2024-02-29', complaintsCount: 0, repairTicketsCount: 0 },
        { label: '2024-03-01', complaintsCount: 0, repairTicketsCount: 5 },
      ],
    );
  });

  test('calculateOccupancyRate rounds to 2 decimals and guards divide-by-zero', () => {
    assert.equal(calculateOccupancyRate(0, 0), 0);
    assert.equal(calculateOccupancyRate(3, 0), 0);
    assert.equal(calculateOccupancyRate(1, 3), 33.33);
    assert.equal(calculateOccupancyRate(2, 3), 66.67);
    assert.equal(calculateOccupancyRate(392, 512), 76.56);
    assert.equal(calculateOccupancyRate(10, 10), 100);
  });

  test('escapeSqlLike & buildSqlLikePattern escape backslash, percent, and underscore', () => {
    assert.equal(escapeSqlLike('100%_test\\path'), '100\\%\\_test\\\\path');
    assert.equal(buildSqlLikePattern('100%_test\\path'), '%100\\%\\_test\\\\path%');
  });

  test('assertNoForbiddenDashboardKeys detects nested financial/PII keys and passes clean payloads', () => {
    assertNoForbiddenDashboardKeys({
      userMetrics: { totalUsers: 10 },
      occupancyByArea: [{ propertyName: 'A', occupancyRate: 50 }],
    });

    for (const key of ['revenue', 'monthlyRent', 'depositRequired', 'totalAmount', 'repairCost', 'passwordHash', 'email', 'phone', 'idCardNumber', 'dateOfBirth']) {
      assert.throws(() => assertNoForbiddenDashboardKeys({ nested: [{ [key]: 123 }] }), /Forbidden financial\/PII key/);
    }
  });
});
