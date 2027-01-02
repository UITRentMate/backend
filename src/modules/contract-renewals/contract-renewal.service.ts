import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import {
  CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE, CONTRACT_LIFECYCLE_RULES,
  CONTRACT_RENEWED_STATUS, RENEWAL_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { createNotificationsBatch } from '../../common/utils/notification.util';
import { mapToContract } from '../contracts/contract.mapper';
import {
  lockHoldContract, lockHoldRoom, withHoldTransaction, type HoldActor,
} from '../contracts/contract.repository';
import { mapToRenewalRequest } from './contract-renewal.mapper';
import {
  closeOldContractResidents, createRenewalProposal, createRenewedActiveContract,
  findActiveContractForExpiryTx, findContractForRenewalTx, findContractRoomForRenewal,
  findContractScopeWithCoResident, findExpiredActiveContracts, findExpiringSoonActiveContracts,
  findRenewalById, findRenewalHistory, markContractExpired, markContractExpiryNotified,
  markContractRenewed, updateRenewalStatus,
} from './contract-renewal.repository';

function contractNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function renewalNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy đề xuất gia hạn');
}

export function getTodayUtc7Date(now = new Date()): Date {
  const utc7Ms = now.getTime() + 7 * 60 * 60 * 1000;
  const shifted = new Date(utc7Ms);
  return new Date(Date.UTC(shifted.getUTCFullYear(), shifted.getUTCMonth(), shifted.getUTCDate()));
}

function addDaysUtc(date: Date, days: number): Date {
  const next = new Date(date);
  next.setUTCDate(next.getUTCDate() + days);
  return next;
}

function addOneMonthUtc(start: Date): Date {
  const target = new Date(start);
  target.setUTCMonth(target.getUTCMonth() + 1, 1);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(start.getUTCDate(), lastDay));
  return target;
}

function assertAccountsAndContractEligible(
  contract: NonNullable<Awaited<ReturnType<typeof findContractForRenewalTx>>>,
) {
  if (contract.room.property.landlord.accountStatus !== 'ACTIVE' || contract.tenant.accountStatus !== 'ACTIVE') {
    throw new ApiError(403, 'ACCOUNT_LOCKED', 'Tài khoản chủ trọ hoặc người thuê đang bị khóa');
  }
  if (contract.status !== CONTRACT_STATUS.ACTIVE || contract.pendingMoveout || contract.terminationNotices.length > 0) {
    throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Hợp đồng không ở trạng thái đủ điều kiện gia hạn');
  }
  if (contract.room.adminLocked || contract.room.isArchived || contract.room.property.status !== 'ACTIVE') {
    throw new ApiError(409, 'ROOM_UNAVAILABLE_FOR_RENEWAL', 'Phòng hoặc khu trọ hiện không khả dụng để gia hạn hợp đồng');
  }
  if (contract.invoices.length > 0) {
    throw new ApiError(422, 'OVERDUE_INVOICE_BLOCKS_RENEWAL', 'Hợp đồng cũ còn hóa đơn chưa thanh toán, vui lòng thanh toán hết trước khi gia hạn');
  }
}

function assertRenewalEndDateValid(oldEndDate: Date, proposedEndDate: Date, todayUtc7: Date) {
  const minBase = todayUtc7 > oldEndDate ? todayUtc7 : oldEndDate;
  if (proposedEndDate <= minBase || proposedEndDate < addOneMonthUtc(minBase)) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày kết thúc gia hạn phải sau ngày hết hạn cũ (hoặc hôm nay) ít nhất 1 tháng', {
      proposedEndDate: ['Ngày kết thúc gia hạn phải sau ngày hết hạn cũ (hoặc hôm nay) ít nhất 1 tháng'],
    });
  }
}

export async function listContractRenewals(actor: HoldActor, contractId: string) {
  const scoped = await findContractScopeWithCoResident(contractId, actor);
  if (!scoped) throw contractNotFound();
  try {
    await syncExpiredAndExpiringContracts(new Date(), { contractId });
  } catch (error) {
    console.warn('[ContractRenewals] Lazy-check hết hạn hợp đồng thất bại:', error);
  }
  const items = await findRenewalHistory(contractId);
  return { items: items.map((item) => mapToRenewalRequest(item)) };
}

