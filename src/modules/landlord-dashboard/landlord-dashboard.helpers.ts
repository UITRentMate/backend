import {
  LANDLORD_DASHBOARD_TIMEZONE,
  type DecimalLike,
  type LandlordDashboardResponseDTO,
  type LandlordTodayAppointmentRow,
} from './landlord-dashboard.types';
import { VIEWING_STATUS } from '../viewing-appointments/viewing-appointment.types';

/**
 * Làm tròn số tiền tới 2 chữ số thập phân (tránh sai số dấu phẩy động).
 */
export function roundMoney2(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  const rounded = Math.round((value + Number.EPSILON) * 100) / 100;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/**
 * Chuyển giá trị Decimal/string/number sang số hữu hạn làm tròn 2 chữ số; null/NaN trả 0.
 */
export function toDecimalNumber(value: DecimalLike | null | undefined): number {
  if (value === null || value === undefined) {
    return 0;
  }
  if (typeof value === 'number') {
    return roundMoney2(value);
  }
  if (typeof value === 'object' && typeof value.toNumber === 'function') {
    return roundMoney2(value.toNumber());
  }
  return roundMoney2(Number(value));
}

function isInsideRange(date: Date, fromStartUtc: Date, toEndExclusiveUtc: Date): boolean {
  const ts = date.getTime();
  return ts >= fromStartUtc.getTime() && ts < toEndExclusiveUtc.getTime();
}

/**
 * Chọn khung giờ hiển thị trong ngày hôm nay (UTC+7) cho lịch hẹn CONFIRMED hoặc PENDING.
 * Với PENDING, ưu tiên slot >= now sớm nhất hôm nay; nếu tất cả đã qua thì lấy slot sớm nhất hôm nay.
 */
export function resolveTodayScheduledSlot(
  appt: Pick<LandlordTodayAppointmentRow, 'status' | 'selectedSlot' | 'timeOptions'>,
  fromStartUtc: Date,
  toEndExclusiveUtc: Date,
  now: Date,
): { slotId: string; startAt: Date } | null {
  if (appt.status === VIEWING_STATUS.CONFIRMED) {
    if (!appt.selectedSlot || !isInsideRange(appt.selectedSlot.startAt, fromStartUtc, toEndExclusiveUtc)) {
      return null;
    }
    return {
      slotId: appt.selectedSlot.id,
      startAt: appt.selectedSlot.startAt,
    };
  }

  if (appt.status === VIEWING_STATUS.PENDING) {
    const todaySlots = appt.timeOptions
      .filter((slot) => isInsideRange(slot.startAt, fromStartUtc, toEndExclusiveUtc))
      .sort((a, b) => a.startAt.getTime() - b.startAt.getTime() || a.id.localeCompare(b.id));

    if (todaySlots.length === 0) {
      return null;
    }

    const nowMs = now.getTime();
    const chosen = todaySlots.find((slot) => slot.startAt.getTime() >= nowMs) ?? todaySlots[0];
    return {
      slotId: chosen.id,
      startAt: chosen.startAt,
    };
  }

  return null;
}

/**
 * Trả payload rỗng hợp lệ cho chủ trọ chưa có khu trọ ACTIVE nào.
 */
export function buildEmptyLandlordDashboard(
  billingMonth: string,
  todayDate: string,
  now: Date,
): LandlordDashboardResponseDTO {
  return {
    appliedFilters: {
      propertyId: null,
      billingMonth,
      todayDate,
      timezone: LANDLORD_DASHBOARD_TIMEZONE,
    },
    properties: [],
    roomCounts: {
      vacant: 0,
      held: 0,
      rented: 0,
      maintenance: 0,
      adminLocked: 0,
      total: 0,
      occupancyRate: 0,
    },
    activeContractsCount: 0,
    revenue: {
      billingMonth,
      monthlyRevenue: 0,
      receivedRevenue: 0,
      remainingRevenue: 0,
    },
    utilityProgress: {
      billingMonth,
      recordedCount: 0,
      totalActiveContracts: 0,
    },
    priorityTasks: {
      pendingViewingAppointmentsCount: 0,
      pendingRentalRequestsCount: 0,
      openRepairTicketsCount: 0,
      urgentRepairTicketsCount: 0,
      overdueInvoicesCount: 0,
    },
    pendingReceipts: {
      depositCount: 0,
      paymentProofCount: 0,
      totalCount: 0,
      deposits: [],
      paymentProofs: [],
    },
    todayAppointments: [],
    propertyPreview: null,
    generatedAt: now.toISOString(),
  };
}
