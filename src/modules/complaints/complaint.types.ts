import type { Prisma, PrismaClient } from '@prisma/client';
import type {
  ComplaintReasonCode,
  ComplaintStatus,
} from '../../common/constants/admin-complaint.constants';

export const COMPLAINT_EVIDENCE_SUBMITTED_AUDIT_ACTION = 'COMPLAINT_EVIDENCE_SUBMITTED' as const;

export type PrismaDbClient = PrismaClient | Prisma.TransactionClient;

export type ComplaintResolutionStatus = 'RESOLVED' | 'REJECTED';

export interface CreateComplaintInput {
  originTicketId?: string;
  contractId?: string;
  targetRoomId?: string;
  targetUserId?: string;
  reason: ComplaintReasonCode;
  subject: string;
  description: string;
}

export interface ListComplaintsQuery {
  status?: ComplaintStatus;
  contractId?: string;
  originTicketId?: string;
  keyword?: string;
  page: number;
  limit: number;
}

export interface SubmitComplaintEvidenceInput {
  evidenceNote?: string;
}

export interface RequestComplaintEvidenceInput {
  recipientUserId: string;
  message: string;
}

export interface ResolveComplaintInput {
  status: ComplaintResolutionStatus;
  resolution: string;
}

export interface UploadedComplaintEvidence {
  secureUrl: string;
  publicId: string;
}

export interface ComplaintUserSummaryDTO {
  id: string;
  fullName: string;
  avatarUrl: string | null;
  role: string;
}

export interface ComplaintRoomSummaryDTO {
  id: string;
  roomCode: string;
  property: {
    id: string;
    name: string;
  };
}

export interface ComplaintOriginTicketSummaryDTO {
  id: string;
  title: string;
  status: string;
  createdAt: string;
}

export interface ComplaintLiquidationSummaryDTO {
  id: string;
  status: string;
}

export interface ComplaintContractSummaryDTO {
  id: string;
  status: string;
  startDate: string;
  endDate: string;
  liquidation: ComplaintLiquidationSummaryDTO | null;
}

export interface ComplaintEvidenceHistoryItemDTO {
  type: 'EVIDENCE_REQUESTED' | 'EVIDENCE_SUBMITTED';
  actorId: string | null;
  recipientUserId: string | null;
  message: string | null;
  evidenceUrl: string | null;
  createdAt: string;
}

export interface ComplaintListItemDTO {
  id: string;
  subject: string;
  reason: string;
  status: ComplaintStatus;
  reporter: ComplaintUserSummaryDTO;
  targetUser: ComplaintUserSummaryDTO | null;
  targetRoom: ComplaintRoomSummaryDTO | null;
  originTicketId: string | null;
  contractId: string | null;
  handledBy: ComplaintUserSummaryDTO | null;
  hasEvidence: boolean;
  hasExtraEvidence: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ComplaintDetailDTO {
  id: string;
  subject: string;
  reason: string;
  description: string | null;
  status: ComplaintStatus;
  reporter: ComplaintUserSummaryDTO;
  targetUser: ComplaintUserSummaryDTO | null;
  targetRoom: ComplaintRoomSummaryDTO | null;
  originTicket: ComplaintOriginTicketSummaryDTO | null;
  contract: ComplaintContractSummaryDTO | null;
  evidenceUrl: string | null;
  evidenceRequestMessage: string | null;
  extraEvidenceUrl: string | null;
  evidenceNote: string | null;
  handledBy: ComplaintUserSummaryDTO | null;
  resolution: string | null;
  evidenceHistory: ComplaintEvidenceHistoryItemDTO[];
  createdAt: string;
  updatedAt: string;
}

export interface PaginatedComplaintsDTO {
  items: ComplaintListItemDTO[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
}

export interface ComplaintUserSummaryRow {
  id: string;
  fullName: string;
  avatarUrl: string | null;
  role: string;
}

export interface ComplaintRoomSummaryRow {
  id: string;
  roomCode: string;
  property: {
    id: string;
    name: string;
  };
}

export interface ComplaintListRow {
  id: string;
  subject: string;
  reason: string;
  status: string;
  originTicketId: string | null;
  contractId: string | null;
  evidenceUrl: string | null;
  extraEvidenceUrl: string | null;
  createdAt: Date;
  updatedAt: Date;
  reporter: ComplaintUserSummaryRow;
  targetUser: ComplaintUserSummaryRow | null;
  targetRoom: ComplaintRoomSummaryRow | null;
  handledBy: ComplaintUserSummaryRow | null;
}

export interface ComplaintDetailRow {
  id: string;
  reporterId: string;
  targetUserId: string | null;
  targetRoomId: string | null;
  originTicketId: string | null;
  contractId: string | null;
  subject: string;
  reason: string;
  description: string | null;
  evidenceUrl: string | null;
  evidenceRequestMessage: string | null;
  extraEvidenceUrl: string | null;
  evidenceNote: string | null;
  status: string;
  handledById: string | null;
  resolution: string | null;
  createdAt: Date;
  updatedAt: Date;
  reporter: ComplaintUserSummaryRow;
  targetUser: ComplaintUserSummaryRow | null;
  targetRoom: ComplaintRoomSummaryRow | null;
  originTicket: {
    id: string;
    title: string;
    status: string;
    createdAt: Date;
  } | null;
  contract: {
    id: string;
    status: string;
    startDate: Date;
    endDate: Date;
    liquidation: {
      id: string;
      status: string;
    } | null;
  } | null;
  handledBy: ComplaintUserSummaryRow | null;
}

export interface ComplaintMutationRow {
  id: string;
  reporterId: string;
  targetUserId: string | null;
  targetRoomId: string | null;
  originTicketId: string | null;
  contractId: string | null;
  subject: string;
  reason: string;
  status: string;
  handledById: string | null;
  evidenceUrl: string | null;
  evidenceRequestMessage: string | null;
  extraEvidenceUrl: string | null;
  evidenceNote: string | null;
  resolution: string | null;
  contract: {
    id: string;
    liquidation: {
      id: string;
      status: string;
    } | null;
  } | null;
}

export interface ComplaintEvidenceAuditRow {
  id: string;
  actorId: string | null;
  action: string;
  newData: Prisma.JsonValue | null;
  createdAt: Date;
}

export interface OriginTicketContextRow {
  id: string;
  propertyId: string;
  roomId: string | null;
  createdById: string;
  title: string;
  status: string;
  createdAt: Date;
  property: {
    id: string;
    landlordId: string;
  };
  room: {
    id: string;
  } | null;
}

export interface ContractTargetRow {
  id: string;
  roomId: string;
  tenantId: string;
  status: string;
  room: {
    id: string;
    property: {
      id: string;
      landlordId: string;
    };
  };
}

export interface RoomTargetRow {
  id: string;
  isArchived: boolean;
  adminLocked: boolean;
  visibilityStatus: string;
  property: {
    id: string;
    landlordId: string;
    status: string;
  };
}

export interface UserTargetRow {
  id: string;
  role: string;
  accountStatus: string;
}

export interface CreateComplaintRepoInput {
  id: string;
  reporterId: string;
  targetUserId: string | null;
  targetRoomId: string | null;
  originTicketId: string | null;
  contractId: string | null;
  subject: string;
  reason: string;
  description: string;
  evidenceUrl: string | null;
  status: ComplaintStatus;
}

export interface UpdateComplaintRepoInput {
  status?: ComplaintStatus;
  handledById?: string;
  evidenceRequestMessage?: string;
  extraEvidenceUrl?: string;
  evidenceNote?: string;
  resolution?: string;
}
