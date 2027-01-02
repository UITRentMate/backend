import type { Prisma } from '@prisma/client';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { prisma } from '../../infrastructure/database/prisma';
import {
  recordAuditLog,
} from '../../common/utils/audit-log.util';
import {
  createNotificationsBatch,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { resolveTenancyStartedAt as resolveTenancyStartedAtFromChain } from '../contracts/contract.repository';
import {
  RESIDENCE_AUDIT_ACTION,
  RESIDENCE_AUDIT_ENTITY_TYPE,
  RESIDENCE_REPORT_CONTRACT_STATUSES,
  type OwnedPropertyRow,
  type ResidenceContractRow,
  type ResidenceExportFormat,
} from './residence-report.types';

const RESIDENT_USER_SELECT = {
  id: true,
  fullName: true,
  phone: true,
  dateOfBirth: true,
  address: true,
  idCardNumber: true,
  idCardIssuedDate: true,
  idCardIssuedPlace: true,
} as const;

export interface ViewAuditLogParams {
  actorId: string;
  propertyId: string;
  rowCount: number;
  missingCount: number;
  filters: {
    roomIds: string[] | null;
    residentUserIds: string[] | null;
    newResidentsWithinDays: number | null;
  };
}

export interface ExportAuditLogParams {
  actorId: string;
  propertyId: string;
  format: ResidenceExportFormat;
  rowCount: number;
  missingCount: number;
  filters: {
    roomIds: string[] | null;
    residentUserIds: string[] | null;
    newResidentsWithinDays: number | null;
  };
}

export interface ReminderAuditLogParams {
  actorId: string;
  propertyId: string;
  sentCount: number;
  recipientIds: readonly string[];
  skippedCompleteCount: number;
}

export const ResidenceReportRepository = {
  async findOwnedProperty(
    propertyId: string,
    landlordId: string,
  ): Promise<OwnedPropertyRow | null> {
    return prisma.property.findFirst({
      where: {
        id: propertyId,
        landlordId,
      },
      select: {
        id: true,
        name: true,
        address: true,
      },
    });
  },

  async findActiveContractsWithResidents(
    propertyId: string,
    roomIds?: readonly string[],
  ): Promise<ResidenceContractRow[]> {
    return prisma.contract.findMany({
      where: {
        OR: [
          { status: { in: [...RESIDENCE_REPORT_CONTRACT_STATUSES] } },
          { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
        ],
        room: {
          propertyId,
          ...(roomIds && roomIds.length > 0 ? { id: { in: [...roomIds] } } : {}),
        },
      },
      select: {
        id: true,
        tenantId: true,
        status: true,
        renewedFromId: true,
        startDate: true,
        activatedAt: true,
        room: {
          select: {
            id: true,
            roomCode: true,
          },
        },
        tenant: {
          select: RESIDENT_USER_SELECT,
        },
        contractResidents: {
          where: { leftAt: null },
          select: {
            userId: true,
            joinedAt: true,
            user: {
              select: RESIDENT_USER_SELECT,
            },
          },
        },
      },
    });
  },

  async resolveTenancyStartedAt(contract: ResidenceContractRow): Promise<Date | null> {
    return resolveTenancyStartedAtFromChain(prisma, {
      id: contract.id,
      tenantId: contract.tenantId ?? contract.tenant.id,
      renewedFromId: contract.renewedFromId ?? null,
      activatedAt: contract.activatedAt,
      startDate: contract.startDate,
    });
  },

  async recordViewAuditLog(params: ViewAuditLogParams): Promise<void> {
    await recordAuditLog(prisma, {
      actorId: params.actorId,
      entityType: RESIDENCE_AUDIT_ENTITY_TYPE.PROPERTY,
      entityId: params.propertyId,
      action: RESIDENCE_AUDIT_ACTION.REPORT_VIEWED,
      oldData: null,
      newData: {
        propertyId: params.propertyId,
        rowCount: params.rowCount,
        missingCount: params.missingCount,
        filters: params.filters as unknown as Prisma.InputJsonValue,
      },
    });
  },

  async recordExportAuditLog(params: ExportAuditLogParams): Promise<void> {
    await recordAuditLog(prisma, {
      actorId: params.actorId,
      entityType: RESIDENCE_AUDIT_ENTITY_TYPE.PROPERTY,
      entityId: params.propertyId,
      action: RESIDENCE_AUDIT_ACTION.REPORT_EXPORTED,
      oldData: null,
      newData: {
        propertyId: params.propertyId,
        format: params.format,
        rowCount: params.rowCount,
        missingCount: params.missingCount,
        filters: params.filters as unknown as Prisma.InputJsonValue,
      },
    });
  },

  async withTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction(fn);
  },

  async createReminderNotificationsInTx(
    tx: Prisma.TransactionClient,
    notifications: readonly CreateNotificationInput[],
  ): Promise<number> {
    if (notifications.length === 0) {
      return 0;
    }
    const batch = await createNotificationsBatch(tx, notifications);
    return batch.count;
  },

  async recordReminderAuditInTx(
    tx: Prisma.TransactionClient,
    params: ReminderAuditLogParams,
  ): Promise<void> {
    await recordAuditLog(tx, {
      actorId: params.actorId,
      entityType: RESIDENCE_AUDIT_ENTITY_TYPE.PROPERTY,
      entityId: params.propertyId,
      action: RESIDENCE_AUDIT_ACTION.REMINDER_SENT,
      oldData: null,
      newData: {
        propertyId: params.propertyId,
        sentCount: params.sentCount,
        recipientIds: [...params.recipientIds],
        skippedCompleteCount: params.skippedCompleteCount,
      },
    });
  },
};
