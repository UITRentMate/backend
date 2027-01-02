import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
  COMPLAINT_STATUS,
  OPEN_COMPLAINT_STATUSES,
  type ComplaintReasonCode,
  type ComplaintStatus,
} from '../../common/constants/admin-complaint.constants';
import { LIQUIDATION_STATUS } from '../../common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  NOTIFICATION_EVENT_TYPE,
  PHASE3_TIME_LIMITS_MS,
  REPAIR_TICKET_STATUS,
} from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { toAuditAssetSummary } from '../../common/utils/audit-log.util';
import type { CreateNotificationInput } from '../../common/utils/notification.util';
import { mapComplaintDetail, mapComplaintListItem } from './complaint.mapper';
import { ComplaintRepository } from './complaint.repository';
import {
  COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
  type ComplaintDetailDTO,
  type ComplaintMutationRow,
  type CreateComplaintInput,
  type ListComplaintsQuery,
  type PaginatedComplaintsDTO,
  type PrismaDbClient,
  type RequestComplaintEvidenceInput,
  type ResolveComplaintInput,
  type SubmitComplaintEvidenceInput,
  type UploadedComplaintEvidence,
} from './complaint.types';
import {
  cleanupUploadedComplaintEvidence,
  uploadComplaintEvidenceToCloudinary,
} from './complaint.upload';

const COMPLAINT_NOT_FOUND_MESSAGE = 'Khiếu nại không tồn tại hoặc bạn không có quyền truy cập';
const COMPLAINT_ALREADY_CLOSED_MESSAGE = 'Khiếu nại đã được đóng trước đó';
const REPAIR_TICKET_NOT_FOUND_MESSAGE =
  'Phiếu sự cố không tồn tại hoặc bạn không có quyền truy cập';
const CONTRACT_NOT_FOUND_MESSAGE = 'Hợp đồng không tồn tại hoặc bạn không có quyền truy cập';

const COMPLAINT_REASON_LABELS: Record<ComplaintReasonCode, string> = {
  UNRESOLVED_REPAIR_72H: 'Sự cố quá 72 giờ chưa xử lý',
  LIQUIDATION_DISPUTE: 'Tranh chấp thanh lý',
  FRAUD: 'Nghi ngờ lừa đảo',
  ILLEGAL_PRICE_CHANGE: 'Tự ý thay đổi giá thuê',
  PROPERTY_MISREPRESENTATION: 'Thông tin phòng trọ sai lệch',
  OTHER: 'Lý do khác',
};

function assertComplaintOpen(status: string): void {
  if (!OPEN_COMPLAINT_STATUSES.includes(status as ComplaintStatus)) {
    throw new ApiError(409, 'COMPLAINT_ALREADY_CLOSED', COMPLAINT_ALREADY_CLOSED_MESSAGE);
  }
}

function isComplaintParty(
  complaint: Pick<ComplaintMutationRow, 'reporterId' | 'targetUserId'>,
  actorId: string,
): boolean {
  return (
    isSameUuid(actorId, complaint.reporterId) ||
    (complaint.targetUserId !== null && isSameUuid(actorId, complaint.targetUserId))
  );
}

async function loadLockedComplaint(
  tx: Prisma.TransactionClient,
  complaintId: string,
): Promise<ComplaintMutationRow> {
  await ComplaintRepository.lockComplaintRow(tx, complaintId);
  const complaint = await ComplaintRepository.findComplaintForMutation(tx, complaintId);
  if (!complaint) {
    throw new ApiError(404, 'COMPLAINT_NOT_FOUND', COMPLAINT_NOT_FOUND_MESSAGE);
  }
  return complaint;
}

async function reloadComplaintDetailInTx(
  tx: Prisma.TransactionClient,
  complaintId: string,
): Promise<ComplaintDetailDTO> {
  const [detail, evidenceLogs] = await Promise.all([
    ComplaintRepository.findComplaintDetailById(tx, complaintId),
    ComplaintRepository.findEvidenceAuditLogs(tx, complaintId),
  ]);
  if (!detail) {
    throw new ApiError(404, 'COMPLAINT_NOT_FOUND', COMPLAINT_NOT_FOUND_MESSAGE);
  }
  return mapComplaintDetail(detail, evidenceLogs);
}

interface ResolvedComplaintTargets {
  targetUserId: string | null;
  targetRoomId: string | null;
  originTicketId: string | null;
  contractId: string | null;
}

function normalizeUuid(value: string): string {
  return value.trim().toLowerCase();
}

