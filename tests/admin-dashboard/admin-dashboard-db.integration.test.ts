import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import type {
  AdminDashboardOverviewResponseDTO,
  AdminDashboardTrendsResponseDTO,
} from '../../src/modules/admin-dashboard/admin-dashboard.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { assertNoForbiddenDashboardKeys } from './admin-dashboard.test-helpers';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

export function isDevDatabaseUrl(url?: string): boolean {
  return Boolean(url && /\/rentmate_dev(\?|$)/i.test(url));
}

export function isIsolatedDashboardTestDb(
  testDbUrl = process.env.RENTMATE_DASHBOARD_TEST_DATABASE_URL?.trim(),
  databaseUrl = process.env.DATABASE_URL?.trim(),
): boolean {
  return Boolean(
    testDbUrl &&
      databaseUrl &&
      databaseUrl === testDbUrl &&
      !isDevDatabaseUrl(testDbUrl) &&
      !isDevDatabaseUrl(databaseUrl),
  );
}

test('DB guard blocks rentmate_dev and mismatched DATABASE_URL', () => {
  assert.equal(isDevDatabaseUrl('postgresql://postgres:pass@localhost:5432/rentmate_dev'), true);
  assert.equal(
    isDevDatabaseUrl('postgresql://postgres:pass@localhost:5432/rentmate_dev?schema=public'),
    true,
  );
  assert.equal(
    isIsolatedDashboardTestDb(
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
    ),
    false,
  );
  assert.equal(
    isIsolatedDashboardTestDb(
      'postgresql://postgres:pass@localhost:5432/rentmate_test',
      'postgresql://postgres:pass@localhost:5432/rentmate_dev',
    ),
    false,
  );
  assert.equal(isIsolatedDashboardTestDb(undefined, 'postgresql://postgres:pass@localhost:5432/rentmate_test'), false);
  assert.equal(
    isIsolatedDashboardTestDb(
      'postgresql://postgres:pass@localhost:5432/rentmate_test',
      'postgresql://postgres:pass@localhost:5432/rentmate_test',
    ),
    true,
  );
});

const isolatedDb = isIsolatedDashboardTestDb();

