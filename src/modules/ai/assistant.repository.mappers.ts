import type { Prisma } from '@prisma/client';
import { maskPersonName, sanitizePiiDeep } from './ai.shared';
import type { AssistantContextRecord } from './assistant.types';

const ROOM_WITH_PROPERTY_SELECT = {
  id: true,
  roomCode: true,
  property: {
    select: {
      id: true,
      name: true,
      address: true,
    },
  },
} as const;

const CONTRACT_ROOM_SUMMARY_SELECT = {
  select: {
    id: true,
    room: {
      select: {
        roomCode: true,
        property: {
          select: {
            name: true,
          },
        },
      },
    },
  },
} as const;

export const CONTRACT_SELECT = {
  id: true,
  roomId: true,
  tenantId: true,
  startDate: true,
  endDate: true,
  status: true,
  pendingMoveout: true,
  rentSnapshot: true,
  depositSnapshot: true,
  electricityRate: true,
  waterRate: true,
  depositCarried: true,
  holdExpiresAt: true,
  depositDeadlineAt: true,
  activatedAt: true,
  room: {
    select: ROOM_WITH_PROPERTY_SELECT,
  },
  contractResidents: {
    where: { leftAt: null },
    select: {
      userId: true,
      joinedAt: true,
      user: {
        select: {
          id: true,
          fullName: true,
        },
      },
    },
  },
} as const;

export const INVOICE_SELECT = {
  id: true,
  contractId: true,
  invoiceType: true,
  billingMonth: true,
  status: true,
  baseAmount: true,
  oldDebt: true,
  totalAmount: true,
  paidAmount: true,
  lateFee: true,
  isWaterEstimated: true,
  dueAt: true,
  issuedAt: true,
  paidAt: true,
  createdAt: true,
  contract: {
    select: {
      id: true,
      room: {
        select: ROOM_WITH_PROPERTY_SELECT,
      },
    },
  },
} as const;

export const PAYMENT_PROOF_SELECT = {
  id: true,
  invoiceId: true,
  submittedById: true,
  amountReported: true,
  confirmedAmount: true,
  status: true,
  submittedAt: true,
  reviewedAt: true,
  rejectionReason: true,
  invoice: {
    select: {
      id: true,
      billingMonth: true,
      totalAmount: true,
      contract: CONTRACT_ROOM_SUMMARY_SELECT,
    },
  },
} as const;

export const RENEWAL_SELECT = {
  id: true,
  contractId: true,
  requestedById: true,
  proposedEndDate: true,
  proposedRent: true,
  note: true,
  responseNote: true,
  status: true,
  acceptedAt: true,
  respondedAt: true,
  createdAt: true,
  contract: CONTRACT_ROOM_SUMMARY_SELECT,
} as const;

export const TERMINATION_SELECT = {
  id: true,
  contractId: true,
  requestedById: true,
  noticeDate: true,
  plannedMoveout: true,
  reason: true,
  isShortNotice: true,
  status: true,
  createdAt: true,
  contract: CONTRACT_ROOM_SUMMARY_SELECT,
} as const;

export const LIQUIDATION_SELECT = {
  id: true,
  contractId: true,
  invoiceId: true,
  actualMoveout: true,
  depositCredit: true,
  finalBalance: true,
  status: true,
  targetRoomStatus: true,
  responseDeadline: true,
  unilateralReason: true,
  disputeReason: true,
  finalizedAt: true,
  createdAt: true,
  contract: CONTRACT_ROOM_SUMMARY_SELECT,
} as const;

export const REPAIR_TICKET_SELECT = {
  id: true,
  propertyId: true,
  roomId: true,
  createdById: true,
  billedInvoiceId: true,
  title: true,
  description: true,
  priority: true,
  status: true,
  resolutionPlan: true,
  repairCost: true,
  costBearer: true,
  scheduledAt: true,
  completedAt: true,
  closedAt: true,
  createdAt: true,
  property: {
    select: {
      id: true,
      name: true,
      address: true,
    },
  },
  room: {
    select: {
      id: true,
      roomCode: true,
    },
  },
} as const;

