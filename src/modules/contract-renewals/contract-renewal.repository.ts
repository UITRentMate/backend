import type { Prisma } from '@prisma/client';

import { INVOICE_STATUS } from '../../common/constants/billing.constants';
import {
  ACTIVE_TERMINATION_NOTICE_STATUSES, CONTRACT_RENEWED_STATUS, RENEWAL_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import type { HoldActor } from '../contracts/contract.repository';

export type RenewalRequestRow = NonNullable<Awaited<ReturnType<typeof findRenewalById>>>;

export function findContractRoomForRenewal(
  contractId: string,
  actor: HoldActor,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.contract.findFirst({
    where: {
      id: contractId,
      ...(actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : { tenantId: actor.id }),
    },
    select: { roomId: true },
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
    select: { id: true },
  });
}

export function findRenewalHistory(contractId: string) {
  return prisma.renewalRequest.findMany({
    where: { contractId },
    include: {
      contract: {
        select: {
          renewedContracts: {
            select: { id: true },
            take: 1,
          },
        },
      },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
}

export function findRenewalById(id: string, client: Prisma.TransactionClient | typeof prisma = prisma) {
  return client.renewalRequest.findUnique({ where: { id } });
}

export function findContractForRenewalTx(tx: Prisma.TransactionClient, contractId: string, _now: Date) {
  return tx.contract.findUnique({
    where: { id: contractId },
    include: {
      room: {
        select: {
          id: true,
          adminLocked: true,
          isArchived: true,
          property: {
            select: {
              landlordId: true,
              status: true,
              landlord: { select: { accountStatus: true } },
            },
          },
        },
      },
      tenant: { select: { accountStatus: true } },
      contractServiceFees: { select: { feeName: true, monthlyAmount: true } },
      contractResidents: { where: { leftAt: null }, select: { userId: true, joinedAt: true } },
      terminationNotices: {
        where: { status: { in: [...ACTIVE_TERMINATION_NOTICE_STATUSES] } },
        select: { id: true },
        take: 1,
      },
      invoices: {
        where: {
          status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID, INVOICE_STATUS.OVERDUE] },
        },
        select: { id: true },
        take: 1,
      },
      renewalRequests: {
        where: { status: RENEWAL_STATUS.PENDING },
        select: { id: true },
        take: 1,
      },
    },
  });
}

export function createRenewalProposal(
  tx: Prisma.TransactionClient,
  data: {
    contractId: string;
    requestedById: string;
    proposedEndDate: Date;
    proposedRent: Prisma.Decimal | null;
    note: string | null;
  },
) {
  return tx.renewalRequest.create({
    data: {
      ...data,
      status: RENEWAL_STATUS.PENDING,
    },
  });
}

export function updateRenewalStatus(
  tx: Prisma.TransactionClient,
  id: string,
  data: Prisma.RenewalRequestUncheckedUpdateInput,
) {
  return tx.renewalRequest.update({ where: { id }, data });
}

export function markContractRenewed(tx: Prisma.TransactionClient, contractId: string) {
  return tx.contract.update({
    where: { id: contractId },
    data: { status: CONTRACT_RENEWED_STATUS },
  });
}

export function createRenewedActiveContract(
  tx: Prisma.TransactionClient,
  data: {
    roomId: string;
    tenantId: string;
    rentalRequestId: string | null;
    renewedFromId: string;
    startDate: Date;
    endDate: Date;
    rentSnapshot: Prisma.Decimal;
    depositSnapshot: Prisma.Decimal;
    depositCarried: Prisma.Decimal;
    electricityRate: Prisma.Decimal;
    waterRate: Prisma.Decimal;
    acceptedAt: Date;
    activatedAt: Date;
    serviceFees: Array<{ feeName: string; monthlyAmount: Prisma.Decimal }>;
    residents: Array<{ userId: string; joinedAt: Date }>;
  },
) {
  return tx.contract.create({
    data: {
      roomId: data.roomId,
      tenantId: data.tenantId,
      rentalRequestId: data.rentalRequestId,
      renewedFromId: data.renewedFromId,
      startDate: data.startDate,
      endDate: data.endDate,
      status: CONTRACT_STATUS.ACTIVE,
      rentSnapshot: data.rentSnapshot,
      depositSnapshot: data.depositSnapshot,
      depositCarried: data.depositCarried,
      electricityRate: data.electricityRate,
      waterRate: data.waterRate,
      acceptedAt: data.acceptedAt,
      activatedAt: data.activatedAt,
      contractServiceFees: { create: data.serviceFees },
      contractResidents: {
        create: data.residents.map(({ userId, joinedAt }) => ({ userId, joinedAt })),
      },
    },
    include: {
      contractServiceFees: { select: { feeName: true, monthlyAmount: true }, orderBy: [{ feeName: 'asc' }, { id: 'asc' }] },
    },
  });
}

export function closeOldContractResidents(tx: Prisma.TransactionClient, contractId: string, leftAt: Date) {
  return tx.contractResident.updateMany({
    where: { contractId, leftAt: null },
    data: { leftAt },
  });
}

export function findExpiredActiveContracts(todayUtc7: Date, contractId?: string) {
  return prisma.contract.findMany({
    where: {
      ...(contractId ? { id: contractId } : {}),
      status: CONTRACT_STATUS.ACTIVE,
      endDate: { lt: todayUtc7 },
    },
    select: { id: true, roomId: true },
    take: contractId ? 1 : 100,
  });
}

export function findExpiringSoonActiveContracts(todayUtc7: Date, windowEndUtc7: Date, contractId?: string) {
  return prisma.contract.findMany({
    where: {
      ...(contractId ? { id: contractId } : {}),
      status: CONTRACT_STATUS.ACTIVE,
      expiryNotifiedAt: null,
      endDate: { gte: todayUtc7, lte: windowEndUtc7 },
    },
    select: { id: true, roomId: true },
    take: contractId ? 1 : 100,
  });
}

export function markContractExpired(tx: Prisma.TransactionClient, id: string) {
  return tx.contract.update({
    where: { id },
    data: { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
  });
}

export function markContractExpiryNotified(tx: Prisma.TransactionClient, id: string, notifiedAt: Date) {
  return tx.contract.update({
    where: { id },
    data: { expiryNotifiedAt: notifiedAt },
  });
}

export function findActiveContractForExpiryTx(tx: Prisma.TransactionClient, id: string) {
  return tx.contract.findUnique({
    where: { id },
    select: {
      id: true,
      roomId: true,
      tenantId: true,
      rentalRequestId: true,
      status: true,
      endDate: true,
      expiryNotifiedAt: true,
      room: { select: { property: { select: { landlordId: true } } } },
    },
  });
}
