import type { Prisma } from '@prisma/client';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  OPEN_COMPLAINT_STATUSES,
} from '../../common/constants/admin-complaint.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { recordAuditLog, type RecordAuditLogInput } from '../../common/utils/audit-log.util';
import {
  createNotificationsBatch,
  type CreateNotificationInput,
} from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import {
  COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
  type ComplaintDetailRow,
  type ComplaintEvidenceAuditRow,
  type ComplaintListRow,
  type ComplaintMutationRow,
  type ContractTargetRow,
  type CreateComplaintRepoInput,
  type OriginTicketContextRow,
  type PrismaDbClient,
  type RoomTargetRow,
  type UpdateComplaintRepoInput,
  type UserTargetRow,
} from './complaint.types';

const USER_SUMMARY_SELECT = {
  id: true,
  fullName: true,
  avatarUrl: true,
  role: true,
} satisfies Prisma.UserSelect;

const ROOM_SUMMARY_SELECT = {
  id: true,
  roomCode: true,
  property: {
    select: {
      id: true,
      name: true,
    },
  },
} satisfies Prisma.RoomSelect;

const COMPLAINT_LIST_SELECT = {
  id: true,
  subject: true,
  reason: true,
  status: true,
  originTicketId: true,
  contractId: true,
  evidenceUrl: true,
  extraEvidenceUrl: true,
  createdAt: true,
  updatedAt: true,
  reporter: { select: USER_SUMMARY_SELECT },
  targetUser: { select: USER_SUMMARY_SELECT },
  targetRoom: { select: ROOM_SUMMARY_SELECT },
  handledBy: { select: USER_SUMMARY_SELECT },
} satisfies Prisma.ComplaintSelect;

const COMPLAINT_DETAIL_SELECT = {
  id: true,
  reporterId: true,
  targetUserId: true,
  targetRoomId: true,
  originTicketId: true,
  contractId: true,
  subject: true,
  reason: true,
  description: true,
  evidenceUrl: true,
  evidenceRequestMessage: true,
  extraEvidenceUrl: true,
  evidenceNote: true,
  status: true,
  handledById: true,
  resolution: true,
  createdAt: true,
  updatedAt: true,
  reporter: { select: USER_SUMMARY_SELECT },
  targetUser: { select: USER_SUMMARY_SELECT },
  targetRoom: { select: ROOM_SUMMARY_SELECT },
  originTicket: {
    select: {
      id: true,
      title: true,
      status: true,
      createdAt: true,
    },
  },
  contract: {
    select: {
      id: true,
      status: true,
      startDate: true,
      endDate: true,
      liquidation: {
        select: {
          id: true,
          status: true,
        },
      },
    },
  },
  handledBy: { select: USER_SUMMARY_SELECT },
} satisfies Prisma.ComplaintSelect;

const COMPLAINT_MUTATION_SELECT = {
  id: true,
  reporterId: true,
  targetUserId: true,
  targetRoomId: true,
  originTicketId: true,
  contractId: true,
  subject: true,
  reason: true,
  status: true,
  handledById: true,
  evidenceUrl: true,
  evidenceRequestMessage: true,
  extraEvidenceUrl: true,
  evidenceNote: true,
  resolution: true,
  contract: {
    select: {
      id: true,
      liquidation: {
        select: {
          id: true,
          status: true,
        },
      },
    },
  },
} satisfies Prisma.ComplaintSelect;

export class ComplaintRepository {
  public static async withTransaction<T>(
    fn: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return prisma.$transaction((tx) => fn(tx));
  }

  public static async lockComplaintRow(
    tx: Prisma.TransactionClient,
    complaintId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM complaints WHERE id = ${complaintId}::uuid FOR UPDATE
    `;
    return rows.length > 0;
  }

  public static async lockRepairTicketRow(
    tx: Prisma.TransactionClient,
    ticketId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM repair_tickets WHERE id = ${ticketId}::uuid FOR UPDATE
    `;
    return rows.length > 0;
  }

