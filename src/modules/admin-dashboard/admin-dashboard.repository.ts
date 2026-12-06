import { Prisma } from '@prisma/client';
import { OPEN_COMPLAINT_STATUSES } from '../../common/constants/admin-complaint.constants';
import {
  DEPOSIT_RECEIPT_STATUS,
  LANDLORD_APPLICATION_STATUS,
} from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import { buildSqlLikePattern } from './admin-dashboard.helpers';
import {
  MAX_OCCUPANCY_AREAS,
  OPEN_REPAIR_TICKET_STATUSES,
  type DashboardTrendGranularity,
  type OccupancyByAreaRawRow,
  type PropertyRoomsAggregateRow,
  type TimeSeriesBucketRow,
  type UserMetricsAggregateRow,
} from './admin-dashboard.types';

interface CountRow {
  count: number;
}

export interface OverviewRepositoryParams {
  fromStartUtc: Date;
  toEndExclusiveUtc: Date;
  locationKeyword?: string;
}

export interface OverviewRepositoryResult {
  users: UserMetricsAggregateRow;
  totalProperties: number;
  rooms: PropertyRoomsAggregateRow;
  pendingLandlordVerifications: number;
  newActiveContracts: number;
  confirmedDepositCount: number;
  pendingComplaints: number;
  openRepairTickets: number;
}

export interface TrendsRepositoryParams {
  fromStartUtc: Date;
  toEndExclusiveUtc: Date;
  granularity: DashboardTrendGranularity;
  locationKeyword?: string;
}

export interface TrendsRepositoryResult {
  userGrowthRows: TimeSeriesBucketRow[];
  contractActivationRows: TimeSeriesBucketRow[];
  complaintTrendRows: TimeSeriesBucketRow[];
  repairTicketTrendRows: TimeSeriesBucketRow[];
  totalMatchedProperties: number;
  occupancyByAreaRows: OccupancyByAreaRawRow[];
}

const DEFAULT_USER_AGGREGATE: UserMetricsAggregateRow = {
  totalUsers: 0,
  activeTenants: 0,
  approvedLandlords: 0,
  lockedUsers: 0,
  newUsersInPeriod: 0,
  badDebtUsers: 0,
};

const DEFAULT_ROOMS_AGGREGATE: PropertyRoomsAggregateRow = {
  totalRooms: 0,
  vacantRooms: 0,
  heldRooms: 0,
  rentedRooms: 0,
  maintenanceRooms: 0,
  adminLockedRooms: 0,
};

const USER_BUCKET_SQL: Record<DashboardTrendGranularity, Prisma.Sql> = {
  DAY: Prisma.sql`to_char(date_trunc('day', u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`,
  MONTH: Prisma.sql`to_char(date_trunc('month', u.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM')`,
};

const CONTRACT_BUCKET_SQL: Record<DashboardTrendGranularity, Prisma.Sql> = {
  DAY: Prisma.sql`to_char(date_trunc('day', c.activated_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`,
  MONTH: Prisma.sql`to_char(date_trunc('month', c.activated_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM')`,
};

const COMPLAINT_BUCKET_SQL: Record<DashboardTrendGranularity, Prisma.Sql> = {
  DAY: Prisma.sql`to_char(date_trunc('day', cp.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`,
  MONTH: Prisma.sql`to_char(date_trunc('month', cp.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM')`,
};

const REPAIR_BUCKET_SQL: Record<DashboardTrendGranularity, Prisma.Sql> = {
  DAY: Prisma.sql`to_char(date_trunc('day', rt.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM-DD')`,
  MONTH: Prisma.sql`to_char(date_trunc('month', rt.created_at AT TIME ZONE 'Asia/Ho_Chi_Minh'), 'YYYY-MM')`,
};

const COMPLAINT_LOCATION_JOINS = Prisma.sql`
  LEFT JOIN rooms tr ON tr.id = cp.target_room_id
  LEFT JOIN properties tp ON tp.id = tr.property_id
  LEFT JOIN repair_tickets rt ON rt.id = cp.origin_ticket_id
  LEFT JOIN properties rtp ON rtp.id = rt.property_id
  LEFT JOIN contracts c ON c.id = cp.contract_id
  LEFT JOIN rooms cr ON cr.id = c.room_id
  LEFT JOIN properties crp ON crp.id = cr.property_id
`;

