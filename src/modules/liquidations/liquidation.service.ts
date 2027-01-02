import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import {
  BILLING_RULES, INVOICE_ITEM_TYPE, INVOICE_STATUS, INVOICE_TYPE, OPEN_DEBT_INVOICE_STATUSES,
} from '../../common/constants/billing.constants';
import {
  CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE, CONTRACT_LIFECYCLE_RULES, LIQUIDATION_STATUS,
} from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog, toAuditAssetSummary } from '../../common/utils/audit-log.util';
import {
  calculateOverdueDays,
  calculateProratedRent,
  computeEffectiveLateFee,
  getDaysInMonth,
} from '../../common/utils/billing.util';
import { createNotificationsBatch } from '../../common/utils/notification.util';
import { hasOpenComplaintForContract } from '../complaints';
import { getTodayUtc7Date } from '../contract-renewals/contract-renewal.service';
import {
  findContractRoom,
  lockHoldContract,
  lockHoldRoom,
  resolveTenancyContractChain,
  resolveTenancyStartedAt,
  withHoldTransaction,
  type HoldActor,
} from '../contracts/contract.repository';
import {
  markInvoiceCancelled,
  releaseRepairTicketsForInvoice,
} from '../invoices/invoice.repository';
import {
  canonicalizeUploadedEvidenceRef,
  mediaService,
  resolveAssetUrl,
} from '../media/media.service';
import type { UploadResult } from '../media/media.types';
import { mapToLiquidation, mapToTerminationNotice } from './liquidation.mapper';
import {
  cancelMergedOldInvoices, closeContractAndReleaseRoom, createTerminationNotice, findAdminBadDebts,
  findContractForTerminationTx, findContractScopeWithCoResident, findLatestMeterReadings,
  findLiquidationByContractId, findLiquidationForActorTx, findLiquidationScopeForActor,
  findOverdueRefundConfirmations, findTerminationNotices, findUnbilledTenantRepairTickets,
  markRepairTicketsBilled,
} from './liquidation.repository';

function contractNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function liquidationNotFound() {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy bảng thanh lý');
}

