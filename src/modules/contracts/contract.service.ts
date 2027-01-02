import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import {
  CANCELLABLE_HOLD_CONTRACT_STATUSES, CONTRACT_STATUS, DEPOSIT_RECEIPT_STATUS,
  NOTIFICATION_EVENT_TYPE, PHASE3_TIME_LIMITS_MS,
} from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { createNotification, createNotificationsBatch } from '../../common/utils/notification.util';
import { unlockGroupByRentalRequestId } from '../../common/utils/roommate-group-lock.util';
import { prisma } from '../../infrastructure/database/prisma';
import { mediaService } from '../media/media.service';
import type { UploadResult } from '../media/media.types';
import {
  activateRoomAsRented, createHandoverRecord, findContractDetailForActor, findContractRoom,
  findContractsForActor, findHoldContract, findLatestDepositReminder, findLifecycleContract,
  findLiveContract, findOtherOccupiedContract, findOverdueHoldCandidates, findPrimaryContractRoom,
  lockHoldContract, lockHoldRoom, releaseHeldRoom, updateClosedHold, updateContractDraftTerms,
  updateContractLifecycleState, withHoldTransaction, type HoldActor,
} from './contract.repository';
import { mapToContract, mapToContractDetail, mapToHandoverRecord } from './contract.mapper';

type HoldContract = NonNullable<Awaited<ReturnType<typeof findHoldContract>>>;
const expiryReason = 'Tự động hết hạn giữ chỗ do quá thời hạn quy định';

export function isHoldOverdue(contract: Pick<HoldContract,
  'status' | 'holdExpiresAt' | 'depositDeadlineAt' | 'depositReceipts'>, now: Date): boolean {
  if (contract.status === CONTRACT_STATUS.AWAITING_DEPOSIT) {
    return contract.depositDeadlineAt !== null
      && contract.depositDeadlineAt <= now
      && contract.depositReceipts.length === 0;
  }
  return (contract.status === CONTRACT_STATUS.DRAFT || contract.status === CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION)
    && contract.holdExpiresAt !== null
    && contract.holdExpiresAt <= now;
}

async function closeHold(
  tx: Prisma.TransactionClient,
  contract: HoldContract,
  reason: string,
  actor?: HoldActor,
) {
  const landlordId = contract.room.property.landlordId;
  const status = actor ? CONTRACT_STATUS.CANCELLED : CONTRACT_STATUS.EXPIRED;
  const action = actor ? NOTIFICATION_EVENT_TYPE.CONTRACT_HOLD_CANCELLED : NOTIFICATION_EVENT_TYPE.CONTRACT_HOLD_EXPIRED;
  const updated = await updateClosedHold(tx, contract.id, status, reason);
  if (!(await findLiveContract(tx, contract.roomId))) {
    await releaseHeldRoom(tx, contract.roomId);
  }
  await unlockGroupByRentalRequestId(tx, contract.rentalRequestId);
  await recordAuditLog(tx, {
    actorId: actor?.id,
    entityType: 'CONTRACT',
    entityId: contract.id,
    action,
    oldData: { status: contract.status },
    newData: { status, roomId: contract.roomId, cancellationReason: reason },
  });

  const recipients = actor
    ? [actor.role === 'LANDLORD' ? contract.tenantId : landlordId]
    : [contract.tenantId, landlordId];
  await createNotificationsBatch(tx, recipients.map((recipientId) => ({
    recipientId,
    title: actor ? 'Đã hủy giữ chỗ' : 'Đã hết hạn giữ chỗ',
    eventType: action,
    payload: {
      content: reason,
      actionUrl: recipientId === landlordId ? '/landlord/contracts' : `/contracts/${contract.id}`,
      relatedEntityType: 'CONTRACT',
      relatedEntityId: contract.id,
    },
  })));
  return updated;
}

