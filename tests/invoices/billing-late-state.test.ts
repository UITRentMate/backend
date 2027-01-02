import assert from 'node:assert/strict';
import { test } from 'node:test';

import { INVOICE_STATUS } from '../../src/common/constants/billing.constants';
import {
  computeEffectiveLateFee,
  computeInvoiceLateState,
  isOverdueByVietnamDay,
} from '../../src/common/utils/billing.util';

test('same Vietnam calendar day past dueAt time is not overdue', () => {
  const dueAt = new Date('2026-10-10T10:00:00.000+07:00');
  const atDate = new Date('2026-10-10T15:00:00.000+07:00');

  assert.equal(isOverdueByVietnamDay(dueAt, atDate), false);
  assert.equal(
    computeEffectiveLateFee({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 0,
      atDate,
    }),
    0,
  );
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 0,
      atDate,
    }),
    {
      overdueDays: 0,
      effectiveLateFee: 0,
      isOverdue: false,
      effectiveStatus: INVOICE_STATUS.ISSUED,
    },
  );
});

test('Vietnam day boundary flips overdue strictly at 00:00:00.000+07:00 of D+1', () => {
  const dueAt = new Date('2026-10-10T10:00:00.000+07:00');
  const endOfDueDay = new Date('2026-10-10T23:59:59.999+07:00');
  const startOfNextDay = new Date('2026-10-11T00:00:00.000+07:00');

  assert.equal(isOverdueByVietnamDay(dueAt, endOfDueDay), false);
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 0,
      atDate: endOfDueDay,
    }),
    {
      overdueDays: 0,
      effectiveLateFee: 0,
      isOverdue: false,
      effectiveStatus: INVOICE_STATUS.ISSUED,
    },
  );

  assert.equal(isOverdueByVietnamDay(dueAt, startOfNextDay), true);
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 0,
      atDate: startOfNextDay,
    }),
    {
      overdueDays: 1,
      effectiveLateFee: 50_000,
      isOverdue: true,
      effectiveStatus: INVOICE_STATUS.OVERDUE,
    },
  );
});

test('computeEffectiveLateFee keeps storedLateFee when it exceeds live fee', () => {
  const dueAt = new Date('2026-10-10T23:59:59.999+07:00');
  const atDate = new Date('2026-10-12T12:00:00.000+07:00'); // 2 days late -> 100_000 live

  assert.equal(
    computeEffectiveLateFee({
      status: INVOICE_STATUS.PARTIALLY_PAID,
      dueAt,
      storedLateFee: 500_000,
      atDate,
    }),
    500_000,
  );
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.PARTIALLY_PAID,
      dueAt,
      storedLateFee: 500_000,
      atDate,
    }),
    {
      overdueDays: 2,
      effectiveLateFee: 500_000,
      isOverdue: true,
      effectiveStatus: INVOICE_STATUS.OVERDUE,
    },
  );
});

test('computeEffectiveLateFee returns live fee when it exceeds storedLateFee', () => {
  const dueAt = new Date('2026-10-01T10:00:00.000+07:00');
  const atDate = new Date('2026-10-10T10:00:00.000+07:00'); // 9 days late -> 450_000 live

  assert.equal(
    computeEffectiveLateFee({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 200_000,
      atDate,
    }),
    450_000,
  );
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 200_000,
      atDate,
    }),
    {
      overdueDays: 9,
      effectiveLateFee: 450_000,
      isOverdue: true,
      effectiveStatus: INVOICE_STATUS.OVERDUE,
    },
  );
});

test('explicitly stored OVERDUE status stays overdue even when overdueDays is 0', () => {
  const dueAt = new Date('2026-10-10T10:00:00.000+07:00');
  const atDate = new Date('2026-10-10T15:00:00.000+07:00');

  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.OVERDUE,
      dueAt,
      storedLateFee: 50_000,
      atDate,
    }),
    {
      overdueDays: 0,
      effectiveLateFee: 50_000,
      isOverdue: true,
      effectiveStatus: INVOICE_STATUS.OVERDUE,
    },
  );
});

test('PAID, CANCELLED, DRAFT, and null/undefined dueAt return non-overdue with storedLateFee and original status', () => {
  const dueAt = new Date('2026-10-01T10:00:00.000+07:00');
  const atDate = new Date('2026-10-20T10:00:00.000+07:00');

  for (const status of [INVOICE_STATUS.PAID, INVOICE_STATUS.CANCELLED, INVOICE_STATUS.DRAFT]) {
    assert.equal(
      computeEffectiveLateFee({
        status,
        dueAt,
        storedLateFee: 123_000,
        atDate,
      }),
      123_000,
    );
    assert.deepEqual(
      computeInvoiceLateState({
        status,
        dueAt,
        storedLateFee: 123_000,
        atDate,
      }),
      {
        overdueDays: 0,
        effectiveLateFee: 123_000,
        isOverdue: false,
        effectiveStatus: status,
      },
    );
  }

  assert.equal(isOverdueByVietnamDay(null, atDate), false);
  assert.equal(isOverdueByVietnamDay(undefined, atDate), false);
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt: null,
      storedLateFee: 75_000,
      atDate,
    }),
    {
      overdueDays: 0,
      effectiveLateFee: 75_000,
      isOverdue: false,
      effectiveStatus: INVOICE_STATUS.ISSUED,
    },
  );
  assert.equal(
    computeEffectiveLateFee({
      status: INVOICE_STATUS.ISSUED,
      dueAt: undefined,
      storedLateFee: 75_000,
      atDate,
    }),
    75_000,
  );
});

test('custom dailyRate is respected by computeEffectiveLateFee and computeInvoiceLateState', () => {
  const dueAt = new Date('2026-10-10T10:00:00.000+07:00');
  const atDate = new Date('2026-10-13T10:00:00.000+07:00'); // 3 days late

  assert.equal(
    computeEffectiveLateFee({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 100_000,
      atDate,
      dailyRate: 80_000,
    }),
    240_000,
  );
  assert.deepEqual(
    computeInvoiceLateState({
      status: INVOICE_STATUS.ISSUED,
      dueAt,
      storedLateFee: 100_000,
      atDate,
      dailyRate: 80_000,
    }),
    {
      overdueDays: 3,
      effectiveLateFee: 240_000,
      isOverdue: true,
      effectiveStatus: INVOICE_STATUS.OVERDUE,
    },
  );
});

test('NaN and Infinity storedLateFee throw RangeError in computeEffectiveLateFee and computeInvoiceLateState', () => {
  const dueAt = new Date('2026-10-10T10:00:00.000+07:00');
  const atDate = new Date('2026-10-13T10:00:00.000+07:00');

  for (const invalidFee of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.throws(
      () =>
        computeEffectiveLateFee({
          status: INVOICE_STATUS.ISSUED,
          dueAt,
          storedLateFee: invalidFee,
          atDate,
        }),
      RangeError,
    );
    assert.throws(
      () =>
        computeInvoiceLateState({
          status: INVOICE_STATUS.ISSUED,
          dueAt,
          storedLateFee: invalidFee,
          atDate,
        }),
      RangeError,
    );
  }
});
