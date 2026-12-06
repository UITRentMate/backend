import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { AdminDashboardService } from '../../src/modules/admin-dashboard/admin-dashboard.service';
import {
  ADMIN_DASHBOARD_TIMEZONE,
  OVERVIEW_FILTER_SCOPE,
  TRENDS_FILTER_SCOPE,
  type AdminDashboardOverviewResponseDTO,
  type AdminDashboardTrendsResponseDTO,
} from '../../src/modules/admin-dashboard/admin-dashboard.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { assertNoForbiddenDashboardKeys } from './admin-dashboard.test-helpers';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const adminActive = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Admin Active',
};

const adminLocked = {
  id: '22222222-2222-4222-8222-222222222222',
  role: 'ADMIN',
  accountStatus: 'LOCKED',
  fullName: 'Admin Locked',
};

const tenantActive = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Tenant Active',
};

const landlordActive = {
  id: '44444444-4444-4444-8444-444444444444',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
  fullName: 'Landlord Active',
};

const undoList: Array<() => void> = [];

afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stub<T extends Record<string, any>, K extends keyof T>(target: T, key: K, impl: T[K]) {
  const original = target[key];
  target[key] = impl;
  undoList.push(() => {
    target[key] = original;
  });
}

function stubAuthUsers() {
  const usersById = new Map([
    [adminActive.id, adminActive],
    [adminLocked.id, adminLocked],
    [tenantActive.id, tenantActive],
    [landlordActive.id, landlordActive],
  ]);

  stub(prisma.user as unknown as Record<string, any>, 'findUnique', async ({ where }: any) => {
    return usersById.get(where?.id) ?? null;
  });
}