function isSameUuid(left: string, right: string): boolean {
  return normalizeUuid(left) === normalizeUuid(right);
}

export function formatNotificationTitle(title: string, maxLength = 160): string {
  const trimmed = title.trim();
  const codePoints = [...trimmed];
  if (codePoints.length <= maxLength) {
    return trimmed;
  }
  return `${codePoints.slice(0, maxLength - 3).join('').trimEnd()}...`;
}

export function buildComplaintReadScope(currentUser: CurrentUser): Prisma.ComplaintWhereInput {
  if (currentUser.role === 'ADMIN') {
    return {};
  }

  const actorId = normalizeUuid(currentUser.id);
  return {
    OR: [
      { reporterId: actorId },
      { targetUserId: actorId },
      { targetRoom: { property: { landlordId: actorId } } },
      {
        contract: {
          OR: [{ tenantId: actorId }, { room: { property: { landlordId: actorId } } }],
        },
      },
    ],
  };
}

function deduplicateNotifications(
  inputs: readonly CreateNotificationInput[],
  excludeRecipientId?: string,
): CreateNotificationInput[] {
  const seen = new Set<string>();
  const result: CreateNotificationInput[] = [];

  for (const item of inputs) {
    const normalizedRecipient = normalizeUuid(item.recipientId);
    if (excludeRecipientId && isSameUuid(normalizedRecipient, excludeRecipientId)) {
      continue;
    }
    if (seen.has(normalizedRecipient)) {
      continue;
    }
    seen.add(normalizedRecipient);
    result.push(item);
  }

  return result;
}

async function resolveOriginTicketBranch(
  db: PrismaDbClient | undefined,
  input: CreateComplaintInput,
  currentUser: CurrentUser,
  now: Date,
): Promise<ResolvedComplaintTargets> {
  const originTicketId = input.originTicketId!;
  if (currentUser.role !== 'TENANT') {
    throw new ApiError(404, 'REPAIR_TICKET_NOT_FOUND', REPAIR_TICKET_NOT_FOUND_MESSAGE);
  }

  const actorId = normalizeUuid(currentUser.id);
  const ticket = await ComplaintRepository.findOriginTicketContext(db, originTicketId);
  if (!ticket) {
    throw new ApiError(404, 'REPAIR_TICKET_NOT_FOUND', REPAIR_TICKET_NOT_FOUND_MESSAGE);
  }

  let resolvedContractId: string | null = null;
  if (ticket.roomId !== null) {
    const residentContract =
      await ComplaintRepository.findResidentActiveOrLiquidatingContractForRoom(
        db,
        ticket.roomId,
        actorId,
      );
    const isCreator = isSameUuid(ticket.createdById, actorId);
    if (!isCreator && !residentContract) {
      throw new ApiError(404, 'REPAIR_TICKET_NOT_FOUND', REPAIR_TICKET_NOT_FOUND_MESSAGE);
    }
    // Chỉ gắn contractId nếu chính người gọi đang là cư dân ACTIVE/LIQUIDATING tại phòng,
    // tránh gắn nhầm hợp đồng của người thuê mới sau khi người tạo phiếu đã thanh lý.
    resolvedContractId = residentContract ? residentContract.id : null;
  } else {
    const isCreator = isSameUuid(ticket.createdById, actorId);
    const hasResidency = isCreator
      ? true
      : await ComplaintRepository.hasActiveOrLiquidatingResidencyForProperty(
          db,
          ticket.propertyId,
          actorId,
        );
    if (!hasResidency) {
      throw new ApiError(404, 'REPAIR_TICKET_NOT_FOUND', REPAIR_TICKET_NOT_FOUND_MESSAGE);
    }
  }

  if (ticket.status !== REPAIR_TICKET_STATUS.OPEN) {
    throw new ApiError(
      422,
      'REPAIR_TICKET_NOT_ESCALATABLE',
      'Phiếu sự cố không còn ở trạng thái chờ tiếp nhận để leo thang khiếu nại',
    );
  }

  if (now.getTime() - ticket.createdAt.getTime() < PHASE3_TIME_LIMITS_MS.REPAIR_ESCALATION_WAIT_MS) {
    throw new ApiError(
      422,
      'REPAIR_ESCALATION_TOO_EARLY',
      'Chỉ có thể leo thang khiếu nại khi phiếu sự cố ở trạng thái chờ tiếp nhận quá 72 giờ',
    );
  }

  const resolvedTargetRoomId = ticket.roomId;
  const resolvedTargetUserId = ticket.property.landlordId;

  if (isSameUuid(resolvedTargetUserId, actorId)) {
    throw new ApiError(
      422,
      'CANNOT_COMPLAINT_SELF',
      'Không thể gửi khiếu nại đối với chính tài khoản hoặc phòng trọ của mình',
    );
  }

  if (input.targetRoomId !== undefined) {
    if (resolvedTargetRoomId === null || !isSameUuid(input.targetRoomId, resolvedTargetRoomId)) {
      throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
        targetRoomId: ['targetRoomId không khớp với phòng của phiếu sự cố'],
      });
    }
  }

  if (input.targetUserId !== undefined && !isSameUuid(input.targetUserId, resolvedTargetUserId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      targetUserId: ['targetUserId không khớp với chủ khu trọ của phiếu sự cố'],
    });
  }

  const duplicate = await ComplaintRepository.findOpenComplaintByOriginTicketId(db, ticket.id);
  if (duplicate) {
    throw new ApiError(
      409,
      'DUPLICATE_OPEN_COMPLAINT',
      'Đã tồn tại khiếu nại đang mở cho phiếu sự cố này',
    );
  }

  return {
    targetUserId: resolvedTargetUserId,
    targetRoomId: resolvedTargetRoomId,
    originTicketId: ticket.id,
    contractId: resolvedContractId,
  };
}

