import { NOTIFICATION_EVENT_TYPE } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import type { CurrentUser } from '../../common/middleware/require-role';
import { assertPropertyFound } from '../../common/ownership';
import type { CreateNotificationInput } from '../../common/utils/notification.util';
import { decryptIdCardNumber } from '../../common/utils/pii-crypto.util';
import {
  buildExportFilename,
  buildResidenceReportCsv,
  buildResidenceReportXlsx,
} from './residence-report.exporter';
import { ResidenceReportRepository } from './residence-report.repository';
import {
  RESIDENCE_AUDIT_ENTITY_TYPE,
  RESIDENCE_REQUIRED_FIELD_LABELS,
  RESIDENCE_REQUIRED_FIELDS,
  type ExportResidenceReportInput,
  type ExportResidenceReportResult,
  type IncompleteResidentSummaryDTO,
  type MissingFieldBreakdownDTO,
  type NotifiedResidentItemDTO,
  type OwnedPropertyRow,
  type RemindResidenceInfoInput,
  type RemindResidenceInfoResponseDTO,
  type ResidenceContractRow,
  type ResidenceContractStatus,
  type ResidenceReportItemDTO,
  type ResidenceReportQuery,
  type ResidenceReportResponseDTO,
  type ResidenceReportSummaryDTO,
  type ResidenceRequiredField,
  type ResidenceRole,
  type ResidenceUserRow,
} from './residence-report.types';

const DAY_MS = 24 * 60 * 60 * 1000;
const VN_TIMEZONE_OFFSET_MS = 7 * 60 * 60 * 1000;

interface VietnamCalendarDate {
  isoDate: string;
  dayIndex: number;
}

interface ResidentCandidate {
  userId: string;
  contractId: string;
  contractStatus: ResidenceContractStatus;
  roomId: string;
  roomCode: string;
  residentRole: ResidenceRole;
  user: ResidenceUserRow;
  moveInDate: string;
  moveInDayIndex: number;
}

interface GroupedResidentProfile {
  userId: string;
  roomId: string;
  roomCode: string;
  roomCodes: string[];
  residentRole: ResidenceRole;
  fullName: string;
  phone: string;
  missingFields: ResidenceRequiredField[];
}

function getRoleRank(role: ResidenceRole): number {
  return role === 'CONTRACT_HOLDER' ? 0 : 1;
}

