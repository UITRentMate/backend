import { Prisma } from '@prisma/client';

import {
  CONTRACT_STATUS,
  DEPOSIT_RECEIPT_STATUS,
  LIVE_CONTRACT_STATUSES,
  NOTIFICATION_EVENT_TYPE,
} from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';

const serviceFees = {
  contractServiceFees: { select: { feeName: true, monthlyAmount: true }, orderBy: [{ feeName: 'asc' }, { id: 'asc' }] },
} satisfies Prisma.ContractInclude;

const contractDetailInclude = {
  ...serviceFees,
  handoverRecord: true,
  depositReceipts: {
    select: {
      id: true,
      amount: true,
      proofUrl: true,
      status: true,
      submittedAt: true,
      confirmedById: true,
      confirmedAt: true,
      rejectionReason: true,
    },
    orderBy: [{ submittedAt: 'desc' }, { id: 'desc' }],
  },
  tenant: { select: { id: true, fullName: true, avatarUrl: true } },
  contractResidents: {
    where: { leftAt: null },
    select: {
      joinedAt: true,
      user: { select: { id: true, fullName: true, avatarUrl: true } },
    },
    orderBy: [{ joinedAt: 'asc' }],
  },
  room: {
    select: {
      id: true,
      roomCode: true,
      maxOccupants: true,
      property: {
        select: {
          id: true,
          name: true,
          landlord: { select: { id: true, fullName: true } },
        },
      },
    },
  },
} satisfies Prisma.ContractInclude;

export type ContractWithFees = Prisma.ContractGetPayload<{ include: typeof serviceFees }>;
export type ContractDetailRecord = Prisma.ContractGetPayload<{ include: typeof contractDetailInclude }>;
export type HandoverRecordRow = NonNullable<ContractDetailRecord['handoverRecord']>;
export type HoldActor = { id: string; role: string };

export function withHoldTransaction<T>(
  work: (tx: Prisma.TransactionClient) => Promise<T>,
  options?: { isolationLevel: Prisma.TransactionIsolationLevel },
) {
  return prisma.$transaction(work, options ?? { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted });
}

// Các luồng thay đổi giữ chỗ khóa phòng trước và hợp đồng sau.
export async function lockHoldRoom(tx: Prisma.TransactionClient, roomId: string) {
  await tx.$queryRaw`SELECT id FROM rooms WHERE id = ${roomId}::uuid FOR UPDATE`;
}

/** Đọc lại hợp đồng sau khi khóa để sử dụng trạng thái mới nhất. */
export async function lockHoldContract(tx: Prisma.TransactionClient, contractId: string) {
  await tx.$queryRaw`SELECT id FROM contracts WHERE id = ${contractId}::uuid FOR UPDATE`;
}

export function findContractRoom(contractId: string, actor: HoldActor, tx: Prisma.TransactionClient) {
  return tx.contract.findFirst({
    where: {
      id: contractId,
      ...(actor.role === 'LANDLORD'
        ? { room: { property: { landlordId: actor.id } } }
        : { tenantId: actor.id }),
    },
    select: { roomId: true },
  });
}

export function findHoldContract(tx: Prisma.TransactionClient, id: string) {
  return tx.contract.findUnique({
    where: { id },
    include: {
      room: { select: { property: { select: { landlordId: true } } } },
      depositReceipts: { where: { status: DEPOSIT_RECEIPT_STATUS.PENDING }, select: { id: true }, take: 1 },
    },
  });
}

export function findOverdueHoldCandidates(now: Date, scope: { roomId?: string; id?: string }) {
  return prisma.contract.findMany({
    where: {
      ...scope,
      OR: [
        {
          status: { in: [CONTRACT_STATUS.DRAFT, CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION] },
          holdExpiresAt: { lte: now },
        },
        {
          status: CONTRACT_STATUS.AWAITING_DEPOSIT,
          depositDeadlineAt: { lte: now },
          depositReceipts: { none: { status: DEPOSIT_RECEIPT_STATUS.PENDING } },
        },
      ],
    },
    select: { id: true, roomId: true },
  });
}

export function findLiveContract(tx: Prisma.TransactionClient, roomId: string) {
  return tx.contract.findFirst({
    where: { roomId, status: { in: [...LIVE_CONTRACT_STATUSES] } },
    select: { id: true },
  });
}