async function resolveContractBranch(
  db: PrismaDbClient | undefined,
  input: CreateComplaintInput,
  currentUser: CurrentUser,
): Promise<ResolvedComplaintTargets> {
  const actorId = normalizeUuid(currentUser.id);
  const contract = await ComplaintRepository.findContractTargetById(db, input.contractId!);
  if (!contract) {
    throw new ApiError(404, 'CONTRACT_NOT_FOUND', CONTRACT_NOT_FOUND_MESSAGE);
  }

  const isTenant = isSameUuid(contract.tenantId, actorId);
  const isLandlord = isSameUuid(contract.room.property.landlordId, actorId);
  if (!isTenant && !isLandlord) {
    throw new ApiError(404, 'CONTRACT_NOT_FOUND', CONTRACT_NOT_FOUND_MESSAGE);
  }

  if (contract.status === CONTRACT_STATUS.DRAFT) {
    throw new ApiError(
      422,
      'INVALID_CONTRACT_STATUS',
      'Không thể gửi khiếu nại cho hợp đồng đang ở trạng thái nháp',
    );
  }

  const resolvedTargetRoomId = contract.roomId;
  const resolvedTargetUserId = isTenant ? contract.room.property.landlordId : contract.tenantId;

  if (isSameUuid(resolvedTargetUserId, actorId)) {
    throw new ApiError(
      422,
      'CANNOT_COMPLAINT_SELF',
      'Không thể gửi khiếu nại đối với chính tài khoản hoặc phòng trọ của mình',
    );
  }

  if (input.targetRoomId !== undefined && !isSameUuid(input.targetRoomId, resolvedTargetRoomId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      targetRoomId: ['targetRoomId không khớp với phòng của hợp đồng'],
    });
  }

  if (input.targetUserId !== undefined && !isSameUuid(input.targetUserId, resolvedTargetUserId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      targetUserId: ['targetUserId không khớp với bên còn lại của hợp đồng'],
    });
  }

  const duplicate = await ComplaintRepository.findOpenComplaintByContractReason(
    db,
    actorId,
    contract.id,
    input.reason,
  );
  if (duplicate) {
    throw new ApiError(
      409,
      'DUPLICATE_OPEN_COMPLAINT',
      'Đã tồn tại khiếu nại đang mở với cùng lý do cho hợp đồng này',
    );
  }

  return {
    targetUserId: resolvedTargetUserId,
    targetRoomId: resolvedTargetRoomId,
    originTicketId: null,
    contractId: contract.id,
  };
}

