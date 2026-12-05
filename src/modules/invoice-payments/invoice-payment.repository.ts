import type { Prisma } from '@prisma/client';

import {
  INVOICE_STATUS, OPEN_DEBT_INVOICE_STATUSES, PAYMENT_PROOF_STATUS,
} from '../../common/constants/billing.constants';
import { prisma } from '../../infrastructure/database/prisma';
import type { HoldActor } from '../contracts/contract.repository';

export type PaymentProofRow = NonNullable<Awaited<ReturnType<typeof findProofById>>>;
export type DebtInvoiceRow = NonNullable<Awaited<ReturnType<typeof findDebtDetailForActor>>>;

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
          contract: { select: { id: true, tenantId: true } },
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
      ...buildInvoiceActorScope(actor),
    },
  });
}

export function findOverdueCandidateInvoices(now: Date, invoiceId?: string) {
  return prisma.invoice.findMany({
    where: {
      ...(invoiceId ? { id: invoiceId } : {}),
      status: { in: [...OPEN_DEBT_INVOICE_STATUSES] },
      dueAt: { lt: now },
    },
    select: { id: true },
    take: invoiceId ? 1 : 100,
  });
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

export function countRemainingOverdueInvoices(tx: Prisma.TransactionClient, tenantId: string) {
  return tx.invoice.count({
    where: {
      contract: { tenantId },
      status: INVOICE_STATUS.OVERDUE,
    },
  });
}

export function updateUserBadDebtFlag(tx: Prisma.TransactionClient, userId: string, hasBadDebt: boolean) {
  return tx.user.update({
    where: { id: userId },
    data: { hasBadDebt },
  });
}
