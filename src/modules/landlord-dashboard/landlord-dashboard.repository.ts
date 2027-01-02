import type { Prisma } from '@prisma/client';
import {
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  OPEN_DEBT_INVOICE_STATUSES,
  PAYMENT_PROOF_STATUS,
} from '../../common/constants/billing.constants';
import {
  CONTRACT_STATUS,
  DEPOSIT_RECEIPT_STATUS,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
} from '../../common/constants/phase3-status';
import { computeEffectiveLateFee, getStartOfVietnamDay } from '../../common/utils/billing.util';
import { prisma } from '../../infrastructure/database/prisma';
import { VIEWING_STATUS } from '../viewing-appointments/viewing-appointment.types';
import { roundMoney2 } from './landlord-dashboard.helpers';
import {
  PREVIEW_DEPOSIT_LIMIT,
  PREVIEW_PAYMENT_PROOF_LIMIT,
  PREVIEW_ROOMS_LIMIT,
  type LandlordDashboardRawData,
  type LandlordPropertySummaryRow,
  type LandlordRoomPreviewRow,
} from './landlord-dashboard.types';

const REVENUE_INVOICE_TYPES = [INVOICE_TYPE.MONTHLY, INVOICE_TYPE.ADJUSTMENT] as const;
const REVENUE_INVOICE_STATUSES = [
  INVOICE_STATUS.ISSUED,
  INVOICE_STATUS.PARTIALLY_PAID,
  INVOICE_STATUS.PAID,
  INVOICE_STATUS.OVERDUE,
] as const;
const URGENT_REPAIR_PRIORITIES = [
  REPAIR_TICKET_PRIORITY.HIGH,
  REPAIR_TICKET_PRIORITY.URGENT,
] as const;
const UNSYNCED_OVERDUE_STATUSES = [
  INVOICE_STATUS.ISSUED,
  INVOICE_STATUS.PARTIALLY_PAID,
] as const;

