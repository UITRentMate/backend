import { CONTRACT_STATUS } from '../../common/constants/phase3-status';

export const RESIDENCE_REQUIRED_FIELDS = [
  'idCardNumber',
  'idCardIssuedDate',
  'idCardIssuedPlace',
  'dateOfBirth',
  'address',
] as const;

export type ResidenceRequiredField = (typeof RESIDENCE_REQUIRED_FIELDS)[number];

export const RESIDENCE_REQUIRED_FIELD_LABELS: Readonly<Record<ResidenceRequiredField, string>> = {
  idCardNumber: 'Số CCCD/CMND',
  idCardIssuedDate: 'Ngày cấp CCCD',
  idCardIssuedPlace: 'Nơi cấp CCCD',
  dateOfBirth: 'Ngày sinh',
  address: 'Địa chỉ thường trú',
};

export const RESIDENCE_REPORT_CONTRACT_STATUSES = [
  CONTRACT_STATUS.ACTIVE,
  CONTRACT_STATUS.LIQUIDATING,
] as const;

export const RESIDENCE_AUDIT_ENTITY_TYPE = {
  PROPERTY: 'PROPERTY',
} as const;

export const RESIDENCE_AUDIT_ACTION = {
  REPORT_VIEWED: 'RESIDENCE_REPORT_VIEWED',
  REPORT_EXPORTED: 'RESIDENCE_REPORT_EXPORTED',
  REMINDER_SENT: 'RESIDENCE_REMINDER_SENT',
} as const;

export type ResidenceContractStatus =
  | (typeof RESIDENCE_REPORT_CONTRACT_STATUSES)[number]
  | typeof CONTRACT_STATUS.EXPIRED;

export type ResidenceRole = 'CONTRACT_HOLDER' | 'CO_RESIDENT';

export type ResidenceExportFormat = 'CSV' | 'XLSX';

export interface ResidenceReportQuery {
  roomIds?: string[];
  residentUserIds?: string[];
  newResidentsWithinDays?: number;
  onlyMissingData: boolean;
}

export interface ExportResidenceReportInput {
  format: ResidenceExportFormat;
  roomIds?: string[];
  residentUserIds?: string[];
  newResidentsWithinDays?: number;
}

export interface RemindResidenceInfoInput {
  residentUserIds?: string[];
  customMessage?: string;
}

export interface PropertyBasicInfoDTO {
  id: string;
  name: string;
  address: string;
}

export interface ResidenceReportAppliedFiltersDTO {
  roomIds: string[] | null;
  residentUserIds: string[] | null;
  newResidentsWithinDays: number | null;
  onlyMissingData: boolean;
}

export type MissingFieldBreakdownDTO = Record<ResidenceRequiredField, number>;

export interface ResidenceReportSummaryDTO {
  totalRecords: number;
  totalResidents: number;
  completeCount: number;
  missingCount: number;
  missingFieldBreakdown: MissingFieldBreakdownDTO;
}

export interface ResidenceReportItemDTO {
  userId: string;
  contractId: string;
  contractStatus: ResidenceContractStatus;
  roomId: string;
  roomCode: string;
  residentRole: ResidenceRole;
  fullName: string;
  phone: string;
  dateOfBirth: string | null;
  idCardNumber: string | null;
  idCardIssuedDate: string | null;
  idCardIssuedPlace: string | null;
  address: string | null;
  moveInDate: string;
  missingFields: ResidenceRequiredField[];
  isComplete: boolean;
}

export interface IncompleteResidentSummaryDTO {
  userId: string;
  roomId: string;
  roomCode: string;
  roomCodes: string[];
  residentRole: ResidenceRole;
  fullName: string;
  phone: string;
  missingFields: ResidenceRequiredField[];
}

export interface MissingRequiredDataSummaryDTO {
  missingCount: number;
  incompleteResidents: IncompleteResidentSummaryDTO[];
}

export interface ResidenceReportResponseDTO {
  property: PropertyBasicInfoDTO;
  generatedAt: string;
  filters: ResidenceReportAppliedFiltersDTO;
  summary: ResidenceReportSummaryDTO;
  residents: ResidenceReportItemDTO[];
  missingRequiredData: MissingRequiredDataSummaryDTO;
}

export interface NotifiedResidentItemDTO {
  userId: string;
  fullName: string;
  roomCode: string;
  roomCodes: string[];
  missingFields: ResidenceRequiredField[];
}

export interface RemindResidenceInfoResponseDTO {
  propertyId: string;
  sentCount: number;
  skippedCompleteCount: number;
  notifiedResidents: NotifiedResidentItemDTO[];
  skippedCompleteUserIds: string[];
}

export interface ExportResidenceReportResult {
  filename: string;
  contentType: string;
  buffer: Buffer;
  rowCount: number;
  missingCount: number;
}

export interface OwnedPropertyRow {
  id: string;
  name: string;
  address: string;
}

export interface ResidenceUserRow {
  id: string;
  fullName: string;
  phone: string;
  dateOfBirth: Date | null;
  address: string | null;
  idCardNumber: string | null;
  idCardIssuedDate: Date | null;
  idCardIssuedPlace: string | null;
}

export interface ResidenceContractResidentRow {
  userId: string;
  joinedAt: Date;
  user: ResidenceUserRow;
}

export interface ResidenceContractRow {
  id: string;
  tenantId?: string;
  status: string;
  renewedFromId?: string | null;
  startDate: Date;
  activatedAt: Date | null;
  room: {
    id: string;
    roomCode: string;
  };
  tenant: ResidenceUserRow;
  contractResidents: ResidenceContractResidentRow[];
}
