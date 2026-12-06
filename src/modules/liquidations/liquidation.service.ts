import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import { BILLING_RULES, INVOICE_ITEM_TYPE, INVOICE_STATUS, INVOICE_TYPE } from '../../common/constants/billing.constants';
import {
  CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE, CONTRACT_LIFECYCLE_RULES,
  LIQUIDATION_STATUS, LIQUIDATION_TARGET_ROOM_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { calculateOverdueDays, calculateProratedRent, getDaysInMonth } from '../../common/utils/billing.util';
import { createNotificationsBatch } from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import { getTodayUtc7Date } from '../contract-renewals/contract-renewal.service';
import {
  findContractRoom, lockHoldContract, lockHoldRoom, withHoldTransaction, type HoldActor,
} from '../contracts/contract.repository';
import { mediaService } from '../media/media.service';
import type { UploadResult } from '../media/media.types';
import { mapToLiquidation, mapToTerminationNotice } from './liquidation.mapper';
import {
  closeContractAndReleaseRoom, createTerminationNotice, findContractForTerminationTx,
  findContractScopeWithCoResident, findLiquidationByContractId, findLiquidationForActorTx,
  findTerminationNotices, findUnbilledTenantRepairTickets, hasOpenComplaintForContract,
  markRepairTicketsBilled,
} from './liquidation.repository';

function contractNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function liquidationNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy bảng thanh lý');
}

export async function listTerminationNotices(actor: HoldActor, contractId: string) {
  const scoped = await findContractScopeWithCoResident(contractId, actor);
  if (!scoped) throw contractNotFound();
  const items = await findTerminationNotices(contractId);
  return { items: items.map(mapToTerminationNotice) };
}

export async function createContractTerminationNotice(
  actor: HoldActor,
  input: { contractId: string; plannedMoveout: Date; reason: string | null },
) {
  return withHoldTransaction(async (tx) => {
    const room = await findContractRoom(input.contractId, actor, tx);
    if (!room) throw contractNotFound();
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, input.contractId);

    const contract = await findContractForTerminationTx(tx, input.contractId);
    if (!contract || (actor.role === 'LANDLORD'
      ? contract.room.property.landlordId !== actor.id
      : contract.tenantId !== actor.id)) {
      throw contractNotFound();
    }
    if (contract.status !== CONTRACT_STATUS.ACTIVE && contract.status !== CONTRACT_STATUS.EXPIRED) {
      throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Chỉ có thể báo trả phòng cho hợp đồng đang ACTIVE hoặc EXPIRED');
    }

    const now = new Date();
    const todayUtc7 = getTodayUtc7Date(now);
    const minNoticeDate = new Date(todayUtc7);
    minNoticeDate.setUTCDate(minNoticeDate.getUTCDate() + CONTRACT_LIFECYCLE_RULES.SHORT_NOTICE_MIN_DAYS);
    const isShortNotice = input.plannedMoveout < minNoticeDate || input.plannedMoveout < contract.endDate;

    const notice = await createTerminationNotice(tx, {
      contractId: input.contractId,
      requestedById: actor.id,
      noticeDate: todayUtc7,
      plannedMoveout: input.plannedMoveout,
      reason: input.reason,
      isShortNotice,
    });

    await tx.contract.update({
      where: { id: input.contractId },
      data: { pendingMoveout: true },
    });

    const landlordId = contract.room.property.landlordId;
    const recipientId = actor.id === landlordId ? contract.tenantId : landlordId;
    const eventType = isShortNotice
      ? CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.TERMINATION_SHORT_NOTICE
      : CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.TERMINATION_NOTICE_CREATED;
    await createNotificationsBatch(tx, [{
      recipientId,
      title: isShortNotice ? 'Cảnh báo thông báo trả phòng gấp (< 30 ngày)' : 'Có thông báo trả phòng mới',
      eventType,
      payload: {
        content: isShortNotice
          ? `Thông báo trả phòng ngày ${input.plannedMoveout.toISOString().slice(0, 10)} (báo trước dưới 30 ngày hoặc trước hạn hợp đồng).`
          : `Thông báo trả phòng dự kiến ngày ${input.plannedMoveout.toISOString().slice(0, 10)}.`,
        actionUrl: recipientId === landlordId
          ? `/landlord/contracts/${input.contractId}`
          : `/contracts/${input.contractId}`,
        relatedEntityType: 'TERMINATION_NOTICE',
        relatedEntityId: notice.id,
      },
    }]);

    return mapToTerminationNotice(notice);
  });
}