async function resolveRoomBranch(
  db: PrismaDbClient | undefined,
  input: CreateComplaintInput,
  currentUser: CurrentUser,
): Promise<ResolvedComplaintTargets> {
  const actorId = normalizeUuid(currentUser.id);
  const room = await ComplaintRepository.findRoomTargetById(db, input.targetRoomId!);
  if (!room) {
    throw new ApiError(404, 'ROOM_NOT_FOUND', 'Phòng trọ không tồn tại');
  }

  const resolvedTargetUserId = room.property.landlordId;

  if (input.targetUserId !== undefined && !isSameUuid(input.targetUserId, resolvedTargetUserId)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu đầu vào không hợp lệ', {
      targetUserId: ['targetUserId không khớp với chủ sở hữu của phòng trọ'],
    });
  }

  if (isSameUuid(resolvedTargetUserId, actorId)) {
    throw new ApiError(
      422,
      'CANNOT_COMPLAINT_SELF',
      'Không thể gửi khiếu nại đối với chính tài khoản hoặc phòng trọ của mình',
    );
  }

  if (room.isArchived || room.property.status !== 'ACTIVE') {
    throw new ApiError(409, 'ROOM_UNAVAILABLE', 'Phòng trọ không còn hoạt động để gửi khiếu nại');
  }

  if (room.visibilityStatus !== 'VISIBLE' || room.adminLocked === true) {
    const hasRelationship = await ComplaintRepository.hasReporterRoomRelationship(
      db,
      actorId,
      room.id,
    );
    if (!hasRelationship) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Bạn chỉ có thể khiếu nại phòng đang ẩn hoặc bị khóa nếu từng có giao dịch liên quan',
      );
    }
  }

  const duplicate = await ComplaintRepository.findOpenComplaintByRoomReason(
    db,
    actorId,
    room.id,
    input.reason,
  );
  if (duplicate) {
    throw new ApiError(
      409,
      'DUPLICATE_OPEN_COMPLAINT',
      'Đã tồn tại khiếu nại đang mở với cùng lý do cho phòng trọ này',
    );
  }

  return {
    targetUserId: resolvedTargetUserId,
    targetRoomId: room.id,
    originTicketId: null,
    contractId: null,
  };
}

async function resolveUserBranch(
  db: PrismaDbClient | undefined,
  input: CreateComplaintInput,
  currentUser: CurrentUser,
): Promise<ResolvedComplaintTargets> {
  const actorId = normalizeUuid(currentUser.id);
  const targetUserId = input.targetUserId!;

  if (isSameUuid(targetUserId, actorId)) {
    throw new ApiError(
      422,
      'CANNOT_COMPLAINT_SELF',
      'Không thể gửi khiếu nại đối với chính tài khoản hoặc phòng trọ của mình',
    );
  }

  const targetUser = await ComplaintRepository.findUserTargetById(db, targetUserId);
  if (!targetUser) {
    throw new ApiError(404, 'USER_NOT_FOUND', 'Người dùng không tồn tại');
  }

  if (targetUser.role === 'ADMIN') {
    throw new ApiError(
      422,
      'CANNOT_COMPLAINT_ADMIN',
      'Không thể gửi khiếu nại đối với tài khoản quản trị viên',
    );
  }

  const hasInteraction = await ComplaintRepository.hasPriorUserInteraction(
    db,
    actorId,
    targetUser.id,
  );
  if (!hasInteraction) {
    throw new ApiError(
      403,
      'NO_PRIOR_INTERACTION',
      'Bạn chỉ có thể khiếu nại người dùng đã từng tương tác trên hệ thống',
    );
  }

  const duplicate = await ComplaintRepository.findOpenComplaintByUserReason(
    db,
    actorId,
    targetUser.id,
    input.reason,
  );
  if (duplicate) {
    throw new ApiError(
      409,
      'DUPLICATE_OPEN_COMPLAINT',
      'Đã tồn tại khiếu nại đang mở với cùng lý do đối với người dùng này',
    );
  }

  return {
    targetUserId: targetUser.id,
    targetRoomId: null,
    originTicketId: null,
    contractId: null,
  };
}

async function resolveCreateComplaintTargets(
  db: PrismaDbClient | undefined,
  input: CreateComplaintInput,
  currentUser: CurrentUser,
  now: Date,
): Promise<ResolvedComplaintTargets> {
  if (input.originTicketId) {
    return resolveOriginTicketBranch(db, input, currentUser, now);
  }
  if (input.contractId) {
    return resolveContractBranch(db, input, currentUser);
  }
  if (input.targetRoomId) {
    return resolveRoomBranch(db, input, currentUser);
  }
  return resolveUserBranch(db, input, currentUser);
}

