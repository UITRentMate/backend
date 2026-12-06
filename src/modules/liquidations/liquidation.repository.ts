import type { Prisma } from '@prisma/client';

import { OPEN_DEBT_INVOICE_STATUSES } from '../../common/constants/billing.constants';
import { OPEN_COMPLAINT_STATUSES } from '../../common/constants/admin-complaint.constants';
import { TERMINATION_NOTICE_STATUS } from '../../common/constants/contract-lifecycle.constants';
import { prisma } from '../../infrastructure/database/prisma';
import type { HoldActor } from '../contracts/contract.repository';

export type TerminationNoticeRow = NonNullable<Awaited<ReturnType<typeof findTerminationNoticeById>>>;
export type LiquidationRow = NonNullable<Awaited<ReturnType<typeof findLiquidationById>>>;

export function findTerminationNoticeById(id: string) {
  return prisma.terminationNotice.findUnique({ where: { id } });
}

export function findLiquidationById(id: string) {
  return prisma.liquidation.findUnique({ where: { id } });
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
      invoices: {
        where: { status: { in: [...OPEN_DEBT_INVOICE_STATUSES] } },
        select: { id: true, status: true, totalAmount: true, paidAmount: true, lateFee: true, dueAt: true },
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

export function findUnbilledTenantRepairTickets(tx: Prisma.TransactionClient, roomId: string) {
  return tx.repairTicket.findMany({
    where: {
      roomId,
      costBearer: 'TENANT',
      billedInvoiceId: null,
      repairCost: { gt: 0 },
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

export function hasOpenComplaintForContract(
  contractId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.complaint
    .findFirst({
      where: {
        contractId,
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
      },
      select: { id: true },
    })
    .then((row) => row !== null);
}

export function findLiquidationByContractId(contractId: string) {
  return prisma.liquidation.findUnique({ where: { contractId } });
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

export function closeContractAndReleaseRoom(
  tx: Prisma.TransactionClient,
  contractId: string,
  roomId: string,
  targetRoomStatus: string,
  now: Date,
) {
  return Promise.all([
    tx.contract.update({
      where: { id: contractId },
      data: { status: 'TERMINATED', pendingMoveout: false },
    }),
    tx.contractResident.updateMany({
      where: { contractId, leftAt: null },
      data: { leftAt: now },
    }),
    tx.room.update({
      where: { id: roomId },
      data: { occupancyStatus: targetRoomStatus },
    }),
  ]);
}