function buildLiquidationInvoiceCalculation(
  contract: NonNullable<Awaited<ReturnType<typeof findContractForTerminationTx>>>,
  input: {
    actualMoveout: Date;
    finalElectricity: Prisma.Decimal;
    finalWater: Prisma.Decimal;
    deductions: Array<{ description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
  },
  repairs: Array<{ id: string; title: string; repairCost: Prisma.Decimal | null }>,
) {
  const y = input.actualMoveout.getUTCFullYear();
  const m = input.actualMoveout.getUTCMonth() + 1;
  const activeDays = input.actualMoveout.getUTCDate();
  const proratedRent = calculateProratedRent(contract.rentSnapshot.toNumber(), getDaysInMonth(y, m), activeDays);

  const e0 = contract.handoverRecord ? contract.handoverRecord.electricityE0.toNumber() : 0;
  const w0 = contract.handoverRecord ? contract.handoverRecord.waterW0.toNumber() : 0;
  const elecUsed = Math.max(0, input.finalElectricity.toNumber() - e0);
  const waterUsed = Math.max(0, input.finalWater.toNumber() - w0);
  const elecAmount = Math.round(elecUsed * contract.electricityRate.toNumber());
  const waterAmount = Math.round(waterUsed * contract.waterRate.toNumber());

  const oldDebt = contract.invoices.reduce((sum, inv) => {
    const due = inv.totalAmount.toNumber() + inv.lateFee.toNumber() - inv.paidAmount.toNumber();
    return sum + Math.max(0, due);
  }, 0);

  const repairTotal = repairs.reduce((sum, r) => sum + (r.repairCost ? r.repairCost.toNumber() : 0), 0);
  const deductionTotal = input.deductions.reduce((sum, d) => sum + d.amount.toNumber(), 0);

  const baseAmount = proratedRent + elecAmount + waterAmount + repairTotal + deductionTotal;
  const totalCharges = baseAmount + oldDebt;
  const depositCredit = contract.depositCarried.gt(0)
    ? contract.depositCarried.toNumber()
    : contract.depositSnapshot.toNumber();
  const finalBalance = Number((totalCharges - depositCredit).toFixed(2));

  const items: Array<{ itemType: string; description: string; quantity: number; unitPrice: number; amount: number }> = [
    { itemType: INVOICE_ITEM_TYPE.PRORATED_RENT, description: `Tiền phòng ${activeDays} ngày cuối`, quantity: activeDays, unitPrice: Math.round(contract.rentSnapshot.toNumber() / getDaysInMonth(y, m)), amount: proratedRent },
    { itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện chốt trả phòng', quantity: elecUsed, unitPrice: contract.electricityRate.toNumber(), amount: elecAmount },
    { itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước chốt trả phòng', quantity: waterUsed, unitPrice: contract.waterRate.toNumber(), amount: waterAmount },
  ];
  for (const r of repairs) {
    const cost = r.repairCost?.toNumber() ?? 0;
    items.push({ itemType: INVOICE_ITEM_TYPE.REPAIR, description: `Sửa chữa: ${r.title}`, quantity: 1, unitPrice: cost, amount: cost });
  }
  if (oldDebt > 0) {
    items.push({ itemType: INVOICE_ITEM_TYPE.OLD_DEBT, description: 'Nợ hóa đơn cũ chưa thanh toán', quantity: 1, unitPrice: oldDebt, amount: oldDebt });
  }
  for (const d of input.deductions) {
    const amt = d.amount.toNumber();
    items.push({ itemType: INVOICE_ITEM_TYPE.DAMAGE, description: d.description, quantity: 1, unitPrice: amt, amount: amt });
  }

  return { baseAmount, oldDebt, depositCredit, finalBalance, items };
}

export async function createContractLiquidation(
  landlordId: string,
  input: {
    id: string;
    actualMoveout: Date;
    finalElectricity: Prisma.Decimal;
    finalWater: Prisma.Decimal;
    targetRoomStatus: string;
    deductions: Array<{ description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
  },
) {
  const actor: HoldActor = { id: landlordId, role: 'LANDLORD' };
  return withHoldTransaction(async (tx) => {
    const room = await findContractRoom(input.id, actor, tx);
    if (!room) throw contractNotFound();
    await lockHoldRoom(tx, room.roomId);
    await lockHoldContract(tx, input.id);

    const contract = await findContractForTerminationTx(tx, input.id);
    if (!contract || contract.room.property.landlordId !== landlordId) throw contractNotFound();
    if (contract.liquidation) {
      throw new ApiError(409, 'LIQUIDATION_ALREADY_EXISTS', 'Hợp đồng này đã có bảng thanh lý');
    }
    if (contract.status !== CONTRACT_STATUS.ACTIVE && contract.status !== CONTRACT_STATUS.EXPIRED) {
      throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Chỉ có thể lập bảng thanh lý khi hợp đồng ACTIVE hoặc EXPIRED');
    }

    const repairs = await findUnbilledTenantRepairTickets(tx, room.roomId);
    const calc = buildLiquidationInvoiceCalculation(contract, input, repairs);
    const now = new Date();
    const responseDeadline = new Date(now.getTime() + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
    const invoiceTotal = Math.max(0, calc.finalBalance);

    const invoice = await tx.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: INVOICE_TYPE.LIQUIDATION,
        status: invoiceTotal === 0 ? INVOICE_STATUS.PAID : INVOICE_STATUS.ISSUED,
        baseAmount: new Prisma.Decimal(calc.baseAmount.toFixed(2)),
        oldDebt: new Prisma.Decimal(calc.oldDebt.toFixed(2)),
        totalAmount: new Prisma.Decimal(invoiceTotal.toFixed(2)),
        issuedAt: now,
        dueAt: responseDeadline,
        items: {
          create: calc.items.map((it) => ({
            itemType: it.itemType,
            description: it.description,
            quantity: new Prisma.Decimal(it.quantity.toFixed(3)),
            unitPrice: new Prisma.Decimal(it.unitPrice.toFixed(2)),
            amount: new Prisma.Decimal(it.amount.toFixed(2)),
          })),
        },
      },
    });
    await markRepairTicketsBilled(tx, repairs.map((r) => r.id), invoice.id);

    const liquidation = await tx.liquidation.create({
      data: {
        contractId: contract.id,
        invoiceId: invoice.id,
        actualMoveout: input.actualMoveout,
        depositCredit: new Prisma.Decimal(calc.depositCredit.toFixed(2)),
        finalBalance: new Prisma.Decimal(calc.finalBalance.toFixed(2)),
        status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
        targetRoomStatus: input.targetRoomStatus,
        responseDeadline,
      },
    });

    await tx.contract.update({
      where: { id: contract.id },
      data: { status: CONTRACT_STATUS.LIQUIDATING, pendingMoveout: true },
    });

    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: liquidation.id,
      action: AUDIT_ACTION.LIQUIDATION_CREATED,
      newData: { contractId: contract.id, finalBalance: calc.finalBalance, depositCredit: calc.depositCredit },
    });

    await createNotificationsBatch(tx, [{
      recipientId: contract.tenantId,
      title: 'Có bảng thanh lý hợp đồng chờ xác nhận',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_CREATED,
      payload: {
        content: `Chủ trọ đã lập bảng thanh lý. Số tiền tất toán: ${calc.finalBalance.toLocaleString('vi-VN')}đ (hạn phản hồi 5 ngày).`,
        actionUrl: `/contracts/${contract.id}`,
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liquidation.id,
      },
    }]);

    return mapToLiquidation(liquidation);
  });
}

