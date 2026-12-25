import { REPAIR_TICKET_STATUS } from '../../common/constants/phase3-status';

export const ADMIN_DASHBOARD_TIMEZONE = 'Asia/Ho_Chi_Minh' as const;
export const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
export const MAX_DATE_RANGE_DAYS = 365 as const;
export const DEFAULT_OVERVIEW_DAYS = 30 as const;
export const TRENDS_DAILY_THRESHOLD_DAYS = 90 as const;
export const MAX_LOCATION_KEYWORD_LENGTH = 100 as const;
export const MAX_OCCUPANCY_AREAS = 20 as const;

export const OPEN_REPAIR_TICKET_STATUSES = [
  REPAIR_TICKET_STATUS.OPEN,
  REPAIR_TICKET_STATUS.IN_PROGRESS,
  REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
] as const;

export const DASHBOARD_TREND_PERIODS = [
  'LAST_7_DAYS',
  'LAST_30_DAYS',
  'LAST_6_MONTHS',
] as const;

export type DashboardTrendPeriod = (typeof DASHBOARD_TREND_PERIODS)[number];
export type DashboardTrendGranularity = 'DAY' | 'MONTH';

export interface DashboardFilterScope {
  locationScopedMetrics: string[];
  globalOnlyMetrics: string[];
}

export const OVERVIEW_FILTER_SCOPE: DashboardFilterScope = {
  locationScopedMetrics: [
    'propertyMetrics',
    'workflowMetrics.newActiveContracts',
    'workflowMetrics.confirmedDepositCount',
    'safetyMetrics.pendingComplaints',
    'safetyMetrics.openRepairTickets',
  ],
  globalOnlyMetrics: [
    'userMetrics',
    'workflowMetrics.pendingLandlordVerifications',
    'safetyMetrics.badDebtUsers',
  ],
};

export const TRENDS_FILTER_SCOPE: DashboardFilterScope = {
  locationScopedMetrics: [
    'contractActivations',
    'complaintAndRepairTrends',
    'occupancyByArea',
  ],
  globalOnlyMetrics: ['userGrowth'],
};

export interface AdminDashboardOverviewQuery {
  from?: string;
  to?: string;
  locationKeyword?: string;
}

export interface AdminDashboardTrendsQuery {
  period?: DashboardTrendPeriod;
  from?: string;
  to?: string;
  locationKeyword?: string;
}

export interface ResolvedDateRange {
  from: string;
  to: string;
  fromStartUtc: Date;
  toEndExclusiveUtc: Date;
  spanDays: number;
}

export interface ResolvedTrendsRange extends ResolvedDateRange {
  period: DashboardTrendPeriod | null;
  granularity: DashboardTrendGranularity;
}

export interface AdminDashboardOverviewFiltersDTO {
  from: string;
  to: string;
  timezone: typeof ADMIN_DASHBOARD_TIMEZONE;
  locationKeyword: string | null;
}

export interface AdminDashboardTrendsFiltersDTO {
  period: DashboardTrendPeriod | null;
  from: string;
  to: string;
  granularity: DashboardTrendGranularity;
  timezone: typeof ADMIN_DASHBOARD_TIMEZONE;
  locationKeyword: string | null;
}

export interface DashboardUserMetricsDTO {
  totalUsers: number;
  activeTenants: number;
  approvedLandlords: number;
  lockedUsers: number;
  newUsersInPeriod: number;
}

export interface DashboardPropertyMetricsDTO {
  totalProperties: number;
  totalRooms: number;
  vacantRooms: number;
  heldRooms: number;
  rentedRooms: number;
  maintenanceRooms: number;
  adminLockedRooms: number;
  occupancyRate: number;
}

export interface DashboardWorkflowMetricsDTO {
  pendingLandlordVerifications: number;
  newActiveContracts: number;
  confirmedDepositCount: number;
}

export interface DashboardSafetyMetricsDTO {
  pendingComplaints: number;
  openRepairTickets: number;
  badDebtUsers: number;
}

export interface AdminDashboardOverviewResponseDTO {
  appliedFilters: AdminDashboardOverviewFiltersDTO;
  filterScope: DashboardFilterScope;
  userMetrics: DashboardUserMetricsDTO;
  propertyMetrics: DashboardPropertyMetricsDTO;
  workflowMetrics: DashboardWorkflowMetricsDTO;
  safetyMetrics: DashboardSafetyMetricsDTO;
  generatedAt: string;
}

export interface TrendCountPointDTO {
  label: string;
  count: number;
}

export interface ComplaintAndRepairTrendPointDTO {
  label: string;
  complaintsCount: number;
  repairTicketsCount: number;
}

export interface OccupancyByAreaItemDTO {
  propertyId: string;
  propertyName: string;
  address: string;
  totalRooms: number;
  rentedRooms: number;
  vacantRooms: number;
  heldRooms: number;
  maintenanceRooms: number;
  adminLockedRooms: number;
  occupancyRate: number;
}

export interface AdminDashboardTrendsResponseDTO {
  appliedFilters: AdminDashboardTrendsFiltersDTO;
  filterScope: DashboardFilterScope;
  userGrowth: TrendCountPointDTO[];
  contractActivations: TrendCountPointDTO[];
  complaintAndRepairTrends: ComplaintAndRepairTrendPointDTO[];
  totalMatchedProperties: number;
  occupancyByArea: OccupancyByAreaItemDTO[];
  generatedAt: string;
}

export interface UserMetricsAggregateRow {
  totalUsers: number;
  activeTenants: number;
  approvedLandlords: number;
  lockedUsers: number;
  newUsersInPeriod: number;
  badDebtUsers: number;
}

export interface PropertyRoomsAggregateRow {
  totalRooms: number;
  vacantRooms: number;
  heldRooms: number;
  rentedRooms: number;
  maintenanceRooms: number;
  adminLockedRooms: number;
}

export interface TimeSeriesBucketRow {
  label: string;
  count: number;
}

export interface OccupancyByAreaRawRow {
  propertyId: string;
  propertyName: string;
  address: string;
  totalRooms: number;
  rentedRooms: number;
  vacantRooms: number;
  heldRooms: number;
  maintenanceRooms: number;
  adminLockedRooms: number;
}
