import {
  AUDIT_ACTION,
  type ComplaintStatus,
} from '../../common/constants/admin-complaint.constants';
import { resolveAssetUrl } from '../media/media.service';
import {
  COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION,
  type ComplaintContractSummaryDTO,
  type ComplaintDetailDTO,
  type ComplaintDetailRow,
  type ComplaintEvidenceAuditRow,
  type ComplaintEvidenceHistoryItemDTO,
  type ComplaintListItemDTO,
  type ComplaintListRow,
  type ComplaintOriginTicketSummaryDTO,
  type ComplaintRoomSummaryDTO,
  type ComplaintRoomSummaryRow,
  type ComplaintUserSummaryDTO,
  type ComplaintUserSummaryRow,
} from './complaint.types';

function toJsonObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function formatDateOnly(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function mapUserSummary(user: ComplaintUserSummaryRow): ComplaintUserSummaryDTO {
  return {
    id: user.id,
    fullName: user.fullName,
    avatarUrl: user.avatarUrl ?? null,
    role: user.role,
  };
}

function mapRoomSummary(room: ComplaintRoomSummaryRow): ComplaintRoomSummaryDTO {
  return {
    id: room.id,
    roomCode: room.roomCode,
    property: {
      id: room.property.id,
      name: room.property.name,
    },
  };
}

function mapOriginTicketSummary(
  ticket: NonNullable<ComplaintDetailRow['originTicket']>,
): ComplaintOriginTicketSummaryDTO {
  return {
    id: ticket.id,
    title: ticket.title,
    status: ticket.status,
    createdAt: ticket.createdAt.toISOString(),
  };
}

function mapContractSummary(
  contract: NonNullable<ComplaintDetailRow['contract']>,
): ComplaintContractSummaryDTO {
  return {
    id: contract.id,
    status: contract.status,
    startDate: formatDateOnly(contract.startDate),
    endDate: formatDateOnly(contract.endDate),
    liquidation: contract.liquidation
      ? {
          id: contract.liquidation.id,
          status: contract.liquidation.status,
        }
      : null,
  };
}

export function mapEvidenceHistory(
  logs: readonly ComplaintEvidenceAuditRow[],
): ComplaintEvidenceHistoryItemDTO[] {
  const sorted = [...logs].sort(
    (a, b) => a.createdAt.getTime() - b.createdAt.getTime() || a.id.localeCompare(b.id),
  );

  const items: ComplaintEvidenceHistoryItemDTO[] = [];

  for (const log of sorted) {
    const data = toJsonObject(log.newData);

    if (log.action === AUDIT_ACTION.COMPLAINT_EVIDENCE_REQUESTED) {
      items.push({
        type: 'EVIDENCE_REQUESTED',
        actorId: log.actorId ?? null,
        recipientUserId: typeof data.recipientUserId === 'string' ? data.recipientUserId : null,
        message: typeof data.message === 'string' ? data.message : null,
        evidenceUrl: null,
        createdAt: log.createdAt.toISOString(),
      });
      continue;
    }

    if (log.action === COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION) {
      items.push({
        type: 'EVIDENCE_SUBMITTED',
        actorId: log.actorId ?? null,
        recipientUserId: null,
        message: typeof data.evidenceNote === 'string' ? data.evidenceNote : null,
        evidenceUrl:
          typeof data.evidenceUrl === 'string' ? resolveAssetUrl(data.evidenceUrl) : null,
        createdAt: log.createdAt.toISOString(),
      });
    }
  }

  return items;
}

export function mapComplaintListItem(row: ComplaintListRow): ComplaintListItemDTO {
  return {
    id: row.id,
    subject: row.subject,
    reason: row.reason,
    status: row.status as ComplaintStatus,
    reporter: mapUserSummary(row.reporter),
    targetUser: row.targetUser ? mapUserSummary(row.targetUser) : null,
    targetRoom: row.targetRoom ? mapRoomSummary(row.targetRoom) : null,
    originTicketId: row.originTicketId ?? null,
    contractId: row.contractId ?? null,
    handledBy: row.handledBy ? mapUserSummary(row.handledBy) : null,
    hasEvidence: Boolean(row.evidenceUrl),
    hasExtraEvidence: Boolean(row.extraEvidenceUrl),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function mapComplaintDetail(
  row: ComplaintDetailRow,
  evidenceLogs: readonly ComplaintEvidenceAuditRow[] = [],
): ComplaintDetailDTO {
  return {
    id: row.id,
    subject: row.subject,
    reason: row.reason,
    description: row.description ?? null,
    status: row.status as ComplaintStatus,
    reporter: mapUserSummary(row.reporter),
    targetUser: row.targetUser ? mapUserSummary(row.targetUser) : null,
    targetRoom: row.targetRoom ? mapRoomSummary(row.targetRoom) : null,
    originTicket: row.originTicket ? mapOriginTicketSummary(row.originTicket) : null,
    contract: row.contract ? mapContractSummary(row.contract) : null,
    evidenceUrl: resolveAssetUrl(row.evidenceUrl),
    evidenceRequestMessage: row.evidenceRequestMessage ?? null,
    extraEvidenceUrl: resolveAssetUrl(row.extraEvidenceUrl),
    evidenceNote: row.evidenceNote ?? null,
    handledBy: row.handledBy ? mapUserSummary(row.handledBy) : null,
    resolution: row.resolution ?? null,
    evidenceHistory: mapEvidenceHistory(evidenceLogs),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
