import type { Prisma } from '@prisma/client';
import {
  AUDIT_ENTITY_TYPE,
  OPEN_COMPLAINT_STATUSES,
} from '../../common/constants/admin-complaint.constants';
import { AI_LIMITS } from '../../common/constants/ai.constants';
import {
  INVOICE_STATUS,
  PAYMENT_PROOF_STATUS,
} from '../../common/constants/billing.constants';
import {
  CONTRACT_STATUS,
  LANDLORD_APPLICATION_STATUS,
  REPAIR_TICKET_STATUS,
} from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import { PUBLIC_ROOM_VISIBILITY_WHERE } from '../rooms/room.repository';
import {
  AUDIT_LOG_SELECT,
  COMPLAINT_SELECT,
  CONTRACT_SELECT,
  INVOICE_SELECT,
  LANDLORD_APPLICATION_SELECT,
  LIQUIDATION_SELECT,
  mapAuditLogRecord,
  mapComplaintRecord,
  mapContractRecord,
  mapInvoiceRecord,
  mapLandlordAppRecord,
  mapLiquidationRecord,
  mapPaymentProofRecord,
  mapPropertyRecord,
  mapRenewalRecord,
  mapRentalRequestRecord,
  mapRepairTicketRecord,
  mapRoomRecord,
  mapTerminationRecord,
  mapViewingRecord,
  PAYMENT_PROOF_SELECT,
  PROPERTY_SELECT,
  RENEWAL_SELECT,
  RENTAL_REQUEST_SELECT,
  REPAIR_TICKET_SELECT,
  ROOM_SELECT,
  TERMINATION_SELECT,
  VIEWING_APPOINTMENT_SELECT,
  type ContractRow,
} from './assistant.repository.mappers';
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

