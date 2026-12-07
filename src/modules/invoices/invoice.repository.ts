import { Prisma } from '@prisma/client';

import {
  INVOICE_STATUS,
  INVOICE_TYPE,
  type MeterType,
} from '../../common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  ContractForMeterReading,
  InvoiceActor,
  ListRoomMeterReadingsQuery,
  MeterReadingWithInvoiceRow,
} from './invoice.types';

export type InvoiceDbClient = Prisma.TransactionClient | typeof prisma;

export function runInInvoiceTransaction<T>(
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(fn);
}

export async function lockContractRow(
  tx: Prisma.TransactionClient,
  contractId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${contractId}::uuid FOR UPDATE`;
}

function buildContractActorWhere(contractId: string, actor: InvoiceActor): Prisma.ContractWhereInput {
  if (actor.role === 'LANDLORD') {
    return {
      id: contractId,
      room: { property: { landlordId: actor.id } },
    };
  }

  return {
    id: contractId,
    OR: [
      { tenantId: actor.id },
      { contractResidents: { some: { userId: actor.id, leftAt: null } } },
    ],
  };
}

export function findContractForMeterReading(
  contractId: string,
  actor: InvoiceActor,
  client: InvoiceDbClient = prisma,
): Promise<ContractForMeterReading | null> {
  return client.contract.findFirst({
    where: buildContractActorWhere(contractId, actor),
    select: {
      id: true,
      roomId: true,
      tenantId: true,
      status: true,
      electricityRate: true,
      waterRate: true,
      rentSnapshot: true,
      activatedAt: true,
      room: {
        select: {
          id: true,
          roomCode: true,
          property: {
            select: {
              id: true,
              landlordId: true,
            },
          },
        },
      },
      handoverRecord: {
        select: {
          electricityE0: true,
          waterW0: true,
        },
      },
    },
  });
}

export function findRoomForMeterReadingAccess(
  roomId: string,
  actor: InvoiceActor,
  client: InvoiceDbClient = prisma,
): Promise<{ id: string } | null> {
  if (actor.role === 'LANDLORD') {
    return client.room.findFirst({
      where: {
        id: roomId,
        property: { landlordId: actor.id },
      },
      select: { id: true },
    });
  }

  return client.room.findFirst({
    where: {
      id: roomId,
      contracts: {
        some: {
          status: CONTRACT_STATUS.ACTIVE,
          OR: [
            { tenantId: actor.id },
            { contractResidents: { some: { userId: actor.id, leftAt: null } } },
          ],
        },
      },
    },
    select: { id: true },
  });
}

export function findPreviousMeterReading(
  contractId: string,
  meterType: MeterType,
  targetBillingMonth: Date,
  client: InvoiceDbClient = prisma,
): Promise<{ currentValue: Prisma.Decimal } | null> {
  return client.meterReading.findFirst({
    where: {
      meterType,
      invoice: {
        contractId,
        invoiceType: INVOICE_TYPE.MONTHLY,
        status: { not: INVOICE_STATUS.CANCELLED },
        billingMonth: { lt: targetBillingMonth },
      },
    },
    orderBy: [{ invoice: { billingMonth: 'desc' } }, { recordedAt: 'desc' }],
    select: { currentValue: true },
  });
}

export function findActiveMonthlyInvoiceForMonth(
  contractId: string,
  billingMonth: Date,
  client: InvoiceDbClient = prisma,
): Promise<{ id: string; status: string } | null> {
  return client.invoice.findFirst({
    where: {
      contractId,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth,
      status: { not: INVOICE_STATUS.CANCELLED },
    },
    select: {
      id: true,
      status: true,
    },
  });
}

export function createDraftMonthlyInvoice(
  tx: Prisma.TransactionClient,
  contractId: string,
  billingMonth: Date,
): Promise<{ id: string; status: string }> {
  return tx.invoice.create({
    data: {
      contractId,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth,
      status: INVOICE_STATUS.DRAFT,
      baseAmount: 0,
      oldDebt: 0,
      totalAmount: 0,
      paidAmount: 0,
      lateFee: 0,
    },
    select: {
      id: true,
      status: true,
    },
  });
}

export function upsertMeterReading(
  tx: Prisma.TransactionClient,
  data: {
    invoiceId: string;
    recordedById: string;
    meterType: MeterType;
    previousValue: Prisma.Decimal;
    currentValue: Prisma.Decimal;
    unitPrice: Prisma.Decimal;
    photoUrl: string;
    recordedAt: Date;
  },
): Promise<MeterReadingWithInvoiceRow> {
  return tx.meterReading.upsert({
    where: {
      invoiceId_meterType: {
        invoiceId: data.invoiceId,
        meterType: data.meterType,
      },
    },
    create: {
      invoiceId: data.invoiceId,
      recordedById: data.recordedById,
      meterType: data.meterType,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
    },
    update: {
      recordedById: data.recordedById,
      previousValue: data.previousValue,
      currentValue: data.currentValue,
      unitPrice: data.unitPrice,
      photoUrl: data.photoUrl,
      recordedAt: data.recordedAt,
    },
    include: {
      invoice: {
        select: {
          contractId: true,
          billingMonth: true,
        },
      },
    },
  });
}

export async function findRoomMeterReadings(
  roomId: string,
  filter: ListRoomMeterReadingsQuery,
  client: InvoiceDbClient = prisma,
): Promise<{ items: MeterReadingWithInvoiceRow[]; totalItems: number }> {
  const where: Prisma.MeterReadingWhereInput = {
    ...(filter.meterType ? { meterType: filter.meterType } : {}),
    invoice: {
      contract: { roomId },
      status: { not: INVOICE_STATUS.CANCELLED },
    },
  };

  const skip = (filter.page - 1) * filter.limit;

  const [items, totalItems] = await Promise.all([
    client.meterReading.findMany({
      where,
      skip,
      take: filter.limit,
      orderBy: [{ invoice: { billingMonth: 'desc' } }, { recordedAt: 'desc' }],
      include: {
        invoice: {
          select: {
            contractId: true,
            billingMonth: true,
          },
        },
      },
    }),
    client.meterReading.count({ where }),
  ]);

  return { items, totalItems };
}