export function createDraftContract(tx: Prisma.TransactionClient, data: Omit<Prisma.ContractUncheckedCreateInput, 'status'>) {
  return tx.contract.create({ data: { ...data, status: CONTRACT_STATUS.DRAFT }, include: serviceFees });
}

export function updateClosedHold(
  tx: Prisma.TransactionClient,
  id: string,
  status: typeof CONTRACT_STATUS.CANCELLED | typeof CONTRACT_STATUS.EXPIRED,
  cancellationReason: string,
) {
  return tx.contract.update({ where: { id }, data: { status, cancellationReason }, include: serviceFees });
}

export function releaseHeldRoom(tx: Prisma.TransactionClient, roomId: string) {
  return tx.room.updateMany({
    where: { id: roomId, occupancyStatus: 'HELD' },
    data: { occupancyStatus: 'VACANT' },
  });
}

function buildActorScopeWhere(actor: HoldActor): Prisma.ContractWhereInput {
  if (actor.role === 'LANDLORD') {
    return { room: { property: { landlordId: actor.id } } };
  }
  return {
    OR: [
      { tenantId: actor.id },
      { contractResidents: { some: { userId: actor.id, leftAt: null } } },
    ],
  };
}

export async function findContractsForActor(
  actor: HoldActor,
  filter: { status?: string; search?: string; page: number; pageSize: number },
) {
  const andConditions: Prisma.ContractWhereInput[] = [buildActorScopeWhere(actor)];
  if (filter.status) {
    andConditions.push({ status: filter.status });
  }
  if (filter.search) {
    andConditions.push({
      OR: [
        { room: { roomCode: { contains: filter.search, mode: 'insensitive' } } },
        { room: { property: { name: { contains: filter.search, mode: 'insensitive' } } } },
        { tenant: { fullName: { contains: filter.search, mode: 'insensitive' } } },
      ],
    });
  }
  const where: Prisma.ContractWhereInput = { AND: andConditions };
  const [items, totalItems] = await Promise.all([
    prisma.contract.findMany({
      where,
      include: contractDetailInclude,
      orderBy: [{ startDate: 'desc' }, { id: 'desc' }],
      skip: (filter.page - 1) * filter.pageSize,
      take: filter.pageSize,
    }),
    prisma.contract.count({ where }),
  ]);
  return { items, totalItems };
}

export function findLatestDepositReminder(
  contractId: string,
  tenantId: string,
  since: Date,
  client: Prisma.TransactionClient | typeof prisma = prisma,
) {
  return client.notification.findFirst({
    where: {
      recipientId: tenantId,
      eventType: NOTIFICATION_EVENT_TYPE.DEPOSIT_REMINDER,
      createdAt: { gte: since },
      payload: {
        path: ['relatedEntityId'],
        equals: contractId,
      },
    },
    orderBy: { createdAt: 'desc' },
    select: { createdAt: true },
  });
}

export function findContractDetailForActor(contractId: string, actor: HoldActor) {
  return prisma.contract.findFirst({
    where: {
      id: contractId,
      ...buildActorScopeWhere(actor),
    },
    include: contractDetailInclude,
  });
}

export function findPrimaryContractRoom(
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

export function findLifecycleContract(tx: Prisma.TransactionClient | typeof prisma, id: string) {
  return tx.contract.findUnique({
    where: { id },
    include: {
      ...serviceFees,
      handoverRecord: true,
      tenant: { select: { accountStatus: true } },
      room: {
        select: {
          roomCode: true,
          occupancyStatus: true,
          isArchived: true,
          adminLocked: true,
          property: {
            select: {
              landlordId: true,
              name: true,
              status: true,
              landlord: { select: { accountStatus: true } },
            },
          },
        },
      },
      depositReceipts: {
        where: { status: { in: [DEPOSIT_RECEIPT_STATUS.PENDING, DEPOSIT_RECEIPT_STATUS.CONFIRMED] } },
        select: { id: true, status: true },
      },
    },
  });
}

export async function updateContractDraftTerms(
  tx: Prisma.TransactionClient,
  contractId: string,
  data: {
    startDate: Date;
    endDate: Date;
    serviceFees: Array<{ feeName: string; monthlyAmount: Prisma.Decimal }>;
  },
) {
  await tx.contractServiceFee.deleteMany({ where: { contractId } });
  return tx.contract.update({
    where: { id: contractId },
    data: {
      startDate: data.startDate,
      endDate: data.endDate,
      contractServiceFees: { create: data.serviceFees },
    },
    include: serviceFees,
  });
}

export function updateContractLifecycleState(
  tx: Prisma.TransactionClient,
  contractId: string,
  data: Prisma.ContractUncheckedUpdateInput,
) {
  return tx.contract.update({
    where: { id: contractId },
    data,
    include: serviceFees,
  });
}

export function createHandoverRecord(
  tx: Prisma.TransactionClient,
  data: {
    contractId: string;
    electricityE0: Prisma.Decimal;
    waterW0: Prisma.Decimal;
    electricPhotoUrl: string;
    waterPhotoUrl: string;
  },
) {
  return tx.handoverRecord.create({ data });
}

export function findOtherOccupiedContract(tx: Prisma.TransactionClient, roomId: string, excludeContractId: string) {
  return tx.contract.findFirst({
    where: {
      roomId,
      id: { not: excludeContractId },
      status: { in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING] },
    },
    select: { id: true },
  });
}