async function withServer<T>(work: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  try {
    return await work(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function bearer(userId: string): HeadersInit {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

describe('Admin Dashboard HTTP API Tests', () => {
  for (const endpoint of ['/api/v1/admin/dashboard', '/api/v1/admin/dashboard/trends']) {
    test(`${endpoint} enforces 401 UNAUTHORIZED without or with invalid JWT`, async () => {
      await withServer(async (baseUrl) => {
        const noAuth = await fetch(`${baseUrl}${endpoint}`);
        assert.equal(noAuth.status, 401);
        assert.equal((await noAuth.json()).code, 'UNAUTHORIZED');

        const badAuth = await fetch(`${baseUrl}${endpoint}`, {
          headers: { Authorization: 'Bearer invalid.jwt.token' },
        });
        assert.equal(badAuth.status, 401);
        assert.equal((await badAuth.json()).code, 'UNAUTHORIZED');
      });
    });

    test(`${endpoint} enforces 403 FORBIDDEN for TENANT/LANDLORD and 403 ACCOUNT_LOCKED for locked ADMIN`, async () => {
      stubAuthUsers();
      await withServer(async (baseUrl) => {
        const tenantRes = await fetch(`${baseUrl}${endpoint}`, { headers: bearer(tenantActive.id) });
        assert.equal(tenantRes.status, 403);
        assert.equal((await tenantRes.json()).code, 'FORBIDDEN');

        const landlordRes = await fetch(`${baseUrl}${endpoint}`, {
          headers: bearer(landlordActive.id),
        });
        assert.equal(landlordRes.status, 403);
        assert.equal((await landlordRes.json()).code, 'FORBIDDEN');

        const lockedRes = await fetch(`${baseUrl}${endpoint}`, { headers: bearer(adminLocked.id) });
        assert.equal(lockedRes.status, 403);
        assert.equal((await lockedRes.json()).code, 'ACCOUNT_LOCKED');
      });
    });
  }

  test('GET /api/v1/admin/dashboard validates query params (400) and returns 200 with security headers', async () => {
    stubAuthUsers();
    const mockOverview: AdminDashboardOverviewResponseDTO = {
      appliedFilters: {
        from: '2026-11-07',
        to: '2026-12-06',
        timezone: ADMIN_DASHBOARD_TIMEZONE,
        locationKeyword: 'Thủ Đức',
      },
      filterScope: OVERVIEW_FILTER_SCOPE,
      userMetrics: {
        totalUsers: 420,
        activeTenants: 345,
        approvedLandlords: 58,
        lockedUsers: 12,
        newUsersInPeriod: 37,
      },
      propertyMetrics: {
        totalProperties: 12,
        totalRooms: 100,
        vacantRooms: 20,
        heldRooms: 5,
        rentedRooms: 70,
        maintenanceRooms: 5,
        adminLockedRooms: 2,
        occupancyRate: 70,
      },
      workflowMetrics: {
        pendingLandlordVerifications: 6,
        newActiveContracts: 14,
        confirmedDepositCount: 13,
      },
      safetyMetrics: {
        pendingComplaints: 2,
        openRepairTickets: 4,
        badDebtUsers: 3,
      },
      generatedAt: '2026-12-06T03:30:00.000Z',
    };

    let capturedQuery: unknown;
    stub(AdminDashboardService, 'getOverview', async (query) => {
      capturedQuery = query;
      return mockOverview;
    });

    await withServer(async (baseUrl) => {
      for (const badQs of [
        '?from=2026-12-07&to=2026-12-06',
        '?from=2026-11-07',
        '?from=2025-12-31&to=2026-12-31',
        '?location=ThuDuc',
        '?locationKeyword=%20%20%20',
      ]) {
        const res = await fetch(`${baseUrl}/api/v1/admin/dashboard${badQs}`, {
          headers: bearer(adminActive.id),
        });
        assert.equal(res.status, 400, `Expected 400 for ${badQs}`);
        assert.equal((await res.json()).code, 'VALIDATION_ERROR');
      }

      const okRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?from=2026-11-07&to=2026-12-06&locationKeyword=${encodeURIComponent('  Thủ Đức  ')}`,
        { headers: bearer(adminActive.id) },
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('cache-control'), 'no-store');
      assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');

      const body = await okRes.json();
      assert.deepEqual(capturedQuery, {
        from: '2026-11-07',
        to: '2026-12-06',
        locationKeyword: 'Thủ Đức',
      });
      assert.deepEqual(body, mockOverview);
      assertNoForbiddenDashboardKeys(body);
    });
  });

  test('GET /api/v1/admin/dashboard/trends validates query params (400) and returns 200 with security headers', async () => {
    stubAuthUsers();
    const mockTrends: AdminDashboardTrendsResponseDTO = {
      appliedFilters: {
        period: 'LAST_7_DAYS',
        from: '2026-11-30',
        to: '2026-12-06',
        granularity: 'DAY',
        timezone: ADMIN_DASHBOARD_TIMEZONE,
        locationKeyword: null,
      },
      filterScope: TRENDS_FILTER_SCOPE,
      userGrowth: [{ label: '2026-11-30', count: 2 }],
      contractActivations: [{ label: '2026-11-30', count: 1 }],
      complaintAndRepairTrends: [
        { label: '2026-11-30', complaintsCount: 0, repairTicketsCount: 1 },
      ],
      totalMatchedProperties: 1,
      occupancyByArea: [
        {
          propertyId: '33333333-4444-4555-8666-777777777777',
          propertyName: 'Nhà trọ Hoa Mai',
          address: '123 Đường D1, TP. Thủ Đức',
          totalRooms: 20,
          rentedRooms: 18,
          vacantRooms: 1,
          heldRooms: 1,
          maintenanceRooms: 0,
          adminLockedRooms: 0,
          occupancyRate: 90,
        },
      ],
      generatedAt: '2026-12-06T03:30:00.000Z',
    };

    let capturedQuery: unknown;
    stub(AdminDashboardService, 'getTrends', async (query) => {
      capturedQuery = query;
      return mockTrends;
    });

    await withServer(async (baseUrl) => {
      for (const badQs of [
        '?period=LAST_7_DAYS&from=2026-11-30&to=2026-12-06',
        '?period=INVALID',
        '?from=2026-02-30&to=2026-03-01',
        '?granularity=DAY',
      ]) {
        const res = await fetch(`${baseUrl}/api/v1/admin/dashboard/trends${badQs}`, {
          headers: bearer(adminActive.id),
        });
        assert.equal(res.status, 400, `Expected 400 for ${badQs}`);
        assert.equal((await res.json()).code, 'VALIDATION_ERROR');
      }

      const okRes = await fetch(`${baseUrl}/api/v1/admin/dashboard/trends?period=LAST_7_DAYS`, {
        headers: bearer(adminActive.id),
      });
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('cache-control'), 'no-store');
      assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');

      const body = await okRes.json();
      assert.deepEqual(capturedQuery, { period: 'LAST_7_DAYS' });
      assert.deepEqual(body, mockTrends);
      assertNoForbiddenDashboardKeys(body);
    });
  });
});