export async function createContractRenewal(
  actor: HoldActor,
  input: {
    contractId: string;
    proposedEndDate: Date;
    proposedRent: Prisma.Decimal | null;
    note: string | null;
  },
) {
  const preRoom = await findContractRoomForRenewal(input.contractId, actor);
  if (!preRoom) throw contractNotFound();

  try {
    const created = await withHoldTransaction(async (tx) => {
      const room = await findContractRoomForRenewal(input.contractId, actor, tx);
      if (!room) throw contractNotFound();
      await lockHoldRoom(tx, room.roomId);
      await lockHoldContract(tx, input.contractId);

      const now = new Date();
      const contract = await findContractForRenewalTx(tx, input.contractId, now);
      if (!contract || (actor.role === 'LANDLORD'
        ? contract.room.property.landlordId !== actor.id
        : contract.tenantId !== actor.id)) {
        throw contractNotFound();
      }
      assertAccountsAndContractEligible(contract);

      const todayUtc7 = getTodayUtc7Date(now);
      const windowEnd = addDaysUtc(todayUtc7, CONTRACT_LIFECYCLE_RULES.RENEWAL_WINDOW_DAYS);
      if (contract.endDate > windowEnd) {
        throw new ApiError(422, 'RENEWAL_WINDOW_NOT_OPEN', 'Chỉ có thể đề xuất gia hạn trong vòng 30 ngày trước ngày hết hạn hợp đồng');
      }
      assertRenewalEndDateValid(contract.endDate, input.proposedEndDate, todayUtc7);
      if (contract.renewalRequests.length > 0) {
        throw new ApiError(409, 'PENDING_RENEWAL_EXISTS', 'Hợp đồng đang có đề xuất gia hạn chờ phản hồi');
      }

      const renewal = await createRenewalProposal(tx, {
        contractId: input.contractId,
        requestedById: actor.id,
        proposedEndDate: input.proposedEndDate,
        proposedRent: input.proposedRent,
        note: input.note,
      });

      const landlordId = contract.room.property.landlordId;
      const recipientId = actor.id === landlordId ? contract.tenantId : landlordId;
      await createNotificationsBatch(tx, [{
        recipientId,
        title: 'Có đề xuất gia hạn hợp đồng mới',
        eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.RENEWAL_REQUESTED,
        payload: {
          content: `Có đề xuất gia hạn hợp đồng đến ngày ${input.proposedEndDate.toISOString().slice(0, 10)}.`,
          actionUrl: recipientId === landlordId ? '/landlord/contracts' : `/contracts/${input.contractId}`,
          relatedEntityType: 'RENEWAL_REQUEST',
          relatedEntityId: renewal.id,
        },
      }]);
      return renewal;
    });
    return mapToRenewalRequest(created);
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'PENDING_RENEWAL_EXISTS', 'Hợp đồng đang có đề xuất gia hạn chờ phản hồi');
    }
    throw error;
  }
}

