import type { Prisma } from '@prisma/client';
import { prisma } from '../../infrastructure/database/prisma';
import {
  recordAuditLog,
} from '../../common/utils/audit-log.util';
import {
  createNotificationsBatch,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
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

export interface SendRemindersTxParams {
  actorId: string;
  propertyId: string;
  notifications: readonly CreateNotificationInput[];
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
        status: { in: [...RESIDENCE_REPORT_CONTRACT_STATUSES] },
        room: {
          propertyId,
          ...(roomIds && roomIds.length > 0 ? { id: { in: [...roomIds] } } : {}),
        },
      },
      select: {
        id: true,
        status: true,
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

  async sendRemindersInTx(params: SendRemindersTxParams): Promise<number> {
    if (params.notifications.length === 0) {
      return 0;
    }

    return prisma.$transaction(async (tx) => {
      const batch = await createNotificationsBatch(tx, params.notifications);
      await recordAuditLog(tx, {
        actorId: params.actorId,
        entityType: RESIDENCE_AUDIT_ENTITY_TYPE.PROPERTY,
        entityId: params.propertyId,
        action: RESIDENCE_AUDIT_ACTION.REMINDER_SENT,
        oldData: null,
        newData: {
          propertyId: params.propertyId,
          sentCount: batch.count,
          recipientIds: [...params.recipientIds],
          skippedCompleteCount: params.skippedCompleteCount,
        },
      });
      return batch.count;
    });
  },
};
