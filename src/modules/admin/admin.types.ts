import type { Prisma, PrismaClient } from '@prisma/client';

export type PrismaDbClient = PrismaClient | Prisma.TransactionClient;

export const ADMIN_USER_ROLES = ['TENANT', 'LANDLORD', 'ADMIN'] as const;
export type AdminUserRole = (typeof ADMIN_USER_ROLES)[number];

export const ADMIN_USER_ACCOUNT_STATUSES = [
  'ACTIVE',
  'LOCKED',
  'INACTIVE',
] as const;
export type AdminUserAccountStatus = (typeof ADMIN_USER_ACCOUNT_STATUSES)[number];

export interface AdminUserSummaryRow {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: string;
  accountStatus: string;
  avatarUrl: string | null;
  hasBadDebt: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminUserSummaryDTO {
  id: string;
  email: string;
  phone: string;
  fullName: string;
  role: string;
  accountStatus: string;
  hasBadDebt: boolean;
  avatarUrl: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminUserRow {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: string;
  accountStatus: string;
  avatarUrl: string | null;
  dateOfBirth: Date | null;
  address: string | null;
  idCardNumber: string | null;
  idCardIssuedDate: Date | null;
  idCardIssuedPlace: string | null;
  hasBadDebt: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface AdminUserDTO {
  id: string;
  fullName: string;
  email: string;
  phone: string;
  role: string;
  accountStatus: string;
  avatarUrl: string | null;
  dateOfBirth: string | null;
  address: string | null;
  idCardNumber: string | null;
  idCardIssuedDate: string | null;
  idCardIssuedPlace: string | null;
  hasBadDebt: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListAdminUsersQuery {
  role?: AdminUserRole;
  accountStatus?: AdminUserAccountStatus;
  hasBadDebt?: boolean;
  keyword?: string;
  page: number;
  limit: number;
}

export interface AdminPaginationDTO {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
}

export interface ListAdminUsersResponseDTO {
  items: AdminUserSummaryDTO[];
  pagination: AdminPaginationDTO;
}

export interface AdminUserOverviewStatsDTO {
  propertyCount: number;
  contractCount: number;
  activeContractCount: number;
  complaintsFiledCount: number;
  complaintsAgainstCount: number;
}

export interface AdminUserDetailResponseDTO {
  user: AdminUserDTO;
  stats: AdminUserOverviewStatsDTO;
}

export interface LockAdminUserInput {
  reason: string;
}

export interface LockAdminUserResponseDTO {
  user: AdminUserDTO;
  revokedSessionsCount: number;
}

export interface UnlockAdminUserInput {
  reason?: string;
}

export interface UnlockAdminUserResponseDTO {
  user: AdminUserDTO;
}

export interface WarnAdminUserInput {
  message: string;
  relatedComplaintId?: string;
}

export interface AdminNotificationRow {
  id: string;
  recipientId: string;
  title: string;
  eventType: string;
  payload: Prisma.JsonValue | null;
  isRead: boolean;
  createdAt: Date;
}

export interface AdminNotificationDTO {
  id: string;
  recipientId: string;
  title: string;
  eventType: string;
  payload: unknown;
  isRead: boolean;
  createdAt: string;
}

export interface WarnAdminUserResponseDTO {
  notification: AdminNotificationDTO;
  userId: string;
  message: string;
  relatedComplaintId: string | null;
}

export interface AdminRoomRow {
  id: string;
  propertyId: string;
  roomCode: string;
  occupancyStatus: string;
  visibilityStatus: string;
  isArchived: boolean;
  adminLocked: boolean;
  adminLockReason: string | null;
  adminLockedAt: Date | null;
  createdAt: Date;
  property: {
    id: string;
    name: string;
    landlordId: string;
  };
}

export interface AdminRoomDTO {
  id: string;
  propertyId: string;
  roomCode: string;
  occupancyStatus: string;
  visibilityStatus: string;
  isArchived: boolean;
  adminLocked: boolean;
  adminLockReason: string | null;
  adminLockedAt: string | null;
  createdAt: string;
}

export interface LockAdminRoomInput {
  reason: string;
}

export interface UnlockAdminRoomInput {
  reason?: string;
}

export interface AdminRoomModerationResponseDTO {
  room: AdminRoomDTO;
}

export interface AdminAuditActorDTO {
  id: string;
  fullName: string;
  email: string;
  role: string;
  accountStatus: string;
}

export interface AdminAuditLogRow {
  id: string;
  actorId: string | null;
  entityType: string;
  entityId: string;
  action: string;
  oldData: Prisma.JsonValue | null;
  newData: Prisma.JsonValue | null;
  createdAt: Date;
  actor: AdminAuditActorDTO | null;
}

export interface AdminAuditLogDTO {
  id: string;
  actorId: string | null;
  actor: AdminAuditActorDTO | null;
  entityType: string;
  entityId: string;
  action: string;
  oldData: unknown;
  newData: unknown;
  createdAt: string;
}

export interface ListAdminAuditLogsQuery {
  entityType?: string;
  entityId?: string;
  action?: string;
  actorId?: string;
  from?: Date;
  to?: Date;
  page: number;
  limit: number;
}

export interface ListAdminAuditLogsResponseDTO {
  items: AdminAuditLogDTO[];
  pagination: AdminPaginationDTO;
}
