import {
  buildContinuousLabels,
  calculateOccupancyRate,
  fillComplaintAndRepairSeries,
  fillCountTrendSeries,
  resolveOverviewDateRange,
  resolveTrendsDateRange,
} from './admin-dashboard.helpers';
import { AdminDashboardRepository } from './admin-dashboard.repository';
import {
  ADMIN_DASHBOARD_TIMEZONE,
  OVERVIEW_FILTER_SCOPE,
  TRENDS_FILTER_SCOPE,
  type AdminDashboardOverviewQuery,
  type AdminDashboardOverviewResponseDTO,
  type AdminDashboardTrendsQuery,
  type AdminDashboardTrendsResponseDTO,
} from './admin-dashboard.types';

export const AdminDashboardService = {
  /**
   * Tổng hợp 4 nhóm chỉ số vận hành và an toàn nền tảng cho Admin Dashboard (DASH-01).
   */
  async getOverview(
    query: AdminDashboardOverviewQuery,
    now: Date = new Date(),
  ): Promise<AdminDashboardOverviewResponseDTO> {
    const resolvedRange = resolveOverviewDateRange(query, now);
    const data = await AdminDashboardRepository.getOverviewMetrics({
      fromStartUtc: resolvedRange.fromStartUtc,
      toEndExclusiveUtc: resolvedRange.toEndExclusiveUtc,
      locationKeyword: query.locationKeyword,
    });

    return {
      appliedFilters: {
        from: resolvedRange.from,
        to: resolvedRange.to,
        timezone: ADMIN_DASHBOARD_TIMEZONE,
        locationKeyword: query.locationKeyword ?? null,
      },
      filterScope: OVERVIEW_FILTER_SCOPE,
      userMetrics: {
        totalUsers: data.users.totalUsers,
        activeTenants: data.users.activeTenants,
        approvedLandlords: data.users.approvedLandlords,
        lockedUsers: data.users.lockedUsers,
        newUsersInPeriod: data.users.newUsersInPeriod,
      },
      propertyMetrics: {
        totalProperties: data.totalProperties,
        totalRooms: data.rooms.totalRooms,
        vacantRooms: data.rooms.vacantRooms,
        heldRooms: data.rooms.heldRooms,
        rentedRooms: data.rooms.rentedRooms,
        maintenanceRooms: data.rooms.maintenanceRooms,
        adminLockedRooms: data.rooms.adminLockedRooms,
        occupancyRate: calculateOccupancyRate(data.rooms.rentedRooms, data.rooms.totalRooms),
      },
      workflowMetrics: {
        pendingLandlordVerifications: data.pendingLandlordVerifications,
        newActiveContracts: data.newActiveContracts,
        confirmedDepositCount: data.confirmedDepositCount,
      },
      safetyMetrics: {
        pendingComplaints: data.pendingComplaints,
        openRepairTickets: data.openRepairTickets,
        badDebtUsers: data.users.badDebtUsers,
      },
      generatedAt: now.toISOString(),
    };
  },

  /**
   * Tổng hợp chuỗi dữ liệu xu hướng liền mạch không thủng mốc 0 và Top 20 lấp đầy theo khu trọ (DASH-02).
   */
  async getTrends(
    query: AdminDashboardTrendsQuery,
    now: Date = new Date(),
  ): Promise<AdminDashboardTrendsResponseDTO> {
    const resolvedRange = resolveTrendsDateRange(query, now);
    const labels = buildContinuousLabels(
      resolvedRange.from,
      resolvedRange.to,
      resolvedRange.granularity,
    );

    const data = await AdminDashboardRepository.getTrendsData({
      fromStartUtc: resolvedRange.fromStartUtc,
      toEndExclusiveUtc: resolvedRange.toEndExclusiveUtc,
      granularity: resolvedRange.granularity,
      locationKeyword: query.locationKeyword,
    });

    return {
      appliedFilters: {
        period: resolvedRange.period,
        from: resolvedRange.from,
        to: resolvedRange.to,
        granularity: resolvedRange.granularity,
        timezone: ADMIN_DASHBOARD_TIMEZONE,
        locationKeyword: query.locationKeyword ?? null,
      },
      filterScope: TRENDS_FILTER_SCOPE,
      userGrowth: fillCountTrendSeries(labels, data.userGrowthRows),
      contractActivations: fillCountTrendSeries(labels, data.contractActivationRows),
      complaintAndRepairTrends: fillComplaintAndRepairSeries(
        labels,
        data.complaintTrendRows,
        data.repairTicketTrendRows,
      ),
      totalMatchedProperties: data.totalMatchedProperties,
      occupancyByArea: data.occupancyByAreaRows.map((row) => ({
        propertyId: row.propertyId,
        propertyName: row.propertyName,
        address: row.address,
        totalRooms: row.totalRooms,
        rentedRooms: row.rentedRooms,
        vacantRooms: row.vacantRooms,
        heldRooms: row.heldRooms,
        maintenanceRooms: row.maintenanceRooms,
        adminLockedRooms: row.adminLockedRooms,
        occupancyRate: calculateOccupancyRate(row.rentedRooms, row.totalRooms),
      })),
      generatedAt: now.toISOString(),
    };
  },
};