export class ComplaintService {
  public static async createComplaint(
    input: CreateComplaintInput,
    file: Express.Multer.File | undefined,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const actorId = normalizeUuid(currentUser.id);
    const complaintId = randomUUID();
    let uploaded: UploadedComplaintEvidence | null = null;
    if (file) {
      // Pre-check toàn bộ điều kiện nghiệp vụ trước khi upload Cloudinary để không tạo ảnh rác khi lỗi
      await resolveCreateComplaintTargets(undefined, input, currentUser, new Date());
      uploaded = await uploadComplaintEvidenceToCloudinary(file, {
        complaintId,
        stage: 'initial',
      });
    }

    try {
      return await ComplaintRepository.withTransaction(async (tx) => {
        if (input.originTicketId) {
          await ComplaintRepository.lockRepairTicketRow(tx, input.originTicketId);
        } else if (input.contractId) {
          await ComplaintRepository.lockContractRow(tx, input.contractId);
        }

        const targets = await resolveCreateComplaintTargets(tx, input, currentUser, new Date());

        const created = await ComplaintRepository.createComplaint(tx, {
          id: complaintId,
          reporterId: actorId,
          targetUserId: targets.targetUserId,
          targetRoomId: targets.targetRoomId,
          originTicketId: targets.originTicketId,
          contractId: targets.contractId,
          subject: input.subject,
          reason: input.reason,
          description: input.description,
          evidenceUrl: uploaded?.secureUrl ?? null,
          status: COMPLAINT_STATUS.SUBMITTED,
        });

        await ComplaintRepository.recordComplaintAudit(tx, {
          actorId,
          entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          entityId: created.id,
          action: AUDIT_ACTION.COMPLAINT_SUBMITTED,
          oldData: null,
          newData: {
            reason: input.reason,
            subject: input.subject,
            status: COMPLAINT_STATUS.SUBMITTED,
            targetUserId: targets.targetUserId,
            targetRoomId: targets.targetRoomId,
            originTicketId: targets.originTicketId,
            contractId: targets.contractId,
            hasEvidence: Boolean(uploaded),
          },
        });

        const activeAdminIds = await ComplaintRepository.findActiveAdminIds(tx);
        const notificationInputs: CreateNotificationInput[] = [];

        if (targets.targetUserId) {
          notificationInputs.push({
            recipientId: targets.targetUserId,
            title: formatNotificationTitle(`Bạn nhận được khiếu nại mới: ${input.subject}`),
            eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED,
            payload: {
              content: `${currentUser.fullName} đã gửi khiếu nại "${input.subject}".`,
              actionUrl: `/complaints/${created.id}`,
              relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
              relatedEntityId: created.id,
              metadata: {
                complaintId: created.id,
                reason: input.reason,
                status: COMPLAINT_STATUS.SUBMITTED,
              },
            },
          });
        }

        for (const adminId of activeAdminIds) {
          notificationInputs.push({
            recipientId: adminId,
            title: formatNotificationTitle(`Khiếu nại mới cần thụ lý: ${input.subject}`),
            eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED,
            payload: {
              content: `${currentUser.fullName} vừa tạo khiếu nại mới (${COMPLAINT_REASON_LABELS[input.reason]}).`,
              actionUrl: `/admin/complaints/${created.id}`,
              relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
              relatedEntityId: created.id,
              metadata: {
                complaintId: created.id,
                reason: input.reason,
                status: COMPLAINT_STATUS.SUBMITTED,
              },
            },
          });
        }

        const uniqueNotifications = deduplicateNotifications(notificationInputs, actorId);
        await ComplaintRepository.createComplaintNotifications(tx, uniqueNotifications);

        return mapComplaintDetail(created, []);
      });
    } catch (error) {
      if (uploaded) {
        await cleanupUploadedComplaintEvidence(uploaded.publicId);
      }
      throw error;
    }
  }

  public static async listComplaints(
    query: ListComplaintsQuery,
    currentUser: CurrentUser,
  ): Promise<PaginatedComplaintsDTO> {
    const conditions: Prisma.ComplaintWhereInput[] = [];
    const scopeWhere = buildComplaintReadScope(currentUser);
    if (Object.keys(scopeWhere).length > 0) {
      conditions.push(scopeWhere);
    }

    if (query.status) {
      conditions.push({ status: query.status });
    }
    if (query.contractId) {
      conditions.push({ contractId: query.contractId });
    }
    if (query.originTicketId) {
      conditions.push({ originTicketId: query.originTicketId });
    }
    if (query.keyword) {
      conditions.push({
        OR: [
          { subject: { contains: query.keyword, mode: 'insensitive' } },
          { description: { contains: query.keyword, mode: 'insensitive' } },
          { reason: { contains: query.keyword, mode: 'insensitive' } },
          { resolution: { contains: query.keyword, mode: 'insensitive' } },
        ],
      });
    }

    const where: Prisma.ComplaintWhereInput =
      conditions.length === 0
        ? {}
        : conditions.length === 1
          ? conditions[0]
          : { AND: conditions };

    const { items, total } = await ComplaintRepository.findComplaintsPaginated(
      where,
      query.page,
      query.limit,
    );

    return {
      items: items.map(mapComplaintListItem),
      total,
      page: query.page,
      limit: query.limit,
      totalPages: total === 0 ? 0 : Math.ceil(total / query.limit),
    };
  }

