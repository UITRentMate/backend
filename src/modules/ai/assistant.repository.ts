import {
  AUDIT_ENTITY_TYPE,
  OPEN_COMPLAINT_STATUSES,
} from '../../common/constants/admin-complaint.constants';
import { AI_LIMITS } from '../../common/constants/ai.constants';
import { PAYMENT_PROOF_STATUS } from '../../common/constants/billing.constants';
import {
  CONTRACT_STATUS,
  LANDLORD_APPLICATION_STATUS,
  REPAIR_TICKET_STATUS,
} from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import { PUBLIC_ROOM_VISIBILITY_WHERE } from '../rooms/room.repository';
import { sanitizePiiDeep } from './ai.shared';
import type { AssistantContextRecord, AssistantIntent } from './assistant.types';

export type AssistantPrismaClient = typeof prisma;

export interface AssistantRepositoryPort {
  fetchTenantContext(
    userId: string,
    intent: AssistantIntent,
    limits: Record<string, number>,
    secondaryIntents?: AssistantIntent[],
  ): Promise<AssistantContextRecord[]>;
  fetchLandlordContext(
    userId: string,
    intent: AssistantIntent,
    limits: Record<string, number>,
    secondaryIntents?: AssistantIntent[],
  ): Promise<AssistantContextRecord[]>;
  fetchAdminContext(
    intent: AssistantIntent,
    limits: Record<string, number>,
    secondaryIntents?: AssistantIntent[],
  ): Promise<AssistantContextRecord[]>;
}

const TENANT_ACTIVE_CONTRACT_STATUSES: readonly string[] = [
  CONTRACT_STATUS.ACTIVE,
  CONTRACT_STATUS.LIQUIDATING,
];

const OPEN_REPAIR_STATUSES: readonly string[] = [
  REPAIR_TICKET_STATUS.OPEN,
  REPAIR_TICKET_STATUS.IN_PROGRESS,
  REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
];

const CONTRACT_ORDER_BY = [{ activatedAt: 'desc' as const }, { startDate: 'desc' as const }];
const MAX_TENANT_CONTRACT_SCOPE_SCAN = 30;

const CONTRACT_SELECT = {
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
    select: {
      id: true,
      roomCode: true,
      property: {
        select: {
          id: true,
          name: true,
          address: true,
        },
      },
    },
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

const INVOICE_SELECT = {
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
        select: {
          id: true,
          roomCode: true,
          property: {
            select: {
              id: true,
              name: true,
            },
          },
        },
      },
    },
  },
} as const;

const PAYMENT_PROOF_SELECT = {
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
      contract: {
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
      },
    },
  },
} as const;

const RENEWAL_SELECT = {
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
  contract: {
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
  },
} as const;

const TERMINATION_SELECT = {
  id: true,
  contractId: true,
  requestedById: true,
  noticeDate: true,
  plannedMoveout: true,
  reason: true,
  isShortNotice: true,
  status: true,
  createdAt: true,
  contract: {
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
  },
} as const;

const LIQUIDATION_SELECT = {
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
  contract: {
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
  },
} as const;

const REPAIR_TICKET_SELECT = {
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

const COMPLAINT_SELECT = {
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

const VIEWING_APPOINTMENT_SELECT = {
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
    select: {
      id: true,
      roomCode: true,
      property: {
        select: {
          id: true,
          name: true,
          address: true,
        },
      },
    },
  },
  selectedSlot: {
    select: {
      startAt: true,
    },
  },
} as const;

const RENTAL_REQUEST_SELECT = {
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
    select: {
      id: true,
      roomCode: true,
      property: {
        select: {
          id: true,
          name: true,
          address: true,
        },
      },
    },
  },
} as const;

const PROPERTY_SELECT = {
  id: true,
  landlordId: true,
  name: true,
  address: true,
  houseRules: true,
  status: true,
  createdAt: true,
} as const;