function canonicalizeContractEvidenceRef(
  value: string,
  contractId: string,
  allowedFolders: readonly string[],
): string {
  let lastError: unknown;
  for (const folder of allowedFolders) {
    try {
      return canonicalizeUploadedEvidenceRef(value, `${folder}/${contractId}/`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

const LIQUIDATION_METER_PHOTO_FOLDERS = [
  'rentmate/liquidations',
  'rentmate/meter-readings',
] as const;

const ISSUED_MONTHLY_INVOICE_STATUS_SET = new Set<string>([
  INVOICE_STATUS.ISSUED,
  INVOICE_STATUS.PARTIALLY_PAID,
  INVOICE_STATUS.OVERDUE,
  INVOICE_STATUS.PAID,
]);

function resolveActiveStartDate(contract: { activatedAt: Date | null; startDate: Date }): Date {
  if (contract.activatedAt && contract.startDate) {
    return contract.activatedAt > contract.startDate ? contract.activatedAt : contract.startDate;
  }
  return contract.activatedAt ?? contract.startDate;
}

const DRAFT_MONTHLY_CANCEL_REASON = 'Đã hủy hóa đơn nháp để chuyển sang quyết toán thanh lý';

async function cancelDraftMonthlyInvoicesForLiquidation(
  tx: Prisma.TransactionClient,
  contractId: string,
  actorId: string,
): Promise<void> {
  const drafts = await tx.invoice.findMany({
    where: {
      contractId,
      invoiceType: INVOICE_TYPE.MONTHLY,
      status: INVOICE_STATUS.DRAFT,
    },
    select: { id: true, status: true },
  });

  for (const draft of drafts) {
    await markInvoiceCancelled(tx, draft.id, DRAFT_MONTHLY_CANCEL_REASON);
    await releaseRepairTicketsForInvoice(tx, draft.id);
    await recordAuditLog(tx, {
      actorId,
      entityType: AUDIT_ENTITY_TYPE.INVOICE,
      entityId: draft.id,
      action: AUDIT_ACTION.INVOICE_CANCELLED,
      oldData: { status: draft.status },
      newData: {
        status: INVOICE_STATUS.CANCELLED,
        cancelledReason: DRAFT_MONTHLY_CANCEL_REASON,
        cancelledForLiquidationContractId: contractId,
      },
    });
  }
}

async function withLockedLiquidation<T>(
  liquidationId: string,
  actor: HoldActor,
  work: (tx: Prisma.TransactionClient, liq: NonNullable<Awaited<ReturnType<typeof findLiquidationForActorTx>>>) => Promise<T>,
): Promise<T> {
  const scope = await findLiquidationScopeForActor(liquidationId, actor);
  if (!scope) throw liquidationNotFound();
  return withHoldTransaction(async (tx) => {
    await lockHoldRoom(tx, scope.contract.roomId);
    await lockHoldContract(tx, scope.contractId);
    const liq = await findLiquidationForActorTx(tx, liquidationId, actor);
    if (!liq) throw liquidationNotFound();
    return work(tx, liq);
  });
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
  const todayUtc7 = getTodayUtc7Date(new Date());
  if (input.plannedMoveout < todayUtc7) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày dự kiến trả phòng không được ở trong quá khứ', {
      plannedMoveout: ['Ngày dự kiến trả phòng phải từ hôm nay trở đi'],
    });
  }

  try {
    return await withHoldTransaction(async (tx) => {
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
        throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Chỉ có thể báo trả phòng cho hợp đồng đang hiệu lực hoặc đã hết hạn');
      }
      if (contract.terminationNotices.length > 0) {
        throw new ApiError(409, 'ACTIVE_TERMINATION_NOTICE_EXISTS', 'Hợp đồng đang có thông báo trả phòng chờ xử lý');
      }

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
      const eventType = isShortNotice
        ? CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.TERMINATION_SHORT_NOTICE
        : CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.TERMINATION_NOTICE_CREATED;
      await createNotificationsBatch(tx, [landlordId, contract.tenantId].map((recipientId) => ({
        recipientId,
        title: isShortNotice ? 'Cảnh báo thông báo trả phòng gấp (< 30 ngày)' : 'Có thông báo trả phòng mới',
        eventType,
        payload: {
          content: isShortNotice
            ? `Thông báo trả phòng ngày ${input.plannedMoveout.toISOString().slice(0, 10)} (báo trước dưới 30 ngày hoặc trước hạn hợp đồng).`
            : `Thông báo trả phòng dự kiến ngày ${input.plannedMoveout.toISOString().slice(0, 10)}.`,
          actionUrl: recipientId === landlordId
            ? '/landlord/contracts'
            : `/contracts/${input.contractId}`,
          relatedEntityType: 'TERMINATION_NOTICE',
          relatedEntityId: notice.id,
        },
      })));

      return mapToTerminationNotice(notice);
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      throw new ApiError(409, 'ACTIVE_TERMINATION_NOTICE_EXISTS', 'Hợp đồng đang có thông báo trả phòng chờ xử lý');
    }
    throw error;
  }
}

function buildLiquidationInvoiceCalculation(
  contract: NonNullable<Awaited<ReturnType<typeof findContractForTerminationTx>>>,
  input: {
    actualMoveout: Date;
    finalElectricity: Prisma.Decimal;
    finalWater: Prisma.Decimal;
    deductions: Array<{ itemType?: string; description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
  },
  repairs: Array<{ id: string; title: string; repairCost: Prisma.Decimal | null }>,
  prevReadings: { electricity: number | null; water: number | null },
  rootHandover?: { electricityE0: Prisma.Decimal; waterW0: Prisma.Decimal } | null,
) {
  const activeStart = resolveActiveStartDate(contract);
  const activeStartDateOnly = getTodayUtc7Date(activeStart);
  if (input.actualMoveout < activeStartDateOnly) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày trả phòng thực tế không được trước ngày kích hoạt hợp đồng', {
      actualMoveout: ['Ngày trả phòng phải từ ngày kích hoạt hợp đồng trở đi'],
    });
  }

  const effectiveHandover = contract.handoverRecord ?? rootHandover ?? null;
  const prevElec = prevReadings.electricity ?? (effectiveHandover ? effectiveHandover.electricityE0.toNumber() : 0);
  const prevWater = prevReadings.water ?? (effectiveHandover ? effectiveHandover.waterW0.toNumber() : 0);
  if (input.finalElectricity.toNumber() < prevElec || input.finalWater.toNumber() < prevWater) {
    throw new ApiError(422, 'INVALID_METER_READING', 'Chỉ số điện hoặc nước cuối kỳ không được nhỏ hơn chỉ số kỳ trước');
  }

  const y = input.actualMoveout.getUTCFullYear();
  const m = input.actualMoveout.getUTCMonth() + 1;
  const hasMonthlyInvoiceForMoveoutMonth = contract.invoices.some((inv) =>
    inv.invoiceType === INVOICE_TYPE.MONTHLY
    && ISSUED_MONTHLY_INVOICE_STATUS_SET.has(inv.status)
    && inv.billingMonth !== null
    && inv.billingMonth.getUTCFullYear() === y
    && inv.billingMonth.getUTCMonth() + 1 === m,
  );

  const totalDays = getDaysInMonth(y, m);
  let activeDays = 0;
  let proratedRent = 0;
  if (!hasMonthlyInvoiceForMoveoutMonth) {
    const startDay = (activeStartDateOnly.getUTCFullYear() === y && activeStartDateOnly.getUTCMonth() + 1 === m)
      ? activeStartDateOnly.getUTCDate()
      : 1;
    activeDays = Math.max(1, input.actualMoveout.getUTCDate() - startDay + 1);
    proratedRent = calculateProratedRent(contract.rentSnapshot.toNumber(), totalDays, activeDays);
  }

  const elecUsed = input.finalElectricity.toNumber() - prevElec;
  const waterUsed = input.finalWater.toNumber() - prevWater;
  const elecAmount = Math.round(elecUsed * contract.electricityRate.toNumber());
  const waterAmount = Math.round(waterUsed * contract.waterRate.toNumber());

  const oldDebt = contract.invoices
    .filter((inv) => OPEN_DEBT_INVOICE_STATUSES.some((s) => s === inv.status))
    .reduce((sum, inv) => {
      const effectiveLateFee = computeEffectiveLateFee({
        status: inv.status,
        dueAt: inv.dueAt,
        storedLateFee: inv.lateFee.toNumber(),
      });
      const due = inv.totalAmount.toNumber() + effectiveLateFee - inv.paidAmount.toNumber();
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

  const items: Array<{
    itemType: string;
    description: string;
    quantity: number;
    unitPrice: number;
    amount: number;
    reason?: string;
    evidenceUrl?: string;
  }> = [];
  if (proratedRent > 0) {
    items.push({
      itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
      description: `Tiền phòng ${activeDays} ngày cuối`,
      quantity: activeDays,
      unitPrice: Math.round(contract.rentSnapshot.toNumber() / totalDays),
      amount: proratedRent,
    });
  }
  items.push(
    { itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện chốt trả phòng', quantity: elecUsed, unitPrice: contract.electricityRate.toNumber(), amount: elecAmount },
    { itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước chốt trả phòng', quantity: waterUsed, unitPrice: contract.waterRate.toNumber(), amount: waterAmount },
  );
  for (const r of repairs) {
    const cost = r.repairCost?.toNumber() ?? 0;
    items.push({ itemType: INVOICE_ITEM_TYPE.REPAIR, description: `Sửa chữa: ${r.title}`, quantity: 1, unitPrice: cost, amount: cost });
  }
  if (oldDebt > 0) {
    items.push({ itemType: INVOICE_ITEM_TYPE.OLD_DEBT, description: 'Nợ hóa đơn cũ chưa thanh toán', quantity: 1, unitPrice: oldDebt, amount: oldDebt });
  }
  for (const d of input.deductions) {
    const amt = d.amount.toNumber();
    items.push({
      itemType: d.itemType ?? INVOICE_ITEM_TYPE.DAMAGE,
      description: d.description,
      quantity: 1,
      unitPrice: amt,
      amount: amt,
      reason: d.description,
      evidenceUrl: d.evidenceUrl,
    });
  }

  return { baseAmount, oldDebt, depositCredit, finalBalance, items, prevElec, prevWater };
}

export async function createContractLiquidation(
  landlordId: string,
  input: {
    id: string;
    actualMoveout: Date;
    finalElectricity: Prisma.Decimal;
    finalWater: Prisma.Decimal;
    finalElectricPhotoUrl: string;
    finalWaterPhotoUrl: string;
    targetRoomStatus: string;
    deductions: Array<{ itemType: string; description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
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
      throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Chỉ có thể lập bảng thanh lý khi hợp đồng đang hiệu lực hoặc đã hết hạn');
    }

    const canonicalInput = {
      ...input,
      finalElectricPhotoUrl: canonicalizeContractEvidenceRef(
        input.finalElectricPhotoUrl,
        contract.id,
        LIQUIDATION_METER_PHOTO_FOLDERS,
      ),
      finalWaterPhotoUrl: canonicalizeContractEvidenceRef(
        input.finalWaterPhotoUrl,
        contract.id,
        LIQUIDATION_METER_PHOTO_FOLDERS,
      ),
      deductions: input.deductions.map((d) => ({
        ...d,
        evidenceUrl: canonicalizeUploadedEvidenceRef(
          d.evidenceUrl,
          `rentmate/liquidations/${contract.id}/`,
        ),
      })),
    };

    await cancelDraftMonthlyInvoicesForLiquidation(tx, contract.id, landlordId);
    const tenancyStartedAt = await resolveTenancyStartedAt(tx, contract);
    const chain = contract.renewedFromId
      ? await resolveTenancyContractChain(tx, contract)
      : { ids: [contract.id], rootHandover: contract.handoverRecord ?? null };
    const [repairs, prevReadings] = await Promise.all([
      findUnbilledTenantRepairTickets(tx, room.roomId, undefined, tenancyStartedAt),
      findLatestMeterReadings(tx, chain.ids),
    ]);
    const calc = buildLiquidationInvoiceCalculation(
      contract,
      canonicalInput,
      repairs,
      prevReadings,
      chain.rootHandover,
    );
    const now = new Date();
    const responseDeadline = new Date(now.getTime() + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
    const invoiceTotal = Math.max(0, calc.finalBalance);

    const invoice = await tx.invoice.create({
      data: {
        contractId: contract.id,
        invoiceType: INVOICE_TYPE.LIQUIDATION,
        status: INVOICE_STATUS.DRAFT,
        baseAmount: new Prisma.Decimal(calc.baseAmount.toFixed(2)),
        oldDebt: new Prisma.Decimal(calc.oldDebt.toFixed(2)),
        totalAmount: new Prisma.Decimal(invoiceTotal.toFixed(2)),
        dueAt: responseDeadline,
        items: {
          create: calc.items.map((it) => ({
            itemType: it.itemType,
            description: it.description,
            quantity: new Prisma.Decimal(it.quantity.toFixed(3)),
            unitPrice: new Prisma.Decimal(it.unitPrice.toFixed(2)),
            amount: new Prisma.Decimal(it.amount.toFixed(2)),
            reason: it.reason ?? null,
            evidenceUrl: it.evidenceUrl ?? null,
          })),
        },
      },
    });
    await markRepairTicketsBilled(tx, repairs.map((r) => r.id), invoice.id);

    await tx.meterReading.createMany({
      data: [
        {
          invoiceId: invoice.id,
          recordedById: landlordId,
          meterType: 'ELECTRICITY',
          previousValue: new Prisma.Decimal(calc.prevElec.toFixed(3)),
          currentValue: input.finalElectricity,
          unitPrice: contract.electricityRate,
          photoUrl: canonicalInput.finalElectricPhotoUrl,
          recordedAt: now,
        },
        {
          invoiceId: invoice.id,
          recordedById: landlordId,
          meterType: 'WATER',
          previousValue: new Prisma.Decimal(calc.prevWater.toFixed(3)),
          currentValue: input.finalWater,
          unitPrice: contract.waterRate,
          photoUrl: canonicalInput.finalWaterPhotoUrl,
          recordedAt: now,
        },
      ],
    });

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
  try {
    await syncAutoConfirmRefunds(new Date(), contractId);
  } catch (error) {
    console.warn('[Liquidations] Lazy-check tự động xác nhận hoàn tiền thất bại:', error);
  }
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
    finalElectricPhotoUrl: string;
    finalWaterPhotoUrl: string;
    targetRoomStatus: string;
    deductions: Array<{ itemType: string; description: string; amount: Prisma.Decimal; evidenceUrl: string }>;
  },
) {
  return withLockedLiquidation(input.id, { id: landlordId, role: 'LANDLORD' }, async (tx, liq) => {
    if (liq.status !== LIQUIDATION_STATUS.DISPUTED) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Chỉ có thể chỉnh sửa bảng thanh lý đang tranh chấp');
    }
    if (await hasOpenComplaintForContract(liq.contractId, tx)) {
      throw new ApiError(409, 'OPEN_COMPLAINT_BLOCKS_LIQUIDATION', 'Không thể chỉnh sửa khi đang có khiếu nại mở');
    }

    const contract = await findContractForTerminationTx(tx, liq.contractId);
    if (!contract) throw contractNotFound();

    const canonicalInput = {
      ...input,
      finalElectricPhotoUrl: canonicalizeContractEvidenceRef(
        input.finalElectricPhotoUrl,
        liq.contractId,
        LIQUIDATION_METER_PHOTO_FOLDERS,
      ),
      finalWaterPhotoUrl: canonicalizeContractEvidenceRef(
        input.finalWaterPhotoUrl,
        liq.contractId,
        LIQUIDATION_METER_PHOTO_FOLDERS,
      ),
      deductions: input.deductions.map((d) => ({
        ...d,
        evidenceUrl: canonicalizeUploadedEvidenceRef(
          d.evidenceUrl,
          `rentmate/liquidations/${liq.contractId}/`,
        ),
      })),
    };

    const tenancyStartedAt = await resolveTenancyStartedAt(tx, contract);
    const chain = contract.renewedFromId
      ? await resolveTenancyContractChain(tx, contract)
      : { ids: [contract.id], rootHandover: contract.handoverRecord ?? null };
    const [repairs, prevReadings] = await Promise.all([
      findUnbilledTenantRepairTickets(tx, contract.roomId, liq.invoiceId, tenancyStartedAt),
      findLatestMeterReadings(tx, chain.ids, liq.invoiceId),
    ]);
    const calc = buildLiquidationInvoiceCalculation(
      contract,
      canonicalInput,
      repairs,
      prevReadings,
      chain.rootHandover,
    );
    const now = new Date();
    const responseDeadline = new Date(now.getTime() + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
    const invoiceTotal = Math.max(0, calc.finalBalance);

    await tx.invoiceItem.deleteMany({ where: { invoiceId: liq.invoiceId } });
    await tx.meterReading.deleteMany({ where: { invoiceId: liq.invoiceId } });
    await tx.meterReading.createMany({
      data: [
        {
          invoiceId: liq.invoiceId,
          recordedById: landlordId,
          meterType: 'ELECTRICITY',
          previousValue: new Prisma.Decimal(calc.prevElec.toFixed(3)),
          currentValue: input.finalElectricity,
          unitPrice: contract.electricityRate,
          photoUrl: canonicalInput.finalElectricPhotoUrl,
          recordedAt: now,
        },
        {
          invoiceId: liq.invoiceId,
          recordedById: landlordId,
          meterType: 'WATER',
          previousValue: new Prisma.Decimal(calc.prevWater.toFixed(3)),
          currentValue: input.finalWater,
          unitPrice: contract.waterRate,
          photoUrl: canonicalInput.finalWaterPhotoUrl,
          recordedAt: now,
        },
      ],
    });
    await tx.invoice.update({
      where: { id: liq.invoiceId },
      data: {
        baseAmount: new Prisma.Decimal(calc.baseAmount.toFixed(2)),
        oldDebt: new Prisma.Decimal(calc.oldDebt.toFixed(2)),
        totalAmount: new Prisma.Decimal(invoiceTotal.toFixed(2)),
        status: INVOICE_STATUS.DRAFT,
        dueAt: responseDeadline,
        items: {
          create: calc.items.map((it) => ({
            itemType: it.itemType,
            description: it.description,
            quantity: new Prisma.Decimal(it.quantity.toFixed(3)),
            unitPrice: new Prisma.Decimal(it.unitPrice.toFixed(2)),
            amount: new Prisma.Decimal(it.amount.toFixed(2)),
            reason: it.reason ?? null,
            evidenceUrl: it.evidenceUrl ?? null,
          })),
        },
      },
    });
    await markRepairTicketsBilled(tx, repairs.map((r) => r.id), liq.invoiceId);

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        actualMoveout: input.actualMoveout,
        depositCredit: new Prisma.Decimal(calc.depositCredit.toFixed(2)),
        finalBalance: new Prisma.Decimal(calc.finalBalance.toFixed(2)),
        status: LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION,
        targetRoomStatus: input.targetRoomStatus,
        responseDeadline,
        disputeReason: null,
        disputeEvidenceUrl: null,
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
  return withLockedLiquidation(liquidationId, { id: tenantId, role: 'TENANT' }, async (tx, liq) => {
    if (liq.status !== LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ xác nhận');
    }

    const now = new Date();
    const balance = liq.finalBalance.toNumber();
    let nextStatus: string;
    let finalizedAt: Date | null = null;
    let nextResponseDeadline: Date | undefined;

    if (balance === 0) {
      nextStatus = LIQUIDATION_STATUS.CONFIRMED;
      finalizedAt = now;
      await tx.invoice.update({
        where: { id: liq.invoiceId },
        data: { status: INVOICE_STATUS.PAID, paidAt: now },
      });
      await closeContractAndReleaseRoom(tx, liq.contractId, liq.contract.roomId, liq.targetRoomStatus, now, liq.invoiceId, true, tenantId);
    } else if (balance > 0) {
      nextStatus = LIQUIDATION_STATUS.AWAITING_PAYMENT;
      const minPaymentDeadline = new Date(now.getTime() + CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
      const existingInvoice = await tx.invoice.findUnique({
        where: { id: liq.invoiceId },
        select: { dueAt: true },
      });
      const nextDueAt = existingInvoice?.dueAt && existingInvoice.dueAt > minPaymentDeadline
        ? existingInvoice.dueAt
        : minPaymentDeadline;
      nextResponseDeadline = liq.responseDeadline && liq.responseDeadline > minPaymentDeadline
        ? liq.responseDeadline
        : minPaymentDeadline;
      await tx.invoice.update({
        where: { id: liq.invoiceId },
        data: { status: INVOICE_STATUS.ISSUED, issuedAt: now, dueAt: nextDueAt },
      });
      await cancelMergedOldInvoices(tx, liq.contractId, liq.invoiceId, tenantId);
    } else {
      nextStatus = LIQUIDATION_STATUS.AWAITING_REFUND;
    }

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        status: nextStatus,
        finalizedAt,
        ...(nextResponseDeadline ? { responseDeadline: nextResponseDeadline } : {}),
      },
    });

    await recordAuditLog(tx, {
      actorId: tenantId,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: liq.id,
      action: 'LIQUIDATION_CONFIRMED',
      newData: { status: nextStatus, finalBalance: balance },
    });

    const nextStatusLabel =
      nextStatus === LIQUIDATION_STATUS.CONFIRMED
        ? 'đã hoàn tất'
        : nextStatus === LIQUIDATION_STATUS.AWAITING_PAYMENT
          ? 'chờ người thuê thanh toán'
          : 'chờ hoàn cọc';
    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê đã xác nhận bảng thanh lý',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_CONFIRMED,
      payload: {
        content: `Người thuê đã đồng ý bảng thanh lý (${nextStatusLabel}).`,
        actionUrl: '/landlord/contracts',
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
  return withLockedLiquidation(input.liquidationId, { id: tenantId, role: 'TENANT' }, async (tx, liq) => {
    if (liq.status !== LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Chỉ có thể tranh chấp khi bảng thanh lý đang chờ xác nhận');
    }

    const canonicalDisputeEvidenceUrl =
      input.disputeEvidenceUrl !== null
        ? canonicalizeUploadedEvidenceRef(
            input.disputeEvidenceUrl,
            `rentmate/liquidations/${liq.contractId}/`,
          )
        : null;

    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        status: LIQUIDATION_STATUS.DISPUTED,
        disputeReason: input.disputeReason,
        disputeEvidenceUrl: canonicalDisputeEvidenceUrl,
      },
    });

    await recordAuditLog(tx, {
      actorId: tenantId,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: liq.id,
      action: 'LIQUIDATION_DISPUTED',
      newData: { disputeReason: input.disputeReason },
    });

    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê tranh chấp bảng thanh lý',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_DISPUTED,
      payload: {
        content: input.disputeReason,
        actionUrl: '/landlord/contracts',
        relatedEntityType: 'LIQUIDATION',
        relatedEntityId: liq.id,
      },
    }]);

    return mapToLiquidation(updated);
  });
}

export async function uploadLiquidationRefundProof(landlordId: string, liquidationId: string, proofBuffer: Buffer) {
  const scope = await findLiquidationScopeForActor(liquidationId, { id: landlordId, role: 'LANDLORD' });
  if (!scope) throw liquidationNotFound();

  let uploaded: UploadResult;
  try {
    uploaded = await mediaService.uploadStream(proofBuffer, {
      publicId: randomUUID(),
      folder: `rentmate/liquidations/${liquidationId}`,
      preset: 'sensitive',
    });
  } catch {
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể tải ảnh chứng từ hoàn tiền');
  }

  try {
    return await withLockedLiquidation(liquidationId, { id: landlordId, role: 'LANDLORD' }, async (tx, liq) => {
      if (liq.status !== LIQUIDATION_STATUS.AWAITING_REFUND) {
        throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ hoàn tiền cọc');
      }
      const updated = await tx.liquidation.update({
        where: { id: liq.id },
        data: {
          refundProofUrl: uploaded.assetRef,
          status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
        },
      });
      const refundSummary = toAuditAssetSummary(uploaded.assetRef);
      await recordAuditLog(tx, {
        actorId: landlordId,
        entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
        entityId: liq.id,
        action: 'LIQUIDATION_REFUND_PROOF_UPLOADED',
        newData: {
          status: LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION,
          hasRefundProof: refundSummary.present,
          refundProofRef: refundSummary.ref,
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
    await mediaService.deleteResource(uploaded.publicId, { type: 'authenticated' }).catch(() => false);
    throw error;
  }
}

export async function confirmLiquidationRefund(tenantId: string, liquidationId: string) {
  return withLockedLiquidation(liquidationId, { id: tenantId, role: 'TENANT' }, async (tx, liq) => {
    if (liq.status !== LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION) {
      throw new ApiError(409, 'INVALID_LIQUIDATION_STATUS', 'Bảng thanh lý không ở trạng thái chờ xác nhận hoàn tiền');
    }

    const now = new Date();
    const updated = await tx.liquidation.update({
      where: { id: liq.id },
      data: {
        status: LIQUIDATION_STATUS.CONFIRMED,
        refundConfirmedAt: now,
        finalizedAt: now,
      },
    });
    await tx.invoice.update({
      where: { id: liq.invoiceId },
      data: { status: INVOICE_STATUS.PAID, paidAt: now },
    });
    await closeContractAndReleaseRoom(tx, liq.contractId, liq.contract.roomId, liq.targetRoomStatus, now, liq.invoiceId, true, tenantId);

    await recordAuditLog(tx, {
      actorId: tenantId,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: liq.id,
      action: 'LIQUIDATION_REFUND_CONFIRMED',
      newData: { status: LIQUIDATION_STATUS.CONFIRMED },
    });

    await createNotificationsBatch(tx, [{
      recipientId: liq.contract.room.property.landlordId,
      title: 'Người thuê đã xác nhận nhận tiền hoàn cọc',
      eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_REFUND_CONFIRMED,
      payload: {
        content: 'Thanh lý hợp đồng đã hoàn tất và phòng đã được giải phóng.',
        actionUrl: '/landlord/contracts',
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
      preset: 'sensitive',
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
      let liquidation = contract.liquidation;
      if (liquidation) {
        const canUnilateralFromExisting = (
          liquidation.status === LIQUIDATION_STATUS.PENDING_TENANT_CONFIRMATION
          || liquidation.status === LIQUIDATION_STATUS.AWAITING_PAYMENT
        )
          && liquidation.responseDeadline !== null
          && liquidation.responseDeadline <= now;
        if (!canUnilateralFromExisting) {
          throw new ApiError(409, 'UNILATERAL_LIQUIDATION_NOT_ELIGIBLE', 'Chưa đủ điều kiện 5 ngày để đơn phương thanh lý');
        }
        const balance = liquidation.finalBalance.toNumber();
        const existingInv = await tx.invoice.findUnique({
          where: { id: liquidation.invoiceId },
          select: { status: true },
        });
        if (balance < 0) {
          await tx.invoice.update({
            where: { id: liquidation.invoiceId },
            data: { status: INVOICE_STATUS.ISSUED, issuedAt: now, dueAt: null, paidAt: null },
          });
        } else if (balance === 0) {
          await tx.invoice.update({
            where: { id: liquidation.invoiceId },
            data: { status: INVOICE_STATUS.PAID, paidAt: now },
          });
        } else if (existingInv?.status === INVOICE_STATUS.DRAFT) {
          await tx.invoice.update({
            where: { id: liquidation.invoiceId },
            data: { status: INVOICE_STATUS.ISSUED, issuedAt: now, dueAt: now },
          });
        }
        liquidation = await tx.liquidation.update({
          where: { id: liquidation.id },
          data: {
            status: balance < 0
              ? LIQUIDATION_STATUS.AWAITING_REFUND
              : LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
            targetRoomStatus: input.targetRoomStatus,
            inspectionUrl: uploaded.assetRef,
            unilateralReason: input.unilateralReason,
            finalizedAt: balance < 0 ? null : now,
          },
        });
      } else {
        if (contract.status !== CONTRACT_STATUS.ACTIVE && contract.status !== CONTRACT_STATUS.EXPIRED) {
          throw new ApiError(409, 'INVALID_CONTRACT_STATUS', 'Chỉ có thể đơn phương thanh lý hợp đồng đang hoạt động hoặc đã hết hạn');
        }
        const openInvoices = contract.invoices.filter((inv) =>
          OPEN_DEBT_INVOICE_STATUSES.some((s) => s === inv.status),
        );
        const hasOverdueFiveDays = openInvoices.some(
          (inv) => inv.dueAt && calculateOverdueDays(inv.dueAt, now) >= BILLING_RULES.BAD_DEBT_OVERDUE_DAYS,
        );
        const hasExpiredFiveDays = calculateOverdueDays(contract.endDate, now) >= CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_DAYS;
        if (!hasOverdueFiveDays && !hasExpiredFiveDays) {
          throw new ApiError(409, 'UNILATERAL_LIQUIDATION_NOT_ELIGIBLE', 'Chưa đủ điều kiện quá hạn 5 ngày để đơn phương thanh lý');
        }

        const moveoutDate = getTodayUtc7Date(now);
        const y = moveoutDate.getUTCFullYear();
        const m = moveoutDate.getUTCMonth() + 1;
        const activeStartRaw = resolveActiveStartDate(contract);
        const activeStartDateOnly = getTodayUtc7Date(activeStartRaw);
        const hasMonthlyInvoiceForMoveoutMonth = contract.invoices.some((inv) =>
          inv.invoiceType === INVOICE_TYPE.MONTHLY
          && ISSUED_MONTHLY_INVOICE_STATUS_SET.has(inv.status)
          && inv.billingMonth !== null
          && inv.billingMonth.getUTCFullYear() === y
          && inv.billingMonth.getUTCMonth() + 1 === m,
        );
        const totalDays = getDaysInMonth(y, m);
        let activeDays = 0;
        let proratedRent = 0;
        if (!hasMonthlyInvoiceForMoveoutMonth) {
          const startDay = (activeStartDateOnly.getUTCFullYear() === y && activeStartDateOnly.getUTCMonth() + 1 === m)
            ? activeStartDateOnly.getUTCDate()
            : 1;
          activeDays = Math.max(1, moveoutDate.getUTCDate() - startDay + 1);
          proratedRent = calculateProratedRent(contract.rentSnapshot.toNumber(), totalDays, activeDays);
        }

        await cancelDraftMonthlyInvoicesForLiquidation(tx, contract.id, landlordId);
        const tenancyStartedAt = await resolveTenancyStartedAt(tx, contract);
        const repairTickets = await findUnbilledTenantRepairTickets(tx, contract.roomId, undefined, tenancyStartedAt);
        const repairTotal = repairTickets.reduce((sum, t) => sum + (t.repairCost?.toNumber() ?? 0), 0);

        const oldDebt = openInvoices.reduce((sum, inv) => {
          const syncedLateFee = computeEffectiveLateFee({
            status: inv.status,
            dueAt: inv.dueAt,
            storedLateFee: inv.lateFee.toNumber(),
            atDate: now,
          });
          const due = inv.totalAmount.toNumber() + syncedLateFee - inv.paidAmount.toNumber();
          return sum + Math.max(0, due);
        }, 0);
        const depositCredit = contract.depositCarried.gt(0)
          ? contract.depositCarried.toNumber()
          : contract.depositSnapshot.toNumber();
        const baseAmount = proratedRent + repairTotal;
        const finalBalance = Number((baseAmount + oldDebt - depositCredit).toFixed(2));
        const invoice = await tx.invoice.create({
          data: {
            contractId: contract.id,
            invoiceType: INVOICE_TYPE.LIQUIDATION,
            status: finalBalance === 0 ? INVOICE_STATUS.PAID : INVOICE_STATUS.ISSUED,
            baseAmount: new Prisma.Decimal(baseAmount.toFixed(2)),
            oldDebt: new Prisma.Decimal(oldDebt.toFixed(2)),
            totalAmount: new Prisma.Decimal(Math.max(0, finalBalance).toFixed(2)),
            issuedAt: now,
            dueAt: finalBalance > 0 ? now : null,
            paidAt: finalBalance === 0 ? now : null,
            items: {
              create: [
                ...(proratedRent > 0 ? [{
                  itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
                  description: `Tiền phòng ${activeDays} ngày cuối`,
                  quantity: new Prisma.Decimal(activeDays),
                  unitPrice: new Prisma.Decimal(Math.round(contract.rentSnapshot.toNumber() / totalDays)),
                  amount: new Prisma.Decimal(proratedRent.toFixed(2)),
                }] : []),
                ...repairTickets.map((t) => ({
                  itemType: INVOICE_ITEM_TYPE.REPAIR,
                  description: `Chi phí sửa chữa: ${t.title}`,
                  quantity: new Prisma.Decimal(1),
                  unitPrice: new Prisma.Decimal((t.repairCost?.toNumber() ?? 0).toFixed(2)),
                  amount: new Prisma.Decimal((t.repairCost?.toNumber() ?? 0).toFixed(2)),
                })),
                ...(oldDebt > 0 ? [{
                  itemType: INVOICE_ITEM_TYPE.OLD_DEBT,
                  description: 'Nợ hóa đơn cũ chưa thanh toán',
                  quantity: new Prisma.Decimal(1),
                  unitPrice: new Prisma.Decimal(oldDebt.toFixed(2)),
                  amount: new Prisma.Decimal(oldDebt.toFixed(2)),
                }] : []),
              ],
            },
          },
        });
        if (repairTickets.length > 0) {
          await markRepairTicketsBilled(tx, repairTickets.map((t) => t.id), invoice.id);
        }
        liquidation = await tx.liquidation.create({
          data: {
            contractId: contract.id,
            invoiceId: invoice.id,
            actualMoveout: moveoutDate,
            depositCredit: new Prisma.Decimal(depositCredit.toFixed(2)),
            finalBalance: new Prisma.Decimal(finalBalance.toFixed(2)),
            status: finalBalance < 0
              ? LIQUIDATION_STATUS.AWAITING_REFUND
              : LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
            targetRoomStatus: input.targetRoomStatus,
            inspectionUrl: uploaded.assetRef,
            unilateralReason: input.unilateralReason,
            finalizedAt: finalBalance < 0 ? null : now,
          },
        });
      }

      await closeContractAndReleaseRoom(
        tx,
        contract.id,
        contract.roomId,
        input.targetRoomStatus,
        now,
        liquidation.invoiceId,
        liquidation.finalBalance.toNumber() <= 0,
        landlordId,
      );

      if (liquidation.finalBalance.toNumber() > 0) {
        await cancelMergedOldInvoices(tx, contract.id, liquidation.invoiceId, landlordId);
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

      const finalBalanceValue = liquidation.finalBalance.toNumber();
      await createNotificationsBatch(tx, [
        {
          recipientId: contract.tenantId,
          title: 'Hợp đồng đã bị thanh lý đơn phương',
          eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_UNILATERALLY_LIQUIDATED,
          payload: {
            content: finalBalanceValue < 0
              ? `${input.unilateralReason}. Hợp đồng đã chấm dứt và đang chờ chủ trọ hoàn cọc ${Math.abs(finalBalanceValue).toLocaleString('vi-VN')}đ.`
              : input.unilateralReason,
            actionUrl: `/contracts/${contract.id}`,
            relatedEntityType: 'LIQUIDATION',
            relatedEntityId: liquidation.id,
          },
        },
        ...(finalBalanceValue < 0
          ? [{
              recipientId: landlordId,
              title: 'Cần hoàn tiền cọc cho hợp đồng đã thanh lý đơn phương',
              eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.CONTRACT_UNILATERALLY_LIQUIDATED,
              payload: {
                content: `Hợp đồng đã chấm dứt và giải phóng phòng. Vui lòng chuyển khoản hoàn cọc ${Math.abs(finalBalanceValue).toLocaleString('vi-VN')}đ và tải lên chứng từ hoàn tiền.`,
                actionUrl: '/landlord/contracts',
                relatedEntityType: 'LIQUIDATION',
                relatedEntityId: liquidation.id,
              },
            }]
          : []),
      ]);

      return mapToLiquidation(liquidation);
    });
  } catch (error) {
    await mediaService.deleteResource(uploaded.publicId, { type: 'authenticated' }).catch(() => false);
    throw error;
  }
}

export async function syncAutoConfirmRefunds(now = new Date(), contractId?: string) {
  const cutoff = new Date(now.getTime() - CONTRACT_LIFECYCLE_RULES.LIQUIDATION_RESPONSE_WAIT_MS);
  const candidates = await findOverdueRefundConfirmations(cutoff, contractId);
  let confirmedCount = 0;
  for (const c of candidates) {
    try {
      await withHoldTransaction(async (tx) => {
        await lockHoldRoom(tx, c.contract.roomId);
        await lockHoldContract(tx, c.contractId);
        const liq = await tx.liquidation.findUnique({ where: { id: c.id } });
        if (!liq || liq.status !== LIQUIDATION_STATUS.AWAITING_REFUND_CONFIRMATION || liq.updatedAt > cutoff) {
          return;
        }
        await tx.liquidation.update({
          where: { id: liq.id },
          data: { status: LIQUIDATION_STATUS.CONFIRMED, refundConfirmedAt: now, finalizedAt: now },
        });
        await tx.invoice.update({
          where: { id: liq.invoiceId },
          data: { status: INVOICE_STATUS.PAID, paidAt: now },
        });
        await closeContractAndReleaseRoom(tx, liq.contractId, c.contract.roomId, liq.targetRoomStatus, now, liq.invoiceId);
        await recordAuditLog(tx, {
          actorId: null,
          entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
          entityId: liq.id,
          action: 'LIQUIDATION_REFUND_AUTO_CONFIRMED',
          newData: { status: LIQUIDATION_STATUS.CONFIRMED, contractId: liq.contractId },
        });
        await createNotificationsBatch(tx, [{
          recipientId: c.contract.tenantId,
          title: 'Bảng thanh lý đã tự động xác nhận hoàn cọc',
          eventType: CONTRACT_LIFECYCLE_NOTIFICATION_EVENT_TYPE.LIQUIDATION_CONFIRMED,
          payload: {
            content: 'Hệ thống đã tự động xác nhận hoàn tất hoàn tiền cọc sau 5 ngày.',
            actionUrl: `/contracts/${liq.contractId}`,
            relatedEntityType: 'LIQUIDATION',
            relatedEntityId: liq.id,
          },
        }]);
        confirmedCount += 1;
      });
    } catch {
      // Tiếp tục xử lý các bảng thanh lý còn lại nếu một mục gặp lỗi.
    }
  }
  return { confirmedCount };
}

export type LiquidationEvidenceUploader = (
  buffer: Buffer,
  options: { folder: string; publicId: string; preset: 'sensitive' },
) => Promise<UploadResult>;

export async function uploadLiquidationEvidence(
  contractId: string,
  fileBuffer: Buffer,
  uploader: LiquidationEvidenceUploader = (buffer, options) =>
    mediaService.uploadStream(buffer, options),
): Promise<{ ref: string; url: string; publicId: string }> {
  try {
    const uploaded = await uploader(fileBuffer, {
      folder: `rentmate/liquidations/${contractId}`,
      publicId: `evidence-${randomUUID()}`,
      preset: 'sensitive',
    });
    const signedUrl = resolveAssetUrl(uploaded.assetRef);
    if (!signedUrl || !uploaded.assetRef.startsWith('cloudinary-auth:v1:')) {
      throw new Error('Uploaded liquidation evidence did not return a valid authenticated assetRef');
    }
    return {
      ref: uploaded.assetRef,
      url: signedUrl,
      publicId: uploaded.publicId,
    };
  } catch {
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể tải ảnh bằng chứng thanh lý');
  }
}

export async function listAdminBadDebts(page = 1, pageSize = 20) {
  const { totalItems, items: users } = await findAdminBadDebts(page, pageSize);
  return {
    items: users.map((u) => {
      let totalOverdueDebt = 0;
      let overdueInvoicesCount = 0;
      for (const c of u.contracts) {
        const liqInvoices = c.invoices.filter((inv) => inv.invoiceType === INVOICE_TYPE.LIQUIDATION);
        const effectiveInvoices = liqInvoices.length > 0 ? liqInvoices : c.invoices;
        for (const inv of effectiveInvoices) {
          overdueInvoicesCount += 1;
          const effectiveLateFee = computeEffectiveLateFee({
            status: inv.status,
            dueAt: inv.dueAt,
            storedLateFee: inv.lateFee.toNumber(),
          });
          const due = inv.totalAmount.toNumber() + effectiveLateFee - inv.paidAmount.toNumber();
          totalOverdueDebt += Math.max(0, due);
        }
      }
      return {
        id: u.id,
        fullName: u.fullName,
        email: u.email,
        phone: u.phone,
        hasBadDebt: u.hasBadDebt,
        totalOverdueDebt: Number(totalOverdueDebt.toFixed(2)),
        overdueInvoicesCount,
      };
    }),
    page,
    pageSize,
    totalItems,
    totalPages: Math.ceil(totalItems / pageSize),
  };
}