export async function getContractLiquidation(actor: HoldActor, contractId: string) {
  const scoped = await findContractScopeWithCoResident(contractId, actor);
  if (!scoped) throw contractNotFound();
  const liq = await findLiquidationByContractId(contractId);
  if (!liq) throw liquidationNotFound();
  return mapToLiquidation(liq);
}

export async function updateDisputedLiquidation(
  landlordId: string,
  input: {
    id: string;
    actualMoveout: Date;
    finalElectricity: Prisma.Decimal;
    finalWater: Prisma.Decimal;
    targetRoomStatus: string;
    deductions: Array<{ description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
  },
) {
  return withHoldTransaction(async (tx) => {
    const liq = await findLiquidationForActorTx(tx, input.id, { id: landlordId, role: 'LANDLORD' });
    if (!liq) throw liquidationNotFound();
    if (liq.status !== LIQUIDATION_STATUS.DISPUTED) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Chỉ có thể chỉnh sửa bảng thanh lý đang ở trạng thái DISPUTED');
    }
    if (await hasOpenComplaintForContract(liq.contractId, tx)) {
      throw new ApiError(409, 'OPEN_COMPLAINT_BLOCKS_LIQUIDATION', 'Không thể chỉnh sửa khi đang có khiếu nại mở');
    }

    await lockHoldRoom(tx, liq.contract.roomId);
    await lockHoldContract(tx, liq.contractId);
    const contract = await findContractForTerminationTx(tx, liq.contractId);
    if (!contract) throw contractNotFound();

    const calc = buildLiquidationInvoiceCalculation(contract, input, []);
    const now = new Date();
    const responseDeadline = new Date(now.getTime() + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
    const invoiceTotal = Math.max(0, calc.finalBalance);

    await tx.invoiceItem.deleteMany({ where: { invoiceId: liq.invoiceId } });
    await tx.invoice.update({
      where: { id: liq.invoiceId },
      data: {
        baseAmount: new Prisma.Decimal(calc.baseAmount.toFixed(2)),
        oldDebt: new Prisma.Decimal(calc.oldDebt.toFixed(2)),
        totalAmount: new Prisma.Decimal(invoiceTotal.toFixed(2)),
        status: invoiceTotal === 0 ? INVOICE_STATUS.PAID : INVOICE_STATUS.ISSUED,
        dueAt: responseDeadline,
        items: {
          create: calc.items.map((it) => ({
            itemType: it.itemType,
            description: it.description,
            quantity: new Prisma.Decimal(it.quantity.toFixed(3)),
            unitPrice: new Prisma.Decimal(it.unitPrice.toFixed(2)),
            amount: new Prisma.Decimal(it.amount.toFixed(2)),
          })),
        },
      },
    });

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        actualMoveout: input.actualMoveout,
        depositCredit: new Prisma.Decimal(calc.depositCredit.toFixed(2)),
        finalBalance: new Prisma.Decimal(calc.finalBalance.toFixed(2)),
        status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
        targetRoomStatus: input.targetRoomStatus,
        responseDeadline,
      },
    });

    await recordAuditLog(tx, {
      actorId: landlordId,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: liq.id,
      action: AUDIT_ACTION.LIQUIDATION_UPDATED,
      newData: { finalBalance: calc.finalBalance },
    });

    await createNotificationsBatch(tx, [{
      recipientId: contract.tenantId,
      title: 'Bảng thanh lý đã được cập nhật',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_UPDATED,
      payload: {
        content: `Chủ trọ đã cập nhật bảng thanh lý. Số tiền mới: ${calc.finalBalance.toLocaleString('vi-VN')}đ.`,
        actionUrl: `/contracts/${contract.id}`,
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liq.id,
      },
    }]);

    return mapToLiquidation(updated);
  });
}