const ROOM_SELECT = {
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

const LANDLORD_APPLICATION_SELECT = {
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

const AUDIT_LOG_SELECT = {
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
  if (value instanceof Date) {
    return value.toISOString();
  }
  return String(value);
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
  const year = date.getUTCFullYear();
  return `tháng ${month}/${year}`;
}

function resolveIntentQuota(
  intent: AssistantIntent,
  limits: Record<string, number>,
  isPrimary: boolean,
): number {
  const configured = limits[intent];
  if (typeof configured === 'number' && Number.isFinite(configured) && configured > 0) {
    return Math.min(AI_LIMITS.MAX_CONTEXT_RECORDS, Math.floor(configured));
  }
  return isPrimary ? AI_LIMITS.MAX_CONTEXT_RECORDS : 3;
}

function buildOrderedIntents(
  primary: AssistantIntent,
  secondaryIntents?: AssistantIntent[],
): AssistantIntent[] {
  const result: AssistantIntent[] = [];
  const seen = new Set<AssistantIntent>();
  for (const candidate of [primary, ...(secondaryIntents ?? [])]) {
    if (candidate === 'GREETING_OR_HELP' || seen.has(candidate)) {
      continue;
    }
    seen.add(candidate);
    result.push(candidate);
  }
  return result;
}

function interleaveGroups(groups: AssistantContextRecord[][], limit: number): AssistantContextRecord[] {
  const collected: AssistantContextRecord[] = [];
  const seen = new Set<string>();
  const maxLen = groups.reduce((max, group) => Math.max(max, group.length), 0);

  for (let i = 0; i < maxLen && collected.length < limit; i += 1) {
    for (const group of groups) {
      if (i >= group.length) {
        continue;
      }
      const item = group[i];
      const key = `${item.type}:${item.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      collected.push(item);
      if (collected.length >= limit) {
        break;
      }
    }
  }
  return collected;
}

function mergeIntentBatches(
  batches: AssistantContextRecord[][],
  maxTotal = AI_LIMITS.MAX_CONTEXT_RECORDS,
): AssistantContextRecord[] {
  const merged: AssistantContextRecord[] = [];
  const seen = new Set<string>();

  for (const batch of batches) {
    for (const record of batch) {
      const key = `${record.type}:${record.id}`;
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      merged.push(record);
      if (merged.length >= maxTotal) {
        return merged;
      }
    }
  }
  return merged;
}

function mapContractRecord(contract: any): AssistantContextRecord {
  const roomCode = contract.room?.roomCode ?? 'N/A';
  const propertyName = contract.room?.property?.name ?? 'Khu trọ';
  return {
    type: 'CONTRACT',
    id: contract.id,
    label: `Hợp đồng phòng ${roomCode} - ${propertyName}`,
    data: {
      id: contract.id,
      roomId: contract.roomId,
      roomCode,
      propertyName,
      propertyAddress: contract.room?.property?.address ?? null,
      status: contract.status,
      startDate: toIsoDate(contract.startDate),
      endDate: toIsoDate(contract.endDate),
      activatedAt: toIsoDate(contract.activatedAt),
      pendingMoveout: Boolean(contract.pendingMoveout),
      rentSnapshot: toNum(contract.rentSnapshot),
      depositSnapshot: toNum(contract.depositSnapshot),
      electricityRate: toNum(contract.electricityRate),
      waterRate: toNum(contract.waterRate),
      depositCarried: toNum(contract.depositCarried),
      residents: Array.isArray(contract.contractResidents)
        ? contract.contractResidents.map((r: any) => ({
            userId: r.userId,
            fullName: r.user?.fullName ?? null,
            joinedAt: toIsoDate(r.joinedAt),
          }))
        : [],
    },
  };
}

function mapInvoiceRecord(invoice: any): AssistantContextRecord {
  const roomCode = invoice.contract?.room?.roomCode ?? 'N/A';
  return {
    type: 'INVOICE',
    id: invoice.id,
    label: `Hóa đơn ${formatMonthLabel(invoice.billingMonth)} - Phòng ${roomCode}`,
    data: {
      id: invoice.id,
      contractId: invoice.contractId,
      roomCode,
      propertyName: invoice.contract?.room?.property?.name ?? null,
      invoiceType: invoice.invoiceType,
      billingMonth: toIsoDate(invoice.billingMonth),
      status: invoice.status,
      baseAmount: toNum(invoice.baseAmount),
      oldDebt: toNum(invoice.oldDebt),
      lateFee: toNum(invoice.lateFee),
      totalAmount: toNum(invoice.totalAmount),
      paidAmount: toNum(invoice.paidAmount),
      isWaterEstimated: Boolean(invoice.isWaterEstimated),
      dueAt: toIsoDate(invoice.dueAt),
      issuedAt: toIsoDate(invoice.issuedAt),
      paidAt: toIsoDate(invoice.paidAt),
    },
  };
}

function mapPaymentProofRecord(proof: any): AssistantContextRecord {
  const roomCode = proof.invoice?.contract?.room?.roomCode ?? 'N/A';
  return {
    type: 'PAYMENT_PROOF',
    id: proof.id,
    label: `Chứng từ thanh toán ${formatMonthLabel(proof.invoice?.billingMonth)} - Phòng ${roomCode}`,
    data: {
      id: proof.id,
      invoiceId: proof.invoiceId,
      roomCode,
      propertyName: proof.invoice?.contract?.room?.property?.name ?? null,
      amountReported: toNum(proof.amountReported),
      confirmedAmount: toNum(proof.confirmedAmount),
      status: proof.status,
      submittedAt: toIsoDate(proof.submittedAt),
      reviewedAt: toIsoDate(proof.reviewedAt),
      rejectionReason: proof.rejectionReason ?? null,
    },
  };
}

function mapRenewalRecord(renewal: any): AssistantContextRecord {
  const roomCode = renewal.contract?.room?.roomCode ?? 'N/A';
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
      note: renewal.note ?? null,
      responseNote: renewal.responseNote ?? null,
      createdAt: toIsoDate(renewal.createdAt),
    },
  };
}

function mapTerminationRecord(notice: any): AssistantContextRecord {
  const roomCode = notice.contract?.room?.roomCode ?? 'N/A';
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
      isShortNotice: Boolean(notice.isShortNotice),
      reason: notice.reason ?? null,
    },
  };
}

function mapLiquidationRecord(liq: any): AssistantContextRecord {
  const roomCode = liq.contract?.room?.roomCode ?? 'N/A';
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
      unilateralReason: liq.unilateralReason ?? null,
      disputeReason: liq.disputeReason ?? null,
      finalizedAt: toIsoDate(liq.finalizedAt),
    },
  };
}

function mapRepairTicketRecord(ticket: any): AssistantContextRecord {
  const roomCode = ticket.room?.roomCode ?? 'Khu vực chung';
  return {
    type: 'REPAIR_TICKET',
    id: ticket.id,
    label: `Sự cố "${ticket.title}" - ${roomCode}`,
    data: {
      id: ticket.id,
      propertyId: ticket.propertyId,
      propertyName: ticket.property?.name ?? null,
      propertyAddress: ticket.property?.address ?? null,
      roomId: ticket.roomId ?? null,
      roomCode: ticket.room?.roomCode ?? null,
      title: ticket.title,
      description: ticket.description,
      priority: ticket.priority,
      status: ticket.status,
      resolutionPlan: ticket.resolutionPlan ?? null,
      repairCost: toNum(ticket.repairCost),
      costBearer: ticket.costBearer ?? null,
      scheduledAt: toIsoDate(ticket.scheduledAt),
      completedAt: toIsoDate(ticket.completedAt),
      closedAt: toIsoDate(ticket.closedAt),
      createdAt: toIsoDate(ticket.createdAt),
    },
  };
}

function mapComplaintRecord(complaint: any): AssistantContextRecord {
  return {
    type: 'COMPLAINT',
    id: complaint.id,
    label: `Khiếu nại: ${complaint.subject}`,
    data: {
      id: complaint.id,
      subject: complaint.subject,
      reason: complaint.reason,
      status: complaint.status,
      description: complaint.description ?? null,
      evidenceRequestMessage: complaint.evidenceRequestMessage ?? null,
      evidenceNote: complaint.evidenceNote ?? null,
      resolution: complaint.resolution ?? null,
      roomCode: complaint.targetRoom?.roomCode ?? null,
      propertyName: complaint.targetRoom?.property?.name ?? null,
      createdAt: toIsoDate(complaint.createdAt),
      updatedAt: toIsoDate(complaint.updatedAt),
    },
  };
}

function mapViewingRecord(appointment: any): AssistantContextRecord {
  const roomCode = appointment.room?.roomCode ?? 'N/A';
  return {
    type: 'VIEWING_APPOINTMENT',
    id: appointment.id,
    label: `Lịch hẹn xem phòng ${roomCode}`,
    data: {
      id: appointment.id,
      roomId: appointment.roomId,
      roomCode,
      propertyName: appointment.room?.property?.name ?? null,
      propertyAddress: appointment.room?.property?.address ?? null,
      status: appointment.status,
      selectedStartAt: toIsoDate(appointment.selectedSlot?.startAt),
      note: appointment.note ?? null,
      rejectionReason: appointment.rejectionReason ?? null,
      cancellationReason: appointment.cancellationReason ?? null,
      createdAt: toIsoDate(appointment.createdAt),
    },
  };
}

function mapRentalRequestRecord(req: any): AssistantContextRecord {
  const roomCode = req.room?.roomCode ?? 'N/A';
  return {
    type: 'RENTAL_REQUEST',
    id: req.id,
    label: `Yêu cầu thuê phòng ${roomCode}`,
    data: {
      id: req.id,
      roomId: req.roomId,
      roomCode,
      propertyName: req.room?.property?.name ?? null,
      propertyAddress: req.room?.property?.address ?? null,
      status: req.status,
      desiredStartDate: toIsoDate(req.desiredStartDate),
      durationMonths: req.durationMonths ?? null,
      message: req.message ?? null,
      rejectionReason: req.rejectionReason ?? null,
      reviewedAt: toIsoDate(req.reviewedAt),
      createdAt: toIsoDate(req.createdAt),
    },
  };
}

function mapPropertyRecord(property: any): AssistantContextRecord {
  return {
    type: 'PROPERTY',
    id: property.id,
    label: `Khu trọ ${property.name}`,
    data: {
      id: property.id,
      name: property.name,
      address: property.address,
      houseRules: property.houseRules ?? null,
      status: property.status,
      createdAt: toIsoDate(property.createdAt),
    },
  };
}

function mapRoomRecord(room: any): AssistantContextRecord {
  const propertyName = room.property?.name ?? 'Khu trọ';
  return {
    type: 'ROOM',
    id: room.id,
    label: `Phòng ${room.roomCode} - ${propertyName}`,
    data: {
      id: room.id,
      propertyId: room.propertyId,
      propertyName,
      propertyAddress: room.property?.address ?? null,
      roomCode: room.roomCode,
      floor: room.floor ?? null,
      areaM2: toNum(room.areaM2),
      maxOccupants: room.maxOccupants,
      monthlyRent: toNum(room.monthlyRent),
      depositRequired: toNum(room.depositRequired),
      electricityRate: toNum(room.electricityRate),
      waterRate: toNum(room.waterRate),
      occupancyStatus: room.occupancyStatus,
      visibilityStatus: room.visibilityStatus,
      isArchived: Boolean(room.isArchived),
      adminLocked: Boolean(room.adminLocked),
    },
  };
}

function mapLandlordAppRecord(app: any): AssistantContextRecord {
  return {
    type: 'LANDLORD_APPLICATION',
    id: app.id,
    label: `Đơn đăng ký chủ trọ - ${app.user?.fullName ?? 'Ứng viên'}`,
    data: {
      id: app.id,
      userId: app.userId,
      applicantName: app.user?.fullName ?? null,
      status: app.status,
      rejectionReason: app.rejectionReason ?? null,
      submittedAt: toIsoDate(app.submittedAt),
      reviewedAt: toIsoDate(app.reviewedAt),
    },
  };
}

function mapAuditLogRecord(log: any): AssistantContextRecord {
  return {
    type: 'AUDIT_LOG',
    id: log.id,
    label: `Nhật ký ${log.action} (${log.entityType})`,
    data: {
      id: log.id,
      entityType: log.entityType,
      entityId: log.entityId,
      action: log.action,
      actorName: log.actor?.fullName ?? null,
      actorRole: log.actor?.role ?? null,
      oldData: sanitizePiiDeep(log.oldData ?? null),
      newData: sanitizePiiDeep(log.newData ?? null),
      createdAt: toIsoDate(log.createdAt),
    },
  };
}

/**
 * Tạo AssistantRepository với Prisma Client inject (mặc định dùng Prisma Singleton).
 */
export function createAssistantRepository(db: AssistantPrismaClient = prisma): AssistantRepositoryPort {
  async function loadTenantContracts(userId: string) {
    return db.contract.findMany({
      where: {
        OR: [
          { tenantId: userId },
          { contractResidents: { some: { userId, leftAt: null } } },
        ],
      },
      orderBy: CONTRACT_ORDER_BY,
      take: MAX_TENANT_CONTRACT_SCOPE_SCAN,
      select: CONTRACT_SELECT,
    });
  }

  async function fetchTenantIntentBatch(
    userId: string,
    intent: AssistantIntent,
    quota: number,
    scope: {
      contracts: any[];
      contractIds: string[];
      activeRoomIds: string[];
      activePropertyIds: string[];
    },
  ): Promise<AssistantContextRecord[]> {
    const { contracts, contractIds, activeRoomIds, activePropertyIds } = scope;

    if (intent === 'ROOM_SEARCH') {
      const rooms = await db.room.findMany({
        where: PUBLIC_ROOM_VISIBILITY_WHERE,
        orderBy: [{ createdAt: 'desc' }],
        take: quota,
        select: ROOM_SELECT,
      });
      return rooms.map(mapRoomRecord);
    }

    if (intent === 'BILLING_INVOICE') {
      if (contractIds.length === 0) {
        return [];
      }
      const invoices = await db.invoice.findMany({
        where: { contractId: { in: contractIds } },
        orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
        take: quota,
        select: INVOICE_SELECT,
      });
      const invoiceRecords = invoices.map(mapInvoiceRecord);
      const remaining = Math.max(0, quota - invoiceRecords.length);
      const contractRecords =
        remaining > 0 ? contracts.slice(0, Math.min(2, remaining)).map(mapContractRecord) : [];
      return [...invoiceRecords, ...contractRecords].slice(0, quota);
    }

    if (intent === 'CONTRACT_LIFECYCLE') {
      if (contractIds.length === 0) {
        return [];
      }
      const [renewals, terminations, liquidations] = await Promise.all([
        db.renewalRequest.findMany({
          where: { contractId: { in: contractIds } },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: RENEWAL_SELECT,
        }),
        db.terminationNotice.findMany({
          where: { contractId: { in: contractIds } },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: TERMINATION_SELECT,
        }),
        db.liquidation.findMany({
          where: { contractId: { in: contractIds } },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: LIQUIDATION_SELECT,
        }),
      ]);
      return interleaveGroups(
        [
          contracts.map(mapContractRecord),
          renewals.map(mapRenewalRecord),
          terminations.map(mapTerminationRecord),
          liquidations.map(mapLiquidationRecord),
        ],
        quota,
      );
    }

    if (intent === 'REPAIR_COMPLAINT') {
      const repairOrConditions: Array<Record<string, unknown>> = [{ createdById: userId }];
      if (activeRoomIds.length > 0) {
        repairOrConditions.push({ roomId: { in: activeRoomIds } });
      }
      if (activePropertyIds.length > 0) {
        repairOrConditions.push({ roomId: null, propertyId: { in: activePropertyIds } });
      }

      const complaintOrConditions: Array<Record<string, unknown>> = [{ reporterId: userId }];
      if (contractIds.length > 0) {
        complaintOrConditions.push({ contractId: { in: contractIds } });
      }

      const [tickets, complaints] = await Promise.all([
        db.repairTicket.findMany({
          where: { OR: repairOrConditions },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: REPAIR_TICKET_SELECT,
        }),
        db.complaint.findMany({
          where: { OR: complaintOrConditions },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: COMPLAINT_SELECT,
        }),
      ]);

      return interleaveGroups(
        [tickets.map(mapRepairTicketRecord), complaints.map(mapComplaintRecord)],
        quota,
      );
    }

    if (intent === 'VIEWING_RENTAL') {
      const [appointments, rentalRequests] = await Promise.all([
        db.viewingAppointment.findMany({
          where: { tenantId: userId },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: VIEWING_APPOINTMENT_SELECT,
        }),
        db.rentalRequest.findMany({
          where: { tenantId: userId },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: RENTAL_REQUEST_SELECT,
        }),
      ]);

      return interleaveGroups(
        [appointments.map(mapViewingRecord), rentalRequests.map(mapRentalRequestRecord)],
        quota,
      );
    }

    // GENERAL fallback cho TENANT
    const [invoices, tickets, complaints, appointments, rentalRequests] = await Promise.all([
      contractIds.length > 0
        ? db.invoice.findMany({
            where: { contractId: { in: contractIds } },
            orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
            take: 3,
            select: INVOICE_SELECT,
          })
        : Promise.resolve([]),
      db.repairTicket.findMany({
        where: {
          OR: [
            { createdById: userId },
            ...(activeRoomIds.length > 0 ? [{ roomId: { in: activeRoomIds } }] : []),
            ...(activePropertyIds.length > 0
              ? [{ roomId: null, propertyId: { in: activePropertyIds } }]
              : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: REPAIR_TICKET_SELECT,
      }),
      db.complaint.findMany({
        where: {
          OR: [
            { reporterId: userId },
            ...(contractIds.length > 0 ? [{ contractId: { in: contractIds } }] : []),
          ],
        },
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: COMPLAINT_SELECT,
      }),
      db.viewingAppointment.findMany({
        where: { tenantId: userId },
        orderBy: { createdAt: 'desc' },
        take: 2,
        select: VIEWING_APPOINTMENT_SELECT,
      }),
      db.rentalRequest.findMany({
        where: { tenantId: userId },
        orderBy: { createdAt: 'desc' },
        take: 2,
        select: RENTAL_REQUEST_SELECT,
      }),
    ]);

    return interleaveGroups(
      [
        contracts.slice(0, 3).map(mapContractRecord),
        invoices.map(mapInvoiceRecord),
        tickets.map(mapRepairTicketRecord),
        complaints.map(mapComplaintRecord),
        appointments.map(mapViewingRecord),
        rentalRequests.map(mapRentalRequestRecord),
      ],
      quota,
    );
  }

  async function fetchLandlordIntentBatch(
    userId: string,
    intent: AssistantIntent,
    quota: number,
  ): Promise<AssistantContextRecord[]> {
    const landlordPropertyScope = { landlordId: userId };
    const landlordRoomScope = { property: landlordPropertyScope };
    const landlordContractScope = { room: landlordRoomScope };

    if (intent === 'PROPERTY_ROOM') {
      const [properties, rooms] = await Promise.all([
        db.property.findMany({
          where: landlordPropertyScope,
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: PROPERTY_SELECT,
        }),
        db.room.findMany({
          where: landlordRoomScope,
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: ROOM_SELECT,
        }),
      ]);
      return interleaveGroups(
        [properties.map(mapPropertyRecord), rooms.map(mapRoomRecord)],
        quota,
      );
    }

    if (intent === 'BILLING_VERIFICATION') {
      const [proofs, invoices] = await Promise.all([
        db.invoicePaymentProof.findMany({
          where: {
            status: PAYMENT_PROOF_STATUS.PENDING,
            invoice: { contract: landlordContractScope },
          },
          orderBy: { submittedAt: 'desc' },
          take: quota,
          select: PAYMENT_PROOF_SELECT,
        }),
        db.invoice.findMany({
          where: { contract: landlordContractScope },
          orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
          take: quota,
          select: INVOICE_SELECT,
        }),
      ]);
      return interleaveGroups(
        [proofs.map(mapPaymentProofRecord), invoices.map(mapInvoiceRecord)],
        quota,
      );
    }

    if (intent === 'CONTRACT_LIFECYCLE') {
      const [contracts, renewals, terminations, liquidations] = await Promise.all([
        db.contract.findMany({
          where: landlordContractScope,
          orderBy: CONTRACT_ORDER_BY,
          take: quota,
          select: CONTRACT_SELECT,
        }),
        db.renewalRequest.findMany({
          where: { contract: landlordContractScope },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: RENEWAL_SELECT,
        }),
        db.terminationNotice.findMany({
          where: { contract: landlordContractScope },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: TERMINATION_SELECT,
        }),
        db.liquidation.findMany({
          where: { contract: landlordContractScope },
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: LIQUIDATION_SELECT,
        }),
      ]);
      return interleaveGroups(
        [
          contracts.map(mapContractRecord),
          renewals.map(mapRenewalRecord),
          terminations.map(mapTerminationRecord),
          liquidations.map(mapLiquidationRecord),
        ],
        quota,
      );
    }

    if (intent === 'REPAIR_TICKET') {
      const tickets = await db.repairTicket.findMany({
        where: landlordRoomScope,
        orderBy: { createdAt: 'desc' },
        take: quota,
        select: REPAIR_TICKET_SELECT,
      });
      return tickets.map(mapRepairTicketRecord);
    }

    // GENERAL fallback cho LANDLORD
    const [properties, rooms, proofs, invoices, contracts, tickets] = await Promise.all([
      db.property.findMany({
        where: landlordPropertyScope,
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: PROPERTY_SELECT,
      }),
      db.room.findMany({
        where: landlordRoomScope,
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: ROOM_SELECT,
      }),
      db.invoicePaymentProof.findMany({
        where: {
          status: PAYMENT_PROOF_STATUS.PENDING,
          invoice: { contract: landlordContractScope },
        },
        orderBy: { submittedAt: 'desc' },
        take: 3,
        select: PAYMENT_PROOF_SELECT,
      }),
      db.invoice.findMany({
        where: { contract: landlordContractScope },
        orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
        take: 3,
        select: INVOICE_SELECT,
      }),
      db.contract.findMany({
        where: landlordContractScope,
        orderBy: CONTRACT_ORDER_BY,
        take: 3,
        select: CONTRACT_SELECT,
      }),
      db.repairTicket.findMany({
        where: landlordRoomScope,
        orderBy: { createdAt: 'desc' },
        take: 3,
        select: REPAIR_TICKET_SELECT,
      }),
    ]);

    return interleaveGroups(
      [
        properties.map(mapPropertyRecord),
        rooms.map(mapRoomRecord),
        proofs.map(mapPaymentProofRecord),
        invoices.map(mapInvoiceRecord),
        contracts.map(mapContractRecord),
        tickets.map(mapRepairTicketRecord),
      ],
      quota,
    );
  }

  async function fetchAdminPlatformStatsRecord(): Promise<AssistantContextRecord> {
    const [
      totalUsers,
      activeTenants,
      approvedLandlords,
      lockedUsers,
      totalProperties,
      totalRooms,
      vacantRooms,
      rentedRooms,
      pendingLandlordVerifications,
      openComplaints,
      openRepairTickets,
    ] = await Promise.all([
      db.user.count({}),
      db.user.count({ where: { role: 'TENANT', accountStatus: 'ACTIVE' } }),
      db.user.count({ where: { role: 'LANDLORD', accountStatus: 'ACTIVE' } }),
      db.user.count({ where: { accountStatus: 'LOCKED' } }),
      db.property.count({ where: { status: 'ACTIVE' } }),
      db.room.count({ where: { isArchived: false, property: { status: 'ACTIVE' } } }),
      db.room.count({
        where: { isArchived: false, occupancyStatus: 'VACANT', property: { status: 'ACTIVE' } },
      }),
      db.room.count({
        where: { isArchived: false, occupancyStatus: 'RENTED', property: { status: 'ACTIVE' } },
      }),
      db.landlordApplication.count({
        where: { status: LANDLORD_APPLICATION_STATUS.PENDING },
      }),
      db.complaint.count({
        where: { status: { in: [...OPEN_COMPLAINT_STATUSES] } },
      }),
      db.repairTicket.count({
        where: { status: { in: [...OPEN_REPAIR_STATUSES] } },
      }),
    ]);

    return {
      type: 'PLATFORM_STATS',
      id: 'platform-overview',
      label: 'Thống kê tổng quan vận hành nền tảng',
      data: {
        totalUsers,
        activeTenants,
        approvedLandlords,
        lockedUsers,
        totalProperties,
        totalRooms,
        vacantRooms,
        rentedRooms,
        pendingLandlordVerifications,
        openComplaints,
        openRepairTickets,
      },
    };
  }

  async function fetchAdminComplaintsAndAudits(quota: number): Promise<AssistantContextRecord[]> {
    const complaints = await db.complaint.findMany({
      where: { status: { in: [...OPEN_COMPLAINT_STATUSES] } },
      orderBy: { createdAt: 'desc' },
      take: quota,
      select: COMPLAINT_SELECT,
    });

    const openComplaintIds = complaints.map((c) => c.id);
    const auditLogs =
      openComplaintIds.length > 0
        ? await db.auditLog.findMany({
            where: {
              entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
              entityId: { in: openComplaintIds },
            },
            orderBy: { createdAt: 'desc' },
            take: quota,
            select: AUDIT_LOG_SELECT,
          })
        : [];

    return interleaveGroups(
      [complaints.map(mapComplaintRecord), auditLogs.map(mapAuditLogRecord)],
      quota,
    );
  }

  async function fetchAdminIntentBatch(
    intent: AssistantIntent,
    quota: number,
  ): Promise<AssistantContextRecord[]> {
    if (intent === 'PLATFORM_STATS') {
      const statsRecord = await fetchAdminPlatformStatsRecord();
      return [statsRecord];
    }

    if (intent === 'LANDLORD_APPROVAL') {
      const apps = await db.landlordApplication.findMany({
        where: { status: LANDLORD_APPLICATION_STATUS.PENDING },
        orderBy: { submittedAt: 'desc' },
        take: quota,
        select: LANDLORD_APPLICATION_SELECT,
      });
      return apps.map(mapLandlordAppRecord);
    }

    if (intent === 'COMPLAINT_AUDIT') {
      return fetchAdminComplaintsAndAudits(quota);
    }

    // GENERAL fallback cho ADMIN
    const [statsRecord, apps, complaintAndAudit] = await Promise.all([
      fetchAdminPlatformStatsRecord(),
      db.landlordApplication.findMany({
        where: { status: LANDLORD_APPLICATION_STATUS.PENDING },
        orderBy: { submittedAt: 'desc' },
        take: 4,
        select: LANDLORD_APPLICATION_SELECT,
      }),
      fetchAdminComplaintsAndAudits(Math.max(4, quota - 5)),
    ]);

    return interleaveGroups(
      [[statsRecord], apps.map(mapLandlordAppRecord), complaintAndAudit],
      quota,
    );
  }

  return {
    async fetchTenantContext(userId, intent, limits, secondaryIntents) {
      const orderedIntents = buildOrderedIntents(intent, secondaryIntents);
      if (orderedIntents.length === 0) {
        return [];
      }

      const needsContractScope = orderedIntents.some((item) => item !== 'ROOM_SEARCH');
      const contracts = needsContractScope ? await loadTenantContracts(userId) : [];
      const activeContracts = contracts.filter((c) =>
        TENANT_ACTIVE_CONTRACT_STATUSES.includes(c.status),
      );
      const scope = {
        contracts,
        contractIds: contracts.map((c) => c.id),
        activeRoomIds: [...new Set(activeContracts.map((c) => c.roomId))],
        activePropertyIds: [
          ...new Set(
            activeContracts
              .map((c) => c.room?.property?.id)
              .filter((id): id is string => Boolean(id)),
          ),
        ],
      };

      const batches = await Promise.all(
        orderedIntents.map((item, idx) =>
          fetchTenantIntentBatch(userId, item, resolveIntentQuota(item, limits, idx === 0), scope),
        ),
      );
      return mergeIntentBatches(batches);
    },

    async fetchLandlordContext(userId, intent, limits, secondaryIntents) {
      const orderedIntents = buildOrderedIntents(intent, secondaryIntents);
      if (orderedIntents.length === 0) {
        return [];
      }

      const batches = await Promise.all(
        orderedIntents.map((item, idx) =>
          fetchLandlordIntentBatch(userId, item, resolveIntentQuota(item, limits, idx === 0)),
        ),
      );
      return mergeIntentBatches(batches);
    },

    async fetchAdminContext(intent, limits, secondaryIntents) {
      const orderedIntents = buildOrderedIntents(intent, secondaryIntents);
      if (orderedIntents.length === 0) {
        return [];
      }

      const batches = await Promise.all(
        orderedIntents.map((item, idx) =>
          fetchAdminIntentBatch(item, resolveIntentQuota(item, limits, idx === 0)),
        ),
      );
      return mergeIntentBatches(batches);
    },
  };
}

export const AssistantRepository: AssistantRepositoryPort = createAssistantRepository(prisma);
