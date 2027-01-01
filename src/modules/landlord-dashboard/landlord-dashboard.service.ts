import { ApiError } from '../../common/errors/api-error';
import {
  calculateOccupancyRate,
  formatVietnamDate,
  toVnHalfOpenUtcRange,
} from '../admin-dashboard/admin-dashboard.helpers';
import { parseBillingMonthToDate } from '../invoices/invoice.calculator';
import { resolveAssetUrl } from '../media/media.service';
import {
  buildEmptyLandlordDashboard,
  resolveTodayScheduledSlot,
  roundMoney2,
  toDecimalNumber,
} from './landlord-dashboard.helpers';
import { LandlordDashboardRepository } from './landlord-dashboard.repository';
import {
  LANDLORD_DASHBOARD_TIMEZONE,
  PREVIEW_TODAY_APPOINTMENTS_LIMIT,
  type LandlordDashboardQuery,
  type LandlordDashboardResponseDTO,
  type LandlordTodayAppointmentDTO,
} from './landlord-dashboard.types';

export const LandlordDashboardService = {
  /**
   * Tổng hợp dữ liệu thật cho trang Landlord Dashboard theo phạm vi sở hữu và múi giờ UTC+7.
   */
  async getDashboard(
    landlordId: string,
    query: LandlordDashboardQuery,
    now: Date = new Date(),
  ): Promise<LandlordDashboardResponseDTO> {
    const todayDate = formatVietnamDate(now);
    const billingMonth = todayDate.slice(0, 7);
    const targetBillingMonth = parseBillingMonthToDate(billingMonth);
    const { fromStartUtc, toEndExclusiveUtc } = toVnHalfOpenUtcRange(todayDate, todayDate);

    let selectedProperty: { id: string; name: string } | null = null;
    if (query.propertyId) {
      selectedProperty = await LandlordDashboardRepository.findOwnedActiveProperty(
        landlordId,
        query.propertyId,
      );
      if (!selectedProperty) {
        throw new ApiError(
          404,
          'PROPERTY_NOT_FOUND',
          'Không tìm thấy khu trọ hoặc bạn không có quyền truy cập',
        );
      }
    }

    const properties = await LandlordDashboardRepository.findActiveProperties(landlordId);
    if (!query.propertyId && properties.length === 0) {
      return buildEmptyLandlordDashboard(billingMonth, todayDate, now);
    }

    const previewTarget = query.propertyId
      ? (properties.find((item) => item.id === query.propertyId) ?? {
          id: selectedProperty!.id,
          name: selectedProperty!.name,
          totalRooms: 0,
        })
      : properties[0];

    const [data, previewRooms] = await Promise.all([
      LandlordDashboardRepository.getDashboardAggregates({
        landlordId,
        propertyId: query.propertyId ?? null,
        targetBillingMonth,
        fromStartUtc,
        toEndExclusiveUtc,
        now,
      }),
      LandlordDashboardRepository.findPropertyPreviewRooms(previewTarget.id),
    ]);

    const counts = {
      vacant: 0,
      held: 0,
      rented: 0,
      maintenance: 0,
    };
    for (const row of data.roomStatusCounts) {
      if (row.occupancyStatus === 'VACANT') {
        counts.vacant += row.count;
      } else if (row.occupancyStatus === 'HELD') {
        counts.held += row.count;
      } else if (row.occupancyStatus === 'RENTED') {
        counts.rented += row.count;
      } else if (row.occupancyStatus === 'MAINTENANCE') {
        counts.maintenance += row.count;
      }
    }
    const totalRooms = counts.vacant + counts.held + counts.rented + counts.maintenance;

    const monthlyRevenue = roundMoney2(
      toDecimalNumber(data.revenueSum.totalAmount) + toDecimalNumber(data.revenueSum.lateFee),
    );
    const receivedRevenue = toDecimalNumber(data.revenueSum.paidAmount);
    const remainingRevenue = Math.max(0, roundMoney2(monthlyRevenue - receivedRevenue));

    const scheduledEntries: Array<{ sortTime: number; item: LandlordTodayAppointmentDTO }> = [];
    for (const appt of data.todayAppointments) {
      const slot = resolveTodayScheduledSlot(appt, fromStartUtc, toEndExclusiveUtc, now);
      if (!slot) {
        continue;
      }
      scheduledEntries.push({
        sortTime: slot.startAt.getTime(),
        item: {
          id: appt.id,
          roomId: appt.roomId,
          roomCode: appt.room.roomCode,
          source: appt.source,
          status: appt.status,
          scheduledSlotId: slot.slotId,
          scheduledAt: slot.startAt.toISOString(),
          contactName: appt.tenant?.fullName ?? appt.guestName ?? 'Khách vãng lai',
          contactPhone: appt.contactPhone,
        },
      });
    }
    const todayAppointments = scheduledEntries
      .sort((a, b) => a.sortTime - b.sortTime || a.item.id.localeCompare(b.item.id))
      .slice(0, PREVIEW_TODAY_APPOINTMENTS_LIMIT)
      .map((entry) => entry.item);

    return {
      appliedFilters: {
        propertyId: query.propertyId ?? null,
        billingMonth,
        todayDate,
        timezone: LANDLORD_DASHBOARD_TIMEZONE,
      },
      properties,
      roomCounts: {
        vacant: counts.vacant,
        held: counts.held,
        rented: counts.rented,
        maintenance: counts.maintenance,
        adminLocked: data.adminLockedRoomsCount,
        total: totalRooms,
        occupancyRate: calculateOccupancyRate(counts.rented, totalRooms),
      },
      activeContractsCount: data.activeContractsCount,
      revenue: {
        billingMonth,
        monthlyRevenue,
        receivedRevenue,
        remainingRevenue,
      },
      utilityProgress: {
        billingMonth,
        recordedCount: data.recordedElectricityContractsCount,
        totalActiveContracts: data.activeContractsCount,
      },
      priorityTasks: {
        pendingViewingAppointmentsCount: data.pendingViewingAppointmentsCount,
        pendingRentalRequestsCount: data.pendingRentalRequestsCount,
        openRepairTicketsCount: data.openRepairTicketsCount,
        urgentRepairTicketsCount: data.urgentRepairTicketsCount,
        overdueInvoicesCount: data.overdueInvoicesCount,
      },
      pendingReceipts: {
        depositCount: data.pendingDepositReceiptsCount,
        paymentProofCount: data.pendingPaymentProofsCount,
        totalCount: data.pendingDepositReceiptsCount + data.pendingPaymentProofsCount,
        deposits: data.pendingDeposits.map((row) => ({
          id: row.id,
          contractId: row.contractId,
          roomCode: row.contract.room.roomCode,
          tenantName: row.contract.tenant.fullName,
          amount: toDecimalNumber(row.amount),
          proofUrl: resolveAssetUrl(row.proofUrl) ?? '',
          submittedAt: row.submittedAt.toISOString(),
        })),
        paymentProofs: data.pendingPaymentProofs.map((row) => ({
          id: row.id,
          invoiceId: row.invoiceId,
          roomCode: row.invoice.contract.room.roomCode,
          tenantName: row.invoice.contract.tenant.fullName,
          amountReported: toDecimalNumber(row.amountReported),
          proofUrl: resolveAssetUrl(row.proofUrl) ?? '',
          submittedAt: row.submittedAt.toISOString(),
        })),
      },
      todayAppointments,
      propertyPreview: {
        id: previewTarget.id,
        name: previewTarget.name,
        totalRooms: previewTarget.totalRooms,
        rooms: previewRooms.map((room) => ({
          id: room.id,
          roomCode: room.roomCode,
          floor: room.floor,
          occupancyStatus: room.occupancyStatus,
          adminLocked: room.adminLocked,
          monthlyRent: toDecimalNumber(room.monthlyRent),
        })),
      },
      generatedAt: now.toISOString(),
    };
  },
};