export async function cancelContractHold(actor: HoldActor, contractId: string, reason: string) {
  const result = await withHoldTransaction(async (tx) => {
    const room = await findContractRoom(contractId, actor, tx);
    const notFound = new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
    if (!room) throw notFound;
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, contractId);
    const contract = await findHoldContract(tx, contractId);
    if (!contract || (actor.role === 'LANDLORD'
      ? contract.room.property.landlordId !== actor.id
      : contract.tenantId !== actor.id)) throw notFound;

    if (isHoldOverdue(contract, new Date())) {
      await closeHold(tx, contract, expiryReason);
      return null;
    }

    if (contract.status === CONTRACT_STATUS.DEPOSIT_CONFIRMED || contract.status === CONTRACT_STATUS.ACTIVE) {
      throw new ApiError(409, 'CANNOT_CANCEL_AFTER_DEPOSIT_CONFIRMED', 'Không thể hủy giữ chỗ sau khi xác nhận cọc');
    }
    if (!CANCELLABLE_HOLD_CONTRACT_STATUSES.some((status) => status === contract.status)) {
      throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Trạng thái hợp đồng không cho phép hủy giữ chỗ');
    }
    if (actor.role === 'LANDLORD' && contract.status === CONTRACT_STATUS.AWAITING_DEPOSIT
      && contract.depositReceipts.length > 0) {
      throw new ApiError(409, 'PENDING_DEPOSIT_RECEIPT_EXISTS', 'Cần xử lý biên lai cọc đang chờ trước khi hủy giữ chỗ');
    }

    return mapToContract(await closeHold(tx, contract, reason, actor));
  });
  if (!result) {
    throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Trạng thái hợp đồng không cho phép hủy giữ chỗ');
  }
  return result;
}

async function expireHolds(scope: { roomId?: string; id?: string }, now: Date) {
  const candidates = await findOverdueHoldCandidates(now, scope);
  let expired = 0;
  const errors: unknown[] = [];
  for (const candidate of candidates) {
    try {
      const changed = await withHoldTransaction(async (tx) => {
        await lockHoldRoom(tx, candidate.roomId);
        await lockHoldContract(tx, candidate.id);
        const contract = await findHoldContract(tx, candidate.id);
        if (!contract || contract.roomId !== candidate.roomId || !isHoldOverdue(contract, now)) return false;
        await closeHold(tx, contract, expiryReason);
        return true;
      });
      if (changed) expired += 1;
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length > 0) throw new AggregateError(errors, 'Không thể xử lý hết hợp đồng quá hạn');
  return expired;
}

export function expireOverdueHeldContracts(now = new Date()) {
  return expireHolds({}, now);
}

export async function expireHoldForRoom(roomId: string, now = new Date()) {
  return (await expireHolds({ roomId }, now)) > 0;
}

export async function expireHoldForContract(contractId: string, now = new Date()) {
  return (await expireHolds({ id: contractId }, now)) > 0;
}

type LifecycleContract = NonNullable<Awaited<ReturnType<typeof findLifecycleContract>>>;

function contractNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function invalidContractStatus(message = 'Trạng thái hợp đồng không hợp lệ cho thao tác này') {
  return new ApiError(409, 'INVALID_CONTRACT_STATUS', message);
}

async function withLockedPrimaryContract<T>(
  actor: HoldActor,
  contractId: string,
  work: (tx: Prisma.TransactionClient, contract: LifecycleContract, now: Date) => Promise<T>,
): Promise<T> {
  const result = await withHoldTransaction(async (tx) => {
    const room = await findContractRoom(contractId, actor, tx);
    if (!room) throw contractNotFound();
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, contractId);
    const contract = await findLifecycleContract(tx, contractId);
    if (!contract || (actor.role === 'LANDLORD'
      ? contract.room.property.landlordId !== actor.id
      : contract.tenantId !== actor.id)) {
      throw contractNotFound();
    }

    const now = new Date();
    const holdView = {
      ...contract,
      depositReceipts: contract.depositReceipts.filter((r) => r.status === DEPOSIT_RECEIPT_STATUS.PENDING),
    };
    if (isHoldOverdue(holdView, now)) {
      await closeHold(tx, holdView, expiryReason);
      return { expired: true as const };
    }

    return { expired: false as const, value: await work(tx, contract, now) };
  });

  if (result.expired) {
    throw invalidContractStatus('Hợp đồng đã quá hạn giữ chỗ');
  }
  return result.value;
}

export async function listMyContracts(
  actor: HoldActor,
  filter: { status?: string; search?: string; page: number; pageSize: number },
) {
  const { items, totalItems } = await findContractsForActor(actor, filter);
  return {
    items: items.map(mapToContractDetail),
    page: filter.page,
    pageSize: filter.pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / filter.pageSize) || 0,
  };
}