export const COMPLAINT_SELECT = {
  id: true,
  reporterId: true,
  targetUserId: true,
  targetRoomId: true,
  originTicketId: true,
  contractId: true,
  subject: true,
  reason: true,
  description: true,
  evidenceRequestMessage: true,
  evidenceNote: true,
  status: true,
  resolution: true,
  createdAt: true,
  updatedAt: true,
  targetRoom: {
    select: {
      id: true,
      roomCode: true,
      property: {
        select: {
          name: true,
        },
      },
    },
  },
} as const;

export const VIEWING_APPOINTMENT_SELECT = {
  id: true,
  roomId: true,
  tenantId: true,
  status: true,
  selectedSlotId: true,
  note: true,
  rejectionReason: true,
  cancellationReason: true,
  createdAt: true,
  room: {
    select: ROOM_WITH_PROPERTY_SELECT,
  },
  selectedSlot: {
    select: {
      startAt: true,
    },
  },
} as const;

export const RENTAL_REQUEST_SELECT = {
  id: true,
  roomId: true,
  tenantId: true,
  desiredStartDate: true,
  durationMonths: true,
  message: true,
  status: true,
  rejectionReason: true,
  reviewedAt: true,
  createdAt: true,
  room: {
    select: ROOM_WITH_PROPERTY_SELECT,
  },
} as const;

export const PROPERTY_SELECT = {
  id: true,
  landlordId: true,
  name: true,
  address: true,
  houseRules: true,
  status: true,
  createdAt: true,
} as const;

export const ROOM_SELECT = {
  id: true,
  propertyId: true,
  roomCode: true,
  floor: true,
  areaM2: true,
  maxOccupants: true,
  monthlyRent: true,
  depositRequired: true,
  electricityRate: true,
  waterRate: true,
  occupancyStatus: true,
  visibilityStatus: true,
  isArchived: true,
  adminLocked: true,
  property: {
    select: {
      id: true,
      name: true,
      address: true,
    },
  },
} as const;

export const LANDLORD_APPLICATION_SELECT = {
  id: true,
  userId: true,
  status: true,
  rejectionReason: true,
  submittedAt: true,
  reviewedAt: true,
  user: {
    select: {
      id: true,
      fullName: true,
    },
  },
} as const;

export const AUDIT_LOG_SELECT = {
  id: true,
  actorId: true,
  entityType: true,
  entityId: true,
  action: true,
  oldData: true,
  newData: true,
  createdAt: true,
  actor: {
    select: {
      id: true,
      fullName: true,
      role: true,
    },
  },
} as const;

export type ContractRow = Prisma.ContractGetPayload<{ select: typeof CONTRACT_SELECT }>;
type InvoiceRow = Prisma.InvoiceGetPayload<{ select: typeof INVOICE_SELECT }>;
type PaymentProofRow = Prisma.InvoicePaymentProofGetPayload<{ select: typeof PAYMENT_PROOF_SELECT }>;
type RenewalRow = Prisma.RenewalRequestGetPayload<{ select: typeof RENEWAL_SELECT }>;
type TerminationRow = Prisma.TerminationNoticeGetPayload<{ select: typeof TERMINATION_SELECT }>;
type LiquidationRow = Prisma.LiquidationGetPayload<{ select: typeof LIQUIDATION_SELECT }>;
type RepairTicketRow = Prisma.RepairTicketGetPayload<{ select: typeof REPAIR_TICKET_SELECT }>;
type ComplaintRow = Prisma.ComplaintGetPayload<{ select: typeof COMPLAINT_SELECT }>;
type ViewingAppointmentRow = Prisma.ViewingAppointmentGetPayload<{
  select: typeof VIEWING_APPOINTMENT_SELECT;
}>;
type RentalRequestRow = Prisma.RentalRequestGetPayload<{ select: typeof RENTAL_REQUEST_SELECT }>;
type PropertyRow = Prisma.PropertyGetPayload<{ select: typeof PROPERTY_SELECT }>;
type RoomRow = Prisma.RoomGetPayload<{ select: typeof ROOM_SELECT }>;
type LandlordAppRow = Prisma.LandlordApplicationGetPayload<{
  select: typeof LANDLORD_APPLICATION_SELECT;
}>;
type AuditLogRow = Prisma.AuditLogGetPayload<{ select: typeof AUDIT_LOG_SELECT }>;