interface TenantScope {
  contracts: ContractRow[];
  contractIds: string[];
  activeRoomIds: string[];
  activePropertyIds: string[];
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

const CONTRACT_ORDER_BY: Prisma.ContractOrderByWithRelationInput[] = [
  { activatedAt: { sort: 'desc', nulls: 'last' } },
  { startDate: 'desc' },
];
const MAX_TENANT_CONTRACT_SCOPE_SCAN = 30;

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
        return collected;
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

function buildTenantRepairWhere(
  userId: string,
  scope: TenantScope,
): Prisma.RepairTicketWhereInput {
  const orConditions: Prisma.RepairTicketWhereInput[] = [{ createdById: userId }];
  if (scope.activeRoomIds.length > 0) {
    orConditions.push({ roomId: { in: scope.activeRoomIds } });
  }
  if (scope.activePropertyIds.length > 0) {
    orConditions.push({ roomId: null, propertyId: { in: scope.activePropertyIds } });
  }
  return { OR: orConditions };
}

function buildTenantComplaintWhere(
  userId: string,
  contractIds: string[],
): Prisma.ComplaintWhereInput {
  const orConditions: Prisma.ComplaintWhereInput[] = [{ reporterId: userId }];
  if (contractIds.length > 0) {
    orConditions.push({ contractId: { in: contractIds } });
  }
  return { OR: orConditions };
}

/**
 * Tạo AssistantRepository với Prisma Client inject (mặc định dùng Prisma Singleton).
 */
export function createAssistantRepository(db: AssistantPrismaClient = prisma): AssistantRepositoryPort {
  async function loadTenantScope(userId: string): Promise<TenantScope> {
    const contracts = await db.contract.findMany({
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
    const activeContracts = contracts.filter((c) =>
      TENANT_ACTIVE_CONTRACT_STATUSES.includes(c.status),
    );
    return {
      contracts,
      contractIds: contracts.map((c) => c.id),
      activeRoomIds: [...new Set(activeContracts.map((c) => c.roomId))],
      activePropertyIds: [...new Set(activeContracts.map((c) => c.room.property.id))],
    };
  }

  async function queryTenantVisibleInvoices(contractIds: string[], take: number) {
    if (contractIds.length === 0) {
      return [];
    }
    return db.invoice.findMany({
      where: {
        contractId: { in: contractIds },
        status: { not: INVOICE_STATUS.DRAFT },
      },
      orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
      take,
      select: INVOICE_SELECT,
    });
  }

  async function queryContractLifecycleRecords(
    contractWhere: Prisma.ContractWhereInput,
    take: number,
    existingContracts?: ContractRow[],
  ): Promise<AssistantContextRecord[]> {
    const lifecycleContractWhere = { contract: contractWhere };
    const [contracts, renewals, terminations, liquidations] = await Promise.all([
      existingContracts
        ? Promise.resolve(existingContracts)
        : db.contract.findMany({
            where: contractWhere,
            orderBy: CONTRACT_ORDER_BY,
            take,
            select: CONTRACT_SELECT,
          }),
      db.renewalRequest.findMany({
        where: lifecycleContractWhere,
        orderBy: { createdAt: 'desc' },
        take,
        select: RENEWAL_SELECT,
      }),
      db.terminationNotice.findMany({
        where: lifecycleContractWhere,
        orderBy: { createdAt: 'desc' },
        take,
        select: TERMINATION_SELECT,
      }),
      db.liquidation.findMany({
        where: lifecycleContractWhere,
        orderBy: { createdAt: 'desc' },
        take,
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
      take,
    );
  }

  async function fetchTenantIntentBatch(
    userId: string,
    intent: AssistantIntent,
    quota: number,
    scope: TenantScope,
  ): Promise<AssistantContextRecord[]> {
    switch (intent) {
      case 'ROOM_SEARCH': {
        const rooms = await db.room.findMany({
          where: PUBLIC_ROOM_VISIBILITY_WHERE,
          orderBy: [{ createdAt: 'desc' }],
          take: quota,
          select: ROOM_SELECT,
        });
        return rooms.map(mapRoomRecord);
      }
      case 'BILLING_INVOICE': {
        const invoices = await queryTenantVisibleInvoices(scope.contractIds, quota);
        const invoiceRecords = invoices.map(mapInvoiceRecord);
        const remaining = Math.max(0, quota - invoiceRecords.length);
        const contractRecords =
          remaining > 0 ? scope.contracts.slice(0, Math.min(2, remaining)).map(mapContractRecord) : [];
        return [...invoiceRecords, ...contractRecords].slice(0, quota);
      }
      case 'CONTRACT_LIFECYCLE': {
        if (scope.contractIds.length === 0) {
          return [];
        }
        return queryContractLifecycleRecords(
          { id: { in: scope.contractIds } },
          quota,
          scope.contracts,
        );
      }
      case 'REPAIR_COMPLAINT': {
        const [tickets, complaints] = await Promise.all([
          db.repairTicket.findMany({
            where: buildTenantRepairWhere(userId, scope),
            orderBy: { createdAt: 'desc' },
            take: quota,
            select: REPAIR_TICKET_SELECT,
          }),
          db.complaint.findMany({
            where: buildTenantComplaintWhere(userId, scope.contractIds),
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
      case 'VIEWING_RENTAL': {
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
      default: {
        const [invoices, tickets, complaints, appointments, rentalRequests] = await Promise.all([
          queryTenantVisibleInvoices(scope.contractIds, 3),
          db.repairTicket.findMany({
            where: buildTenantRepairWhere(userId, scope),
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: REPAIR_TICKET_SELECT,
          }),
          db.complaint.findMany({
            where: buildTenantComplaintWhere(userId, scope.contractIds),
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
            scope.contracts.slice(0, 3).map(mapContractRecord),
            invoices.map(mapInvoiceRecord),
            tickets.map(mapRepairTicketRecord),
            complaints.map(mapComplaintRecord),
            appointments.map(mapViewingRecord),
            rentalRequests.map(mapRentalRequestRecord),
          ],
          quota,
        );
      }
    }
  }

  async function fetchLandlordIntentBatch(
    userId: string,
    intent: AssistantIntent,
    quota: number,
  ): Promise<AssistantContextRecord[]> {
    const propertyWhere: Prisma.PropertyWhereInput = { landlordId: userId };
    const roomWhere: Prisma.RoomWhereInput = { property: propertyWhere };
    const repairWhere: Prisma.RepairTicketWhereInput = { property: propertyWhere };
    const contractWhere: Prisma.ContractWhereInput = { room: roomWhere };

    switch (intent) {
      case 'PROPERTY_ROOM': {
        const [properties, rooms] = await Promise.all([
          db.property.findMany({
            where: propertyWhere,
            orderBy: { createdAt: 'desc' },
            take: quota,
            select: PROPERTY_SELECT,
          }),
          db.room.findMany({
            where: roomWhere,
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
      case 'BILLING_VERIFICATION': {
        const [proofs, invoices] = await Promise.all([
          db.invoicePaymentProof.findMany({
            where: {
              status: PAYMENT_PROOF_STATUS.PENDING,
              invoice: { contract: contractWhere },
            },
            orderBy: { submittedAt: 'desc' },
            take: quota,
            select: PAYMENT_PROOF_SELECT,
          }),
          db.invoice.findMany({
            where: { contract: contractWhere },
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
      case 'CONTRACT_LIFECYCLE':
        return queryContractLifecycleRecords(contractWhere, quota);
      case 'REPAIR_TICKET': {
        const tickets = await db.repairTicket.findMany({
          where: repairWhere,
          orderBy: { createdAt: 'desc' },
          take: quota,
          select: REPAIR_TICKET_SELECT,
        });
        return tickets.map(mapRepairTicketRecord);
      }
      default: {
        const [properties, rooms, proofs, invoices, contracts, tickets] = await Promise.all([
          db.property.findMany({
            where: propertyWhere,
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: PROPERTY_SELECT,
          }),
          db.room.findMany({
            where: roomWhere,
            orderBy: { createdAt: 'desc' },
            take: 3,
            select: ROOM_SELECT,
          }),
          db.invoicePaymentProof.findMany({
            where: {
              status: PAYMENT_PROOF_STATUS.PENDING,
              invoice: { contract: contractWhere },
            },
            orderBy: { submittedAt: 'desc' },
            take: 3,
            select: PAYMENT_PROOF_SELECT,
          }),
          db.invoice.findMany({
            where: { contract: contractWhere },
            orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
            take: 3,
            select: INVOICE_SELECT,
          }),
          db.contract.findMany({
            where: contractWhere,
            orderBy: CONTRACT_ORDER_BY,
            take: 3,
            select: CONTRACT_SELECT,
          }),
          db.repairTicket.findMany({
            where: repairWhere,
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
    }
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
    switch (intent) {
      case 'PLATFORM_STATS':
        return [await fetchAdminPlatformStatsRecord()];
      case 'LANDLORD_APPROVAL': {
        const apps = await db.landlordApplication.findMany({
          where: { status: LANDLORD_APPLICATION_STATUS.PENDING },
          orderBy: { submittedAt: 'desc' },
          take: quota,
          select: LANDLORD_APPLICATION_SELECT,
        });
        return apps.map(mapLandlordAppRecord);
      }
      case 'COMPLAINT_AUDIT':
        return fetchAdminComplaintsAndAudits(quota);
      default: {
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
    }
  }

  return {
    async fetchTenantContext(userId, intent, limits, secondaryIntents) {
      const orderedIntents = buildOrderedIntents(intent, secondaryIntents);
      if (orderedIntents.length === 0) {
        return [];
      }

      const needsContractScope = orderedIntents.some((item) => item !== 'ROOM_SEARCH');
      const scope: TenantScope = needsContractScope
        ? await loadTenantScope(userId)
        : { contracts: [], contractIds: [], activeRoomIds: [], activePropertyIds: [] };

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