export async function getContractDetail(actor: HoldActor, contractId: string) {
  const detail = await findContractDetailForActor(contractId, actor);
  if (!detail) throw contractNotFound();
  if (await expireHoldForContract(contractId)) {
    const refreshed = await findContractDetailForActor(contractId, actor);
    if (!refreshed) throw contractNotFound();
    return mapToContractDetail(refreshed);
  }
  return mapToContractDetail(detail);
}

export function updateContractDraft(
  landlordId: string,
  contractId: string,
  input: {
    startDate: Date;
    endDate: Date;
    serviceFees: Array<{ feeName: string; monthlyAmount: Prisma.Decimal }>;
  },
) {
  return withLockedPrimaryContract({ id: landlordId, role: 'LANDLORD' }, contractId, async (tx, contract) => {
    if (contract.status !== CONTRACT_STATUS.DRAFT) {
      throw invalidContractStatus('Chỉ có thể chỉnh sửa điều khoản khi hợp đồng đang ở trạng thái nháp');
    }
    const updated = await updateContractDraftTerms(tx, contractId, input);
    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: 'CONTRACT',
      entityId: contractId,
      action: 'CONTRACT_DRAFT_UPDATED',
      oldData: {
        startDate: contract.startDate.toISOString().slice(0, 10),
        endDate: contract.endDate.toISOString().slice(0, 10),
      },
      newData: {
        startDate: input.startDate.toISOString().slice(0, 10),
        endDate: input.endDate.toISOString().slice(0, 10),
        serviceFeesCount: input.serviceFees.length,
      },
    });
    return mapToContract(updated);
  });
}

export function sendContractDraft(landlordId: string, contractId: string) {
  return withLockedPrimaryContract({ id: landlordId, role: 'LANDLORD' }, contractId, async (tx, contract) => {
    if (contract.status !== CONTRACT_STATUS.DRAFT) {
      throw invalidContractStatus('Chỉ có thể gửi hợp đồng đang ở trạng thái nháp');
    }
    const updated = await updateContractLifecycleState(tx, contractId, {
      status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION,
      tenantNote: null,
    });
    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: 'CONTRACT',
      entityId: contractId,
      action: NOTIFICATION_EVENT_TYPE.CONTRACT_DRAFT_SENT,
      oldData: { status: contract.status },
      newData: { status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION },
    });
    await createNotificationsBatch(tx, [{
      recipientId: contract.tenantId,
      title: 'Có hợp đồng thuê chờ xác nhận',
      eventType: NOTIFICATION_EVENT_TYPE.CONTRACT_DRAFT_SENT,
      payload: {
        content: 'Chủ trọ đã gửi hợp đồng thuê để bạn kiểm tra và xác nhận.',
        actionUrl: `/contracts/${contractId}`,
        relatedEntityType: 'CONTRACT',
        relatedEntityId: contractId,
      },
    }]);
    return mapToContract(updated);
  });
}

export function requestContractRevision(tenantId: string, contractId: string, note: string) {
  return withLockedPrimaryContract({ id: tenantId, role: 'TENANT' }, contractId, async (tx, contract, now) => {
    if (contract.status !== CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw invalidContractStatus('Chỉ có thể yêu cầu chỉnh sửa khi hợp đồng đang chờ xác nhận');
    }
    const extendedHold = new Date(now.getTime() + PHASE3_TIME_LIMITS_MS.CONTRACT_REVISION_EXTENSION_MS);
    const nextHoldExpiresAt = contract.holdExpiresAt && contract.holdExpiresAt > extendedHold
      ? contract.holdExpiresAt
      : extendedHold;
    const updated = await updateContractLifecycleState(tx, contractId, {
      status: CONTRACT_STATUS.DRAFT,
      tenantNote: note,
      holdExpiresAt: nextHoldExpiresAt,
    });
    const landlordId = contract.room.property.landlordId;
    await recordAuditLog(tx, {
      actorId: tenantId,
      entityType: 'CONTRACT',
      entityId: contractId,
      action: NOTIFICATION_EVENT_TYPE.CONTRACT_REVISION_REQUESTED,
      oldData: { status: contract.status },
      newData: { status: CONTRACT_STATUS.DRAFT, tenantNote: note, holdExpiresAt: nextHoldExpiresAt.toISOString() },
    });
    await createNotificationsBatch(tx, [{
      recipientId: landlordId,
      title: 'Người thuê yêu cầu chỉnh sửa hợp đồng',
      eventType: NOTIFICATION_EVENT_TYPE.CONTRACT_REVISION_REQUESTED,
      payload: {
        content: note,
        actionUrl: '/landlord/contracts',
        relatedEntityType: 'CONTRACT',
        relatedEntityId: contractId,
      },
    }]);
    return {
      ...mapToContract(updated),
      tenantNote: updated.tenantNote,
    };
  });
}

