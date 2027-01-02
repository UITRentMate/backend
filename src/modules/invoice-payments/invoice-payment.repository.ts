import { Prisma } from '@prisma/client';

import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  INVOICE_STATUS, OPEN_DEBT_INVOICE_STATUSES, PAYMENT_PROOF_STATUS,
} from '../../common/constants/billing.constants';
import {
  ACTIVE_TERMINATION_NOTICE_STATUSES, LIQUIDATION_STATUS, TERMINATION_NOTICE_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { computeEffectiveLateFee, getStartOfVietnamDay } from '../../common/utils/billing.util';
import { unlockGroupByRentalRequestId } from '../../common/utils/roommate-group-lock.util';
import { prisma } from '../../infrastructure/database/prisma';
import type { HoldActor } from '../contracts/contract.repository';

export type PaymentProofRow = NonNullable<Awaited<ReturnType<typeof findProofById>>>;
export type DebtInvoiceRow = NonNullable<Awaited<ReturnType<typeof findDebtDetailForActor>>>;
export type FlatPaymentProofRow = Awaited<ReturnType<typeof findFlatProofsForActor>>['items'][number];

export async function lockInvoiceRow(tx: Prisma.TransactionClient, invoiceId: string) {
  await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
}

export function findProofById(id: string) {
  return prisma.invoicePaymentProof.findUnique({ where: { id } });
}

export function findInvoiceForProofSubmit(
  invoiceId: string,
  tenantId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.invoice.findFirst({
    where: {
      id: invoiceId,
      contract: { tenantId },
    },
    include: {
      contract: {
        select: {
          id: true,
          tenantId: true,
          room: { select: { property: { select: { landlordId: true } } } },
        },
      },
      paymentProofs: {
        where: { status: PAYMENT_PROOF_STATUS.PENDING },
        select: { id: true },
        take: 1,
      },
    },
  });
}

function buildInvoiceActorScope(actor: HoldActor): Prisma.InvoiceWhereInput {
  if (actor.role === 'LANDLORD') {
    return { contract: { room: { property: { landlordId: actor.id } } } };
  }
  return {
    contract: {
      OR: [
        { tenantId: actor.id },
        { contractResidents: { some: { userId: actor.id, leftAt: null } } },
      ],
    },
  };
}

export function findInvoiceScopeWithCoResident(invoiceId: string, actor: HoldActor) {
  return prisma.invoice.findFirst({
    where: { id: invoiceId, ...buildInvoiceActorScope(actor) },
    select: { id: true },
  });
}

export function findProofHistory(invoiceId: string) {
  return prisma.invoicePaymentProof.findMany({
    where: { invoiceId },
    orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
  });
}

export async function findFlatProofsForActor(
  actor: HoldActor,
  filter: { status?: string; invoiceId?: string; page: number; pageSize: number },
) {
  const where: Prisma.InvoicePaymentProofWhereInput = {
    ...(filter.status ? { status: filter.status } : {}),
    ...(filter.invoiceId ? { invoiceId: filter.invoiceId } : {}),
    invoice: buildInvoiceActorScope(actor),
  };
  const [items, totalItems] = await Promise.all([
    prisma.invoicePaymentProof.findMany({
      where,
      include: {
        invoice: {
          select: {
            billingMonth: true,
            invoiceType: true,
            status: true,
            contract: {
              select: {
                room: { select: { roomCode: true } },
              },
            },
          },
        },
      },
      orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    }),
    prisma.invoicePaymentProof.count({ where }),
  ]);
  return { items, totalItems };
}

export function createPendingPaymentProof(
  tx: Prisma.TransactionClient,
  data: {
    invoiceId: string;
    submittedById: string;
    amountReported: Prisma.Decimal;
    proofUrl: string;
  },
) {
  return tx.invoicePaymentProof.create({
    data: {
      ...data,
      status: PAYMENT_PROOF_STATUS.PENDING,
    },
  });
}

export function findProofForLandlordReview(
  proofId: string,
  landlordId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.invoicePaymentProof.findFirst({
    where: {
      id: proofId,
      invoice: { contract: { room: { property: { landlordId } } } },
    },
    include: {
      invoice: {
        include: {
          contract: { select: { id: true, tenantId: true, roomId: true } },
        },
      },
    },
  });
}

export function updateProofReviewed(
  tx: Prisma.TransactionClient,
  id: string,
  data: Prisma.InvoicePaymentProofUncheckedUpdateInput,
) {
  return tx.invoicePaymentProof.update({ where: { id }, data });
}

export function updateInvoiceAfterPayment(
  tx: Prisma.TransactionClient,
  id: string,
  data: Prisma.InvoiceUncheckedUpdateInput,
) {
  return tx.invoice.update({ where: { id }, data });
}

const debtInvoiceInclude = {
  contract: {
    select: {
      id: true,
      tenantId: true,
      room: { select: { id: true, roomCode: true } },
      tenant: { select: { id: true, fullName: true, phone: true } },
    },
  },
} satisfies Prisma.InvoiceInclude;

export async function findDebtsForActor(
  actor: HoldActor,
  filter: { status?: string; page: number; pageSize: number },
) {
  const where: Prisma.InvoiceWhereInput = {
    ...buildInvoiceActorScope(actor),
    status: filter.status ? filter.status : { in: [...OPEN_DEBT_INVOICE_STATUSES] },
  };
  const [items, totalItems] = await Promise.all([
    prisma.invoice.findMany({
      where,
      include: debtInvoiceInclude,
      orderBy: [{ dueAt: 'asc' }, { id: 'desc' }],
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    }),
    prisma.invoice.count({ where }),
  ]);
  return { items, totalItems };
}

export function findDebtDetailForActor(invoiceId: string, actor: HoldActor) {
  return prisma.invoice.findFirst({
    where: {
      id: invoiceId,
      status: { not: INVOICE_STATUS.DRAFT },
      ...buildInvoiceActorScope(actor),
    },
    include: debtInvoiceInclude,
  });
}

export function findInvoiceForReminder(
  invoiceId: string,
  landlordId: string,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.invoice.findFirst({
    where: {
      id: invoiceId,
      contract: { room: { property: { landlordId } } },
    },
    include: debtInvoiceInclude,
  });
}

export function findLatestInvoiceReminder(
  invoiceId: string,
  tenantId: string,
  since: Date,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.notification.findFirst({
    where: {
      recipientId: tenantId,
      eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_REMINDER,
      createdAt: { gte: since },
      payload: {
        path: ['relatedEntityId'],
        equals: invoiceId,
      },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
}

export async function findOverdueCandidateInvoices(
  now: Date,
  scope?: { invoiceId?: string; actor?: HoldActor },
) {
  const baseWhere: Prisma.InvoiceWhereInput = {
    ...(scope?.invoiceId ? { id: scope.invoiceId } : {}),
    ...(scope?.actor ? buildInvoiceActorScope(scope.actor) : {}),
    dueAt: { lt: getStartOfVietnamDay(now) },
  };
  const limit = scope?.invoiceId ? 1 : 200;
  const firstGroup = await prisma.invoice.findMany({
    where: { ...baseWhere, status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] } },
    select: { id: true, status: true, dueAt: true, lateFee: true },
    orderBy: [{ dueAt: 'asc' }],
    take: limit,
  });
  if (firstGroup.length >= limit) return firstGroup;
  const secondGroup = await prisma.invoice.findMany({
    where: { ...baseWhere, status: INVOICE_STATUS.OVERDUE },
    select: { id: true, status: true, dueAt: true, lateFee: true },
    orderBy: [{ dueAt: 'asc' }],
    take: limit - firstGroup.length,
  });
  return [...firstGroup, ...secondGroup];
}

export function findInvoiceForOverdueSyncTx(tx: Prisma.TransactionClient, id: string) {
  return tx.invoice.findUnique({
    where: { id },
    include: {
      contract: {
        select: {
          id: true,
          tenantId: true,
          room: { select: { property: { select: { landlordId: true } } } },
        },
      },
    },
  });
}

export function countRemainingOverdueInvoices(tx: Prisma.TransactionClient, tenantId: string, now: Date) {
  return tx.invoice.count({
    where: {
      contract: { tenantId },
      OR: [
        { status: INVOICE_STATUS.OVERDUE },
        { status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] }, dueAt: { lt: getStartOfVietnamDay(now) } },
      ],
    },
  });
}