export async function confirmLiquidation(tenantId: string, liquidationId: string) {
  return withHoldTransaction(async (tx) => {
    const liq = await findLiquidationForActorTx(tx, liquidationId, { id: tenantId, role: 'TENANT' });
    if (!liq) throw liquidationNotFound();
    if (liq.status !== LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ xác nhận');
    }

    await lockHoldRoom(tx, liq.contract.roomId);
    await lockHoldContract(tx, liq.contractId);

    const now = new Date();
    const balance = liq.finalBalance.toNumber();
    let nextStatus: string;
    let finalizedAt: Date | null = null;
    if (balance === 0) {
      nextStatus = LIQUIDATION_STATUS.CONFIRMED;
      finalizedAt = now;
      await closeContractAndReleaseRoom(tx, liq.contractId, liq.contract.roomId, liq.targetRoomStatus, now);
    } else if (balance > 0) {
      nextStatus = LIQUIDATION_STATUS.AWAITING_PAYMENT;
    } else {
      nextStatus = LIQUIDATION_STATUS.AWAITING_REFUND;
    }

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: { status: nextStatus, finalizedAt },
    });

    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê đã xác nhận bảng thanh lý',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_CONFIRMED,
      payload: {
        content: `Người thuê đã đồng ý bảng thanh lý (${nextStatus}).`,
        actionUrl: `/landlord/contracts/${liq.contractId}`,
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liq.id,
      },
    }]);

    return mapToLiquidation(updated);
  });
}

