import assert from 'node:assert/strict';

export const FORBIDDEN_DASHBOARD_KEYS = new Set([
  'revenue',
  'monthlyRent',
  'depositRequired',
  'rentSnapshot',
  'depositSnapshot',
  'depositCarried',
  'depositCredit',
  'totalAmount',
  'baseAmount',
  'paidAmount',
  'oldDebt',
  'lateFee',
  'repairCost',
  'finalBalance',
  'amount',
  'monthlyAmount',
  'unitPrice',
  'amountReported',
  'confirmedAmount',
  'proposedRent',
  'maxBudget',
  'electricityRate',
  'waterRate',
  'password',
  'passwordHash',
  'password_hash',
  'email',
  'phone',
  'contactPhone',
  'idCardNumber',
  'idCardIssuedDate',
  'idCardIssuedPlace',
  'cccd',
  'dateOfBirth',
  'avatarUrl',
]);

/**
 * Đệ quy kiểm tra toàn bộ khóa của payload JSON không chứa trường tài chính hoặc PII nhạy cảm.
 */
export function assertNoForbiddenDashboardKeys(payload: unknown, currentPath = '$'): void {
  if (payload === null || payload === undefined || typeof payload !== 'object') {
    return;
  }

  if (Array.isArray(payload)) {
    for (let i = 0; i < payload.length; i += 1) {
      assertNoForbiddenDashboardKeys(payload[i], `${currentPath}[${i}]`);
    }
    return;
  }

  for (const [key, value] of Object.entries(payload as Record<string, unknown>)) {
    if (FORBIDDEN_DASHBOARD_KEYS.has(key)) {
      assert.fail(`Forbidden financial/PII key "${key}" found at ${currentPath}.${key}`);
    }
    assertNoForbiddenDashboardKeys(value, `${currentPath}.${key}`);
  }
}