  public static async lockContractRow(
    tx: Prisma.TransactionClient,
    contractId: string,
  ): Promise<boolean> {
    const rows = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM contracts WHERE id = ${contractId}::uuid FOR UPDATE
    `;
    return rows.length > 0;
  }

  public static async findOriginTicketContext(
    db: PrismaDbClient | undefined,
    ticketId: string,
  ): Promise<OriginTicketContextRow | null> {
    const client = db ?? prisma;
    return client.repairTicket.findUnique({
      where: { id: ticketId },
      select: {
        id: true,
        propertyId: true,
        roomId: true,
        createdById: true,
        title: true,
        status: true,
        createdAt: true,
        property: {
          select: {
            id: true,
            landlordId: true,
          },
        },
        room: {
          select: {
            id: true,
          },
        },
      },
    });
  }

  public static async findResidentActiveOrLiquidatingContractForRoom(
    db: PrismaDbClient | undefined,
    roomId: string,
    userId: string,
  ): Promise<{ id: string } | null> {
    const client = db ?? prisma;
    return client.contract.findFirst({
      where: {
        roomId,
        status: {
          in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING],
        },
        OR: [
          { tenantId: userId },
          {
            contractResidents: {
              some: {
                userId,
                leftAt: null,
              },
            },
          },
        ],
      },
      orderBy: [{ activatedAt: 'desc' }, { startDate: 'desc' }, { id: 'desc' }],
      select: {
        id: true,
      },
    });
  }

  public static async hasActiveOrLiquidatingResidencyForProperty(
    db: PrismaDbClient | undefined,
    propertyId: string,
    userId: string,
  ): Promise<boolean> {
    const client = db ?? prisma;
    const found = await client.contract.findFirst({
      where: {
        room: { propertyId },
        status: {
          in: [CONTRACT_STATUS.ACTIVE, CONTRACT_STATUS.LIQUIDATING],
        },
        OR: [
          { tenantId: userId },
          {
            contractResidents: {
              some: {
                userId,
                leftAt: null,
              },
            },
          },
        ],
      },
      select: {
        id: true,
      },
    });
    return Boolean(found);
  }

  public static async findContractTargetById(
    db: PrismaDbClient | undefined,
    contractId: string,
  ): Promise<ContractTargetRow | null> {
    const client = db ?? prisma;
    return client.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        roomId: true,
        tenantId: true,
        status: true,
        room: {
          select: {
            id: true,
            property: {
              select: {
                id: true,
                landlordId: true,
              },
            },
          },
        },
      },
    });
  }

  public static async findRoomTargetById(
    db: PrismaDbClient | undefined,
    roomId: string,
  ): Promise<RoomTargetRow | null> {
    const client = db ?? prisma;
    return client.room.findUnique({
      where: { id: roomId },
      select: {
        id: true,
        isArchived: true,
        adminLocked: true,
        visibilityStatus: true,
        property: {
          select: {
            id: true,
            landlordId: true,
            status: true,
          },
        },
      },
    });
  }

  public static async findUserTargetById(
    db: PrismaDbClient | undefined,
    userId: string,
  ): Promise<UserTargetRow | null> {
    const client = db ?? prisma;
    return client.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        accountStatus: true,
      },
    });
  }

  public static async findActiveAdminIds(db: PrismaDbClient | undefined): Promise<string[]> {
    const client = db ?? prisma;
    const admins = await client.user.findMany({
      where: {
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
      },
      select: {
        id: true,
      },
    });
    return admins.map((admin) => admin.id);
  }

  public static async findOpenComplaintByOriginTicketId(
    db: PrismaDbClient | undefined,
    originTicketId: string,
  ): Promise<{ id: string } | null> {
    const client = db ?? prisma;
    return client.complaint.findFirst({
      where: {
        originTicketId,
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
      },
      select: { id: true },
    });
  }

  public static async findOpenComplaintByContractReason(
    db: PrismaDbClient | undefined,
    reporterId: string,
    contractId: string,
    reason: string,
  ): Promise<{ id: string } | null> {
    const client = db ?? prisma;
    return client.complaint.findFirst({
      where: {
        reporterId,
        contractId,
        reason,
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
      },
      select: { id: true },
    });
  }

  public static async findOpenComplaintByRoomReason(
    db: PrismaDbClient | undefined,
    reporterId: string,
    targetRoomId: string,
    reason: string,
  ): Promise<{ id: string } | null> {
    const client = db ?? prisma;
    return client.complaint.findFirst({
      where: {
        reporterId,
        targetRoomId,
        reason,
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
      },
      select: { id: true },
    });
  }

  public static async findOpenComplaintByUserReason(
    db: PrismaDbClient | undefined,
    reporterId: string,
    targetUserId: string,
    reason: string,
  ): Promise<{ id: string } | null> {
    const client = db ?? prisma;
    return client.complaint.findFirst({
      where: {
        reporterId,
        targetUserId,
        reason,
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
      },
      select: { id: true },
    });
  }

  public static async hasReporterRoomRelationship(
    db: PrismaDbClient | undefined,
    reporterId: string,
    roomId: string,
  ): Promise<boolean> {
    const client = db ?? prisma;
    const contract = await client.contract.findFirst({
      where: {
        roomId,
        OR: [
          { tenantId: reporterId },
          { contractResidents: { some: { userId: reporterId } } },
        ],
      },
      select: { id: true },
    });
    if (contract) return true;

    const viewing = await client.viewingAppointment.findFirst({
      where: { roomId, tenantId: reporterId },
      select: { id: true },
    });
    if (viewing) return true;

    const rentalRequest = await client.rentalRequest.findFirst({
      where: { roomId, tenantId: reporterId },
      select: { id: true },
    });
    return Boolean(rentalRequest);
  }

  public static async hasPriorUserInteraction(
    db: PrismaDbClient | undefined,
    actorId: string,
    targetUserId: string,
  ): Promise<boolean> {
    const client = db ?? prisma;
    const contract = await client.contract.findFirst({
      where: {
        OR: [
          {
            AND: [
              { OR: [{ tenantId: actorId }, { contractResidents: { some: { userId: actorId } } }] },
              {
                OR: [
                  { tenantId: targetUserId },
                  { contractResidents: { some: { userId: targetUserId } } },
                  { room: { property: { landlordId: targetUserId } } },
                ],
              },
            ],
          },
          {
            AND: [
              { OR: [{ tenantId: targetUserId }, { contractResidents: { some: { userId: targetUserId } } }] },
              {
                OR: [
                  { tenantId: actorId },
                  { contractResidents: { some: { userId: actorId } } },
                  { room: { property: { landlordId: actorId } } },
                ],
              },
            ],
          },
        ],
      },
      select: { id: true },
    });
    if (contract) return true;

    const viewing = await client.viewingAppointment.findFirst({
      where: {
        OR: [
          { tenantId: actorId, room: { property: { landlordId: targetUserId } } },
          { tenantId: targetUserId, room: { property: { landlordId: actorId } } },
        ],
      },
      select: { id: true },
    });
    if (viewing) return true;

    const rentalRequest = await client.rentalRequest.findFirst({
      where: {
        OR: [
          { tenantId: actorId, room: { property: { landlordId: targetUserId } } },
          { tenantId: targetUserId, room: { property: { landlordId: actorId } } },
        ],
      },
      select: { id: true },
    });
    if (rentalRequest) return true;

    const conversation = await client.conversation.findFirst({
      where: {
        AND: [
          { participants: { some: { userId: actorId } } },
          { participants: { some: { userId: targetUserId } } },
        ],
      },
      select: { id: true },
    });
    if (conversation) return true;

    const connection = await client.roommateConnection.findFirst({
      where: {
        OR: [
          { senderProfile: { userId: actorId }, receiverProfile: { userId: targetUserId } },
          { senderProfile: { userId: targetUserId }, receiverProfile: { userId: actorId } },
        ],
      },
      select: { id: true },
    });
    if (connection) return true;

    const sharedGroupMember = await client.roommateGroupMember.findFirst({
      where: {
        profile: { userId: actorId },
        group: {
          members: {
            some: {
              profile: { userId: targetUserId },
            },
          },
        },
      },
      select: { id: true },
    });
    return Boolean(sharedGroupMember);
  }

  public static async createComplaint(
    tx: Prisma.TransactionClient,
    data: CreateComplaintRepoInput,
  ): Promise<ComplaintDetailRow> {
    return tx.complaint.create({
      data: {
        id: data.id,
        reporterId: data.reporterId,
        targetUserId: data.targetUserId,
        targetRoomId: data.targetRoomId,
        originTicketId: data.originTicketId,
        contractId: data.contractId,
        subject: data.subject,
        reason: data.reason,
        description: data.description,
        evidenceUrl: data.evidenceUrl,
        status: data.status,
      },
      select: COMPLAINT_DETAIL_SELECT,
    });
  }

  public static async findComplaintsPaginated(
    where: Prisma.ComplaintWhereInput,
    page: number,
    limit: number,
  ): Promise<{ items: ComplaintListRow[]; total: number }> {
    const [items, total] = await Promise.all([
      prisma.complaint.findMany({
        where,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip: (page - 1) * limit,
        take: limit,
        select: COMPLAINT_LIST_SELECT,
      }),
      prisma.complaint.count({ where }),
    ]);
    return { items, total };
  }

  public static async findComplaintDetailById(
    db: PrismaDbClient | undefined,
    complaintId: string,
    scopeWhere?: Prisma.ComplaintWhereInput,
  ): Promise<ComplaintDetailRow | null> {
    const client = db ?? prisma;
    const where: Prisma.ComplaintWhereInput =
      scopeWhere && Object.keys(scopeWhere).length > 0
        ? { AND: [{ id: complaintId }, scopeWhere] }
        : { id: complaintId };

    return client.complaint.findFirst({
      where,
      select: COMPLAINT_DETAIL_SELECT,
    });
  }

  public static async findComplaintForMutation(
    db: PrismaDbClient | undefined,
    complaintId: string,
  ): Promise<ComplaintMutationRow | null> {
    const client = db ?? prisma;
    return client.complaint.findUnique({
      where: { id: complaintId },
      select: COMPLAINT_MUTATION_SELECT,
    });
  }

  public static async updateComplaint(
    tx: Prisma.TransactionClient,
    complaintId: string,
    data: UpdateComplaintRepoInput,
  ): Promise<void> {
    await tx.complaint.update({
      where: { id: complaintId },
      data: {
        ...(data.status !== undefined ? { status: data.status } : {}),
        ...(data.handledById !== undefined ? { handledById: data.handledById } : {}),
        ...(data.evidenceRequestMessage !== undefined
          ? { evidenceRequestMessage: data.evidenceRequestMessage }
          : {}),
        ...(data.extraEvidenceUrl !== undefined ? { extraEvidenceUrl: data.extraEvidenceUrl } : {}),
        ...(data.evidenceNote !== undefined ? { evidenceNote: data.evidenceNote } : {}),
        ...(data.resolution !== undefined ? { resolution: data.resolution } : {}),
      },
      select: { id: true },
    });
  }

  public static async findEvidenceAuditLogs(
    db: PrismaDbClient | undefined,
    complaintId: string,
  ): Promise<ComplaintEvidenceAuditRow[]> {
    const client = db ?? prisma;
    return client.auditLog.findMany({
      where: {
        entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
        entityId: complaintId,
        action: {
          in: [
            AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED,
            COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
          ],
        },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        actorId: true,
        action: true,
        newData: true,
        createdAt: true,
      },
    });
  }

  public static async recordComplaintAudit(
    tx: Prisma.TransactionClient,
    input: RecordAuditLogInput,
  ): Promise<void> {
    await recordAuditLog(tx, input);
  }

  public static async createComplaintNotifications(
    tx: Prisma.TransactionClient,
    inputs: readonly CreateNotificationInput[],
  ): Promise<void> {
    await createNotificationsBatch(tx, inputs);
  }

  /**
   * Kiểm tra hợp đồng có đang bị ràng buộc bởi khiếu nại mở nào hay không (Q6 / BE-P4-07).
   */
  public static async hasOpenComplaintForContract(
    contractId: string,
    db: PrismaDbClient = prisma,
  ): Promise<boolean> {
    const contract = await db.contract.findUnique({
      where: { id: contractId },
      select: {
        id: true,
        roomId: true,
        tenantId: true,
        startDate: true,
        activatedAt: true,
        contractResidents: {
          select: {
            userId: true,
          },
        },
      },
    });

    if (!contract) {
      return false;
    }

    const contractEffectiveStart = contract.activatedAt ?? contract.startDate;
    const tenantPartyIds = Array.from(
      new Set([contract.tenantId, ...contract.contractResidents.map((resident) => resident.userId)]),
    );

    const openComplaint = await db.complaint.findFirst({
      where: {
        status: { in: [...OPEN_COMPLAINT_STATUSES] },
        OR: [
          { contractId: contract.id },
          {
            contractId: null,
            targetRoomId: contract.roomId,
            createdAt: { gte: contractEffectiveStart },
            OR: [
              { reporterId: { in: tenantPartyIds } },
              { targetUserId: { in: tenantPartyIds } },
            ],
          },
        ],
      },
      select: { id: true },
    });

    return Boolean(openComplaint);
  }
}
