import { Prisma } from '@prisma/client';

import { INVOICE_STATUS, INVOICE_TYPE, OPEN_DEBT_INVOICE_STATUSES } from '../../common/constants/billing.constants';
import {
  AUDIT_ACTION, AUDIT_ENTITY_TYPE, OPEN_COMPLAINT_STATUSES,
} from '../../common/constants/admin-complaint.constants';
import {
  ACTIVE_TERMINATION_NOTICE_STATUSES, LIQUIDATION_STATUS, TERMINATION_NOTICE_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS, REPAIR_TICKET_STATUS } from '../../common/constants/phase3-status';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { computeEffectiveLateFee, getStartOfVietnamDay } from '../../common/utils/billing.util';
import { unlockGroupByRentalRequestId } from '../../common/utils/roommate-group-lock.util';
import { prisma } from '../../infrastructure/database/prisma';
import type { HoldActor } from '../contracts/contract.repository';

export type TerminationNoticeRow = NonNullable<Awaited<ReturnType<typeof findTerminationNoticeById>>>;
export type LiquidationRow = NonNullable<Awaited<ReturnType<typeof findLiquidationById>>>;

export function findTerminationNoticeById(id: string) {
  return prisma.terminationNotice.findUnique({ where: { id } });
}

export function findLiquidationById(id: string) {
  return prisma.liquidation.findUnique({
    where: { id },
    include: {
      invoice: { include: { items: true } },
    },
  });
}

export function findContractScopeWithCoResident(contractId: string, actor: HoldActor) {
  return prisma.contract.findFirst({
    where: {
      id: contractId,
      ...(actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : {
            OR: [
              { tenantId: actor.id },
              { contractResidents: { some: { userId: actor.id, leftAt: null } } },
            ],
          }),
    },
    select: { id: true, roomId: true },
  });
}

export function findContractForLiquidationEvidence(contractId: string, actor: HoldActor) {
  return prisma.contract.findFirst({
    where: {
      id: contractId,
      ...(actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : { tenantId: actor.id }),
    },
    select: { id: true, status: true },
  });
}