  public static async getComplaintDetail(
    complaintId: string,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const scopeWhere = buildComplaintReadScope(currentUser);
    const [detail, evidenceLogs] = await Promise.all([
      ComplaintRepository.findComplaintDetailById(undefined, complaintId, scopeWhere),
      ComplaintRepository.findEvidenceAuditLogs(undefined, complaintId),
    ]);

    if (!detail) {
      throw new ApiError(404, 'COMPLAINT_NOT_FOUND', COMPLAINT_NOT_FOUND_MESSAGE);
    }

    return mapComplaintDetail(detail, evidenceLogs);
  }

  public static async submitComplaintEvidence(
    complaintId: string,
    input: SubmitComplaintEvidenceInput,
    file: Express.Multer.File | undefined,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const actorId = normalizeUuid(currentUser.id);
    let uploaded: UploadedComplaintEvidence | null = null;
    if (file) {
      const existing = await ComplaintRepository.findComplaintForMutation(undefined, complaintId);
      if (!existing || !isComplaintParty(existing, actorId)) {
        throw new ApiError(404, 'COMPLAINT_NOT_FOUND', COMPLAINT_NOT_FOUND_MESSAGE);
      }
      assertComplaintOpen(existing.status);

      uploaded = await uploadComplaintEvidenceToCloudinary(file, {
        complaintId,
        stage: 'extra',
      });
    }

    try {
      return await ComplaintRepository.withTransaction(async (tx) => {
        const complaint = await loadLockedComplaint(tx, complaintId);
        if (!isComplaintParty(complaint, actorId)) {
          throw new ApiError(404, 'COMPLAINT_NOT_FOUND', COMPLAINT_NOT_FOUND_MESSAGE);
        }
        assertComplaintOpen(complaint.status);

        const nextStatus =
          complaint.status === COMPLAINT_STATUS.NEED_MORE_INFO
            ? COMPLAINT_STATUS.INVESTIGATING
            : (complaint.status as ComplaintStatus);

        await ComplaintRepository.updateComplaint(tx, complaint.id, {
          status: nextStatus,
          ...(uploaded ? { extraEvidenceUrl: uploaded.secureUrl } : {}),
          ...(input.evidenceNote !== undefined ? { evidenceNote: input.evidenceNote } : {}),
        });

        const oldExtraEvidenceSummary = toAuditAssetSummary(complaint.extraEvidenceUrl);
        const newEvidenceSummary = toAuditAssetSummary(uploaded?.secureUrl ?? null);
        await ComplaintRepository.recordComplaintAudit(tx, {
          actorId,
          entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          entityId: complaint.id,
          action: COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
          oldData: {
            status: complaint.status,
            hasExtraEvidence: oldExtraEvidenceSummary.present,
            extraEvidenceRef: oldExtraEvidenceSummary.ref,
            evidenceNote: complaint.evidenceNote,
          },
          newData: {
            status: nextStatus,
            submittedById: actorId,
            hasEvidence: newEvidenceSummary.present,
            evidenceRef: newEvidenceSummary.ref,
            evidenceNote: input.evidenceNote ?? null,
          },
        });

        const adminRecipients = complaint.handledById
          ? [complaint.handledById]
          : await ComplaintRepository.findActiveAdminIds(tx);

        const notificationInputs: CreateNotificationInput[] = [];
        for (const adminId of adminRecipients) {
          notificationInputs.push({
            recipientId: adminId,
            title: formatNotificationTitle(`Bằng chứng mới cho khiếu nại: ${complaint.subject}`),
            eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_EVIDENCE_SUBMITTED,
            payload: {
              content: `${currentUser.fullName} đã bổ sung bằng chứng/giải trình mới.`,
              actionUrl: `/admin/complaints/${complaint.id}`,
              relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
              relatedEntityId: complaint.id,
              metadata: {
                complaintId: complaint.id,
                status: nextStatus,
                hasFile: Boolean(uploaded),
              },
            },
          });
        }

        const otherPartyId = isSameUuid(actorId, complaint.reporterId)
          ? complaint.targetUserId
          : complaint.reporterId;
        if (otherPartyId) {
          notificationInputs.push({
            recipientId: otherPartyId,
            title: formatNotificationTitle(`Cập nhật bằng chứng khiếu nại: ${complaint.subject}`),
            eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_EVIDENCE_SUBMITTED,
            payload: {
              content: `${currentUser.fullName} đã nộp bổ sung bằng chứng/giải trình cho khiếu nại.`,
              actionUrl: `/complaints/${complaint.id}`,
              relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
              relatedEntityId: complaint.id,
              metadata: {
                complaintId: complaint.id,
                status: nextStatus,
                hasFile: Boolean(uploaded),
              },
            },
          });
        }

        await ComplaintRepository.createComplaintNotifications(
          tx,
          deduplicateNotifications(notificationInputs, actorId),
        );

        return reloadComplaintDetailInTx(tx, complaint.id);
      });
    } catch (error) {
      if (uploaded) {
        await cleanupUploadedComplaintEvidence(uploaded.publicId);
      }
      throw error;
    }
  }