function toNum(value: unknown): number | null {
  if (value === null || value === undefined) {
    return null;
  }
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

function toIsoDate(value: Date | string | null | undefined): string | null {
  if (!value) {
    return null;
  }
  return value instanceof Date ? value.toISOString() : String(value);
}

function formatMonthLabel(billingMonth: Date | string | null | undefined): string {
  if (!billingMonth) {
    return 'kỳ thanh toán';
  }
  const date = billingMonth instanceof Date ? billingMonth : new Date(billingMonth);
  if (Number.isNaN(date.getTime())) {
    return String(billingMonth);
  }
  const month = String(date.getUTCMonth() + 1).padStart(2, '0');
  return `tháng ${month}/${date.getUTCFullYear()}`;
}

export function mapContractRecord(contract: ContractRow): AssistantContextRecord {
  const roomCode = contract.room.roomCode;
  const propertyName = contract.room.property.name;
  return {
    type: 'CONTRACT',
    id: contract.id,
    label: `Hợp đồng phòng ${roomCode} - ${propertyName}`,
    data: {
      id: contract.id,
      roomId: contract.roomId,
      roomCode,
      propertyName,
      propertyAddress: contract.room.property.address,
      status: contract.status,
      startDate: toIsoDate(contract.startDate),
      endDate: toIsoDate(contract.endDate),
      activatedAt: toIsoDate(contract.activatedAt),
      pendingMoveout: contract.pendingMoveout,
      rentSnapshot: toNum(contract.rentSnapshot),
      depositSnapshot: toNum(contract.depositSnapshot),
      electricityRate: toNum(contract.electricityRate),
      waterRate: toNum(contract.waterRate),
      depositCarried: toNum(contract.depositCarried),
      residents: contract.contractResidents.map((r) => ({
        userId: r.userId,
        fullName: maskPersonName(r.user.fullName) ?? 'Cư dân',
        joinedAt: toIsoDate(r.joinedAt),
      })),
    },
  };
}

export function mapInvoiceRecord(invoice: InvoiceRow): AssistantContextRecord {
  const roomCode = invoice.contract.room.roomCode;
  return {
    type: 'INVOICE',
    id: invoice.id,
    label: `Hóa đơn ${formatMonthLabel(invoice.billingMonth)} - Phòng ${roomCode}`,
    data: {
      id: invoice.id,
      contractId: invoice.contractId,
      roomCode,
      propertyName: invoice.contract.room.property.name,
      invoiceType: invoice.invoiceType,
      billingMonth: toIsoDate(invoice.billingMonth),
      status: invoice.status,
      baseAmount: toNum(invoice.baseAmount),
      oldDebt: toNum(invoice.oldDebt),
      lateFee: toNum(invoice.lateFee),
      totalAmount: toNum(invoice.totalAmount),
      paidAmount: toNum(invoice.paidAmount),
      isWaterEstimated: invoice.isWaterEstimated,
      dueAt: toIsoDate(invoice.dueAt),
      issuedAt: toIsoDate(invoice.issuedAt),
      paidAt: toIsoDate(invoice.paidAt),
    },
  };
}

export function mapPaymentProofRecord(proof: PaymentProofRow): AssistantContextRecord {
  const roomCode = proof.invoice.contract.room.roomCode;
  return {
    type: 'PAYMENT_PROOF',
    id: proof.id,
    label: `Chứng từ thanh toán ${formatMonthLabel(proof.invoice.billingMonth)} - Phòng ${roomCode}`,
    data: {
      id: proof.id,
      invoiceId: proof.invoiceId,
      roomCode,
      propertyName: proof.invoice.contract.room.property.name,
      amountReported: toNum(proof.amountReported),
      confirmedAmount: toNum(proof.confirmedAmount),
      status: proof.status,
      submittedAt: toIsoDate(proof.submittedAt),
      reviewedAt: toIsoDate(proof.reviewedAt),
      rejectionReason: proof.rejectionReason,
    },
  };
}

export function mapRenewalRecord(renewal: RenewalRow): AssistantContextRecord {
  const roomCode = renewal.contract.room.roomCode;
  return {
    type: 'RENEWAL_REQUEST',
    id: renewal.id,
    label: `Yêu cầu gia hạn phòng ${roomCode}`,
    data: {
      id: renewal.id,
      contractId: renewal.contractId,
      roomCode,
      status: renewal.status,
      proposedEndDate: toIsoDate(renewal.proposedEndDate),
      proposedRent: toNum(renewal.proposedRent),
      note: renewal.note,
      responseNote: renewal.responseNote,
      createdAt: toIsoDate(renewal.createdAt),
    },
  };
}

export function mapTerminationRecord(notice: TerminationRow): AssistantContextRecord {
  const roomCode = notice.contract.room.roomCode;
  return {
    type: 'TERMINATION_NOTICE',
    id: notice.id,
    label: `Thông báo trả phòng ${roomCode}`,
    data: {
      id: notice.id,
      contractId: notice.contractId,
      roomCode,
      status: notice.status,
      noticeDate: toIsoDate(notice.noticeDate),
      plannedMoveout: toIsoDate(notice.plannedMoveout),
      isShortNotice: notice.isShortNotice,
      reason: notice.reason,
    },
  };
}

export function mapLiquidationRecord(liq: LiquidationRow): AssistantContextRecord {
  const roomCode = liq.contract.room.roomCode;
  return {
    type: 'LIQUIDATION',
    id: liq.id,
    label: `Thanh lý hợp đồng phòng ${roomCode}`,
    data: {
      id: liq.id,
      contractId: liq.contractId,
      invoiceId: liq.invoiceId,
      roomCode,
      status: liq.status,
      actualMoveout: toIsoDate(liq.actualMoveout),
      depositCredit: toNum(liq.depositCredit),
      finalBalance: toNum(liq.finalBalance),
      targetRoomStatus: liq.targetRoomStatus,
      responseDeadline: toIsoDate(liq.responseDeadline),
      unilateralReason: liq.unilateralReason,
      disputeReason: liq.disputeReason,
      finalizedAt: toIsoDate(liq.finalizedAt),
    },
  };
}

export function mapRepairTicketRecord(ticket: RepairTicketRow): AssistantContextRecord {
  const roomCode = ticket.room?.roomCode ?? 'Khu vực chung';
  return {
    type: 'REPAIR_TICKET',
    id: ticket.id,
    label: `Sự cố "${ticket.title}" - ${roomCode}`,
    data: {
      id: ticket.id,
      propertyId: ticket.propertyId,
      propertyName: ticket.property.name,
      propertyAddress: ticket.property.address,
      roomId: ticket.roomId,
      roomCode: ticket.room?.roomCode ?? null,
      title: ticket.title,
      description: ticket.description,
      priority: ticket.priority,
      status: ticket.status,
      resolutionPlan: ticket.resolutionPlan,
      repairCost: toNum(ticket.repairCost),
      costBearer: ticket.costBearer,
      scheduledAt: toIsoDate(ticket.scheduledAt),
      completedAt: toIsoDate(ticket.completedAt),
      closedAt: toIsoDate(ticket.closedAt),
      createdAt: toIsoDate(ticket.createdAt),
    },
  };
}

export function mapComplaintRecord(complaint: ComplaintRow): AssistantContextRecord {
  return {
    type: 'COMPLAINT',
    id: complaint.id,
    label: `Khiếu nại: ${complaint.subject}`,
    data: {
      id: complaint.id,
      subject: complaint.subject,
      reason: complaint.reason,
      status: complaint.status,
      description: complaint.description,
      evidenceRequestMessage: complaint.evidenceRequestMessage,
      evidenceNote: complaint.evidenceNote,
      resolution: complaint.resolution,
      roomCode: complaint.targetRoom?.roomCode ?? null,
      propertyName: complaint.targetRoom?.property.name ?? null,
      createdAt: toIsoDate(complaint.createdAt),
      updatedAt: toIsoDate(complaint.updatedAt),
    },
  };
}

export function mapViewingRecord(appointment: ViewingAppointmentRow): AssistantContextRecord {
  const roomCode = appointment.room.roomCode;
  return {
    type: 'VIEWING_APPOINTMENT',
    id: appointment.id,
    label: `Lịch hẹn xem phòng ${roomCode}`,
    data: {
      id: appointment.id,
      roomId: appointment.roomId,
      roomCode,
      propertyName: appointment.room.property.name,
      propertyAddress: appointment.room.property.address,
      status: appointment.status,
      selectedStartAt: toIsoDate(appointment.selectedSlot?.startAt),
      note: appointment.note,
      rejectionReason: appointment.rejectionReason,
      cancellationReason: appointment.cancellationReason,
      createdAt: toIsoDate(appointment.createdAt),
    },
  };
}

export function mapRentalRequestRecord(req: RentalRequestRow): AssistantContextRecord {
  const roomCode = req.room.roomCode;
  return {
    type: 'RENTAL_REQUEST',
    id: req.id,
    label: `Yêu cầu thuê phòng ${roomCode}`,
    data: {
      id: req.id,
      roomId: req.roomId,
      roomCode,
      propertyName: req.room.property.name,
      propertyAddress: req.room.property.address,
      status: req.status,
      desiredStartDate: toIsoDate(req.desiredStartDate),
      durationMonths: req.durationMonths,
      message: req.message,
      rejectionReason: req.rejectionReason,
      reviewedAt: toIsoDate(req.reviewedAt),
      createdAt: toIsoDate(req.createdAt),
    },
  };
}

export function mapPropertyRecord(property: PropertyRow): AssistantContextRecord {
  return {
    type: 'PROPERTY',
    id: property.id,
    label: `Khu trọ ${property.name}`,
    data: {
      id: property.id,
      name: property.name,
      address: property.address,
      houseRules: property.houseRules,
      status: property.status,
      createdAt: toIsoDate(property.createdAt),
    },
  };
}

export function mapRoomRecord(room: RoomRow): AssistantContextRecord {
  const propertyName = room.property.name;
  return {
    type: 'ROOM',
    id: room.id,
    label: `Phòng ${room.roomCode} - ${propertyName}`,
    data: {
      id: room.id,
      propertyId: room.propertyId,
      propertyName,
      propertyAddress: room.property.address,
      roomCode: room.roomCode,
      floor: room.floor,
      areaM2: toNum(room.areaM2),
      maxOccupants: room.maxOccupants,
      monthlyRent: toNum(room.monthlyRent),
      depositRequired: toNum(room.depositRequired),
      electricityRate: toNum(room.electricityRate),
      waterRate: toNum(room.waterRate),
      occupancyStatus: room.occupancyStatus,
      visibilityStatus: room.visibilityStatus,
      isArchived: room.isArchived,
      adminLocked: room.adminLocked,
    },
  };
}

export function mapLandlordAppRecord(app: LandlordAppRow): AssistantContextRecord {
  const maskedName = maskPersonName(app.user.fullName) ?? 'Ứng viên';
  return {
    type: 'LANDLORD_APPLICATION',
    id: app.id,
    label: `Đơn đăng ký chủ trọ - ${maskedName}`,
    data: {
      id: app.id,
      userId: app.userId,
      applicantName: maskedName,
      status: app.status,
      rejectionReason: app.rejectionReason,
      submittedAt: toIsoDate(app.submittedAt),
      reviewedAt: toIsoDate(app.reviewedAt),
    },
  };
}

export function mapAuditLogRecord(log: AuditLogRow): AssistantContextRecord {
  return {
    type: 'AUDIT_LOG',
    id: log.id,
    label: `Nhật ký ${log.action} (${log.entityType})`,
    data: {
      id: log.id,
      entityType: log.entityType,
      entityId: log.entityId,
      action: log.action,
      actorName: maskPersonName(log.actor?.fullName),
      actorRole: log.actor?.role ?? null,
      oldData: sanitizePiiDeep(log.oldData ?? null),
      newData: sanitizePiiDeep(log.newData ?? null),
      createdAt: toIsoDate(log.createdAt),
    },
  };
}
