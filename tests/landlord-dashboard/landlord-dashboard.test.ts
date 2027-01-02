import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { afterEach, describe, test } from 'node:test';

import { app } from '../../src/app';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import {
  buildEmptyLandlordDashboard,
  resolveTodayScheduledSlot,
  roundMoney2,
  toDecimalNumber,
} from '../../src/modules/landlord-dashboard/landlord-dashboard.helpers';
import { LandlordDashboardRepository } from '../../src/modules/landlord-dashboard/landlord-dashboard.repository';
import { LandlordDashboardService } from '../../src/modules/landlord-dashboard/landlord-dashboard.service';
import type {
  LandlordDashboardRawData,
  LandlordTodayAppointmentRow,
} from '../../src/modules/landlord-dashboard/landlord-dashboard.types';
import { validateLandlordDashboardQuery } from '../../src/modules/landlord-dashboard/landlord-dashboard.validation';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440099';
const PROPERTY_A_ID = '550e8400-e29b-41d4-a716-446655440001';
const PROPERTY_B_ID = '550e8400-e29b-41d4-a716-446655440002';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]): void {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function makeRawData(overrides: Partial<LandlordDashboardRawData> = {}): LandlordDashboardRawData {
  return {
    roomStatusCounts: [],
    adminLockedRoomsCount: 0,
    activeContractsCount: 0,
    recordedElectricityContractsCount: 0,
    revenueSum: { totalAmount: null, lateFee: null, paidAmount: null },
    pendingViewingAppointmentsCount: 0,
    pendingRentalRequestsCount: 0,
    openRepairTicketsCount: 0,
    urgentRepairTicketsCount: 0,
    overdueInvoicesCount: 0,
    pendingDepositReceiptsCount: 0,
    pendingPaymentProofsCount: 0,
    pendingDeposits: [],
    pendingPaymentProofs: [],
    todayAppointments: [],
    ...overrides,
  };
}

const PROPERTY_ID_UPPER = '550E8400-E29B-41D4-A716-446655440001';
const PROPERTY_ID_LOWER = PROPERTY_ID_UPPER.toLowerCase();

describe('BE-8 Validation', () => {
  test('validateLandlordDashboardQuery chấp nhận rỗng/undefined và chuẩn hóa UUID về lowercase', () => {
    assert.deepEqual(validateLandlordDashboardQuery(undefined), {});
    assert.deepEqual(validateLandlordDashboardQuery({}), {});
    assert.deepEqual(validateLandlordDashboardQuery({ propertyId: PROPERTY_ID_UPPER }), {
      propertyId: PROPERTY_ID_LOWER,
    });
  });

  test('validateLandlordDashboardQuery từ chối UUID sai định dạng và field lạ', () => {
    assert.throws(
      () => validateLandlordDashboardQuery({ propertyId: 'not-a-uuid' }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
    assert.throws(
      () => validateLandlordDashboardQuery({ extra: '1' }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });
});

describe('BE-8 Pure Helpers', () => {
  test('roundMoney2 và toDecimalNumber xử lý Decimal, null/undefined và số thực an toàn', () => {
    assert.equal(roundMoney2(0.1 + 0.2), 0.3);
    assert.equal(toDecimalNumber({ toNumber: () => 123456.789 }), 123456.79);
    assert.equal(toDecimalNumber('500000.555'), 500000.56);
    assert.equal(toDecimalNumber(null), 0);
    assert.equal(toDecimalNumber(undefined), 0);
    assert.equal(toDecimalNumber(Number.NaN), 0);
  });

  test('resolveTodayScheduledSlot xử lý ranh giới UTC+7, PENDING ưu tiên slot >= now và fallback slot sớm nhất', () => {
    const fromStartUtc = new Date('2026-12-26T17:00:00.000Z'); // 2026-12-27 00:00+07:00
    const toEndExclusiveUtc = new Date('2026-12-27T17:00:00.000Z'); // 2026-12-28 00:00+07:00

    assert.deepEqual(
      resolveTodayScheduledSlot(
        {
          status: 'CONFIRMED',
          selectedSlot: { id: 'slot-1', startAt: new Date('2026-12-26T17:00:00.000Z') },
          timeOptions: [],
        },
        fromStartUtc,
        toEndExclusiveUtc,
        new Date('2026-12-27T01:00:00.000Z'),
      ),
      { slotId: 'slot-1', startAt: new Date('2026-12-26T17:00:00.000Z') },
    );

    assert.equal(
      resolveTodayScheduledSlot(
        {
          status: 'CONFIRMED',
          selectedSlot: { id: 'slot-boundary', startAt: new Date('2026-12-27T17:00:00.000Z') },
          timeOptions: [],
        },
        fromStartUtc,
        toEndExclusiveUtc,
        new Date('2026-12-27T01:00:00.000Z'),
      ),
      null,
    );

    const pendingOptions = [
      { id: 'prev', startAt: new Date('2026-12-26T16:59:00.000Z') },
      { id: 'past-today', startAt: new Date('2026-12-27T02:00:00.000Z') },
      { id: 'late-today', startAt: new Date('2026-12-27T08:00:00.000Z') },
      { id: 'next-today', startAt: new Date('2026-12-27T05:00:00.000Z') },
      { id: 'tomorrow', startAt: new Date('2026-12-27T17:00:00.000Z') },
    ];

    assert.deepEqual(
      resolveTodayScheduledSlot(
        { status: 'PENDING', selectedSlot: null, timeOptions: pendingOptions },
        fromStartUtc,
        toEndExclusiveUtc,
        new Date('2026-12-27T03:00:00.000Z'),
      ),
      { slotId: 'next-today', startAt: new Date('2026-12-27T05:00:00.000Z') },
    );

    assert.deepEqual(
      resolveTodayScheduledSlot(
        { status: 'PENDING', selectedSlot: null, timeOptions: pendingOptions },
        fromStartUtc,
        toEndExclusiveUtc,
        new Date('2026-12-27T10:00:00.000Z'),
      ),
      { slotId: 'past-today', startAt: new Date('2026-12-27T02:00:00.000Z') },
    );

    assert.equal(
      resolveTodayScheduledSlot(
        {
          status: 'PENDING',
          selectedSlot: null,
          timeOptions: [
            { id: 'prev', startAt: new Date('2026-12-26T16:59:00.000Z') },
            { id: 'tomorrow', startAt: new Date('2026-12-27T17:00:00.000Z') },
          ],
        },
        fromStartUtc,
        toEndExclusiveUtc,
        new Date('2026-12-27T03:00:00.000Z'),
      ),
      null,
    );
  });

  test('buildEmptyLandlordDashboard trả đầy đủ số 0 và propertyPreview: null', () => {
    const now = new Date('2026-12-27T03:00:00.000Z');
    const result = buildEmptyLandlordDashboard('2026-12', '2026-12-27', now);

    assert.deepEqual(result.appliedFilters, {
      propertyId: null,
      billingMonth: '2026-12',
      todayDate: '2026-12-27',
      timezone: 'Asia/Ho_Chi_Minh',
    });
    assert.deepEqual(result.properties, []);
    assert.deepEqual(result.roomCounts, {
      vacant: 0,
      held: 0,
      rented: 0,
      maintenance: 0,
      adminLocked: 0,
      total: 0,
      occupancyRate: 0,
    });
    assert.equal(result.activeContractsCount, 0);
    assert.deepEqual(result.revenue, {
      billingMonth: '2026-12',
      monthlyRevenue: 0,
      receivedRevenue: 0,
      remainingRevenue: 0,
    });
    assert.deepEqual(result.utilityProgress, {
      billingMonth: '2026-12',
      recordedCount: 0,
      totalActiveContracts: 0,
    });
    assert.deepEqual(result.priorityTasks, {
      pendingViewingAppointmentsCount: 0,
      pendingRentalRequestsCount: 0,
      openRepairTicketsCount: 0,
      urgentRepairTicketsCount: 0,
      overdueInvoicesCount: 0,
    });
    assert.deepEqual(result.pendingReceipts, {
      depositCount: 0,
      paymentProofCount: 0,
      totalCount: 0,
      deposits: [],
      paymentProofs: [],
    });
    assert.deepEqual(result.todayAppointments, []);
    assert.equal(result.propertyPreview, null);
    assert.equal(result.generatedAt, now.toISOString());
  });
});

describe('BE-8 Repository Static Guards', () => {
  test('landlord-dashboard.repository.ts tuân thủ AGENTS.md, zero PII, lọc chặt hợp đồng/hóa đơn và không cắt take: 10 trên todayAppointments', () => {
    const repoPath = path.resolve(
      __dirname,
      '../../src/modules/landlord-dashboard/landlord-dashboard.repository.ts',
    );
    const source = fs.readFileSync(repoPath, 'utf8');

    assert.doesNotMatch(source, /ApiError/);
    assert.doesNotMatch(source, /new PrismaClient/);
    assert.doesNotMatch(source, /passwordHash|password_hash|\bemail\b|cccd/i);
    assert.match(source, /CONTRACT_STATUS\.AWAITING_DEPOSIT/);
    assert.match(source, /OPEN_DEBT_INVOICE_STATUSES/);
    assert.match(source, /INVOICE_TYPE\.MONTHLY/);
    assert.match(source, /INVOICE_STATUS\.CANCELLED/);
    assert.match(source, /METER_TYPE\.ELECTRICITY/);
    assert.match(source, /INVOICE_STATUS\.OVERDUE/);
    assert.match(source, /dueAt:\s*\{\s*lt:\s*getStartOfVietnamDay\(now\)\s*\}/);

    const apptQueryMatch = source.match(
      /prisma\.viewingAppointment\.findMany\(\{([\s\S]*?)\}\)/,
    );
    assert.ok(apptQueryMatch, 'Phải có truy vấn prisma.viewingAppointment.findMany');
    assert.doesNotMatch(apptQueryMatch[1], /\btake\s*:/);
  });

  test('landlord-dashboard.controller.ts không import prisma và đọc res.locals.currentUser', () => {
    const controllerPath = path.resolve(
      __dirname,
      '../../src/modules/landlord-dashboard/landlord-dashboard.controller.ts',
    );
    const source = fs.readFileSync(controllerPath, 'utf8');
    assert.doesNotMatch(source, /infrastructure\/database\/prisma/);
    assert.doesNotMatch(source, /\bprisma\./);
    assert.match(source, /res\.locals\.currentUser/);
  });
});

describe('BE-8 Service', () => {
  test('chủ trọ chưa có khu trọ ACTIVE trả dữ liệu rỗng và không gọi aggregate hay preview', async () => {
    let aggregateCalls = 0;
    let previewCalls = 0;
    stub(LandlordDashboardRepository, 'findActiveProperties', async () => []);
    stub(LandlordDashboardRepository, 'getDashboardAggregates', async () => {
      aggregateCalls += 1;
      return makeRawData();
    });
    stub(LandlordDashboardRepository, 'findPropertyPreviewRooms', async () => {
      previewCalls += 1;
      return [];
    });

    const now = new Date('2026-12-27T03:00:00.000Z');
    const result = await LandlordDashboardService.getDashboard(LANDLORD_ID, {}, now);

    assert.equal(aggregateCalls, 0);
    assert.equal(previewCalls, 0);
    assert.deepEqual(result.properties, []);
    assert.equal(result.propertyPreview, null);
    assert.equal(result.roomCounts.total, 0);
    assert.equal(result.appliedFilters.billingMonth, '2026-12');
    assert.equal(result.appliedFilters.todayDate, '2026-12-27');
  });

  test('propertyId sai chủ trọ hoặc ARCHIVED trả 404 PROPERTY_NOT_FOUND trước khi chạy aggregate', async () => {
    let aggregateCalls = 0;
    stub(LandlordDashboardRepository, 'findOwnedActiveProperty', async () => null);
    stub(LandlordDashboardRepository, 'getDashboardAggregates', async () => {
      aggregateCalls += 1;
      return makeRawData();
    });

    await assert.rejects(
      () => LandlordDashboardService.getDashboard(LANDLORD_ID, { propertyId: PROPERTY_B_ID }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 404 && err.code === 'PROPERTY_NOT_FOUND',
    );
    assert.equal(aggregateCalls, 0);
  });

  test('tổng hợp đúng roomCounts (không cộng chồng adminLocked), revenue (totalAmount + lateFee, clamp >= 0), properties giữ nguyên khi lọc, todayAppointments sắp xếp & cắt 10, zero PII', async () => {
    const now = new Date('2026-12-27T03:00:00.000Z'); // 10:00+07:00
    let seenPropertyFilter: string | null = 'UNSET';
    let seenPreviewPropertyId = '';

    stub(LandlordDashboardRepository, 'findOwnedActiveProperty', async (_lid, pid) => ({
      id: pid,
      name: 'Khu trọ B',
    }));
    stub(LandlordDashboardRepository, 'findActiveProperties', async () => [
      { id: PROPERTY_A_ID, name: 'Khu trọ A', totalRooms: 4 },
      { id: PROPERTY_B_ID, name: 'Khu trọ B', totalRooms: 7 },
    ]);
    stub(LandlordDashboardRepository, 'findPropertyPreviewRooms', async (pid) => {
      seenPreviewPropertyId = pid;
      return [
        {
          id: 'room-1',
          roomCode: 'P101',
          floor: 1,
          occupancyStatus: 'RENTED',
          adminLocked: false,
          monthlyRent: { toNumber: () => 3500000 },
        },
      ];
    });

    const appointments: LandlordTodayAppointmentRow[] = Array.from({ length: 12 }, (_, idx) => {
      const hour = 11 - idx; // ngược thứ tự để chứng minh service tự sort trước khi cắt 10
      const startAt = new Date(`2026-12-27T${String(hour).padStart(2, '0')}:00:00.000Z`);
      return idx % 2 === 0
        ? {
            id: `appt-${String(idx).padStart(2, '0')}`,
            roomId: `room-${idx}`,
            source: 'INTERNAL',
            status: 'CONFIRMED',
            guestName: null,
            contactPhone: '0901234567',
            room: { roomCode: `P10${idx}` },
            tenant: { fullName: `Khách ${idx}` },
            selectedSlot: { id: `slot-${idx}`, startAt },
            timeOptions: [],
          }
        : {
            id: `appt-${String(idx).padStart(2, '0')}`,
            roomId: `room-${idx}`,
            source: 'EXTERNAL',
            status: 'PENDING',
            guestName: idx === 1 ? null : `Khách ngoài ${idx}`,
            contactPhone: '0909999999',
            room: { roomCode: `P20${idx}` },
            tenant: null,
            selectedSlot: null,
            timeOptions: [{ id: `opt-${idx}`, startAt }],
          };
    });

    stub(LandlordDashboardRepository, 'getDashboardAggregates', async (params) => {
      seenPropertyFilter = params.propertyId;
      return makeRawData({
        roomStatusCounts: [
          { occupancyStatus: 'VACANT', count: 2 },
          { occupancyStatus: 'HELD', count: 1 },
          { occupancyStatus: 'RENTED', count: 3 },
          { occupancyStatus: 'MAINTENANCE', count: 1 },
        ],
        adminLockedRoomsCount: 2,
        activeContractsCount: 3,
        recordedElectricityContractsCount: 2,
        revenueSum: {
          totalAmount: { toNumber: () => 5000000.1 },
          lateFee: { toNumber: () => 100000.2 },
          paidAmount: { toNumber: () => 2000000 },
        },
        pendingViewingAppointmentsCount: 4,
        pendingRentalRequestsCount: 2,
        openRepairTicketsCount: 5,
        urgentRepairTicketsCount: 2,
        overdueInvoicesCount: 3,
        pendingDepositReceiptsCount: 1,
        pendingPaymentProofsCount: 1,
        pendingDeposits: [
          {
            id: 'dep-1',
            contractId: 'con-1',
            amount: { toNumber: () => 3500000 },
            proofUrl: 'https://cdn.example/dep.webp',
            submittedAt: new Date('2026-12-27T02:00:00.000Z'),
            contract: { room: { roomCode: 'P101' }, tenant: { fullName: 'Nguyễn A' } },
          },
        ],
        pendingPaymentProofs: [
          {
            id: 'proof-1',
            invoiceId: 'inv-1',
            amountReported: { toNumber: () => 4000000 },
            proofUrl: 'https://cdn.example/pay.webp',
            submittedAt: new Date('2026-12-27T02:30:00.000Z'),
            invoice: { contract: { room: { roomCode: 'P102' }, tenant: { fullName: 'Trần B' } } },
          },
        ],
        todayAppointments: appointments,
      });
    });

    const res = await LandlordDashboardService.getDashboard(
      LANDLORD_ID,
      { propertyId: PROPERTY_B_ID },
      now,
    );

    assert.equal(seenPropertyFilter, PROPERTY_B_ID);
    assert.equal(seenPreviewPropertyId, PROPERTY_B_ID);
    assert.equal(res.properties.length, 2); // không bị thu hẹp khi lọc propertyId
    assert.deepEqual(res.roomCounts, {
      vacant: 2,
      held: 1,
      rented: 3,
      maintenance: 1,
      adminLocked: 2,
      total: 7,
      occupancyRate: 42.86,
    });
    assert.deepEqual(res.revenue, {
      billingMonth: '2026-12',
      monthlyRevenue: 5100000.3,
      receivedRevenue: 2000000,
      remainingRevenue: 3100000.3,
    });
    assert.deepEqual(res.utilityProgress, {
      billingMonth: '2026-12',
      recordedCount: 2,
      totalActiveContracts: 3,
    });
    assert.equal(res.pendingReceipts.totalCount, 2);
    assert.equal(res.todayAppointments.length, 10);
    assert.equal(res.todayAppointments[0].scheduledAt, '2026-12-27T00:00:00.000Z');
    assert.equal(res.todayAppointments[0].scheduledSlotId, 'opt-11');
    assert.equal(res.todayAppointments[9].scheduledAt, '2026-12-27T09:00:00.000Z');

    const serialized = JSON.stringify(res);
    assert.doesNotMatch(serialized, /passwordHash|password_hash|"email"|cccd|confirmedById/i);

    // Overpaid case clamps remainingRevenue to 0
    stub(LandlordDashboardRepository, 'getDashboardAggregates', async () =>
      makeRawData({
        revenueSum: { totalAmount: 1000000, lateFee: 0, paidAmount: 1500000 },
        todayAppointments: [appointments[1]], // guestName = null -> 'Khách vãng lai'
      }),
    );
    const overpaid = await LandlordDashboardService.getDashboard(
      LANDLORD_ID,
      { propertyId: PROPERTY_B_ID },
      now,
    );
    assert.equal(overpaid.revenue.remainingRevenue, 0);
    assert.equal(overpaid.todayAppointments[0].contactName, 'Khách vãng lai');
  });
});

async function withServer<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function authHeader(userId: string): Record<string, string> {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

describe('BE-8 HTTP Route GET /api/v1/landlord/dashboard', () => {
  test('thiếu token trả 401 UNAUTHORIZED', async () => {
    await withServer(async (baseUrl) => {
      const res = await fetch(`${baseUrl}/api/v1/landlord/dashboard`);
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 401);
      assert.equal(body.code, 'UNAUTHORIZED');
    });
  });

  test('tài khoản LOCKED trả 403 ACCOUNT_LOCKED; TENANT và ADMIN trả 403', async () => {
    const cases = [
      { id: '11111111-1111-4111-8111-111111111111', role: 'LANDLORD', accountStatus: 'LOCKED', fullName: 'Locked' },
      { id: '22222222-2222-4222-8222-222222222222', role: 'TENANT', accountStatus: 'ACTIVE', fullName: 'Tenant' },
      { id: '33333333-3333-4333-8333-333333333333', role: 'ADMIN', accountStatus: 'ACTIVE', fullName: 'Admin' },
    ];

    await withServer(async (baseUrl) => {
      for (const user of cases) {
        stub(prisma.user, 'findUnique', (async () => user) as typeof prisma.user.findUnique);
        const res = await fetch(`${baseUrl}/api/v1/landlord/dashboard`, {
          headers: authHeader(user.id),
        });
        const body = (await res.json()) as Record<string, unknown>;
        assert.equal(res.status, 403, `Expected 403 for ${user.role}/${user.accountStatus}`);
        if (user.accountStatus === 'LOCKED') {
          assert.equal(body.code, 'ACCOUNT_LOCKED');
        }
      }
    });
  });

  test('query sai trả 400 VALIDATION_ERROR; LANDLORD hợp lệ nhận 200 raw JSON + security headers', async () => {
    const landlord = {
      id: LANDLORD_ID,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ Test',
    };
    stub(prisma.user, 'findUnique', (async () => landlord) as typeof prisma.user.findUnique);
    stub(LandlordDashboardService, 'getDashboard', async (lid, query) => {
      assert.equal(lid, LANDLORD_ID);
      assert.equal(query.propertyId, PROPERTY_A_ID);
      return buildEmptyLandlordDashboard('2026-12', '2026-12-27', new Date('2026-12-27T03:00:00.000Z'));
    });

    await withServer(async (baseUrl) => {
      const badUuidRes = await fetch(`${baseUrl}/api/v1/landlord/dashboard?propertyId=bad`, {
        headers: authHeader(LANDLORD_ID),
      });
      assert.equal(badUuidRes.status, 400);
      assert.equal(((await badUuidRes.json()) as Record<string, unknown>).code, 'VALIDATION_ERROR');

      const extraRes = await fetch(`${baseUrl}/api/v1/landlord/dashboard?foo=bar`, {
        headers: authHeader(LANDLORD_ID),
      });
      assert.equal(extraRes.status, 400);
      assert.equal(((await extraRes.json()) as Record<string, unknown>).code, 'VALIDATION_ERROR');

      const okRes = await fetch(
        `${baseUrl}/api/v1/landlord/dashboard?propertyId=${PROPERTY_A_ID.toUpperCase()}`,
        { headers: authHeader(LANDLORD_ID) },
      );
      assert.equal(okRes.status, 200);
      assert.equal(okRes.headers.get('cache-control'), 'no-store');
      assert.equal(okRes.headers.get('x-content-type-options'), 'nosniff');
      const payload = (await okRes.json()) as Record<string, unknown>;
      assert.ok('appliedFilters' in payload);
      assert.ok('roomCounts' in payload);
      assert.ok('revenue' in payload);
      assert.ok('utilityProgress' in payload);
      assert.ok('priorityTasks' in payload);
      assert.ok('pendingReceipts' in payload);
      assert.ok('todayAppointments' in payload);
      assert.ok('propertyPreview' in payload);
      assert.ok('generatedAt' in payload);
      assert.equal('success' in payload, false);
    });
  });
});