export function activateRoomAsRented(tx: Prisma.TransactionClient, roomId: string) {
  return tx.room.update({
    where: { id: roomId },
    data: { occupancyStatus: 'RENTED' },
  });
}

/**
 * Truy ngược chuỗi hợp đồng gia hạn (`renewedFromId`) cùng `tenantId` để lấy
 * thời điểm bắt đầu cư trú sớm nhất (ưu tiên `activatedAt`, dự phòng `startDate`).
 */
export async function resolveTenancyStartedAt(
  client: Pick<Prisma.TransactionClient, 'contract'>,
  contract: {
    id: string;
    tenantId: string;
    renewedFromId?: string | null;
    activatedAt: Date | null;
    startDate?: Date | null;
  },
): Promise<Date | null> {
  let startedAt = contract.activatedAt ?? contract.startDate ?? null;
  let currentRenewedFromId = contract.renewedFromId ?? null;
  const visited = new Set<string>([contract.id]);
  const MAX_CHAIN_DEPTH = 50;

  for (let depth = 0; depth < MAX_CHAIN_DEPTH && currentRenewedFromId; depth += 1) {
    if (visited.has(currentRenewedFromId)) break;
    visited.add(currentRenewedFromId);

    const prev = await client.contract.findUnique({
      where: { id: currentRenewedFromId },
      select: {
        id: true,
        tenantId: true,
        renewedFromId: true,
        activatedAt: true,
        startDate: true,
      },
    });
    if (!prev || prev.tenantId !== contract.tenantId) break;
    startedAt = prev.activatedAt ?? prev.startDate ?? startedAt;
    currentRenewedFromId = prev.renewedFromId;
  }

  return startedAt;
}

export interface TenancyContractChain {
  ids: string[];
  rootHandover: { electricityE0: Prisma.Decimal; waterW0: Prisma.Decimal } | null;
}

/**
 * Truy ngược chuỗi hợp đồng gia hạn (`renewedFromId`) cùng `tenantId` để lấy
 * danh sách ID từ mới nhất đến cũ nhất và biên bản bàn giao (`handoverRecord`) của hợp đồng gốc.
 */
export async function resolveTenancyContractChain(
  client: Pick<Prisma.TransactionClient, 'contract'>,
  contract: {
    id: string;
    tenantId: string;
    renewedFromId?: string | null;
    handoverRecord?: { electricityE0: Prisma.Decimal; waterW0: Prisma.Decimal } | null;
  },
  maxDepth = 50,
): Promise<TenancyContractChain> {
  const ids = [contract.id];
  const visited = new Set<string>([contract.id]);
  let rootHandover = contract.handoverRecord ?? null;
  let currentRenewedFromId = contract.renewedFromId ?? null;

  for (let depth = 0; depth < maxDepth && currentRenewedFromId; depth += 1) {
    if (visited.has(currentRenewedFromId)) break;
    visited.add(currentRenewedFromId);

    const prev = await client.contract.findUnique({
      where: { id: currentRenewedFromId },
      select: {
        id: true,
        tenantId: true,
        renewedFromId: true,
        handoverRecord: { select: { electricityE0: true, waterW0: true } },
      },
    });
    if (!prev || prev.tenantId !== contract.tenantId) break;
    ids.push(prev.id);
    if (prev.handoverRecord) {
      rootHandover = prev.handoverRecord;
    }
    currentRenewedFromId = prev.renewedFromId;
  }

  return { ids, rootHandover };
}