export function findTerminationNotices(contractId: string) {
  return prisma.terminationNotice.findMany({
    where: { contractId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export function findContractForTerminationTx(tx: Prisma.TransactionClient, contractId: string) {
  return tx.contract.findUnique({
    where: { id: contractId },
    include: {
      room: { select: { id: true, property: { select: { landlordId: true } } } },
      handoverRecord: true,
      contractServiceFees: { select: { feeName: true, monthlyAmount: true } },
      contractResidents: { select: { userId: true } },
      terminationNotices: {
        where: { status: { in: [...ACTIVE_TERMINATION_NOTICE_STATUSES] } },
        select: { id: true },
        take: 1,
      },
      invoices: {
        where: { status: { not: INVOICE_STATUS.CANCELLED } },
        select: {
          id: true,
          invoiceType: true,
          billingMonth: true,
          status: true,
          totalAmount: true,
          paidAmount: true,
          lateFee: true,
          dueAt: true,
        },
      },
      liquidation: true,
    },
  });
}

export function createTerminationNotice(
  tx: Prisma.TransactionClient,
  data: {
    contractId: string;
    requestedById: string;
    noticeDate: Date;
    plannedMoveout: Date;
    reason: string | null;
    isShortNotice: boolean;
  },
) {
  return tx.terminationNotice.create({
    data: { ...data, status: TERMINATION_NOTICE_STATUS.PENDING },
  });
}

export function findUnbilledTenantRepairTickets(
  tx: Prisma.TransactionClient,
  roomId: string,
  existingInvoiceId?: string,
  contractStartedAt?: Date | null,
) {
  return tx.repairTicket.findMany({
    where: {
      roomId,
      costBearer: 'TENANT',
      status: REPAIR_TICKET_STATUS.CLOSED,
      repairCost: { gt: 0 },
      ...(contractStartedAt ? { createdAt: { gte: contractStartedAt } } : {}),
      ...(existingInvoiceId
        ? { OR: [{ billedInvoiceId: null }, { billedInvoiceId: existingInvoiceId }] }
        : { billedInvoiceId: null }),
    },
    select: { id: true, title: true, repairCost: true },
  });
}

export function markRepairTicketsBilled(tx: Prisma.TransactionClient, ticketIds: string[], invoiceId: string) {
  if (ticketIds.length === 0) return Promise.resolve({ count: 0 });
  return tx.repairTicket.updateMany({
    where: { id: { in: ticketIds } },
    data: { billedInvoiceId: invoiceId },
  });
}

export function findLiquidationByContractId(contractId: string) {
  return prisma.liquidation.findUnique({
    where: { contractId },
    include: { invoice: { include: { items: true } } },
  });
}

export function findLiquidationScopeForActor(liquidationId: string, actor: HoldActor) {
  return prisma.liquidation.findFirst({
    where: {
      id: liquidationId,
      contract: actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : { tenantId: actor.id },
    },
    select: { id: true, contractId: true, contract: { select: { roomId: true, tenantId: true } } },
  });
}

export function findLiquidationForActorTx(
  tx: Prisma.TransactionClient,
  liquidationId: string,
  actor: HoldActor,
) {
  return tx.liquidation.findFirst({
    where: {
      id: liquidationId,
      contract: actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : { tenantId: actor.id },
    },
    include: {
      contract: {
        include: {
          room: { select: { id: true, property: { select: { landlordId: true } } } },
          contractServiceFees: { select: { feeName: true, monthlyAmount: true } },
        },
      },
      invoice: true,
    },
  });
}

export async function closeContractAndReleaseRoom(
  tx: Prisma.TransactionClient,
  contractId: string,
  roomId: string,
  targetRoomStatus: string,
  now: Date,
  excludeInvoiceId?: string,
  closeOldInvoices = true,
  actorId?: string,
) {
  const existingContract = await tx.contract.findUnique({
    where: { id: contractId },
    select: { status: true, tenantId: true, rentalRequestId: true },
  });
  if (!existingContract) {
    return;
  }

  if (existingContract.status !== CONTRACT_STATUS.TERMINATED) {
    await tx.contract.update({
      where: { id: contractId },
      data: { status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false },
    });
    await tx.contractResident.updateMany({
      where: { contractId, leftAt: null },
      data: { leftAt: now },
    });
    await tx.room.update({
      where: { id: roomId },
      data: { occupancyStatus: targetRoomStatus },
    });
    await tx.terminationNotice.updateMany({
      where: { contractId, status: { in: [...ACTIVE_TERMINATION_NOTICE_STATUSES] } },
      data: { status: TERMINATION_NOTICE_STATUS.COMPLETED },
    });
    await unlockGroupByRentalRequestId(tx, existingContract.rentalRequestId);
  }

  if (closeOldInvoices) {
    // Đóng các hóa đơn cũ đã gộp vào oldDebt của bảng thanh lý để tránh thu trùng & kẹt hasBadDebt.
    const openOldInvoices = await tx.invoice.findMany({
      where: {
        contractId,
        ...(excludeInvoiceId ? { id: { not: excludeInvoiceId } } : {}),
        status: { in: [...OPEN_DEBT_INVOICE_STATUSES] },
      },
      select: { id: true, status: true, dueAt: true, totalAmount: true, lateFee: true },
    });
    for (const inv of openOldInvoices) {
      const effectiveLateFee = computeEffectiveLateFee({
        status: inv.status,
        dueAt: inv.dueAt,
        storedLateFee: inv.lateFee.toNumber(),
        atDate: now,
      });
      const effectiveLateFeeDecimal = new Prisma.Decimal(effectiveLateFee.toFixed(2));
      await tx.invoice.update({
        where: { id: inv.id },
        data: {
          status: INVOICE_STATUS.PAID,
          lateFee: effectiveLateFeeDecimal,
          paidAmount: inv.totalAmount.add(effectiveLateFeeDecimal),
          paidAt: now,
        },
      });
      await recordAuditLog(tx, {
        actorId: actorId ?? null,
        entityType: AUDIT_ENTITY_TYPE.INVOICE,
        entityId: inv.id,
        action: 'INVOICE_PAID',
        newData: {
          status: INVOICE_STATUS.PAID,
          closedByLiquidationContractId: contractId,
        },
      });
    }
    const remainingOverdue = await tx.invoice.count({
      where: {
        contract: { tenantId: existingContract.tenantId },
        OR: [
          { status: INVOICE_STATUS.OVERDUE },
          {
            status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
            dueAt: { lt: getStartOfVietnamDay(now) },
          },
        ],
      },
    });
    if (remainingOverdue === 0) {
      await tx.user.update({ where: { id: existingContract.tenantId }, data: { hasBadDebt: false } });
    }
  }
}

export async function cancelMergedOldInvoices(
  tx: Prisma.TransactionClient,
  contractId: string,
  excludeInvoiceId: string,
  actorId: string,
) {
  const openOldInvoices = await tx.invoice.findMany({
    where: {
      contractId,
      id: { not: excludeInvoiceId },
      status: { in: [...OPEN_DEBT_INVOICE_STATUSES] },
    },
    select: { id: true, status: true },
  });
  for (const inv of openOldInvoices) {
    await tx.invoice.update({
      where: { id: inv.id },
      data: { status: INVOICE_STATUS.CANCELLED },
    });
    await recordAuditLog(tx, {
      actorId,
      entityType: AUDIT_ENTITY_TYPE.INVOICE,
      entityId: inv.id,
      action: AUDIT_ACTION.INVOICE_CANCELLED,
      oldData: { status: inv.status },
      newData: {
        status: INVOICE_STATUS.CANCELLED,
        mergedIntoLiquidationInvoiceId: excludeInvoiceId,
      },
    });
  }
}

export async function findLatestMeterReadings(
  tx: Prisma.TransactionClient,
  contractIdOrIds: string | string[],
  excludeInvoiceId?: string,
) {
  const ids = Array.isArray(contractIdOrIds)
    ? Array.from(new Set(contractIdOrIds))
    : [contractIdOrIds];
  const baseWhere = {
    invoice: {
      contractId: { in: ids },
      status: { not: INVOICE_STATUS.CANCELLED },
    },
    ...(excludeInvoiceId ? { invoiceId: { not: excludeInvoiceId } } : {}),
  };

  type ReadingCandidate = {
    id: string;
    currentValue: Prisma.Decimal;
    recordedAt: Date;
    invoice: { billingMonth: Date | null };
  };

  const pickLatest = (rows: ReadingCandidate[]): number | null => {
    if (rows.length === 0) return null;
    const sorted = [...rows].sort((a, b) => {
      const aMonth = a.invoice.billingMonth ? a.invoice.billingMonth.getTime() : -Infinity;
      const bMonth = b.invoice.billingMonth ? b.invoice.billingMonth.getTime() : -Infinity;
      if (aMonth !== bMonth) return bMonth - aMonth;
      const timeDiff = b.recordedAt.getTime() - a.recordedAt.getTime();
      if (timeDiff !== 0) return timeDiff;
      return b.id.localeCompare(a.id);
    });
    return sorted[0].currentValue.toNumber();
  };

  const [elecRows, waterRows] = await Promise.all([
    tx.meterReading.findMany({
      where: { ...baseWhere, meterType: 'ELECTRICITY' },
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: {
        id: true,
        currentValue: true,
        recordedAt: true,
        invoice: { select: { billingMonth: true } },
      },
    }),
    tx.meterReading.findMany({
      where: { ...baseWhere, meterType: 'WATER' },
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
      take: 20,
      select: {
        id: true,
        currentValue: true,
        recordedAt: true,
        invoice: { select: { billingMonth: true } },
      },
    }),
  ]);

  return {
    electricity: pickLatest(elecRows),
    water: pickLatest(waterRows),
  };
}

export async function findAdminBadDebts(page: number, pageSize: number) {
  const skip = (page - 1) * pageSize;
  const startOfVnDay = getStartOfVietnamDay();
  const where = { hasBadDebt: true };
  const [totalItems, items] = await Promise.all([
    prisma.user.count({ where }),
    prisma.user.findMany({
      where,
      skip,
      take: pageSize,
      orderBy: { id: 'asc' },
      select: {
        id: true,
        fullName: true,
        email: true,
        phone: true,
        hasBadDebt: true,
        contracts: {
          where: {
            invoices: {
              some: {
                OR: [
                  { status: INVOICE_STATUS.OVERDUE },
                  {
                    invoiceType: INVOICE_TYPE.LIQUIDATION,
                    status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
                  },
                  {
                    status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
                    dueAt: { lt: startOfVnDay },
                  },
                ],
              },
            },
          },
          select: {
            id: true,
            roomId: true,
            invoices: {
              where: {
                OR: [
                  { status: INVOICE_STATUS.OVERDUE },
                  {
                    invoiceType: INVOICE_TYPE.LIQUIDATION,
                    status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
                  },
                  {
                    status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
                    dueAt: { lt: startOfVnDay },
                  },
                ],
              },
              select: {
                id: true,
                status: true,
                invoiceType: true,
                totalAmount: true,
                paidAmount: true,
                lateFee: true,
                dueAt: true,
              },
            },
          },
        },
      },
    }),
  ]);
  return { totalItems, items };
}

export function findOverdueRefundConfirmations(cutoff: Date, contractId?: string) {
  return prisma.liquidation.findMany({
    where: {
      ...(contractId ? { contractId } : {}),
      status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
      updatedAt: { lte: cutoff },
    },
    select: { id: true, contractId: true, contract: { select: { roomId: true, tenantId: true } } },
    take: contractId ? 1 : 100,
  });
}