export function acceptContractTerms(tenantId: string, contractId: string) {
  return withLockedPrimaryContract({ id: tenantId, role: 'TENANT' }, contractId, async (tx, contract, now) => {
    if (contract.status !== CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw invalidContractStatus('Chỉ có thể đồng ý hợp đồng đang chờ xác nhận');
    }
    if (
      contract.room.adminLocked
      || contract.room.isArchived
      || contract.room.property.status !== 'ACTIVE'
    ) {
      throw new ApiError(409, 'ROOM_UNAVAILABLE', 'Phòng hiện không khả dụng để tiếp nhận hợp đồng');
    }
    if (
      contract.room.property.landlord?.accountStatus !== 'ACTIVE'
      || contract.tenant?.accountStatus !== 'ACTIVE'
    ) {
      throw new ApiError(409, 'ACCOUNT_NOT_ACTIVE', 'Tài khoản liên quan hiện không hoạt động');
    }
    const hasDeposit = contract.depositSnapshot.gt(0);
    const nextStatus = hasDeposit ? CONTRACT_STATUS.AWAITING_DEPOSIT : CONTRACT_STATUS.DEPOSIT_CONFIRMED;
    const depositDeadlineAt = hasDeposit
      ? new Date(now.getTime() + PHASE3_TIME_LIMITS_MS.DEPOSIT_DEADLINE_MS)
      : null;

    const updated = await updateContractLifecycleState(tx, contractId, {
      status: nextStatus,
      acceptedAt: now,
      depositDeadlineAt,
    });
    const landlordId = contract.room.property.landlordId;
    await recordAuditLog(tx, {
      actorId: tenantId,
      entityType: 'CONTRACT',
      entityId: contractId,
      action: NOTIFICATION_EVENT_TYPE.CONTRACT_ACCEPTED,
      oldData: { status: contract.status },
      newData: {
        status: nextStatus,
        acceptedAt: now.toISOString(),
        depositDeadlineAt: depositDeadlineAt?.toISOString() ?? null,
      },
    });
    const content = hasDeposit
      ? 'Người thuê đã đồng ý điều khoản hợp đồng. Vui lòng hoàn tất tiền cọc trong vòng 72 giờ.'
      : 'Người thuê đã đồng ý điều khoản hợp đồng. Hợp đồng đã sẵn sàng bàn giao phòng.';
    await createNotificationsBatch(tx, [contract.tenantId, landlordId].map((recipientId) => ({
      recipientId,
      title: 'Hợp đồng đã được chấp nhận',
      eventType: NOTIFICATION_EVENT_TYPE.CONTRACT_ACCEPTED,
      payload: {
        content,
        actionUrl: recipientId === landlordId ? '/landlord/contracts' : `/contracts/${contractId}`,
        relatedEntityType: 'CONTRACT',
        relatedEntityId: contractId,
      },
    })));
    return {
      ...mapToContract(updated),
      acceptedAt: updated.acceptedAt?.toISOString() ?? null,
    };
  });
}

async function cleanupUploadedHandovers(uploads: UploadResult[]) {
  for (const upload of uploads) {
    if (!(await mediaService.deleteResource(upload.publicId, { type: 'authenticated' }))) {
      console.warn('[Handover] Không thể xóa ảnh công tơ sau khi giao dịch thất bại', { publicId: upload.publicId });
    }
  }
}

