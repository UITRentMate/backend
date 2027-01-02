import { Prisma } from '@prisma/client';

import {
  INVOICE_STATUS,
  INVOICE_TYPE,
  PAYMENT_PROOF_STATUS,
  type MeterType,
} from '../../common/constants/billing.constants';
import {
  CONTRACT_STATUS,
  REPAIR_COST_BEARER,
  REPAIR_TICKET_STATUS,
} from '../../common/constants/phase3-status';
import { getStartOfVietnamDay } from '../../common/utils/billing.util';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  BillableRepairTicketRow,
  ContractForMeterReading,
  ExistingMeterReadingSnapshot,
  InvoiceActor,
  InvoiceItemRow,
  InvoiceLifecycleRow,
  InvoiceSummaryRow,
  InvoiceWithDetailsRow,
  ListInvoicesQuery,
  ListRoomMeterReadingsQuery,
  MeterReadingWithInvoiceRow,
  RoomAccessResult,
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

export async function lockInvoiceRow(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT id FROM invoices WHERE id = ${invoiceId}::uuid FOR UPDATE`;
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
      pendingMoveout: true,
      electricityRate: true,
      waterRate: true,
      rentSnapshot: true,
      startDate: true,
      endDate: true,
      renewedFromId: true,
      renewedContracts: {
        select: {
          id: true,
          startDate: true,
        },
        take: 1,
      },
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
      contractServiceFees: {
        select: {
          id: true,
          feeName: true,
          monthlyAmount: true,
        },
        orderBy: { id: 'asc' },
      },
    },
  });
}

export async function findRoomForMeterReadingAccess(
  roomId: string,
  actor: InvoiceActor,
  client: InvoiceDbClient = prisma,
): Promise<RoomAccessResult | null> {
  if (actor.role === 'LANDLORD') {
    const room = await client.room.findFirst({
      where: {
        id: roomId,
        property: { landlordId: actor.id },
      },
      select: { id: true },
    });
    return room ? { id: room.id, activeContractId: null } : null;
  }

  const room = await client.room.findFirst({
    where: {
      id: roomId,
      contracts: {
        some: {
          status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] },
          OR: [
            { tenantId: actor.id },
            { contractResidents: { some: { userId: actor.id, leftAt: null } } },
          ],
        },
      },
    },
    select: {
      id: true,
      contracts: {
        where: {
          status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] },
          OR: [
            { tenantId: actor.id },
            { contractResidents: { some: { userId: actor.id, leftAt: null } } },
          ],
        },
        select: { id: true },
        take: 1,
      },
    },
  });

  if (!room || room.contracts.length === 0) {
    return null;
  }

  return {
    id: room.id,
    activeContractId: room.contracts[0].id,
  };
}

export function findPreviousMeterReading(
  contractId: string,
  meterType: MeterType,
  targetBillingMonth: Date,
  client: InvoiceDbClient = prisma,
  contractIds?: string[],
): Promise<{ currentValue: Prisma.Decimal } | null> {
  const ancestorIds =
    contractIds && contractIds.length > 0
      ? Array.from(new Set(contractIds)).filter((id) => id !== contractId)
      : [];

  return client.meterReading.findFirst({
    where: {
      meterType,
      invoice: {
        invoiceType: INVOICE_TYPE.MONTHLY,
        status: { not: INVOICE_STATUS.CANCELLED },
        OR:
          ancestorIds.length > 0
            ? [
                { contractId, billingMonth: { lt: targetBillingMonth } },
                { contractId: { in: ancestorIds }, billingMonth: { lte: targetBillingMonth } },
              ]
            : [{ contractId, billingMonth: { lt: targetBillingMonth } }],
      },
    },
    orderBy: [{ invoice: { billingMonth: 'desc' } }, { recordedAt: 'desc' }],
    select: { currentValue: true },
  });
}

export async function findDescendantContractIds(
  client: Pick<Prisma.TransactionClient, 'contract'>,
  contract: {
    id: string;
    tenantId: string;
  },
  maxDepth = 50,
): Promise<string[]> {
  const descendantIds: string[] = [];
  const visited = new Set<string>([contract.id]);
  let frontier = [contract.id];

  for (let depth = 0; depth < maxDepth && frontier.length > 0; depth += 1) {
    const children = await client.contract.findMany({
      where: {
        renewedFromId: { in: frontier },
        tenantId: contract.tenantId,
      },
      select: { id: true },
    });
    const nextFrontier: string[] = [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      descendantIds.push(child.id);
      nextFrontier.push(child.id);
    }
    frontier = nextFrontier;
  }

  return descendantIds;
}

export function findNextMeterReading(
  contractId: string,
  meterType: MeterType,
  targetBillingMonth: Date,
  client: InvoiceDbClient = prisma,
  descendantContractIds?: string[],
): Promise<{ currentValue: Prisma.Decimal; invoice: { status: string } } | null> {
  const descendantIds =
    descendantContractIds && descendantContractIds.length > 0
      ? Array.from(new Set(descendantContractIds)).filter((id) => id !== contractId)
      : [];

  return client.meterReading.findFirst({
    where: {
      meterType,
      invoice: {
        invoiceType: INVOICE_TYPE.MONTHLY,
        status: { not: INVOICE_STATUS.CANCELLED },
        OR:
          descendantIds.length > 0
            ? [
                { contractId, billingMonth: { gt: targetBillingMonth } },
                { contractId: { in: descendantIds }, billingMonth: { gte: targetBillingMonth } },
              ]
            : [{ contractId, billingMonth: { gt: targetBillingMonth } }],
      },
    },
    orderBy: [{ invoice: { billingMonth: 'asc' } }, { recordedAt: 'asc' }],
    select: {
      currentValue: true,
      invoice: {
        select: {
          status: true,
        },
      },
    },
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
    photoUrl: string | null;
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
  contractIdScope?: string | null,
  client: InvoiceDbClient = prisma,
): Promise<{ items: MeterReadingWithInvoiceRow[]; totalItems: number }> {
  const where: Prisma.MeterReadingWhereInput = {
    ...(filter.meterType ? { meterType: filter.meterType } : {}),
    invoice: {
      ...(contractIdScope ? { contractId: contractIdScope } : { contract: { roomId } }),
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

export function findExistingMeterReadingOnInvoice(
  invoiceId: string,
  meterType: MeterType,
  client: InvoiceDbClient = prisma,
): Promise<ExistingMeterReadingSnapshot | null> {
  return client.meterReading.findUnique({
    where: {
      invoiceId_meterType: {
        invoiceId,
        meterType,
      },
    },
    select: {
      id: true,
      previousValue: true,
      currentValue: true,
      unitPrice: true,
      photoUrl: true,
      recordedById: true,
    },
  });
}

export function findMeterReadingsOnInvoice(
  invoiceId: string,
  client: InvoiceDbClient = prisma,
): Promise<MeterReadingWithInvoiceRow[]> {
  return client.meterReading.findMany({
    where: { invoiceId },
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

export function findBillableRepairTickets(
  roomId: string,
  draftInvoiceId: string,
  client: InvoiceDbClient = prisma,
  contractStartedAt?: Date | null,
): Promise<BillableRepairTicketRow[]> {
  return client.repairTicket.findMany({
    where: {
      roomId,
      status: REPAIR_TICKET_STATUS.CLOSED,
      costBearer: REPAIR_COST_BEARER.TENANT,
      repairCost: { gt: 0 },
      ...(contractStartedAt ? { createdAt: { gte: contractStartedAt } } : {}),
      OR: [{ billedInvoiceId: null }, { billedInvoiceId: draftInvoiceId }],
    },
    orderBy: [{ closedAt: 'asc' }, { createdAt: 'asc' }],
    select: {
      id: true,
      title: true,
      repairCost: true,
      billedInvoiceId: true,
    },
  });
}

export async function markRepairTicketsBilled(
  tx: Prisma.TransactionClient,
  ticketIds: string[],
  invoiceId: string,
): Promise<void> {
  if (ticketIds.length === 0) return;
  await tx.repairTicket.updateMany({
    where: {
      id: { in: ticketIds },
    },
    data: {
      billedInvoiceId: invoiceId,
    },
  });
}

export function findInvoiceByIdForContract(
  invoiceId: string,
  contractId: string,
  client: InvoiceDbClient = prisma,
): Promise<{
  id: string;
  contractId: string;
  invoiceType: string;
  status: string;
  billingMonth: Date | null;
} | null> {
  return client.invoice.findFirst({
    where: {
      id: invoiceId,
      contractId,
    },
    select: {
      id: true,
      contractId: true,
      invoiceType: true,
      status: true,
      billingMonth: true,
    },
  });
}

export function findInvoiceItemsByInvoiceId(
  invoiceId: string,
  client: InvoiceDbClient = prisma,
): Promise<InvoiceItemRow[]> {
  return client.invoiceItem.findMany({
    where: { invoiceId },
    orderBy: { id: 'asc' },
  });
}

export function createAdjustmentDraftInvoice(
  tx: Prisma.TransactionClient,
  data: {
    contractId: string;
    adjustsInvoiceId: string;
    billingMonth: Date | null;
    baseAmount: Prisma.Decimal;
    totalAmount: Prisma.Decimal;
    dueAt?: Date | null;
  },
): Promise<{ id: string }> {
  return tx.invoice.create({
    data: {
      contractId: data.contractId,
      adjustsInvoiceId: data.adjustsInvoiceId,
      invoiceType: INVOICE_TYPE.ADJUSTMENT,
      billingMonth: data.billingMonth,
      status: INVOICE_STATUS.DRAFT,
      baseAmount: data.baseAmount,
      oldDebt: 0,
      totalAmount: data.totalAmount,
      paidAmount: 0,
      lateFee: 0,
      isWaterEstimated: false,
      dueAt: data.dueAt ?? null,
    },
    select: { id: true },
  });
}

export async function replaceInvoiceItemsAndUpdateTotals(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  items: Array<{
    itemType: string;
    description: string;
    quantity: Prisma.Decimal;
    unitPrice: Prisma.Decimal;
    amount: Prisma.Decimal;
    reason?: string | null;
    evidenceUrl?: string | null;
  }>,
  updates: {
    baseAmount?: Prisma.Decimal;
    oldDebt?: Prisma.Decimal;
    totalAmount?: Prisma.Decimal;
    isWaterEstimated?: boolean;
    dueAt?: Date | null;
  },
  replaceItems: boolean,
): Promise<void> {
  if (replaceItems) {
    await tx.invoiceItem.deleteMany({ where: { invoiceId } });
    if (items.length > 0) {
      await tx.invoiceItem.createMany({
        data: items.map((item) => ({
          invoiceId,
          itemType: item.itemType,
          description: item.description,
          quantity: item.quantity,
          unitPrice: item.unitPrice,
          amount: item.amount,
          reason: item.reason ?? null,
          evidenceUrl: item.evidenceUrl ?? null,
        })),
      });
    }
  }

  await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      ...(updates.baseAmount !== undefined ? { baseAmount: updates.baseAmount } : {}),
      ...(updates.oldDebt !== undefined ? { oldDebt: updates.oldDebt } : {}),
      ...(updates.totalAmount !== undefined ? { totalAmount: updates.totalAmount } : {}),
      ...(updates.isWaterEstimated !== undefined
        ? { isWaterEstimated: updates.isWaterEstimated }
        : {}),
      ...(updates.dueAt !== undefined ? { dueAt: updates.dueAt } : {}),
    },
  });
}

export function findInvoiceWithDetailsById(
  invoiceId: string,
  client: InvoiceDbClient = prisma,
): Promise<InvoiceWithDetailsRow | null> {
  return client.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      items: {
        orderBy: { id: 'asc' },
      },
      meterReadings: {
        include: {
          invoice: {
            select: {
              contractId: true,
              billingMonth: true,
            },
          },
        },
      },
      contract: {
        select: {
          room: {
            select: {
              property: {
                select: {
                  landlordId: true,
                },
              },
            },
          },
        },
      },
    },
  });
}

export async function releaseRepairTicketsForInvoice(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<number> {
  const result = await tx.repairTicket.updateMany({
    where: { billedInvoiceId: invoiceId },
    data: { billedInvoiceId: null },
  });
  return result.count;
}

export function findBilledRepairTicketsForInvoice(
  tx: Prisma.TransactionClient,
  invoiceId: string,
): Promise<Array<{ id: string; title: string; repairCost: Prisma.Decimal | null }>> {
  return tx.repairTicket.findMany({
    where: { billedInvoiceId: invoiceId },
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      title: true,
      repairCost: true,
    },
  });
}

export async function releaseRepairTicketsByIds(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  ticketIds: string[],
): Promise<number> {
  if (ticketIds.length === 0) return 0;
  const result = await tx.repairTicket.updateMany({
    where: { id: { in: ticketIds }, billedInvoiceId: invoiceId },
    data: { billedInvoiceId: null },
  });
  return result.count;
}

export function countBlockingPaymentProofs(
  invoiceId: string,
  client: InvoiceDbClient = prisma,
): Promise<number> {
  return client.invoicePaymentProof.count({
    where: {
      invoiceId,
      status: {
        in: [PAYMENT_PROOF_STATUS.PENDING, PAYMENT_PROOF_STATUS.CONFIRMED],
      },
    },
  });
}

export async function markInvoiceIssued(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  issuedAt: Date,
  dueAt: Date,
): Promise<void> {
  await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      status: INVOICE_STATUS.ISSUED,
      issuedAt,
      dueAt,
    },
  });
}

export async function markInvoiceCancelled(
  tx: Prisma.TransactionClient,
  invoiceId: string,
  cancelledReason: string,
): Promise<void> {
  await tx.invoice.update({
    where: { id: invoiceId },
    data: {
      status: INVOICE_STATUS.CANCELLED,
      cancelledReason,
    },
  });
}

export function findInvoiceForLifecycle(
  invoiceId: string,
  client: InvoiceDbClient = prisma,
): Promise<InvoiceLifecycleRow | null> {
  return client.invoice.findUnique({
    where: { id: invoiceId },
    include: {
      items: {
        orderBy: { id: 'asc' },
      },
      meterReadings: {
        include: {
          invoice: {
            select: {
              contractId: true,
              billingMonth: true,
            },
          },
        },
      },
      paymentProofs: {
        orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
      },
      adjustmentInvoices: {
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          status: true,
          totalAmount: true,
          createdAt: true,
        },
      },
      contract: {
        select: {
          id: true,
          tenantId: true,
          status: true,
          pendingMoveout: true,
          renewedContracts: {
            select: {
              id: true,
              startDate: true,
            },
            take: 1,
          },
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
          contractResidents: {
            where: { leftAt: null },
            select: { userId: true },
          },
        },
      },
    },
  });
}

const UUID_SEARCH_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function findInvoicesForActor(
  actor: InvoiceActor,
  filter: ListInvoicesQuery,
  billingMonthDate?: Date,
  client: InvoiceDbClient = prisma,
): Promise<{ items: InvoiceSummaryRow[]; totalItems: number }> {
  const isLandlord = actor.role === 'LANDLORD';

  const contractScope: Prisma.ContractWhereInput = isLandlord
    ? { room: { property: { landlordId: actor.id }, ...(filter.roomId ? { id: filter.roomId } : {}) } }
    : {
        ...(filter.roomId ? { roomId: filter.roomId } : {}),
        OR: [
          { tenantId: actor.id },
          { contractResidents: { some: { userId: actor.id, leftAt: null } } },
        ],
      };

  const vnTodayStart = getStartOfVietnamDay();
  const buildEffectiveStatusFilter = (status: string): Prisma.InvoiceWhereInput => {
    if (status === INVOICE_STATUS.OVERDUE) {
      return {
        OR: [
          { status: INVOICE_STATUS.OVERDUE },
          {
            status: { in: [INVOICE_STATUS.ISSUED, INVOICE_STATUS.PARTIALLY_PAID] },
            dueAt: { lt: vnTodayStart },
          },
        ],
      };
    }
    if (status === INVOICE_STATUS.ISSUED || status === INVOICE_STATUS.PARTIALLY_PAID) {
      return {
        status,
        OR: [{ dueAt: null }, { dueAt: { gte: vnTodayStart } }],
      };
    }
    return { status };
  };

  const statusFilter: Prisma.InvoiceWhereInput = isLandlord
    ? filter.status
      ? buildEffectiveStatusFilter(filter.status)
      : {}
    : filter.status
      ? filter.status === INVOICE_STATUS.DRAFT
        ? { status: '__NONE__' }
        : buildEffectiveStatusFilter(filter.status)
      : { status: { not: INVOICE_STATUS.DRAFT } };

  const searchTerm = filter.search?.trim();
  const searchOr: Prisma.InvoiceWhereInput[] = searchTerm
    ? [
        { contract: { room: { roomCode: { contains: searchTerm, mode: 'insensitive' } } } },
        { contract: { tenant: { fullName: { contains: searchTerm, mode: 'insensitive' } } } },
        ...(UUID_SEARCH_REGEX.test(searchTerm) ? [{ id: searchTerm }] : []),
      ]
    : [];

  const andConditions: Prisma.InvoiceWhereInput[] = [];
  if (Object.keys(statusFilter).length > 0) andConditions.push(statusFilter);
  if (searchOr.length > 0) andConditions.push({ OR: searchOr });

  const where: Prisma.InvoiceWhereInput = {
    ...(filter.contractId ? { contractId: filter.contractId } : {}),
    ...(filter.invoiceType ? { invoiceType: filter.invoiceType } : {}),
    ...(billingMonthDate ? { billingMonth: billingMonthDate } : {}),
    contract: contractScope,
    ...(andConditions.length > 0 ? { AND: andConditions } : {}),
  };

  const skip = (filter.page - 1) * filter.limit;

  const [items, totalItems] = await Promise.all([
    client.invoice.findMany({
      where,
      skip,
      take: filter.limit,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
        contractId: true,
        adjustsInvoiceId: true,
        invoiceType: true,
        billingMonth: true,
        status: true,
        baseAmount: true,
        oldDebt: true,
        totalAmount: true,
        paidAmount: true,
        lateFee: true,
        isWaterEstimated: true,
        cancelledReason: true,
        dueAt: true,
        issuedAt: true,
        paidAt: true,
        createdAt: true,
        contract: {
          select: {
            room: {
              select: {
                id: true,
                roomCode: true,
              },
            },
          },
        },
      },
    }),
    client.invoice.count({ where }),
  ]);

  return { items, totalItems };
}