export async function closeLiquidationContractAndRoom(
  tx: Prisma.TransactionClient,
  contractId: string,
  now: Date,
  liquidationInvoiceId?: string,
) {
  const liquidation = await tx.liquidation.findUnique({
    where: { contractId },
    select: { id: true, status: true, targetRoomStatus: true },
  });

  if (liquidation && liquidation.status === LIQUIDATION_STATUS.AWAITING_PAYMENT) {
    const contract = await tx.contract.update({
      where: { id: contractId },
      data: { status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false },
      select: { roomId: true, rentalRequestId: true },
    });
    await tx.liquidation.update({
      where: { id: liquidation.id },
      data: { status: LIQUIDATION_STATUS.CONFIRMED, finalizedAt: now },
    });
    await tx.contractResident.updateMany({
      where: { contractId, leftAt: null },
      data: { leftAt: now },
    });
    await tx.terminationNotice.updateMany({
      where: { contractId, status: { in: [...ACTIVE_TERMINATION_NOTICE_STATUSES] } },
      data: { status: TERMINATION_NOTICE_STATUS.COMPLETED },
    });
    await tx.room.update({
      where: { id: contract.roomId },
      data: { occupancyStatus: liquidation.targetRoomStatus },
    });
    // Khóa roommate_groups sau room để giữ đúng thứ tự room -> contract -> roommate_groups
    await unlockGroupByRentalRequestId(tx, contract.rentalRequestId);
  } else if (!liquidation) {
    const contract = await tx.contract.update({
      where: { id: contractId },
      data: { status: CONTRACT_STATUS.TERMINATED, pendingMoveout: false },
      select: { rentalRequestId: true },
    });
    await unlockGroupByRentalRequestId(tx, contract.rentalRequestId);
  }

  // Đóng các hóa đơn cũ đã gộp vào oldDebt (kể cả khi thanh toán nợ đơn phương).
  const openOldInvoices = await tx.invoice.findMany({
    where: {
      contractId,
      ...(liquidationInvoiceId ? { id: { not: liquidationInvoiceId } } : {}),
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
  }
}

export function updateUserBadDebtFlag(tx: Prisma.TransactionClient, userId: string, hasBadDebt: boolean) {
  return tx.user.update({
    where: { id: userId },
    data: { hasBadDebt },
  });
}