export async function respondContractRenewal(
  actor: HoldActor,
  input: {
    contractId: string;
    renewalId: string;
    decision: 'ACCEPTED' | 'REJECTED';
    responseNote: string | null;
  },
) {
  const preRoom = await findContractRoomForRenewal(input.contractId, actor);
  if (!preRoom) throw contractNotFound();

  try {
    return await withHoldTransaction(async (tx) => {
    const room = await findContractRoomForRenewal(input.contractId, actor, tx);
    if (!room) throw contractNotFound();
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, input.contractId);

    const now = new Date();
    const contract = await findContractForRenewalTx(tx, input.contractId, now);
    if (!contract || (actor.role === 'LANDLORD'
      ? contract.room.property.landlordId !== actor.id
      : contract.tenantId !== actor.id)) {
      throw contractNotFound();
    }

    const renewal = await findRenewalById(input.renewalId, tx);
    if (!renewal || renewal.contractId !== input.contractId) throw renewalNotFound();
    if (renewal.requestedById === actor.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Người đề xuất không thể tự phản hồi yêu cầu gia hạn của chính mình');
    }
    if (renewal.status !== RENEWAL_STATUS.PENDING) {
      throw new ApiError(409, 'INVALID_RENEWAL_STATUS', 'Đề xuất gia hạn này đã được xử lý');
    }

    assertAccountsAndContractEligible(contract);
    const landlordId = contract.room.property.landlordId;

    if (input.decision === 'REJECTED') {
      const updated = await updateRenewalStatus(tx, renewal.id, {
        status: RENEWAL_STATUS.REJECTED,
        respondedById: actor.id,
        respondedAt: now,
        responseNote: input.responseNote,
      });
      await createNotificationsBatch(tx, [{
        recipientId: renewal.requestedById,
        title: 'Đề xuất gia hạn hợp đồng bị từ chối',
        eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.RENEWAL_REJECTED,
        payload: {
          content: input.responseNote ?? 'Bên còn lại đã từ chối đề xuất gia hạn hợp đồng.',
          actionUrl: renewal.requestedById === landlordId
            ? '/landlord/contracts'
            : `/contracts/${input.contractId}`,
          relatedEntityType: 'RENEWAL_REQUEST',
          relatedEntityId: renewal.id,
        },
      }]);
      return { renewal: mapToRenewalRequest(updated), newContract: null };
    }

    const todayUtc7 = getTodayUtc7Date(now);
    assertRenewalEndDateValid(contract.endDate, renewal.proposedEndDate, todayUtc7);

    const updatedRenewal = await updateRenewalStatus(tx, renewal.id, {
      status: RENEWAL_STATUS.ACCEPTED,
      acceptedAt: now,
      respondedById: actor.id,
      respondedAt: now,
      responseNote: input.responseNote,
    });

    // Chuyển hợp đồng cũ sang RENEWED trước khi insert hợp đồng mới để không chạm uq_contracts_live_room.
    await markContractRenewed(tx, contract.id);

    const dayAfterOldEnd = addDaysUtc(contract.endDate, 1);
    const nextStartDate = todayUtc7 > dayAfterOldEnd ? todayUtc7 : dayAfterOldEnd;
    const residents = contract.contractResidents.map((r) => ({ userId: r.userId, joinedAt: r.joinedAt }));
    const residentUserIds = residents.map((r) => r.userId);

    await closeOldContractResidents(tx, contract.id, now);
    const newContract = await createRenewedActiveContract(tx, {
      roomId: contract.roomId,
      tenantId: contract.tenantId,
      rentalRequestId: contract.rentalRequestId,
      renewedFromId: contract.id,
      startDate: nextStartDate,
      endDate: renewal.proposedEndDate,
      rentSnapshot: renewal.proposedRent ?? contract.rentSnapshot,
      depositSnapshot: contract.depositSnapshot,
      depositCarried: contract.depositSnapshot,
      electricityRate: contract.electricityRate,
      waterRate: contract.waterRate,
      acceptedAt: now,
      activatedAt: nextStartDate,
      serviceFees: contract.contractServiceFees.map(({ feeName, monthlyAmount }) => ({ feeName, monthlyAmount })),
      residents,
    });

    await recordAuditLog(tx, {
      actorId: actor.id,
      entityType: AUDIT_ENTITY_TYPE.CONTRACT,
      entityId: contract.id,
      action: AUDIT_ACTION.CONTRACT_RENEWED,
      oldData: { status: CONTRACT_STATUS.ACTIVE, endDate: contract.endDate.toISOString().slice(0, 10) },
      newData: {
        oldContractStatus: CONTRACT_RENEWED_STATUS,
        newContractId: newContract.id,
        startDate: nextStartDate.toISOString().slice(0, 10),
        endDate: renewal.proposedEndDate.toISOString().slice(0, 10),
        depositCarried: contract.depositSnapshot.toNumber(),
      },
    });

    const recipients = Array.from(new Set([landlordId, contract.tenantId, ...residentUserIds]));
    await createNotificationsBatch(tx, recipients.map((recipientId) => ({
      recipientId,
      title: 'Hợp đồng thuê đã được gia hạn',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.RENEWAL_ACCEPTED,
      payload: {
        content: `Hợp đồng đã được gia hạn thành công đến ngày ${renewal.proposedEndDate.toISOString().slice(0, 10)}.`,
        actionUrl: recipientId === landlordId
          ? '/landlord/contracts'
          : `/contracts/${newContract.id}`,
        relatedEntityType: 'CONTRACT',
        relatedEntityId: newContract.id,
      },
    })));

    return {
      renewal: mapToRenewalRequest(updatedRenewal, newContract.id),
      newContract: {
        ...mapToContract(newContract),
        renewedFromId: newContract.renewedFromId,
        depositCarried: newContract.depositCarried.toNumber(),
      },
    };
  });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'CONTRACT_RENEWAL_CONFLICT', 'Xung đột trạng thái hợp đồng khi gia hạn');
    }
    throw error;
  }
}