function compareCodepoint(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareRoomCodes(a: string, b: string): number {
  const primary = a.localeCompare(b, 'vi', { numeric: true, sensitivity: 'base' });
  return primary !== 0 ? primary : compareCodepoint(a, b);
}

function compareVietnameseNames(a: string, b: string): number {
  const primary = a.localeCompare(b, 'vi', { sensitivity: 'base' });
  return primary !== 0 ? primary : compareCodepoint(a, b);
}

export function toVietnamCalendarDate(value: Date, isDateOnly: boolean): VietnamCalendarDate {
  const target = isDateOnly ? value : new Date(value.getTime() + VN_TIMEZONE_OFFSET_MS);
  const year = target.getUTCFullYear();
  const monthIndex = target.getUTCMonth();
  const day = target.getUTCDate();

  const isoDate = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
  const dayIndex = Math.floor(Date.UTC(year, monthIndex, day) / DAY_MS);

  return { isoDate, dayIndex };
}

function isBlankString(value: string | null): boolean {
  return value === null || value.trim() === '';
}

export function detectMissingRequiredFields(user: ResidenceUserRow): ResidenceRequiredField[] {
  const missing: ResidenceRequiredField[] = [];
  if (isBlankString(user.idCardNumber)) missing.push('idCardNumber');
  if (user.idCardIssuedDate === null) missing.push('idCardIssuedDate');
  if (isBlankString(user.idCardIssuedPlace)) missing.push('idCardIssuedPlace');
  if (user.dateOfBirth === null) missing.push('dateOfBirth');
  if (isBlankString(user.address)) missing.push('address');
  return missing;
}

function shouldPreferCandidate(incoming: ResidentCandidate, current: ResidentCandidate): boolean {
  const incomingRank = getRoleRank(incoming.residentRole);
  const currentRank = getRoleRank(current.residentRole);
  if (incomingRank !== currentRank) {
    return incomingRank < currentRank;
  }
  if (incoming.moveInDayIndex !== current.moveInDayIndex) {
    return incoming.moveInDayIndex < current.moveInDayIndex;
  }
  return compareCodepoint(incoming.contractId, current.contractId) < 0;
}

async function extractDeduplicatedCandidates(
  contracts: readonly ResidenceContractRow[],
): Promise<ResidentCandidate[]> {
  const byRoomUser = new Map<string, ResidentCandidate>();
  const tenancyStartCache = new Map<string, Date | null>();

  const register = (candidate: ResidentCandidate) => {
    const key = `${candidate.roomId}::${candidate.userId}`;
    const existing = byRoomUser.get(key);
    if (!existing || shouldPreferCandidate(candidate, existing)) {
      byRoomUser.set(key, candidate);
    }
  };

  for (const contract of contracts) {
    const contractStatus = contract.status as ResidenceContractStatus;
    let holderMoveInDate: Date | null;
    if (!contract.renewedFromId) {
      holderMoveInDate = contract.activatedAt ?? contract.startDate;
    } else if (tenancyStartCache.has(contract.id)) {
      holderMoveInDate = tenancyStartCache.get(contract.id) ?? null;
    } else {
      holderMoveInDate = await ResidenceReportRepository.resolveTenancyStartedAt(contract);
      tenancyStartCache.set(contract.id, holderMoveInDate);
    }
    const isDateOnly = !holderMoveInDate || (
      !contract.renewedFromId && !contract.activatedAt
    );
    const holderMoveIn = toVietnamCalendarDate(
      holderMoveInDate ?? contract.startDate,
      isDateOnly,
    );

    register({
      userId: contract.tenant.id,
      contractId: contract.id,
      contractStatus,
      roomId: contract.room.id,
      roomCode: contract.room.roomCode,
      residentRole: 'CONTRACT_HOLDER',
      user: contract.tenant,
      moveInDate: holderMoveIn.isoDate,
      moveInDayIndex: holderMoveIn.dayIndex,
    });

    for (const resident of contract.contractResidents) {
      if (resident.userId === contract.tenant.id) {
        continue;
      }
      const coMoveIn = toVietnamCalendarDate(resident.joinedAt, false);
      register({
        userId: resident.userId,
        contractId: contract.id,
        contractStatus,
        roomId: contract.room.id,
        roomCode: contract.room.roomCode,
        residentRole: 'CO_RESIDENT',
        user: resident.user,
        moveInDate: coMoveIn.isoDate,
        moveInDayIndex: coMoveIn.dayIndex,
      });
    }
  }

  const decryptedByUserId = new Map<string, ResidenceUserRow>();
  return Array.from(byRoomUser.values()).map((candidate) => {
    let decryptedUser = decryptedByUserId.get(candidate.user.id);
    if (!decryptedUser) {
      decryptedUser = {
        ...candidate.user,
        idCardNumber: decryptIdCardNumber(candidate.user.idCardNumber),
      };
      decryptedByUserId.set(candidate.user.id, decryptedUser);
    }
    return {
      ...candidate,
      user: decryptedUser,
    };
  });
}

function toResidenceReportItemDTO(candidate: ResidentCandidate): ResidenceReportItemDTO {
  const { user } = candidate;
  const missingFields = detectMissingRequiredFields(user);

  return {
    userId: candidate.userId,
    contractId: candidate.contractId,
    contractStatus: candidate.contractStatus,
    roomId: candidate.roomId,
    roomCode: candidate.roomCode,
    residentRole: candidate.residentRole,
    fullName: user.fullName,
    phone: user.phone,
    dateOfBirth: user.dateOfBirth ? toVietnamCalendarDate(user.dateOfBirth, true).isoDate : null,
    idCardNumber: user.idCardNumber,
    idCardIssuedDate: user.idCardIssuedDate
      ? toVietnamCalendarDate(user.idCardIssuedDate, true).isoDate
      : null,
    idCardIssuedPlace: user.idCardIssuedPlace,
    address: user.address,
    moveInDate: candidate.moveInDate,
    missingFields,
    isComplete: missingFields.length === 0,
  };
}

function sortReportItems(items: ResidenceReportItemDTO[]): ResidenceReportItemDTO[] {
  return [...items].sort((a, b) => {
    const roomCmp = compareRoomCodes(a.roomCode, b.roomCode);
    if (roomCmp !== 0) return roomCmp;

    const roleCmp = getRoleRank(a.residentRole) - getRoleRank(b.residentRole);
    if (roleCmp !== 0) return roleCmp;

    const nameCmp = compareVietnameseNames(a.fullName, b.fullName);
    if (nameCmp !== 0) return nameCmp;

    const userCmp = compareCodepoint(a.userId, b.userId);
    if (userCmp !== 0) return userCmp;

    return compareCodepoint(a.roomId, b.roomId);
  });
}

function sortGroupedProfiles<
  T extends Pick<GroupedResidentProfile, 'roomCode' | 'residentRole' | 'fullName' | 'userId'>,
>(items: T[]): T[] {
  return [...items].sort((a, b) => {
    const roomCmp = compareRoomCodes(a.roomCode, b.roomCode);
    if (roomCmp !== 0) return roomCmp;

    const roleCmp = getRoleRank(a.residentRole) - getRoleRank(b.residentRole);
    if (roleCmp !== 0) return roleCmp;

    const nameCmp = compareVietnameseNames(a.fullName, b.fullName);
    if (nameCmp !== 0) return nameCmp;

    return compareCodepoint(a.userId, b.userId);
  });
}

function groupUniqueResidentsByUser(
  items: readonly ResidenceReportItemDTO[],
): GroupedResidentProfile[] {
  const grouped = new Map<
    string,
    {
      entries: ResidenceReportItemDTO[];
      fullName: string;
      phone: string;
      missingFields: ResidenceRequiredField[];
      bestRole: ResidenceRole;
    }
  >();

  for (const item of items) {
    const existing = grouped.get(item.userId);
    if (!existing) {
      grouped.set(item.userId, {
        entries: [item],
        fullName: item.fullName,
        phone: item.phone,
        missingFields: item.missingFields,
        bestRole: item.residentRole,
      });
    } else {
      existing.entries.push(item);
      if (getRoleRank(item.residentRole) < getRoleRank(existing.bestRole)) {
        existing.bestRole = item.residentRole;
      }
    }
  }

  const profiles: GroupedResidentProfile[] = [];
  for (const [userId, group] of grouped.entries()) {
    const sortedEntries = [...group.entries].sort((a, b) => {
      const roomCmp = compareRoomCodes(a.roomCode, b.roomCode);
      if (roomCmp !== 0) return roomCmp;
      return getRoleRank(a.residentRole) - getRoleRank(b.residentRole);
    });
    const representative = sortedEntries[0];
    const uniqueRoomCodes = Array.from(new Set(sortedEntries.map((entry) => entry.roomCode)));

    profiles.push({
      userId,
      roomId: representative.roomId,
      roomCode: representative.roomCode,
      roomCodes: uniqueRoomCodes,
      residentRole: group.bestRole,
      fullName: group.fullName,
      phone: group.phone,
      missingFields: group.missingFields,
    });
  }

  return sortGroupedProfiles(profiles);
}

function buildSummaryAndMissing(
  residents: readonly ResidenceReportItemDTO[],
  uniqueProfiles: readonly GroupedResidentProfile[],
): {
  summary: ResidenceReportSummaryDTO;
  incompleteResidents: IncompleteResidentSummaryDTO[];
} {
  const breakdown: MissingFieldBreakdownDTO = {
    idCardNumber: 0,
    idCardIssuedDate: 0,
    idCardIssuedPlace: 0,
    dateOfBirth: 0,
    address: 0,
  };

  const incompleteResidents: IncompleteResidentSummaryDTO[] = [];

  for (const profile of uniqueProfiles) {
    if (profile.missingFields.length === 0) {
      continue;
    }
    for (const field of profile.missingFields) {
      breakdown[field] += 1;
    }
    incompleteResidents.push({
      userId: profile.userId,
      roomId: profile.roomId,
      roomCode: profile.roomCode,
      roomCodes: profile.roomCodes,
      residentRole: profile.residentRole,
      fullName: profile.fullName,
      phone: profile.phone,
      missingFields: profile.missingFields,
    });
  }

  const totalResidents = uniqueProfiles.length;
  const missingCount = incompleteResidents.length;
  const completeCount = totalResidents - missingCount;

  return {
    summary: {
      totalRecords: residents.length,
      totalResidents,
      completeCount,
      missingCount,
      missingFieldBreakdown: breakdown,
    },
    incompleteResidents,
  };
}

async function loadOwnedPropertyAndResidents(
  propertyId: string,
  landlordId: string,
  filters: {
    roomIds?: readonly string[];
    residentUserIds?: readonly string[];
    newResidentsWithinDays?: number;
    onlyMissingData: boolean;
  },
  now: Date,
): Promise<{
  property: OwnedPropertyRow;
  residents: ResidenceReportItemDTO[];
  uniqueProfiles: GroupedResidentProfile[];
}> {
  const property = await ResidenceReportRepository.findOwnedProperty(propertyId, landlordId);
  assertPropertyFound(property);

  const contracts = await ResidenceReportRepository.findActiveContractsWithResidents(
    property.id,
    filters.roomIds,
  );

  let candidates = await extractDeduplicatedCandidates(contracts);

  if (filters.residentUserIds && filters.residentUserIds.length > 0) {
    const allowedUserIds = new Set(filters.residentUserIds);
    candidates = candidates.filter((candidate) => allowedUserIds.has(candidate.userId));
  }

  if (filters.newResidentsWithinDays !== undefined) {
    const todayVnDayIndex = toVietnamCalendarDate(now, false).dayIndex;
    const cutoffDayIndex = todayVnDayIndex - filters.newResidentsWithinDays;
    candidates = candidates.filter((candidate) => candidate.moveInDayIndex >= cutoffDayIndex);
  }

  let residents = sortReportItems(candidates.map(toResidenceReportItemDTO));
  if (filters.onlyMissingData) {
    residents = residents.filter((item) => item.missingFields.length > 0);
  }

  const uniqueProfiles = groupUniqueResidentsByUser(residents);
  return { property, residents, uniqueProfiles };
}

function buildReminderNotification(
  property: OwnedPropertyRow,
  resident: GroupedResidentProfile,
  customMessage?: string,
): CreateNotificationInput {
  const missingLabels = resident.missingFields.map(
    (field) => RESIDENCE_REQUIRED_FIELD_LABELS[field],
  );
  const baseContent =
    `Khu trọ ${property.name} (phòng ${resident.roomCodes.join(', ')}) nhắc bạn bổ sung các trường còn thiếu: ` +
    `${missingLabels.join(', ')}. Vui lòng cập nhật hồ sơ cá nhân tại trang Hồ sơ cá nhân (/profile).`;
  const content = customMessage
    ? `${baseContent} Ghi chú từ chủ trọ: ${customMessage}`
    : baseContent;

  return {
    recipientId: resident.userId,
    title: `Nhắc bổ sung thông tin khai báo tạm trú - ${property.name}`,
    eventType: NOTIFICATION_EVENT_TYPE.RESIDENCE_INFO_REMINDER,
    payload: {
      content,
      actionUrl: '/profile',
      relatedEntityType: RESIDENCE_AUDIT_ENTITY_TYPE.PROPERTY,
      relatedEntityId: property.id,
      metadata: {
        propertyId: property.id,
        propertyName: property.name,
        roomCode: resident.roomCode,
        roomCodes: resident.roomCodes,
        missingFields: resident.missingFields,
        updateEndpoint: 'PUT /api/v1/users/me',
      },
    },
  };
}

export class ResidenceReportService {
  public static async getResidenceReport(
    propertyId: string,
    query: ResidenceReportQuery,
    currentUser: CurrentUser,
    now: Date = new Date(),
  ): Promise<ResidenceReportResponseDTO> {
    const normalizedRoomIds = query.roomIds?.length ? [...query.roomIds] : undefined;
    const normalizedResidentUserIds = query.residentUserIds?.length
      ? [...query.residentUserIds]
      : undefined;

    const { property, residents, uniqueProfiles } = await loadOwnedPropertyAndResidents(
      propertyId,
      currentUser.id,
      {
        roomIds: normalizedRoomIds,
        residentUserIds: normalizedResidentUserIds,
        newResidentsWithinDays: query.newResidentsWithinDays,
        onlyMissingData: query.onlyMissingData,
      },
      now,
    );

    const { summary, incompleteResidents } = buildSummaryAndMissing(residents, uniqueProfiles);

    await ResidenceReportRepository.recordViewAuditLog({
      actorId: currentUser.id,
      propertyId: property.id,
      rowCount: summary.totalRecords,
      missingCount: summary.missingCount,
      filters: {
        roomIds: normalizedRoomIds ?? null,
        residentUserIds: normalizedResidentUserIds ?? null,
        newResidentsWithinDays: query.newResidentsWithinDays ?? null,
      },
    });

    return {
      property,
      generatedAt: now.toISOString(),
      filters: {
        roomIds: normalizedRoomIds ?? null,
        residentUserIds: normalizedResidentUserIds ?? null,
        newResidentsWithinDays: query.newResidentsWithinDays ?? null,
        onlyMissingData: query.onlyMissingData,
      },
      summary,
      residents,
      missingRequiredData: {
        missingCount: summary.missingCount,
        incompleteResidents,
      },
    };
  }

  public static async exportResidenceReport(
    propertyId: string,
    input: ExportResidenceReportInput,
    currentUser: CurrentUser,
    now: Date = new Date(),
  ): Promise<ExportResidenceReportResult> {
    const normalizedRoomIds = input.roomIds?.length ? [...input.roomIds] : undefined;
    const normalizedResidentUserIds = input.residentUserIds?.length
      ? [...input.residentUserIds]
      : undefined;

    const { property, residents, uniqueProfiles } = await loadOwnedPropertyAndResidents(
      propertyId,
      currentUser.id,
      {
        roomIds: normalizedRoomIds,
        residentUserIds: normalizedResidentUserIds,
        newResidentsWithinDays: input.newResidentsWithinDays,
        onlyMissingData: false,
      },
      now,
    );

    const { summary } = buildSummaryAndMissing(residents, uniqueProfiles);
    const filename = buildExportFilename(property.name, input.format, now);

    const buffer =
      input.format === 'XLSX'
        ? await buildResidenceReportXlsx(residents, now)
        : buildResidenceReportCsv(residents);

    const contentType =
      input.format === 'XLSX'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8';

    await ResidenceReportRepository.recordExportAuditLog({
      actorId: currentUser.id,
      propertyId: property.id,
      format: input.format,
      rowCount: summary.totalRecords,
      missingCount: summary.missingCount,
      filters: {
        roomIds: normalizedRoomIds ?? null,
        residentUserIds: normalizedResidentUserIds ?? null,
        newResidentsWithinDays: input.newResidentsWithinDays ?? null,
      },
    });

    return {
      filename,
      contentType,
      buffer,
      rowCount: summary.totalRecords,
      missingCount: summary.missingCount,
    };
  }

  public static async remindMissingResidenceInfo(
    propertyId: string,
    input: RemindResidenceInfoInput,
    currentUser: CurrentUser,
  ): Promise<RemindResidenceInfoResponseDTO> {
    const property = await ResidenceReportRepository.findOwnedProperty(propertyId, currentUser.id);
    assertPropertyFound(property);

    const contracts = await ResidenceReportRepository.findActiveContractsWithResidents(property.id);
    const allItems = (await extractDeduplicatedCandidates(contracts)).map(toResidenceReportItemDTO);
    const uniqueProfiles = groupUniqueResidentsByUser(allItems);
    const profileByUserId = new Map(uniqueProfiles.map((profile) => [profile.userId, profile]));

    let toNotify: GroupedResidentProfile[];
    const skippedCompleteUserIds: string[] = [];

    if (input.residentUserIds !== undefined) {
      const hasInvalidRecipient = input.residentUserIds.some(
        (userId) => !profileByUserId.has(userId),
      );
      if (hasInvalidRecipient) {
        throw new ApiError(
          400,
          'INVALID_RESIDENT_RECIPIENTS',
          'Danh sách người nhận chứa tài khoản không phải cư dân hiện tại của khu trọ này',
        );
      }

      const incompleteTargets: GroupedResidentProfile[] = [];
      for (const userId of input.residentUserIds) {
        const profile = profileByUserId.get(userId)!;
        if (profile.missingFields.length === 0) {
          skippedCompleteUserIds.push(userId);
        } else {
          incompleteTargets.push(profile);
        }
      }
      toNotify = sortGroupedProfiles(incompleteTargets);
    } else {
      toNotify = uniqueProfiles.filter((profile) => profile.missingFields.length > 0);
    }

    if (toNotify.length > 0) {
      const notifications = toNotify.map((resident) =>
        buildReminderNotification(property, resident, input.customMessage),
      );
      const recipientIds = toNotify.map((resident) => resident.userId);

      await ResidenceReportRepository.withTransaction(async (tx) => {
        const sentCount = await ResidenceReportRepository.createReminderNotificationsInTx(
          tx,
          notifications,
        );
        await ResidenceReportRepository.recordReminderAuditInTx(tx, {
          actorId: currentUser.id,
          propertyId: property.id,
          sentCount,
          recipientIds,
          skippedCompleteCount: skippedCompleteUserIds.length,
        });
      });
    }

    const notifiedResidents: NotifiedResidentItemDTO[] = toNotify.map((resident) => ({
      userId: resident.userId,
      fullName: resident.fullName,
      roomCode: resident.roomCode,
      roomCodes: resident.roomCodes,
      missingFields: resident.missingFields,
    }));

    return {
      propertyId: property.id,
      sentCount: notifiedResidents.length,
      skippedCompleteCount: skippedCompleteUserIds.length,
      notifiedResidents,
      skippedCompleteUserIds,
    };
  }
}

export { RESIDENCE_REQUIRED_FIELDS };
