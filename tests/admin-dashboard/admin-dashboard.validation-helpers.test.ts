import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { ApiError } from '../../src/common/errors/api-error';
import {
  validateAdminDashboardOverviewQuery,
  validateAdminDashboardTrendsQuery,
} from '../../src/modules/admin-dashboard/admin-dashboard.validation';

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