export async function cancelContractRenewal(actor: HoldActor, contractId: string, renewalId: string) {
  return withHoldTransaction(async (tx) => {
    const room = await findContractRoomForRenewal(contractId, actor, tx);
    if (!room) throw contractNotFound();
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, contractId);

    const renewal = await findRenewalById(renewalId, tx);
    if (!renewal || renewal.contractId !== contractId) throw renewalNotFound();
    if (renewal.requestedById !== actor.id) {
      throw new ApiError(403, 'FORBIDDEN', 'Chỉ người tạo đề xuất mới có quyền hủy đề xuất gia hạn');
    }
    if (renewal.status !== RENEWAL_STATUS.PENDING) {
      throw new ApiError(409, 'INVALID_RENEWAL_STATUS', 'Chỉ có thể hủy đề xuất gia hạn đang chờ phản hồi');
    }
    const updated = await updateRenewalStatus(tx, renewal.id, {
      status: RENEWAL_STATUS.CANCELLED,
      respondedAt: new Date(),
    });
    return mapToRenewalRequest(updated);
  });
}

export async function syncExpiredAndExpiringContracts(now = new Date(), scope?: { contractId?: string }) {
  const todayUtc7 = getTodayUtc7Date(now);
  const windowEnd = addDaysUtc(todayUtc7, CONTRACT_LIFECYCLE_RULES.RENEWAL_WINDOW_DAYS);
  const errors: unknown[] = [];
  let expiredCount = 0;
  let notifiedCount = 0;

  const expiredCandidates = await findExpiredActiveContracts(todayUtc7, scope?.contractId);
  for (const candidate of expiredCandidates) {
    try {
      const changed = await withHoldTransaction(async (tx) => {
        await lockHoldRoom(tx, candidate.roomId);
        await lockHoldContract(tx, candidate.id);
        const contract = await findActiveContractForExpiryTx(tx, candidate.id);
        if (!contract || contract.status !== CONTRACT_STATUS.ACTIVE || contract.endDate >= todayUtc7) {
          return false;
        }
        await markContractExpired(tx, contract.id);
        await recordAuditLog(tx, {
          entityType: AUDIT_ENTITY_TYPE.CONTRACT,
          entityId: contract.id,
          action: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_EXPIRED,
          oldData: { status: CONTRACT_STATUS.ACTIVE },
          newData: { status: CONTRACT_STATUS.EXPIRED, pendingMoveout: true },
        });
        const landlordId = contract.room.property.landlordId;
        await createNotificationsBatch(tx, [landlordId, contract.tenantId].map((recipientId) => ({
          recipientId,
          title: 'Hợp đồng thuê đã hết hạn',
          eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_EXPIRED,
          payload: {
            content: 'Hợp đồng đã quá ngày kết thúc và chuyển sang trạng thái hết hạn chờ thanh lý.',
            actionUrl: recipientId === landlordId
              ? '/landlord/contracts'
              : `/contracts/${contract.id}`,
            relatedEntityType: 'CONTRACT',
            relatedEntityId: contract.id,
          },
        })));
        return true;
      });
      if (changed) expiredCount += 1;
    } catch (error) {
      errors.push(error);
    }
  }

  const expiringCandidates = await findExpiringSoonActiveContracts(todayUtc7, windowEnd, scope?.contractId);
  for (const candidate of expiringCandidates) {
    try {
      const notified = await withHoldTransaction(async (tx) => {
        await lockHoldContract(tx, candidate.id);
        const contract = await findActiveContractForExpiryTx(tx, candidate.id);
        if (
          !contract
          || contract.status !== CONTRACT_STATUS.ACTIVE
          || contract.expiryNotifiedAt !== null
          || contract.endDate < todayUtc7
          || contract.endDate > windowEnd
        ) {
          return false;
        }
        await markContractExpiryNotified(tx, contract.id, now);
        const landlordId = contract.room.property.landlordId;
        await createNotificationsBatch(tx, [landlordId, contract.tenantId].map((recipientId) => ({
          recipientId,
          title: 'Hợp đồng thuê sắp hết hạn',
          eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_EXPIRING_SOON,
          payload: {
            content: `Hợp đồng sẽ hết hạn vào ngày ${contract.endDate.toISOString().slice(0, 10)}.`,
            actionUrl: recipientId === landlordId
              ? '/landlord/contracts'
              : `/contracts/${contract.id}`,
            relatedEntityType: 'CONTRACT',
            relatedEntityId: contract.id,
          },
        })));
        return true;
      });
      if (notified) notifiedCount += 1;
    } catch (error) {
      errors.push(error);
    }
  }

  if (errors.length > 0) {
    throw new AggregateError(errors, 'Không thể đồng bộ hết hạn hợp đồng cho một số bản ghi');
  }
  return { expiredCount, notifiedCount };
}