export async function disputeLiquidation(
  tenantId: string,
  input: { liquidationId: string; disputeReason: string; disputeEvidenceUrl: string | null },
) {
  return withHoldTransaction(async (tx) => {
    const liq = await findLiquidationForActorTx(tx, input.liquidationId, { id: tenantId, role: 'TENANT' });
    if (!liq) throw liquidationNotFound();
    if (liq.status !== LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Chỉ có thể tranh chấp khi bảng thanh lý đang chờ xác nhận');
    }

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        status: LIQUIDATION_STATUS.DISPUTED,
        disputeReason: input.disputeReason,
        disputeEvidenceUrl: input.disputeEvidenceUrl,
      },
    });

    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê tranh chấp bảng thanh lý',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_DISPUTED,
      payload: {
        content: input.disputeReason,
        actionUrl: `/landlord/contracts/${liq.contractId}`,
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liq.id,
      },
    }]);

    return mapToLiquidation(updated);
  });
}

export async function uploadLiquidationRefundProof(landlordId: string, liquidationId: string, proofBuffer: Buffer) {
  const pre = await prisma.liquidation.findFirst({
    where: { id: liquidationId, contract: { room: { property: { landlordId } } } },
  });
  if (!pre) throw liquidationNotFound();
  if (pre.status !== LIQUIDATION_STATUS.AWAITING_REFUND) {
    throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ hoàn tiền cọc');
  }

  let uploaded: UploadResult;
  try {
    uploaded = await mediaService.uploadStream(proofBuffer, {
      publicId: randomUUID(),
      folder: `rentmate/liquidations/${liquidationId}`,
    });
  } catch {
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể tải ảnh chứng từ hoàn tiền');
  }

  try {
    return await withHoldTransaction(async (tx) => {
      const liq = await findLiquidationForActorTx(tx, liquidationId, { id: landlordId, role: 'LANDLORD' });
      if (!liq) throw liquidationNotFound();
      if (liq.status !== LIQUIDATION_STATUS.AWAITING_REFUND) {
        throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ hoàn tiền cọc');
      }
      const updated = await tx.liquidation.update({
        where: { id: liq.id },
        data: {
          refundProofUrl: uploaded.secureUrl,
          status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
        },
      });
      await createNotificationsBatch(tx, [{
        recipientId: liq.contract.tenantId,
        title: 'Chủ trọ đã gửi chứng từ hoàn tiền cọc',
        eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_REFUND_SENT,
        payload: {
          content: 'Vui lòng kiểm tra và xác nhận đã nhận lại tiền cọc thừa.',
          actionUrl: `/contracts/${liq.contractId}`,
          relatedEntityType: 'LIQUIDATION',
          relatedEntityId: liq.id,
        },
      }]);
      return mapToLiquidation(updated);
    });
  } catch (error) {
    await mediaService.deleteResource(uploaded.publicId).catch(() => false);
    throw error;
  }
}