export async function recordContractHandover(
  landlordId: string,
  input: {
    contractId: string;
    electricityE0: Prisma.Decimal;
    waterW0: Prisma.Decimal;
    electricPhoto: Buffer;
    waterPhoto: Buffer;
  },
) {
  const actor: HoldActor = { id: landlordId, role: 'LANDLORD' };
  const preCheck = await findLifecycleContract(prisma, input.contractId);
  if (!preCheck || preCheck.room.property.landlordId !== landlordId) throw contractNotFound();
  if (preCheck.status !== CONTRACT_STATUS.DEPOSIT_CONFIRMED) {
    throw invalidContractStatus('Chỉ có thể lập biên bản bàn giao khi hợp đồng đã xác nhận đặt cọc');
  }
  if (preCheck.handoverRecord) {
    throw new ApiError(409, 'HANDOVER_ALREADY_RECORDED', 'Hợp đồng này đã có biên bản bàn giao');
  }

  const uploads: UploadResult[] = [];
  try {
    const folder = `rentmate/handovers/${input.contractId}`;
    const electricUpload = await mediaService.uploadStream(input.electricPhoto, {
      publicId: randomUUID(),
      folder,
      preset: 'sensitive',
    });
    uploads.push(electricUpload);
    const waterUpload = await mediaService.uploadStream(input.waterPhoto, {
      publicId: randomUUID(),
      folder,
      preset: 'sensitive',
    });
    uploads.push(waterUpload);
  } catch (error) {
    await cleanupUploadedHandovers(uploads);
    const httpStatus = typeof error === 'object' && error !== null && 'http_code' in error
      && typeof error.http_code === 'number' ? error.http_code : undefined;
    console.error('[Handover] Tải ảnh công tơ lên Cloudinary thất bại', { contractId: input.contractId, httpStatus });
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể lưu ảnh công tơ bàn giao');
  }

  try {
    const record = await withHoldTransaction(async (tx) => {
      const room = await findPrimaryContractRoom(input.contractId, actor, tx);
      if (!room) throw contractNotFound();
      await lockHoldRoom(tx, room.roomId);
      await lockHoldContract(tx, input.contractId);
      const contract = await findLifecycleContract(tx, input.contractId);
      if (!contract || contract.room.property.landlordId !== landlordId) throw contractNotFound();
      if (contract.status !== CONTRACT_STATUS.DEPOSIT_CONFIRMED) {
        throw invalidContractStatus('Chỉ có thể lập biên bản bàn giao khi hợp đồng đã xác nhận đặt cọc');
      }
      if (contract.handoverRecord) {
        throw new ApiError(409, 'HANDOVER_ALREADY_RECORDED', 'Hợp đồng này đã có biên bản bàn giao');
      }
      const created = await createHandoverRecord(tx, {
        contractId: input.contractId,
        electricityE0: input.electricityE0,
        waterW0: input.waterW0,
        electricPhotoUrl: uploads[0].assetRef,
        waterPhotoUrl: uploads[1].assetRef,
      });
      await recordAuditLog(tx, {
        actorId: landlordId,
        entityType: 'CONTRACT',
        entityId: input.contractId,
        action: 'CONTRACT_HANDOVER_RECORDED',
        newData: {
          handoverId: created.id,
          electricityE0: input.electricityE0.toNumber(),
          waterW0: input.waterW0.toNumber(),
        },
      });
      return created;
    });
    return mapToHandoverRecord(record);
  } catch (error) {
    await cleanupUploadedHandovers(uploads);
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'HANDOVER_ALREADY_RECORDED', 'Hợp đồng này đã có biên bản bàn giao');
    }
    throw error;
  }
}

