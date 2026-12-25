import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';

import {
  AdminDashboardRepository,
  type OverviewRepositoryParams,
  type OverviewRepositoryResult,
  type TrendsRepositoryParams,
  type TrendsRepositoryResult,
} from '../../src/modules/admin-dashboard/admin-dashboard.repository';
import { AdminDashboardService } from '../../src/modules/admin-dashboard/admin-dashboard.service';
import {
  ADMIN_DASHBOARD_TIMEZONE,
  OVERVIEW_FILTER_SCOPE,
  TRENDS_FILTER_SCOPE,
} from '../../src/modules/admin-dashboard/admin-dashboard.types';
import { assertNoForbiddenDashboardKeys } from './admin-dashboard.test-helpers';

const undoList: Array<() => void> = [];

afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stubRepo<K extends keyof typeof AdminDashboardRepository>(
  key: K,
  impl: (typeof AdminDashboardRepository)[K],
) {
  const original = AdminDashboardRepository[key];
  AdminDashboardRepository[key] = impl;
  undoList.push(() => {
    AdminDashboardRepository[key] = original;
  });
}

describe('Admin Dashboard Service', () => {
  test('static architecture guard: service does not import or call prisma directly', () => {
    const servicePath = path.resolve(
      __dirname,
      '../../src/modules/admin-dashboard/admin-dashboard.service.ts',
    );
    const controllerPath = path.resolve(
      __dirname,
      '../../src/modules/admin-dashboard/admin-dashboard.controller.ts',
    );
    const serviceSource = fs.readFileSync(servicePath, 'utf8');
    const controllerSource = fs.readFileSync(controllerPath, 'utf8');

    assert.equal(serviceSource.includes('infrastructure/database/prisma'), false);
    assert.equal(/\bprisma\./.test(serviceSource), false);
    assert.equal(controllerSource.includes('infrastructure/database/prisma'), false);
    assert.equal(/\bprisma\./.test(controllerSource), false);
  });

  test('getOverview returns occupancyRate = 0 when totalRooms === 0 and attaches appliedFilters/filterScope/generatedAt', async () => {
    let capturedParams: OverviewRepositoryParams | undefined;
    stubRepo('getOverviewMetrics', async (params): Promise<OverviewRepositoryResult> => {
      capturedParams = params;
      return {
        users: {
          totalUsers: 12,
          activeTenants: 8,
          approvedLandlords: 3,
          lockedUsers: 1,
          newUsersInPeriod: 4,
          badDebtUsers: 1,
        },
        totalProperties: 0,
        rooms: {
          totalRooms: 0,
          vacantRooms: 0,
          heldRooms: 0,
          rentedRooms: 0,
          maintenanceRooms: 0,
          adminLockedRooms: 0,
        },
        pendingLandlordVerifications: 2,
        newActiveContracts: 0,
        confirmedDepositCount: 0,
        pendingComplaints: 0,
        openRepairTickets: 0,
      };
    });

    const fixedNow = new Date('2026-12-06T03:30:00.000Z');
    const result = await AdminDashboardService.getOverview({}, fixedNow);

    assert.ok(capturedParams);
    assert.equal(capturedParams.fromStartUtc.toISOString(), '2026-11-06T17:00:00.000Z');
    assert.equal(capturedParams.toEndExclusiveUtc.toISOString(), '2026-12-06T17:00:00.000Z');
    assert.equal(capturedParams.locationKeyword, undefined);

    assert.deepEqual(result.appliedFilters, {
      from: '2026-11-07',
      to: '2026-12-06',
      timezone: ADMIN_DASHBOARD_TIMEZONE,
      locationKeyword: null,
    });
    assert.deepEqual(result.filterScope, OVERVIEW_FILTER_SCOPE);
    assert.equal(result.propertyMetrics.occupancyRate, 0);
    assert.equal(Number.isFinite(result.propertyMetrics.occupancyRate), true);
    assert.equal(result.generatedAt, fixedNow.toISOString());
    assertNoForbiddenDashboardKeys(result);
  });

  test('getOverview preserves room status sum invariant with orthogonal adminLockedRooms and rounds occupancyRate', async () => {
    stubRepo('getOverviewMetrics', async (): Promise<OverviewRepositoryResult> => ({
      users: {
        totalUsers: 420,
        activeTenants: 345,
        approvedLandlords: 58,
        lockedUsers: 12,
        newUsersInPeriod: 37,
        badDebtUsers: 3,
      },
      totalProperties: 64,
      rooms: {
        totalRooms: 512,
        vacantRooms: 88,
        heldRooms: 14,
        rentedRooms: 392,
        maintenanceRooms: 18,
        adminLockedRooms: 5,
      },
      pendingLandlordVerifications: 6,
      newActiveContracts: 41,
      confirmedDepositCount: 38,
      pendingComplaints: 4,
      openRepairTickets: 15,
    }));

    const result = await AdminDashboardService.getOverview(
      { from: '2026-11-01', to: '2026-11-30', locationKeyword: 'Thủ Đức' },
      new Date('2026-12-06T03:30:00.000Z'),
    );

    const { propertyMetrics } = result;
    assert.equal(
      propertyMetrics.vacantRooms +
        propertyMetrics.heldRooms +
        propertyMetrics.rentedRooms +
        propertyMetrics.maintenanceRooms,
      propertyMetrics.totalRooms,
    );
    assert.equal(propertyMetrics.adminLockedRooms, 5);
    assert.equal(propertyMetrics.occupancyRate, 76.56);
    assert.equal(result.appliedFilters.locationKeyword, 'Thủ Đức');
    assert.deepEqual(result.safetyMetrics, {
      pendingComplaints: 4,
      openRepairTickets: 15,
      badDebtUsers: 3,
    });
    assertNoForbiddenDashboardKeys(result);
  });

  test('getTrends zero-fills sparse/empty series for LAST_7_DAYS, LAST_6_MONTHS, and custom ranges', async () => {
    const calls: TrendsRepositoryParams[] = [];
    stubRepo('getTrendsData', async (params): Promise<TrendsRepositoryResult> => {
      calls.push(params);
      if (params.granularity === 'DAY' && params.locationKeyword === 'Thủ Đức') {
        return {
          userGrowthRows: [
            { label: '2026-11-30', count: 2 },
            { label: '2026-12-02', count: 4 },
          ],
          contractActivationRows: [{ label: '2026-12-04', count: 1 }],
          complaintTrendRows: [{ label: '2026-12-01', count: 1 }],
          repairTicketTrendRows: [{ label: '2026-12-06', count: 3 }],
          totalMatchedProperties: 2,
          occupancyByAreaRows: [
            {
              propertyId: '33333333-4444-4555-8666-777777777777',
              propertyName: 'Nhà trọ Hoa Mai',
              address: '123 Đường D1, TP. Thủ Đức',
              totalRooms: 3,
              rentedRooms: 2,
              vacantRooms: 1,
              heldRooms: 0,
              maintenanceRooms: 0,
              adminLockedRooms: 1,
            },
            {
              propertyId: '44444444-5555-4666-8777-888888888888',
              propertyName: 'Nhà trọ Mới',
              address: '45 Võ Văn Ngân, TP. Thủ Đức',
              totalRooms: 0,
              rentedRooms: 0,
              vacantRooms: 0,
              heldRooms: 0,
              maintenanceRooms: 0,
              adminLockedRooms: 0,
            },
          ],
        };
      }

      return {
        userGrowthRows: [],
        contractActivationRows: [],
        complaintTrendRows: [],
        repairTicketTrendRows: [],
        totalMatchedProperties: 0,
        occupancyByAreaRows: [],
      };
    });

    const fixedNow = new Date('2026-12-06T03:30:00.000Z');
    const last7 = await AdminDashboardService.getTrends(
      { period: 'LAST_7_DAYS', locationKeyword: 'Thủ Đức' },
      fixedNow,
    );

    assert.equal(calls[0].granularity, 'DAY');
    assert.equal(calls[0].fromStartUtc.toISOString(), '2026-11-29T17:00:00.000Z');
    assert.equal(calls[0].toEndExclusiveUtc.toISOString(), '2026-12-06T17:00:00.000Z');
    assert.equal(calls[0].locationKeyword, 'Thủ Đức');

    assert.deepEqual(last7.filterScope, TRENDS_FILTER_SCOPE);
    assert.equal(last7.userGrowth.length, 7);
    assert.equal(last7.contractActivations.length, 7);
    assert.equal(last7.complaintAndRepairTrends.length, 7);
    assert.deepEqual(last7.userGrowth[0], { label: '2026-11-30', count: 2 });
    assert.deepEqual(last7.userGrowth[1], { label: '2026-12-01', count: 0 });
    assert.deepEqual(last7.complaintAndRepairTrends[1], {
      label: '2026-12-01',
      complaintsCount: 1,
      repairTicketsCount: 0,
    });
    assert.deepEqual(last7.complaintAndRepairTrends[6], {
      label: '2026-12-06',
      complaintsCount: 0,
      repairTicketsCount: 3,
    });
    assert.equal(last7.totalMatchedProperties, 2);
    assert.equal(last7.occupancyByArea[0].occupancyRate, 66.67);
    assert.equal(last7.occupancyByArea[1].occupancyRate, 0);
    assertNoForbiddenDashboardKeys(last7);

    const last6Months = await AdminDashboardService.getTrends({ period: 'LAST_6_MONTHS' }, fixedNow);
    assert.equal(calls[1].granularity, 'MONTH');
    assert.equal(last6Months.appliedFilters.period, 'LAST_6_MONTHS');
    assert.equal(last6Months.appliedFilters.granularity, 'MONTH');
    assert.deepEqual(
      last6Months.userGrowth.map((p) => p.label),
      ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
    );
    assert.ok(last6Months.userGrowth.every((p) => p.count === 0));
    assertNoForbiddenDashboardKeys(last6Months);

    const customRange = await AdminDashboardService.getTrends(
      { from: '2026-08-01', to: '2026-12-06' },
      fixedNow,
    );
    assert.equal(calls[2].granularity, 'MONTH');
    assert.equal(customRange.appliedFilters.period, null);
    assert.equal(customRange.appliedFilters.granularity, 'MONTH');
    assert.deepEqual(
      customRange.contractActivations.map((p) => p.label),
      ['2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
    );
    assertNoForbiddenDashboardKeys(customRange);
  });
});