  public static async investigateComplaint(
    complaintId: string,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const adminId = normalizeUuid(currentUser.id);

    return ComplaintRepository.withTransaction(async (tx) => {
      const complaint = await loadLockedComplaint(tx, complaintId);
      assertComplaintOpen(complaint.status);

      if (complaint.status !== COMPLAINT_STATUS.SUBMITTED) {
        throw new ApiError(
          409,
          'COMPLAINT_INVALID_STATUS',
          'Chỉ có thể tiếp nhận thụ lý khiếu nại đang chờ tiếp nhận',
        );
      }

      await ComplaintRepository.updateComplaint(tx, complaint.id, {
        status: COMPLAINT_STATUS.INVESTIGATING,
        handledById: adminId,
      });

      await ComplaintRepository.recordComplaintAudit(tx, {
        actorId: adminId,
        entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
        entityId: complaint.id,
        action: AUDIT_ACTION.COMPLAINT_INVESTIGATED,
        oldData: {
          status: complaint.status,
          handledById: complaint.handledById,
        },
        newData: {
          status: COMPLAINT_STATUS.INVESTIGATING,
          handledById: adminId,
        },
      });

      const partyIds = [complaint.reporterId, complaint.targetUserId].filter(
        (id): id is string => Boolean(id),
      );
      const notificationInputs: CreateNotificationInput[] = partyIds.map((recipientId) => ({
        recipientId,
        title: formatNotificationTitle(`Khiếu nại đang được thụ lý: ${complaint.subject}`),
        eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_INVESTIGATING,
        payload: {
          content: `Quản trị viên đã tiếp nhận thụ lý khiếu nại "${complaint.subject}".`,
          actionUrl: `/complaints/${complaint.id}`,
          relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          relatedEntityId: complaint.id,
          metadata: {
            complaintId: complaint.id,
            status: COMPLAINT_STATUS.INVESTIGATING,
          },
        },
      }));

      await ComplaintRepository.createComplaintNotifications(
        tx,
        deduplicateNotifications(notificationInputs, adminId),
      );

      return reloadComplaintDetailInTx(tx, complaint.id);
    });
  }

  public static async requestComplaintEvidence(
    complaintId: string,
    input: RequestComplaintEvidenceInput,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const adminId = normalizeUuid(currentUser.id);

    return ComplaintRepository.withTransaction(async (tx) => {
      const complaint = await loadLockedComplaint(tx, complaintId);
      assertComplaintOpen(complaint.status);

      const isValidRecipient =
        isSameUuid(input.recipientUserId, complaint.reporterId) ||
        (complaint.targetUserId !== null &&
          isSameUuid(input.recipientUserId, complaint.targetUserId));

      if (!isValidRecipient) {
        throw new ApiError(
          422,
          'INVALID_EVIDENCE_RECIPIENT',
          'Người nhận yêu cầu bổ sung bằng chứng phải là người gửi hoặc bên bị khiếu nại',
        );
      }

      await ComplaintRepository.updateComplaint(tx, complaint.id, {
        status: COMPLAINT_STATUS.NEED_MORE_INFO,
        handledById: adminId,
        evidenceRequestMessage: input.message,
      });

      await ComplaintRepository.recordComplaintAudit(tx, {
        actorId: adminId,
        entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
        entityId: complaint.id,
        action: AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED,
        oldData: {
          status: complaint.status,
          evidenceRequestMessage: complaint.evidenceRequestMessage,
          handledById: complaint.handledById,
        },
        newData: {
          status: COMPLAINT_STATUS.NEED_MORE_INFO,
          recipientUserId: input.recipientUserId,
          message: input.message,
          handledById: adminId,
        },
      });

      await ComplaintRepository.createComplaintNotifications(tx, [
        {
          recipientId: input.recipientUserId,
          title: formatNotificationTitle(`Yêu cầu bổ sung bằng chứng: ${complaint.subject}`),
          eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_EVIDENCE_REQUESTED,
          payload: {
            content: input.message,
            actionUrl: `/complaints/${complaint.id}`,
            relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
            relatedEntityId: complaint.id,
            metadata: {
              complaintId: complaint.id,
              status: COMPLAINT_STATUS.NEED_MORE_INFO,
            },
          },
        },
      ]);

      return reloadComplaintDetailInTx(tx, complaint.id);
    });
  }