function complaintLocationWhere(likePattern: string): Prisma.Sql {
  return Prisma.sql`
    AND (
      tp.address ILIKE ${likePattern} ESCAPE '\\'
      OR rtp.address ILIKE ${likePattern} ESCAPE '\\'
      OR crp.address ILIKE ${likePattern} ESCAPE '\\'
    )
  `;
}

export const AdminDashboardRepository = {
  async getOverviewMetrics(
    params: OverviewRepositoryParams,
  ): Promise<OverviewRepositoryResult> {
    const { fromStartUtc, toEndExclusiveUtc, locationKeyword } = params;
    const likePattern = locationKeyword ? buildSqlLikePattern(locationKeyword) : null;
    const openComplaintList = Prisma.join([...OPEN_COMPLAINT_STATUSES]);
    const openRepairList = Prisma.join([...OPEN_REPAIR_TICKET_STATUSES]);

    const propertyAddressFilter = likePattern
      ? Prisma.sql`AND p.address ILIKE ${likePattern} ESCAPE '\\'`
      : Prisma.empty;

    const [
      userRows,
      propertyCountRows,
      roomRows,
      pendingLandlordVerifications,
      contractCountRows,
      depositCountRows,
      complaintCountRows,
      repairCountRows,
    ] = await Promise.all([
      prisma.$queryRaw<UserMetricsAggregateRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "totalUsers",
          COUNT(*) FILTER (WHERE role = 'TENANT' AND account_status = 'ACTIVE')::int AS "activeTenants",
          COUNT(*) FILTER (WHERE role = 'LANDLORD' AND account_status = 'ACTIVE')::int AS "approvedLandlords",
          COUNT(*) FILTER (WHERE account_status = 'LOCKED')::int AS "lockedUsers",
          COUNT(*) FILTER (
            WHERE role IN ('TENANT', 'LANDLORD')
              AND created_at >= ${fromStartUtc}
              AND created_at < ${toEndExclusiveUtc}
          )::int AS "newUsersInPeriod",
          COUNT(*) FILTER (WHERE has_bad_debt = true)::int AS "badDebtUsers"
        FROM users
      `),
      prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT COUNT(*)::int AS count
        FROM properties p
        WHERE p.status = 'ACTIVE'
          ${propertyAddressFilter}
      `),
      prisma.$queryRaw<PropertyRoomsAggregateRow[]>(Prisma.sql`
        SELECT
          COUNT(*)::int AS "totalRooms",
          COUNT(*) FILTER (WHERE r.occupancy_status = 'VACANT')::int AS "vacantRooms",
          COUNT(*) FILTER (WHERE r.occupancy_status = 'HELD')::int AS "heldRooms",
          COUNT(*) FILTER (WHERE r.occupancy_status = 'RENTED')::int AS "rentedRooms",
          COUNT(*) FILTER (WHERE r.occupancy_status = 'MAINTENANCE')::int AS "maintenanceRooms",
          COUNT(*) FILTER (WHERE r.admin_locked = true)::int AS "adminLockedRooms"
        FROM rooms r
        INNER JOIN properties p ON p.id = r.property_id
        WHERE r.is_archived = false
          AND p.status = 'ACTIVE'
          ${propertyAddressFilter}
      `),
      prisma.landlordApplication.count({
        where: { status: LANDLORD_APPLICATION_STATUS.PENDING },
      }),
      likePattern
        ? prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM contracts c
            INNER JOIN rooms r ON r.id = c.room_id
            INNER JOIN properties p ON p.id = r.property_id
            WHERE c.activated_at >= ${fromStartUtc}
              AND c.activated_at < ${toEndExclusiveUtc}
              AND p.address ILIKE ${likePattern} ESCAPE '\\'
          `)
        : prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM contracts c
            WHERE c.activated_at >= ${fromStartUtc}
              AND c.activated_at < ${toEndExclusiveUtc}
          `),
      likePattern
        ? prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM deposit_receipts dr
            INNER JOIN contracts c ON c.id = dr.contract_id
            INNER JOIN rooms r ON r.id = c.room_id
            INNER JOIN properties p ON p.id = r.property_id
            WHERE dr.status = ${DEPOSIT_RECEIPT_STATUS.CONFIRMED}
              AND dr.confirmed_at >= ${fromStartUtc}
              AND dr.confirmed_at < ${toEndExclusiveUtc}
              AND p.address ILIKE ${likePattern} ESCAPE '\\'
          `)
        : prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM deposit_receipts dr
            WHERE dr.status = ${DEPOSIT_RECEIPT_STATUS.CONFIRMED}
              AND dr.confirmed_at >= ${fromStartUtc}
              AND dr.confirmed_at < ${toEndExclusiveUtc}
          `),
      likePattern
        ? prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM complaints cp
            ${COMPLAINT_LOCATION_JOINS}
            WHERE cp.status IN (${openComplaintList})
              ${complaintLocationWhere(likePattern)}
          `)
        : prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM complaints cp
            WHERE cp.status IN (${openComplaintList})
          `),
      likePattern
        ? prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM repair_tickets rt
            INNER JOIN properties p ON p.id = rt.property_id
            WHERE rt.status IN (${openRepairList})
              AND p.address ILIKE ${likePattern} ESCAPE '\\'
          `)
        : prisma.$queryRaw<CountRow[]>(Prisma.sql`
            SELECT COUNT(*)::int AS count
            FROM repair_tickets rt
            WHERE rt.status IN (${openRepairList})
          `),
    ]);

    return {
      users: userRows[0] ?? DEFAULT_USER_AGGREGATE,
      totalProperties: propertyCountRows[0]?.count ?? 0,
      rooms: roomRows[0] ?? DEFAULT_ROOMS_AGGREGATE,
      pendingLandlordVerifications,
      newActiveContracts: contractCountRows[0]?.count ?? 0,
      confirmedDepositCount: depositCountRows[0]?.count ?? 0,
      pendingComplaints: complaintCountRows[0]?.count ?? 0,
      openRepairTickets: repairCountRows[0]?.count ?? 0,
    };
  },

  async getTrendsData(params: TrendsRepositoryParams): Promise<TrendsRepositoryResult> {
    const { fromStartUtc, toEndExclusiveUtc, granularity, locationKeyword } = params;
    const likePattern = locationKeyword ? buildSqlLikePattern(locationKeyword) : null;
    const propertyAddressFilter = likePattern
      ? Prisma.sql`AND p.address ILIKE ${likePattern} ESCAPE '\\'`
      : Prisma.empty;

    const userBucket = USER_BUCKET_SQL[granularity];
    const contractBucket = CONTRACT_BUCKET_SQL[granularity];
    const complaintBucket = COMPLAINT_BUCKET_SQL[granularity];
    const repairBucket = REPAIR_BUCKET_SQL[granularity];

    const [
      userGrowthRows,
      contractActivationRows,
      complaintTrendRows,
      repairTicketTrendRows,
      matchedPropertiesCountRows,
      occupancyByAreaRows,
    ] = await Promise.all([
      prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
        SELECT
          ${userBucket} AS label,
          COUNT(*)::int AS count
        FROM users u
        WHERE u.role IN ('TENANT', 'LANDLORD')
          AND u.created_at >= ${fromStartUtc}
          AND u.created_at < ${toEndExclusiveUtc}
        GROUP BY 1
        ORDER BY 1 ASC
      `),
      likePattern
        ? prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${contractBucket} AS label,
              COUNT(*)::int AS count
            FROM contracts c
            INNER JOIN rooms r ON r.id = c.room_id
            INNER JOIN properties p ON p.id = r.property_id
            WHERE c.activated_at >= ${fromStartUtc}
              AND c.activated_at < ${toEndExclusiveUtc}
              AND p.address ILIKE ${likePattern} ESCAPE '\\'
            GROUP BY 1
            ORDER BY 1 ASC
          `)
        : prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${contractBucket} AS label,
              COUNT(*)::int AS count
            FROM contracts c
            WHERE c.activated_at >= ${fromStartUtc}
              AND c.activated_at < ${toEndExclusiveUtc}
            GROUP BY 1
            ORDER BY 1 ASC
          `),
      likePattern
        ? prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${complaintBucket} AS label,
              COUNT(*)::int AS count
            FROM complaints cp
            ${COMPLAINT_LOCATION_JOINS}
            WHERE cp.created_at >= ${fromStartUtc}
              AND cp.created_at < ${toEndExclusiveUtc}
              ${complaintLocationWhere(likePattern)}
            GROUP BY 1
            ORDER BY 1 ASC
          `)
        : prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${complaintBucket} AS label,
              COUNT(*)::int AS count
            FROM complaints cp
            WHERE cp.created_at >= ${fromStartUtc}
              AND cp.created_at < ${toEndExclusiveUtc}
            GROUP BY 1
            ORDER BY 1 ASC
          `),
      likePattern
        ? prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${repairBucket} AS label,
              COUNT(*)::int AS count
            FROM repair_tickets rt
            INNER JOIN properties p ON p.id = rt.property_id
            WHERE rt.created_at >= ${fromStartUtc}
              AND rt.created_at < ${toEndExclusiveUtc}
              AND p.address ILIKE ${likePattern} ESCAPE '\\'
            GROUP BY 1
            ORDER BY 1 ASC
          `)
        : prisma.$queryRaw<TimeSeriesBucketRow[]>(Prisma.sql`
            SELECT
              ${repairBucket} AS label,
              COUNT(*)::int AS count
            FROM repair_tickets rt
            WHERE rt.created_at >= ${fromStartUtc}
              AND rt.created_at < ${toEndExclusiveUtc}
            GROUP BY 1
            ORDER BY 1 ASC
          `),
      prisma.$queryRaw<CountRow[]>(Prisma.sql`
        SELECT COUNT(*)::int AS count
        FROM properties p
        WHERE p.status = 'ACTIVE'
          ${propertyAddressFilter}
      `),
      prisma.$queryRaw<OccupancyByAreaRawRow[]>(Prisma.sql`
        SELECT
          p.id AS "propertyId",
          p.name AS "propertyName",
          p.address AS "address",
          COUNT(r.id)::int AS "totalRooms",
          COUNT(r.id) FILTER (WHERE r.occupancy_status = 'RENTED')::int AS "rentedRooms",
          COUNT(r.id) FILTER (WHERE r.occupancy_status = 'VACANT')::int AS "vacantRooms",
          COUNT(r.id) FILTER (WHERE r.occupancy_status = 'HELD')::int AS "heldRooms",
          COUNT(r.id) FILTER (WHERE r.occupancy_status = 'MAINTENANCE')::int AS "maintenanceRooms",
          COUNT(r.id) FILTER (WHERE r.admin_locked = true)::int AS "adminLockedRooms"
        FROM properties p
        LEFT JOIN rooms r
          ON r.property_id = p.id
         AND r.is_archived = false
        WHERE p.status = 'ACTIVE'
          ${propertyAddressFilter}
        GROUP BY p.id, p.name, p.address
        ORDER BY
          (CASE
            WHEN COUNT(r.id) = 0 THEN 0::numeric
            ELSE ROUND((COUNT(r.id) FILTER (WHERE r.occupancy_status = 'RENTED')::numeric / COUNT(r.id)::numeric) * 100, 2)
          END) DESC,
          COUNT(r.id) DESC,
          p.name ASC,
          p.id ASC
        LIMIT ${MAX_OCCUPANCY_AREAS}
      `),
    ]);

    return {
      userGrowthRows,
      contractActivationRows,
      complaintTrendRows,
      repairTicketTrendRows,
      totalMatchedProperties: matchedPropertiesCountRows[0]?.count ?? 0,
      occupancyByAreaRows,
    };
  },
};