export const LandlordDashboardRepository = {
  /**
   * Lấy toàn bộ khu trọ ACTIVE thuộc sở hữu của chủ trọ (để hiển thị dropdown cơ sở).
   */
  async findActiveProperties(landlordId: string): Promise<LandlordPropertySummaryRow[]> {
    const rows = await prisma.property.findMany({
      where: {
        landlordId,
        status: 'ACTIVE',
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            rooms: {
              where: { isArchived: false },
            },
          },
        },
      },
    });

    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      totalRooms: row._count.rooms,
    }));
  },

  /**
   * Xác minh khu trọ tồn tại, thuộc chủ trọ và đang ACTIVE (Anti-IDOR).
   */
  async findOwnedActiveProperty(
    landlordId: string,
    propertyId: string,
  ): Promise<{ id: string; name: string } | null> {
    return prisma.property.findFirst({
      where: {
        id: propertyId,
        landlordId,
        status: 'ACTIVE',
      },
      select: {
        id: true,
        name: true,
      },
    });
  },

  /**
   * Truy vấn tổng hợp toàn bộ chỉ số, tác vụ ưu tiên, biên lai chờ duyệt và lịch hẹn hôm nay.
   */
  async getDashboardAggregates(params: {
    landlordId: string;
    propertyId: string | null;
    targetBillingMonth: Date;
    fromStartUtc: Date;
    toEndExclusiveUtc: Date;
    now: Date;
  }): Promise<LandlordDashboardRawData> {
    const { landlordId, propertyId, targetBillingMonth, fromStartUtc, toEndExclusiveUtc, now } =
      params;

    const propertyWhere: Prisma.PropertyWhereInput = {
      landlordId,
      status: 'ACTIVE',
      ...(propertyId ? { id: propertyId } : {}),
    };

    const activeContractWhere: Prisma.ContractWhereInput = {
      status: CONTRACT_STATUS.ACTIVE,
      room: { property: propertyWhere },
    };

    const pendingDepositWhere: Prisma.DepositReceiptWhereInput = {
      status: DEPOSIT_RECEIPT_STATUS.PENDING,
      contract: {
        status: CONTRACT_STATUS.AWAITING_DEPOSIT,
        room: { property: propertyWhere },
      },
    };

    const pendingPaymentProofWhere: Prisma.InvoicePaymentProofWhereInput = {
      status: PAYMENT_PROOF_STATUS.PENDING,
      invoice: {
        status: { in: [...OPEN_DEBT_INVOICE_STATUSES] },
        contract: { room: { property: propertyWhere } },
      },
    };

    const [
      roomStatusGroups,
      adminLockedRoomsCount,
      activeContractsCount,
      recordedElectricityContractsCount,
      revenueInvoices,
      pendingViewingAppointmentsCount,
      pendingRentalRequestsCount,
      openRepairTicketsCount,
      urgentRepairTicketsCount,
      overdueInvoicesCount,
      pendingDepositReceiptsCount,
      pendingPaymentProofsCount,
      pendingDeposits,
      pendingPaymentProofs,
      todayAppointments,
    ] = await Promise.all([
      prisma.room.groupBy({
        by: ['occupancyStatus'],
        where: { isArchived: false, property: propertyWhere },
        _count: { _all: true },
      }),
      prisma.room.count({
        where: { isArchived: false, adminLocked: true, property: propertyWhere },
      }),
      prisma.contract.count({
        where: activeContractWhere,
      }),
      prisma.contract.count({
        where: {
          ...activeContractWhere,
          invoices: {
            some: {
              invoiceType: INVOICE_TYPE.MONTHLY,
              billingMonth: targetBillingMonth,
              status: { not: INVOICE_STATUS.CANCELLED },
              meterReadings: {
                some: { meterType: METER_TYPE.ELECTRICITY },
              },
            },
          },
        },
      }),
      prisma.invoice.findMany({
        where: {
          billingMonth: targetBillingMonth,
          invoiceType: { in: [...REVENUE_INVOICE_TYPES] },
          status: { in: [...REVENUE_INVOICE_STATUSES] },
          contract: { room: { property: propertyWhere } },
        },
        select: {
          status: true,
          dueAt: true,
          totalAmount: true,
          lateFee: true,
          paidAmount: true,
        },
      }),
      prisma.viewingAppointment.count({
        where: {
          status: VIEWING_STATUS.PENDING,
          room: { property: propertyWhere },
        },
      }),
      prisma.rentalRequest.count({
        where: {
          status: 'PENDING',
          room: { property: propertyWhere },
        },
      }),
      prisma.repairTicket.count({
        where: {
          status: REPAIR_TICKET_STATUS.OPEN,
          property: propertyWhere,
        },
      }),
      prisma.repairTicket.count({
        where: {
          status: REPAIR_TICKET_STATUS.OPEN,
          priority: { in: [...URGENT_REPAIR_PRIORITIES] },
          property: propertyWhere,
        },
      }),
      prisma.invoice.count({
        where: {
          contract: { room: { property: propertyWhere } },
          OR: [
            { status: INVOICE_STATUS.OVERDUE },
            {
              status: { in: [...UNSYNCED_OVERDUE_STATUSES] },
              dueAt: { lt: getStartOfVietnamDay(now) },
            },
          ],
        },
      }),
      prisma.depositReceipt.count({
        where: pendingDepositWhere,
      }),
      prisma.invoicePaymentProof.count({
        where: pendingPaymentProofWhere,
      }),
      prisma.depositReceipt.findMany({
        where: pendingDepositWhere,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        take: PREVIEW_DEPOSIT_LIMIT,
        select: {
          id: true,
          contractId: true,
          amount: true,
          proofUrl: true,
          submittedAt: true,
          contract: {
            select: {
              room: { select: { roomCode: true } },
              tenant: { select: { fullName: true } },
            },
          },
        },
      }),
      prisma.invoicePaymentProof.findMany({
        where: pendingPaymentProofWhere,
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
        take: PREVIEW_PAYMENT_PROOF_LIMIT,
        select: {
          id: true,
          invoiceId: true,
          amountReported: true,
          proofUrl: true,
          submittedAt: true,
          invoice: {
            select: {
              contract: {
                select: {
                  room: { select: { roomCode: true } },
                  tenant: { select: { fullName: true } },
                },
              },
            },
          },
        },
      }),
      // Không đặt take trước khi chọn slot & sắp xếp theo scheduledAt ở tầng service.
      prisma.viewingAppointment.findMany({
        where: {
          room: { property: propertyWhere },
          OR: [
            {
              status: VIEWING_STATUS.CONFIRMED,
              selectedSlot: {
                startAt: { gte: fromStartUtc, lt: toEndExclusiveUtc },
              },
            },
            {
              status: VIEWING_STATUS.PENDING,
              timeOptions: {
                some: {
                  startAt: { gte: fromStartUtc, lt: toEndExclusiveUtc },
                },
              },
            },
          ],
        },
        select: {
          id: true,
          roomId: true,
          source: true,
          status: true,
          guestName: true,
          contactPhone: true,
          room: { select: { roomCode: true } },
          tenant: { select: { fullName: true } },
          selectedSlot: {
            select: { id: true, startAt: true },
          },
          timeOptions: {
            select: { id: true, startAt: true },
          },
        },
      }),
    ]);

    let revenueTotalAmount = 0;
    let revenueLateFee = 0;
    let revenuePaidAmount = 0;
    for (const inv of revenueInvoices) {
      revenueTotalAmount += Number(inv.totalAmount);
      revenuePaidAmount += Number(inv.paidAmount);
      revenueLateFee += computeEffectiveLateFee({
        status: inv.status,
        dueAt: inv.dueAt,
        storedLateFee: Number(inv.lateFee),
        atDate: now,
      });
    }

    return {
      roomStatusCounts: roomStatusGroups.map((group) => ({
        occupancyStatus: group.occupancyStatus,
        count: group._count._all,
      })),
      adminLockedRoomsCount,
      activeContractsCount,
      recordedElectricityContractsCount,
      revenueSum: {
        totalAmount: revenueInvoices.length > 0 ? roundMoney2(revenueTotalAmount) : null,
        lateFee: revenueInvoices.length > 0 ? roundMoney2(revenueLateFee) : null,
        paidAmount: revenueInvoices.length > 0 ? roundMoney2(revenuePaidAmount) : null,
      },
      pendingViewingAppointmentsCount,
      pendingRentalRequestsCount,
      openRepairTicketsCount,
      urgentRepairTicketsCount,
      overdueInvoicesCount,
      pendingDepositReceiptsCount,
      pendingPaymentProofsCount,
      pendingDeposits,
      pendingPaymentProofs,
      todayAppointments,
    };
  },

  /**
   * Lấy tối đa 12 phòng chưa archived của khu trọ preview (sắp theo tầng, mã phòng, id).
   */
  async findPropertyPreviewRooms(propertyId: string): Promise<LandlordRoomPreviewRow[]> {
    return prisma.room.findMany({
      where: {
        propertyId,
        isArchived: false,
      },
      orderBy: [{ floor: { sort: 'asc', nulls: 'last' } }, { roomCode: 'asc' }, { id: 'asc' }],
      take: PREVIEW_ROOMS_LIMIT,
      select: {
        id: true,
        roomCode: true,
        floor: true,
        occupancyStatus: true,
        adminLocked: true,
        monthlyRent: true,
      },
    });
  },
};