describe(
  'Admin Dashboard PostgreSQL Live DB Integration Tests',
  {
    skip: isolatedDb
      ? false
      : 'Cần DATABASE_URL trỏ đến DB test riêng (rentmate_test) khớp RENTMATE_DASHBOARD_TEST_DATABASE_URL',
  },
  () => {
    let server: http.Server;
    let baseUrl = '';

    const runTag = `DASH58-${randomUUID().slice(0, 8)}`;
    const addrA = `123 Đường ${runTag} Thủ Đức`;
    const top20Tag = `TOP20-${runTag}`;
    const specialPercentTag = `PCT100%_${runTag}`;

    const createdUserIds: string[] = [];
    const createdApplicationIds: string[] = [];
    const createdPropertyIds: string[] = [];
    const createdRoomIds: string[] = [];
    const createdContractIds: string[] = [];
    const createdDepositIds: string[] = [];
    const createdRepairTicketIds: string[] = [];
    const createdComplaintIds: string[] = [];

    let phoneSeq = 0;
    const phonePrefix = String(Date.now() % 1_000_000).padStart(6, '0');
    function nextPhone(): string {
      phoneSeq += 1;
      return `08${phonePrefix}${String(phoneSeq).padStart(2, '0')}`;
    }

    async function createUser(params: {
      role: 'ADMIN' | 'LANDLORD' | 'TENANT';
      accountStatus?: 'ACTIVE' | 'LOCKED' | 'INACTIVE';
      hasBadDebt?: boolean;
      createdAt?: Date;
    }) {
      const user = await prisma.user.create({
        data: {
          fullName: `${params.role}-${runTag}-${createdUserIds.length + 1}`,
          email: `dash58-${runTag}-${createdUserIds.length + 1}-${Math.random().toString(36).slice(2, 6)}@rentmate.test`,
          phone: nextPhone(),
          passwordHash: 'hashed-test-only',
          role: params.role,
          accountStatus: params.accountStatus ?? 'ACTIVE',
          hasBadDebt: params.hasBadDebt ?? false,
          ...(params.createdAt ? { createdAt: params.createdAt } : {}),
        },
      });
      createdUserIds.push(user.id);
      return user;
    }

    async function createProperty(params: {
      landlordId: string;
      name: string;
      address: string;
      status?: 'ACTIVE' | 'ARCHIVED';
    }) {
      const prop = await prisma.property.create({
        data: {
          landlordId: params.landlordId,
          name: params.name,
          address: params.address,
          status: params.status ?? 'ACTIVE',
        },
      });
      createdPropertyIds.push(prop.id);
      return prop;
    }

    async function createRoom(params: {
      propertyId: string;
      roomCode: string;
      occupancyStatus: 'VACANT' | 'HELD' | 'RENTED' | 'MAINTENANCE';
      isArchived?: boolean;
      adminLocked?: boolean;
    }) {
      const room = await prisma.room.create({
        data: {
          propertyId: params.propertyId,
          roomCode: params.roomCode,
          areaM2: 20,
          maxOccupants: 2,
          monthlyRent: 3000000,
          depositRequired: 3000000,
          electricityRate: 3500,
          waterRate: 20000,
          occupancyStatus: params.occupancyStatus,
          visibilityStatus: 'VISIBLE',
          isArchived: params.isArchived ?? false,
          adminLocked: params.adminLocked ?? false,
        },
      });
      createdRoomIds.push(room.id);
      return room;
    }

    async function createContract(params: {
      roomId: string;
      tenantId: string;
      status: string;
      activatedAt: Date | null;
      renewedFromId?: string;
    }) {
      const contract = await prisma.contract.create({
        data: {
          roomId: params.roomId,
          tenantId: params.tenantId,
          renewedFromId: params.renewedFromId ?? null,
          startDate: new Date('2026-11-01T00:00:00.000Z'),
          endDate: new Date('2027-11-01T00:00:00.000Z'),
          status: params.status,
          rentSnapshot: 3000000,
          depositSnapshot: 3000000,
          electricityRate: 3500,
          waterRate: 20000,
          activatedAt: params.activatedAt,
        },
      });
      createdContractIds.push(contract.id);
      return contract;
    }

    function authHeader(userId: string): HeadersInit {
      return { Authorization: `Bearer ${signAccessToken(userId)}` };
    }

    before(async () => {
      server = http.createServer(app);
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });

    after(async () => {
      try {
        if (createdComplaintIds.length > 0) {
          await prisma.complaint.deleteMany({ where: { id: { in: createdComplaintIds } } });
        }
        if (createdRepairTicketIds.length > 0) {
          await prisma.repairTicket.deleteMany({ where: { id: { in: createdRepairTicketIds } } });
        }
        if (createdDepositIds.length > 0) {
          await prisma.depositReceipt.deleteMany({ where: { id: { in: createdDepositIds } } });
        }
        if (createdContractIds.length > 0) {
          await prisma.contract.deleteMany({
            where: { id: { in: createdContractIds }, renewedFromId: { not: null } },
          });
          await prisma.contract.deleteMany({ where: { id: { in: createdContractIds } } });
        }
        if (createdRoomIds.length > 0) {
          await prisma.room.deleteMany({ where: { id: { in: createdRoomIds } } });
        }
        if (createdPropertyIds.length > 0) {
          await prisma.property.deleteMany({ where: { id: { in: createdPropertyIds } } });
        }
        if (createdApplicationIds.length > 0) {
          await prisma.landlordApplication.deleteMany({
            where: { id: { in: createdApplicationIds } },
          });
        }
        if (createdUserIds.length > 0) {
          await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
        }
      } finally {
        await new Promise<void>((resolve, reject) =>
          server.close((err) => (err ? reject(err) : resolve())),
        );
        await prisma.$disconnect();
      }
    });

    test('covers Q1–Q8: global/location metrics, ARCHIVED & adminLocked, REJECTED deposit trap, 3-path complaints, common-area repair, UTC+7 midnight, LIKE escape, Top 20 sort, RBAC, and 0 forbidden keys', async () => {
      const adminCaller = await createUser({
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      });
      const lockedAdminCaller = await createUser({
        role: 'ADMIN',
        accountStatus: 'LOCKED',
        createdAt: new Date('2026-09-01T00:00:00.000Z'),
      });

      // Baseline historical 2021 window for userGrowth & newUsersInPeriod (immune to concurrent tests using now())
      const baselineUsersOverviewRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?from=2021-11-30&to=2021-12-02`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(baselineUsersOverviewRes.status, 200);
      const baselineUsersOverview =
        (await baselineUsersOverviewRes.json()) as AdminDashboardOverviewResponseDTO;

      const baselineUsersTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?from=2021-11-30&to=2021-12-02`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(baselineUsersTrendsRes.status, 200);
      const baselineUsersTrends =
        (await baselineUsersTrendsRes.json()) as AdminDashboardTrendsResponseDTO;

      // 1. Users & badDebtUsers + UTC+7 boundary users
      // 2021-11-30T16:59:59.000Z === 2021-11-30 23:59:59+07:00
      const tenantInBoundary1 = await createUser({
        role: 'TENANT',
        accountStatus: 'ACTIVE',
        createdAt: new Date('2021-11-30T16:59:59.000Z'),
      });
      // 2021-11-30T17:00:00.000Z === 2021-12-01 00:00:00+07:00
      const landlordInBoundary2 = await createUser({
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
        createdAt: new Date('2021-11-30T17:00:00.000Z'),
      });
      const lockedBadDebtTenant = await createUser({
        role: 'TENANT',
        accountStatus: 'LOCKED',
        hasBadDebt: true,
        createdAt: new Date('2021-10-01T00:00:00.000Z'),
      });
      // ADMIN created inside period must NOT count in newUsersInPeriod or userGrowth
      await createUser({
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        createdAt: new Date('2021-12-01T10:00:00.000Z'),
      });

      // 2. Pending landlord verification (submitted 60 days earlier -> still counted in snapshot)
      const pendingApp = await prisma.landlordApplication.create({
        data: {
          userId: tenantInBoundary1.id,
          cccdFrontUrl: 'https://example.com/front.jpg',
          cccdBackUrl: 'https://example.com/back.jpg',
          ownershipProofUrl: 'https://example.com/proof.jpg',
          status: 'PENDING',
          submittedAt: new Date('2026-09-15T00:00:00.000Z'),
        },
      });
      createdApplicationIds.push(pendingApp.id);

      // 3. Properties & Rooms (ACTIVE + ARCHIVED + adminLocked overlap + isArchived room)
      const activeProp = await createProperty({
        landlordId: landlordInBoundary2.id,
        name: `Nhà trọ ${runTag}`,
        address: addrA,
        status: 'ACTIVE',
      });
      const archivedProp = await createProperty({
        landlordId: landlordInBoundary2.id,
        name: `Nhà trọ Archived ${runTag}`,
        address: addrA,
        status: 'ARCHIVED',
      });
      const roomVacant = await createRoom({
        propertyId: activeProp.id,
        roomCode: 'P101',
        occupancyStatus: 'VACANT',
      });
      await createRoom({
        propertyId: activeProp.id,
        roomCode: 'P102',
        occupancyStatus: 'HELD',
      });
      const roomRentedLocked = await createRoom({
        propertyId: activeProp.id,
        roomCode: 'P103',
        occupancyStatus: 'RENTED',
        adminLocked: true,
      });
      await createRoom({
        propertyId: activeProp.id,
        roomCode: 'P104',
        occupancyStatus: 'MAINTENANCE',
      });
      await createRoom({
        propertyId: activeProp.id,
        roomCode: 'P105-ARC',
        occupancyStatus: 'VACANT',
        isArchived: true,
      });
      // Non-archived room under ARCHIVED property must be excluded
      await createRoom({
        propertyId: archivedProp.id,
        roomCode: 'ARC-101',
        occupancyStatus: 'RENTED',
        isArchived: false,
      });

      // 4. Contracts (TERMINATED activated in period, RENEWED/ACTIVE activated in period, DRAFT unactivated)
      const contract1 = await createContract({
        roomId: roomRentedLocked.id,
        tenantId: tenantInBoundary1.id,
        status: 'TERMINATED',
        activatedAt: new Date('2026-11-30T16:59:59.000Z'), // 2026-11-30 VN
      });
      await createContract({
        roomId: roomRentedLocked.id,
        tenantId: tenantInBoundary1.id,
        status: 'ACTIVE',
        renewedFromId: contract1.id,
        activatedAt: new Date('2026-11-30T17:00:00.000Z'), // 2026-12-01 VN
      });
      const contractDraft = await createContract({
        roomId: roomVacant.id,
        tenantId: tenantInBoundary1.id,
        status: 'DRAFT',
        activatedAt: null,
      });

      // 5. Deposit receipts (CONFIRMED vs REJECTED both having confirmedAt in period!)
      const depConfirmed = await prisma.depositReceipt.create({
        data: {
          contractId: contractDraft.id,
          amount: 3000000,
          proofUrl: 'https://example.com/dep1.jpg',
          status: 'CONFIRMED',
          confirmedById: landlordInBoundary2.id,
          confirmedAt: new Date('2026-12-01T08:00:00.000Z'),
        },
      });
      createdDepositIds.push(depConfirmed.id);
      const depRejected = await prisma.depositReceipt.create({
        data: {
          contractId: contractDraft.id,
          amount: 3000000,
          proofUrl: 'https://example.com/dep2.jpg',
          status: 'REJECTED',
          confirmedById: landlordInBoundary2.id,
          confirmedAt: new Date('2026-12-01T09:00:00.000Z'),
          rejectionReason: 'Sai số tiền',
        },
      });
      createdDepositIds.push(depRejected.id);

      // 6. RepairTickets (common area roomId = null + room ticket + CLOSED ticket)
      const ticketCommonOpen = await prisma.repairTicket.create({
        data: {
          propertyId: activeProp.id,
          roomId: null,
          createdById: tenantInBoundary1.id,
          title: 'Hỏng đèn hành lang',
          description: 'Khu vực chung tối',
          status: 'OPEN',
          createdAt: new Date('2026-11-30T16:59:59.000Z'),
        },
      });
      createdRepairTicketIds.push(ticketCommonOpen.id);

      const ticketRoomInProgress = await prisma.repairTicket.create({
        data: {
          propertyId: activeProp.id,
          roomId: roomRentedLocked.id,
          createdById: tenantInBoundary1.id,
          title: 'Hỏng vòi nước',
          description: 'Đang sửa',
          status: 'IN_PROGRESS',
          createdAt: new Date('2026-11-30T17:00:00.000Z'),
        },
      });
      createdRepairTicketIds.push(ticketRoomInProgress.id);

      const ticketClosed = await prisma.repairTicket.create({
        data: {
          propertyId: activeProp.id,
          roomId: roomVacant.id,
          createdById: tenantInBoundary1.id,
          title: 'Đã đóng',
          description: 'Hoàn tất',
          status: 'CLOSED',
          createdAt: new Date('2026-12-01T12:00:00.000Z'),
        },
      });
      createdRepairTicketIds.push(ticketClosed.id);

      // 7. Complaints across all 3 property paths + RESOLVED + user-only
      const cmpTargetRoom = await prisma.complaint.create({
        data: {
          reporterId: tenantInBoundary1.id,
          targetRoomId: roomRentedLocked.id,
          reason: 'OTHER',
          status: 'SUBMITTED',
          createdAt: new Date('2026-11-30T16:59:59.000Z'),
        },
      });
      const cmpOriginTicket = await prisma.complaint.create({
        data: {
          reporterId: tenantInBoundary1.id,
          originTicketId: ticketCommonOpen.id,
          reason: 'UNRESOLVED_REPAIR_72H',
          status: 'INVESTIGATING',
          createdAt: new Date('2026-11-30T17:00:00.000Z'),
        },
      });
      const cmpContract = await prisma.complaint.create({
        data: {
          reporterId: tenantInBoundary1.id,
          contractId: contract1.id,
          reason: 'LIQUIDATION_DISPUTE',
          status: 'NEED_MORE_INFO',
          createdAt: new Date('2026-12-01T02:00:00.000Z'),
        },
      });
      const cmpResolved = await prisma.complaint.create({
        data: {
          reporterId: tenantInBoundary1.id,
          targetRoomId: roomRentedLocked.id,
          reason: 'OTHER',
          status: 'RESOLVED',
          createdAt: new Date('2026-12-01T03:00:00.000Z'),
        },
      });
      const cmpUserOnly = await prisma.complaint.create({
        data: {
          reporterId: tenantInBoundary1.id,
          targetUserId: lockedBadDebtTenant.id,
          reason: 'FRAUD',
          status: 'SUBMITTED',
          createdAt: new Date('2026-12-01T04:00:00.000Z'),
        },
      });
      createdComplaintIds.push(
        cmpTargetRoom.id,
        cmpOriginTicket.id,
        cmpContract.id,
        cmpResolved.id,
        cmpUserOnly.id,
      );

      // Assert GET /dashboard global snapshot invariants + historical 2021 user period deltas
      const globalOverviewRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?from=2021-11-30&to=2021-12-02`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(globalOverviewRes.status, 200);
      assert.equal(globalOverviewRes.headers.get('cache-control'), 'no-store');
      assert.equal(globalOverviewRes.headers.get('x-content-type-options'), 'nosniff');
      const globalOverview = (await globalOverviewRes.json()) as AdminDashboardOverviewResponseDTO;
      assertNoForbiddenDashboardKeys(globalOverview);

      assert.ok(globalOverview.userMetrics.activeTenants >= 1);
      assert.ok(globalOverview.userMetrics.approvedLandlords >= 1);
      assert.ok(globalOverview.userMetrics.lockedUsers >= 1);
      assert.ok(
        globalOverview.userMetrics.totalUsers >=
          globalOverview.userMetrics.activeTenants +
            globalOverview.userMetrics.approvedLandlords +
            globalOverview.userMetrics.lockedUsers +
            1, // at least adminCaller
      );
      assert.equal(
        globalOverview.userMetrics.newUsersInPeriod -
          baselineUsersOverview.userMetrics.newUsersInPeriod,
        2, // excludes ADMIN created in period
      );
      assert.ok(globalOverview.safetyMetrics.badDebtUsers >= 1);
      assert.ok(globalOverview.workflowMetrics.pendingLandlordVerifications >= 1);

      const globalUsersTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?from=2021-11-30&to=2021-12-02`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(globalUsersTrendsRes.status, 200);
      const globalUsersTrends =
        (await globalUsersTrendsRes.json()) as AdminDashboardTrendsResponseDTO;
      assertNoForbiddenDashboardKeys(globalUsersTrends);
      assert.equal(globalUsersTrends.userGrowth.length, 3);
      assert.equal(
        globalUsersTrends.userGrowth[0].count - baselineUsersTrends.userGrowth[0].count,
        1, // 2021-11-30 (16:59:59Z)
      );
      assert.equal(
        globalUsersTrends.userGrowth[1].count - baselineUsersTrends.userGrowth[1].count,
        1, // 2021-12-01 (17:00:00Z, excludes ADMIN)
      );
      assert.equal(
        globalUsersTrends.userGrowth[2].count - baselineUsersTrends.userGrowth[2].count,
        0,
      );

      const scopedOverviewRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?from=2026-11-30&to=2026-12-02&locationKeyword=${encodeURIComponent(addrA)}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(scopedOverviewRes.status, 200);
      const scopedOverview = (await scopedOverviewRes.json()) as AdminDashboardOverviewResponseDTO;
      assertNoForbiddenDashboardKeys(scopedOverview);

      assert.deepEqual(scopedOverview.propertyMetrics, {
        totalProperties: 1,
        totalRooms: 4,
        vacantRooms: 1,
        heldRooms: 1,
        rentedRooms: 1,
        maintenanceRooms: 1,
        adminLockedRooms: 1,
        occupancyRate: 25,
      });
      assert.equal(scopedOverview.workflowMetrics.newActiveContracts, 2);
      assert.equal(scopedOverview.workflowMetrics.confirmedDepositCount, 1);
      assert.equal(scopedOverview.safetyMetrics.pendingComplaints, 3);
      assert.equal(scopedOverview.safetyMetrics.openRepairTickets, 2);
      // Global metrics remain populated even when locationKeyword is supplied
      assert.ok(scopedOverview.userMetrics.totalUsers >= 4);

      // Assert GET /trends DAY resolution + UTC+7 midnight split + zero-filled 2026-12-02
      const scopedTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?from=2026-11-30&to=2026-12-02&locationKeyword=${encodeURIComponent(addrA)}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(scopedTrendsRes.status, 200);
      assert.equal(scopedTrendsRes.headers.get('cache-control'), 'no-store');
      assert.equal(scopedTrendsRes.headers.get('x-content-type-options'), 'nosniff');
      const scopedTrends = (await scopedTrendsRes.json()) as AdminDashboardTrendsResponseDTO;
      assertNoForbiddenDashboardKeys(scopedTrends);

      assert.equal(scopedTrends.appliedFilters.granularity, 'DAY');
      assert.equal(scopedTrends.userGrowth.length, 3);

      assert.deepEqual(scopedTrends.contractActivations, [
        { label: '2026-11-30', count: 1 },
        { label: '2026-12-01', count: 1 },
        { label: '2026-12-02', count: 0 },
      ]);
      assert.deepEqual(scopedTrends.complaintAndRepairTrends, [
        { label: '2026-11-30', complaintsCount: 1, repairTicketsCount: 1 },
        { label: '2026-12-01', complaintsCount: 3, repairTicketsCount: 2 },
        { label: '2026-12-02', complaintsCount: 0, repairTicketsCount: 0 },
      ]);

      // Assert > 90d custom range switches to MONTH granularity cleanly
      const monthTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?from=2026-07-01&to=2026-12-06&locationKeyword=${encodeURIComponent(addrA)}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(monthTrendsRes.status, 200);
      const monthTrends = (await monthTrendsRes.json()) as AdminDashboardTrendsResponseDTO;
      assert.equal(monthTrends.appliedFilters.granularity, 'MONTH');
      assert.deepEqual(
        monthTrends.contractActivations.map((p) => p.label),
        ['2026-07', '2026-08', '2026-09', '2026-10', '2026-11', '2026-12'],
      );
      assert.equal(monthTrends.contractActivations[4].count, 1); // 2026-11
      assert.equal(monthTrends.contractActivations[5].count, 1); // 2026-12

      // 8. SQL LIKE escape test (% and _)
      const specialProp = await createProperty({
        landlordId: landlordInBoundary2.id,
        name: `Special ${runTag}`,
        address: `Số 1 ${specialPercentTag} Quận 1`,
        status: 'ACTIVE',
      });
      await createRoom({
        propertyId: specialProp.id,
        roomCode: 'SP-1',
        occupancyStatus: 'RENTED',
      });

      const afterSpecialGlobalRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(afterSpecialGlobalRes.status, 200);
      const afterSpecialGlobal =
        (await afterSpecialGlobalRes.json()) as AdminDashboardOverviewResponseDTO;

      const pctOnlyRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?locationKeyword=${encodeURIComponent('%')}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(pctOnlyRes.status, 200);
      const pctOnly = (await pctOnlyRes.json()) as AdminDashboardOverviewResponseDTO;
      // Escaped '%' must NOT match properties without literal '%' (e.g. activeProp)
      assert.ok(
        pctOnly.propertyMetrics.totalProperties < afterSpecialGlobal.propertyMetrics.totalProperties,
      );

      const pctOnlyTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?locationKeyword=${encodeURIComponent('%')}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(pctOnlyTrendsRes.status, 200);
      const pctOnlyTrends = (await pctOnlyTrendsRes.json()) as AdminDashboardTrendsResponseDTO;
      assert.equal(
        pctOnlyTrends.occupancyByArea.some((item) => item.propertyId === activeProp.id),
        false,
      );
      assert.equal(
        pctOnlyTrends.occupancyByArea.some((item) => item.propertyId === specialProp.id),
        true,
      );

      const underscoreOnlyTrendsRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?locationKeyword=${encodeURIComponent('_')}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(underscoreOnlyTrendsRes.status, 200);
      const underscoreOnlyTrends =
        (await underscoreOnlyTrendsRes.json()) as AdminDashboardTrendsResponseDTO;
      assert.equal(
        underscoreOnlyTrends.occupancyByArea.some((item) => item.propertyId === activeProp.id),
        false,
      );
      assert.equal(
        underscoreOnlyTrends.occupancyByArea.some((item) => item.propertyId === specialProp.id),
        true,
      );

      const exactSpecialRes = await fetch(
        `${baseUrl}/api/v1/admin/dashboard?locationKeyword=${encodeURIComponent(specialPercentTag)}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(exactSpecialRes.status, 200);
      const exactSpecial = (await exactSpecialRes.json()) as AdminDashboardOverviewResponseDTO;
      assert.equal(exactSpecial.propertyMetrics.totalProperties, 1);
      assert.equal(exactSpecial.propertyMetrics.totalRooms, 1);

      // 9. Top 20 occupancyByArea + deterministic sort order
      const top20Specs: Array<{ name: string; total: number; rented: number }> = [];
      for (let i = 1; i <= 22; i += 1) {
        const label = String(i).padStart(2, '0');
        if (i === 1) {
          top20Specs.push({ name: `${top20Tag}-Tie-B`, total: 4, rented: 2 }); // 50%, 4 rooms
        } else if (i === 2) {
          top20Specs.push({ name: `${top20Tag}-Tie-A`, total: 4, rented: 2 }); // 50%, 4 rooms (wins name ASC)
        } else if (i === 3) {
          top20Specs.push({ name: `${top20Tag}-Tie-Few`, total: 2, rented: 1 }); // 50%, 2 rooms (loses totalRooms DESC)
        } else if (i === 22) {
          top20Specs.push({ name: `${top20Tag}-ZeroRooms`, total: 0, rented: 0 }); // 0%
        } else {
          top20Specs.push({ name: `${top20Tag}-Prop-${label}`, total: 10, rented: i % 10 });
        }
      }

      for (const spec of top20Specs) {
        const prop = await createProperty({
          landlordId: landlordInBoundary2.id,
          name: spec.name,
          address: `Khu ${top20Tag} ${spec.name}`,
          status: 'ACTIVE',
        });
        for (let r = 0; r < spec.total; r += 1) {
          await createRoom({
            propertyId: prop.id,
            roomCode: `R-${r + 1}`,
            occupancyStatus: r < spec.rented ? 'RENTED' : 'VACANT',
          });
        }
      }

      const top20Res = await fetch(
        `${baseUrl}/api/v1/admin/dashboard/trends?period=LAST_7_DAYS&locationKeyword=${encodeURIComponent(top20Tag)}`,
        { headers: authHeader(adminCaller.id) },
      );
      assert.equal(top20Res.status, 200);
      const top20 = (await top20Res.json()) as AdminDashboardTrendsResponseDTO;
      assertNoForbiddenDashboardKeys(top20);

      assert.equal(top20.totalMatchedProperties, 22);
      assert.equal(top20.occupancyByArea.length, 20);

      for (let i = 1; i < top20.occupancyByArea.length; i += 1) {
        const prev = top20.occupancyByArea[i - 1];
        const curr = top20.occupancyByArea[i];
        const validOrder =
          prev.occupancyRate > curr.occupancyRate ||
          (prev.occupancyRate === curr.occupancyRate && prev.totalRooms > curr.totalRooms) ||
          (prev.occupancyRate === curr.occupancyRate &&
            prev.totalRooms === curr.totalRooms &&
            prev.propertyName.localeCompare(curr.propertyName) <= 0);
        assert.equal(
          validOrder,
          true,
          `Sort order violated between ${prev.propertyName} (${prev.occupancyRate}%, ${prev.totalRooms}) and ${curr.propertyName} (${curr.occupancyRate}%, ${curr.totalRooms})`,
        );
      }

      // Verify tie-break among 50% properties: Tie-A (4 rooms) before Tie-B (4 rooms) before Tie-Few (2 rooms)
      const namesAt50 = top20.occupancyByArea
        .filter((item) => item.occupancyRate === 50)
        .map((item) => item.propertyName);
      assert.ok(namesAt50.indexOf(`${top20Tag}-Tie-A`) < namesAt50.indexOf(`${top20Tag}-Tie-B`));
      assert.ok(namesAt50.indexOf(`${top20Tag}-Tie-B`) < namesAt50.indexOf(`${top20Tag}-Tie-Few`));

      // 10. Live RBAC on real DB users
      for (const endpoint of ['/api/v1/admin/dashboard', '/api/v1/admin/dashboard/trends']) {
        const noAuth = await fetch(`${baseUrl}${endpoint}`);
        assert.equal(noAuth.status, 401);

        const tenantRes = await fetch(`${baseUrl}${endpoint}`, {
          headers: authHeader(tenantInBoundary1.id),
        });
        assert.equal(tenantRes.status, 403);
        assert.equal((await tenantRes.json()).code, 'FORBIDDEN');

        const landlordRes = await fetch(`${baseUrl}${endpoint}`, {
          headers: authHeader(landlordInBoundary2.id),
        });
        assert.equal(landlordRes.status, 403);
        assert.equal((await landlordRes.json()).code, 'FORBIDDEN');

        const lockedRes = await fetch(`${baseUrl}${endpoint}`, {
          headers: authHeader(lockedAdminCaller.id),
        });
        assert.equal(lockedRes.status, 403);
        assert.equal((await lockedRes.json()).code, 'ACCOUNT_LOCKED');
      }
    });
  },
);