export function activateContract(landlordId: string, contractId: string) {
  return withLockedPrimaryContract({ id: landlordId, role: 'LANDLORD' }, contractId, async (tx, contract, now) => {
    if (contract.status !== CONTRACT_STATUS.DEPOSIT_CONFIRMED) {
      throw invalidContractStatus('Chỉ có thể kích hoạt hợp đồng đã xác nhận đặt cọc');
    }
    if (!contract.acceptedAt) {
      throw new ApiError(409, 'CONTRACT_NOT_ACCEPTED', 'Hợp đồng chưa được người thuê xác nhận điều khoản');
    }
    const hasConfirmedDeposit = contract.depositReceipts.some((r) => r.status === DEPOSIT_RECEIPT_STATUS.CONFIRMED);
    if (contract.depositSnapshot.gt(0) && !hasConfirmedDeposit) {
      throw new ApiError(409, 'DEPOSIT_NOT_CONFIRMED', 'Chưa có biên nhận tiền cọc được xác nhận');
    }
    if (!contract.handoverRecord) {
      throw new ApiError(409, 'HANDOVER_RECORD_REQUIRED', 'Cần lập biên bản bàn giao trước khi kích hoạt hợp đồng');
    }
    if (
      !contract.room.property
      || contract.room.property.status !== 'ACTIVE'
      || contract.room.isArchived
      || contract.room.adminLocked
      || contract.room.occupancyStatus !== 'HELD'
    ) {
      throw new ApiError(409, 'ROOM_NOT_ELIGIBLE', 'Phòng không còn đủ điều kiện kích hoạt hợp đồng');
    }
    if (contract.tenant.accountStatus !== 'ACTIVE') {
      throw new ApiError(403, 'ACCOUNT_LOCKED', 'Tài khoản người thuê đang bị khóa');
    }
    if (await findOtherOccupiedContract(tx, contract.roomId, contractId)) {
      throw new ApiError(409, 'ROOM_ALREADY_OCCUPIED', 'Phòng đang có hợp đồng hoạt động hoặc thanh lý khác');
    }

    const updated = await updateContractLifecycleState(tx, contractId, {
      status: CONTRACT_STATUS.ACTIVE,
      activatedAt: now,
    });
    await activateRoomAsRented(tx, contract.roomId);
    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: 'CONTRACT',
      entityId: contractId,
      action: NOTIFICATION_EVENT_TYPE.CONTRACT_ACTIVATED,
      oldData: { status: contract.status },
      newData: { status: CONTRACT_STATUS.ACTIVE, roomId: contract.roomId, activatedAt: now.toISOString() },
    });
    await createNotificationsBatch(tx, [{
      recipientId: contract.tenantId,
      title: 'Hợp đồng thuê đã được kích hoạt',
      eventType: NOTIFICATION_EVENT_TYPE.CONTRACT_ACTIVATED,
      payload: {
        content: 'Hợp đồng thuê phòng của bạn đã chính thức có hiệu lực.',
        actionUrl: `/contracts/${contractId}`,
        relatedEntityType: 'CONTRACT',
        relatedEntityId: contractId,
      },
    }]);
    return {
      ...mapToContract(updated),
      acceptedAt: updated.acceptedAt?.toISOString() ?? null,
      activatedAt: updated.activatedAt?.toISOString() ?? null,
    };
  });
}

export type DepositReminderResult =
  | { kind: 'sent'; contractId: string; sentAt: string; nextAllowedAt: string }
  | { kind: 'rate_limited'; retryAfterSeconds: number; nextAllowedAt: string };

export async function sendDepositReminder(
  landlordId: string,
  contractId: string,
): Promise<DepositReminderResult> {
  return withLockedPrimaryContract({ id: landlordId, role: 'LANDLORD' }, contractId, async (tx, contract, now) => {
    if (contract.status !== CONTRACT_STATUS.AWAITING_DEPOSIT) {
      throw invalidContractStatus('Chỉ có thể gửi nhắc đóng cọc khi hợp đồng đang chờ tiền cọc');
    }

    const cooldownMs = PHASE3_TIME_LIMITS_MS.DEPOSIT_REMINDER_COOLDOWN_MS;
    const since = new Date(now.getTime() - cooldownMs);
    const latest = await findLatestDepositReminder(contractId, contract.tenantId, since, tx);
    if (latest) {
      const nextAllowedMs = latest.createdAt.getTime() + cooldownMs;
      const retryAfterSeconds = Math.max(
        1,
        Math.min(Math.ceil(cooldownMs / 1000), Math.ceil((nextAllowedMs - now.getTime()) / 1000)),
      );
      return {
        kind: 'rate_limited' as const,
        retryAfterSeconds,
        nextAllowedAt: new Date(nextAllowedMs).toISOString(),
      };
    }

    const roomLabel = contract.room?.roomCode && contract.room?.property?.name
      ? `phòng ${contract.room.roomCode} (${contract.room.property.name})`
      : 'phòng trọ';
    const deadlineLabel = contract.depositDeadlineAt
      ? ` trước ${contract.depositDeadlineAt.toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}`
      : '';
    await createNotification(tx, {
      recipientId: contract.tenantId,
      title: 'Nhắc nộp tiền đặt cọc giữ phòng',
      eventType: NOTIFICATION_EVENT_TYPE.DEPOSIT_REMINDER,
      payload: {
        content: `Vui lòng hoàn tất nộp biên nhận đặt cọc cho ${roomLabel}${deadlineLabel}.`,
        actionUrl: `/contracts/${contractId}`,
        relatedEntityType: 'CONTRACT',
        relatedEntityId: contractId,
      },
    });

    return {
      kind: 'sent' as const,
      contractId,
      sentAt: now.toISOString(),
      nextAllowedAt: new Date(now.getTime() + cooldownMs).toISOString(),
    };
  });
}