export async function confirmLiquidationRefund(tenantId: string, liquidationId: string) {
  return withHoldTransaction(async (tx) => {
    const liq = await findLiquidationForActorTx(tx, liquidationId, { id: tenantId, role: 'TENANT' });
    if (!liq) throw liquidationNotFound();
    if (liq.status !== LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ xác nhận hoàn tiền');
    }

    await lockHoldRoom(tx, liq.contract.roomId);
    await lockHoldContract(tx, liq.contractId);

    const now = new Date();
    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        status: LIQUIDATION_STATUS.CONFIRMED,
        refundConfirmedAt: now,
        finalizedAt: now,
      },
    });
    await closeContractAndReleaseRoom(tx, liq.contractId, liq.contract.roomId, liq.targetRoomStatus, now);

    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê đã xác nhận nhận tiền hoàn cọc',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_REFUND_CONFIRMED,
      payload: {
        content: 'Thanh lý hợp đồng đã hoàn tất và phòng đã được giải phóng.',
        actionUrl: `/landlord/contracts/${liq.contractId}`,
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liq.id,
      },
    }]);

    return mapToLiquidation(updated);
  });
}

export async function unilateralContractLiquidation(
  landlordId: string,
  input: { contractId: string; unilateralReason: string; targetRoomStatus: string; inspectionPhoto: Buffer },
) {
  const actor: HoldActor = { id: landlordId, role: 'LANDLORD' };
  const preRoom = await findContractScopeWithCoResident(input.contractId, actor);
  if (!preRoom) throw contractNotFound();

  let uploaded: UploadResult;
  try {
    uploaded = await mediaService.uploadStream(input.inspectionPhoto, {
      publicId: randomUUID(),
      folder: `rentmate/unilateral-liquidations/${input.contractId}`,
    });
  } catch {
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể tải ảnh hiện trường bàn giao');
  }

  try {
    return await withHoldTransaction(async (tx) => {
      const room = await findContractRoom(input.contractId, actor, tx);
      if (!room) throw contractNotFound();
      await lockHoldRoom(tx, room.roomId);
      await lockHoldContract(tx, input.contractId);

      const contract = await findContractForTerminationTx(tx, input.contractId);
      if (!contract || contract.room.property.landlordId !== landlordId) throw contractNotFound();

      if (await hasOpenComplaintForContract(contract.id, tx) || contract.liquidation?.status === LIQUIDATION_STATUS.DISPUTED) {
        throw new ApiError(409, 'OPEN_COMPLAINT_BLOCKS_LIQUIDATION', 'Không thể đơn phương thanh lý khi đang có tranh chấp hoặc khiếu nại mở');
      }

      const now = new Date();
      const hasExpiredDeadline = Boolean(
        contract.liquidation
        && (contract.liquidation.status === LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION
          || contract.liquidation.status === LIQUIDATION_STATUS.AWAITING_PAYMENT)
        && contract.liquidation.responseDeadline
        && contract.liquidation.responseDeadline <= now,
      );
      const hasOverdueFiveDays = contract.status === CONTRACT_STATUS.EXPIRED
        || contract.invoices.some((inv) => inv.dueAt && calculateOverdueDays(inv.dueAt, now) >= BILLING_RULES.BAD_DEBT_OVERDUE_DAYS);

      if (!hasExpiredDeadline && !hasOverdueFiveDays) {
        throw new ApiError(409, 'UNILATERAL_LIQUIDATION_NOT_ELIGIBLE', 'Chưa đủ điều kiện 5 ngày để đơn phương thanh lý');
      }

      let liquidation = contract.liquidation;
      if (!liquidation) {
        const oldDebt = contract.invoices.reduce((sum, inv) => {
          const due = inv.totalAmount.toNumber() + inv.lateFee.toNumber() - inv.paidAmount.toNumber();
          return sum + Math.max(0, due);
        }, 0);
        const depositCredit = contract.depositCarried.gt(0)
          ? contract.depositCarried.toNumber()
          : contract.depositSnapshot.toNumber();
        const finalBalance = Number((oldDebt - depositCredit).toFixed(2));
        const invoice = await tx.invoice.create({
          data: {
            contractId: contract.id,
            invoiceType: INVOICE_TYPE.LIQUIDATION,
            status: finalBalance <= 0 ? INVOICE_STATUS.PAID : INVOICE_STATUS.ISSUED,
            baseAmount: new Prisma.Decimal(0),
            oldDebt: new Prisma.Decimal(oldDebt.toFixed(2)),
            totalAmount: new Prisma.Decimal(Math.max(0, finalBalance).toFixed(2)),
            issuedAt: now,
          },
        });
        liquidation = await tx.liquidation.create({
          data: {
            contractId: contract.id,
            invoiceId: invoice.id,
            actualMoveout: getTodayUtc7Date(now),
            depositCredit: new Prisma.Decimal(depositCredit.toFixed(2)),
            finalBalance: new Prisma.Decimal(finalBalance.toFixed(2)),
            status: LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
            targetRoomStatus: input.targetRoomStatus,
            inspectionUrl: uploaded.secureUrl,
            unilateralReason: input.unilateralReason,
            finalizedAt: now,
          },
        });
      } else {
        liquidation = await tx.liquidation.update({
          where: { id: liquidation.id },
          data: {
            status: LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
            targetRoomStatus: input.targetRoomStatus,
            inspectionUrl: uploaded.secureUrl,
            unilateralReason: input.unilateralReason,
            finalizedAt: now,
          },
        });
      }

      await closeContractAndReleaseRoom(tx, contract.id, contract.roomId, input.targetRoomStatus, now);

      if (liquidation.finalBalance.toNumber() > 0) {
        await tx.user.update({
          where: { id: contract.tenantId },
          data: { hasBadDebt: true },
        });
      }

      await recordAuditLog(tx, {
        actorId: landlordId,
        entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
        entityId: liquidation.id,
        action: AUDIT_ACTION.CONTRACT_UNILATERALLY_LIQUIDATED,
        newData: {
          contractId: contract.id,
          targetRoomStatus: input.targetRoomStatus,
          finalBalance: liquidation.finalBalance.toNumber(),
        },
      });

      await createNotificationsBatch(tx, [{
        recipientId: contract.tenantId,
        title: 'Hợp đồng đã bị thanh lý đơn phương',
        eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_UNILATERALLY_LIQUIDATED,
        payload: {
          content: input.unilateralReason,
          actionUrl: `/contracts/${contract.id}`,
          relatedEntityType: 'LIQUIDATION',
          relatedEntityId: liquidation.id,
        },
      }]);

      return mapToLiquidation(liquidation);
    });
  } catch (error) {
    await mediaService.deleteResource(uploaded.publicId).catch(() => false);
    throw error;
  }
}
