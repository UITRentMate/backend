import type { Prisma } from '@prisma/client';

export const LANDLORD_DASHBOARD_TIMEZONE = 'Asia/Ho_Chi_Minh' as const;
export const PREVIEW_DEPOSIT_LIMIT = 5 as const;
export const PREVIEW_PAYMENT_PROOF_LIMIT = 5 as const;
export const PREVIEW_TODAY_APPOINTMENTS_LIMIT = 10 as const;
export const PREVIEW_ROOMS_LIMIT = 12 as const;

export type DecimalLike = Prisma.Decimal | { toNumber(): number } | number | string;

export interface LandlordDashboardQuery {
  propertyId?: string;
}

export interface LandlordPropertySummaryRow {
  id: string;
  name: string;
  totalRooms: number;
}

export interface LandlordRoomCountsDTO {
  vacant: number;
  held: number;
  rented: number;
  maintenance: number;
  adminLocked: number;
  total: number;
  occupancyRate: number;
}

export interface LandlordRevenueDTO {
  billingMonth: string;
  monthlyRevenue: number;
  receivedRevenue: number;
  remainingRevenue: number;
}

export interface LandlordUtilityProgressDTO {
  billingMonth: string;
  recordedCount: number;
  totalActiveContracts: number;
}

export interface LandlordPriorityTasksDTO {
  pendingViewingAppointmentsCount: number;
  pendingRentalRequestsCount: number;
  openRepairTicketsCount: number;
  urgentRepairTicketsCount: number;
  overdueInvoicesCount: number;
}

export interface LandlordDepositPreviewDTO {
  id: string;
  contractId: string;
  roomCode: string;
  tenantName: string;
  amount: number;
  proofUrl: string;
  submittedAt: string;
}

export interface LandlordPaymentProofPreviewDTO {
  id: string;
  invoiceId: string;
  roomCode: string;
  tenantName: string;
  amountReported: number;
  proofUrl: string;
  submittedAt: string;
}

export interface LandlordPendingReceiptsDTO {
  depositCount: number;
  paymentProofCount: number;
  totalCount: number;
  deposits: LandlordDepositPreviewDTO[];
  paymentProofs: LandlordPaymentProofPreviewDTO[];
}

export interface LandlordTodayAppointmentDTO {
  id: string;
  roomId: string;
  roomCode: string;
  source: string;
  status: string;
  scheduledSlotId: string | null;
  scheduledAt: string;
  contactName: string;
  contactPhone: string;
}

export interface LandlordRoomPreviewDTO {
  id: string;
  roomCode: string;
  floor: number | null;
  occupancyStatus: string;
  adminLocked: boolean;
  monthlyRent: number;
}

export interface LandlordPropertyPreviewDTO {
  id: string;
  name: string;
  totalRooms: number;
  rooms: LandlordRoomPreviewDTO[];
}

export interface LandlordDashboardResponseDTO {
  appliedFilters: {
    propertyId: string | null;
    billingMonth: string;
    todayDate: string;
    timezone: typeof LANDLORD_DASHBOARD_TIMEZONE;
  };
  properties: LandlordPropertySummaryRow[];
  roomCounts: LandlordRoomCountsDTO;
  activeContractsCount: number;
  revenue: LandlordRevenueDTO;
  utilityProgress: LandlordUtilityProgressDTO;
  priorityTasks: LandlordPriorityTasksDTO;
  pendingReceipts: LandlordPendingReceiptsDTO;
  todayAppointments: LandlordTodayAppointmentDTO[];
  propertyPreview: LandlordPropertyPreviewDTO | null;
  generatedAt: string;
}

export interface LandlordSlotRow {
  id: string;
  startAt: Date;
}

export interface LandlordTodayAppointmentRow {
  id: string;
  roomId: string;
  source: string;
  status: string;
  guestName: string | null;
  contactPhone: string;
  room: {
    roomCode: string;
  };
  tenant: {
    fullName: string;
  } | null;
  selectedSlot: LandlordSlotRow | null;
  timeOptions: LandlordSlotRow[];
}

export interface LandlordDepositPreviewRow {
  id: string;
  contractId: string;
  amount: DecimalLike;
  proofUrl: string;
  submittedAt: Date;
  contract: {
    room: { roomCode: string };
    tenant: { fullName: string };
  };
}

export interface LandlordPaymentProofPreviewRow {
  id: string;
  invoiceId: string;
  amountReported: DecimalLike;
  proofUrl: string;
  submittedAt: Date;
  invoice: {
    contract: {
      room: { roomCode: string };
      tenant: { fullName: string };
    };
  };
}

export interface LandlordRoomPreviewRow {
  id: string;
  roomCode: string;
  floor: number | null;
  occupancyStatus: string;
  adminLocked: boolean;
  monthlyRent: DecimalLike;
}

export interface LandlordDashboardRawData {
  roomStatusCounts: Array<{ occupancyStatus: string; count: number }>;
  adminLockedRoomsCount: number;
  activeContractsCount: number;
  recordedElectricityContractsCount: number;
  revenueSum: {
    totalAmount: DecimalLike | null;
    lateFee: DecimalLike | null;
    paidAmount: DecimalLike | null;
  };
  pendingViewingAppointmentsCount: number;
  pendingRentalRequestsCount: number;
  openRepairTicketsCount: number;
  urgentRepairTicketsCount: number;
  overdueInvoicesCount: number;
  pendingDepositReceiptsCount: number;
  pendingPaymentProofsCount: number;
  pendingDeposits: LandlordDepositPreviewRow[];
  pendingPaymentProofs: LandlordPaymentProofPreviewRow[];
  todayAppointments: LandlordTodayAppointmentRow[];
}