  public static async resolveComplaint(
    complaintId: string,
    input: ResolveComplaintInput,
    currentUser: CurrentUser,
  ): Promise<ComplaintDetailDTO> {
    const adminId = normalizeUuid(currentUser.id);

    return ComplaintRepository.withTransaction(async (tx) => {
      const complaint = await loadLockedComplaint(tx, complaintId);
      assertComplaintOpen(complaint.status);

      await ComplaintRepository.updateComplaint(tx, complaint.id, {
        status: input.status,
        handledById: adminId,
        resolution: input.resolution,
      });

      await ComplaintRepository.recordComplaintAudit(tx, {
        actorId: adminId,
        entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
        entityId: complaint.id,
        action: AUDIT_ACTION.COMPLAINT_RESOLVED,
        oldData: {
          status: complaint.status,
          handledById: complaint.handledById,
          resolution: complaint.resolution,
        },
        newData: {
          status: input.status,
          handledById: adminId,
          resolution: input.resolution,
        },
      });

      const disputedLiquidation =
        complaint.contract?.liquidation?.status === LIQUIDATION_STATUS.DISPUTED
          ? complaint.contract.liquidation
          : null;

      const eventType =
        input.status === COMPLAINT_STATUS.RESOLVED
          ? NOTIFICATION_EVENT_TYPE.COMPLAINT_RESOLVED
          : NOTIFICATION_EVENT_TYPE.COMPLAINT_REJECTED;

      const statusLabel = input.status === COMPLAINT_STATUS.RESOLVED ? 'đã được giải quyết' : 'đã bị bác bỏ';
      const baseContent = `Khiếu nại "${complaint.subject}" ${statusLabel}. Kết luận: ${input.resolution}`;
      const content = disputedLiquidation
        ? `${baseContent} Hợp đồng liên quan đang có bảng thanh lý ở trạng thái tranh chấp; vui lòng tiếp tục cập nhật và chốt thanh lý tại phân hệ Thanh lý.`
        : baseContent;

      const metadata: Record<string, Prisma.InputJsonValue> = {
        complaintId: complaint.id,
        status: input.status,
        ...(complaint.contractId ? { contractId: complaint.contractId } : {}),
        ...(disputedLiquidation
          ? {
              liquidationId: disputedLiquidation.id,
              liquidationStatus: LIQUIDATION_STATUS.DISPUTED,
              liquidationFollowUpRequired: true,
            }
          : {}),
      };

      const partyIds = [complaint.reporterId, complaint.targetUserId].filter(
        (id): id is string => Boolean(id),
      );
      const notificationInputs: CreateNotificationInput[] = partyIds.map((recipientId) => ({
        recipientId,
        title: formatNotificationTitle(
          input.status === COMPLAINT_STATUS.RESOLVED
            ? `Khiếu nại đã được giải quyết: ${complaint.subject}`
            : `Khiếu nại đã bị bác bỏ: ${complaint.subject}`,
        ),
        eventType,
        payload: {
          content,
          actionUrl: `/complaints/${complaint.id}`,
          relatedEntityType: AUDIT_ENTITY_TYPE.COMPLAINT,
          relatedEntityId: complaint.id,
          metadata,
        },
      }));

      await ComplaintRepository.createComplaintNotifications(
        tx,
        deduplicateNotifications(notificationInputs, adminId),
      );

      return reloadComplaintDetailInTx(tx, complaint.id);
    });
  }

  public static async hasOpenComplaintForContract(
    contractId: string,
    db?: PrismaDbClient,
  ): Promise<boolean> {
    return ComplaintRepository.hasOpenComplaintForContract(contractId, db);
  }
}
