import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  BILLING_RULES,
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  type MeterType,
} from '../../common/constants/billing.constants';
import { CONTRACT_RENEWED_STATUS } from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { computeInvoiceLateState } from '../../common/utils/billing.util';
import { recordAuditLog, toAuditAssetSummary } from '../../common/utils/audit-log.util';
import { createNotification, createNotificationsBatch } from '../../common/utils/notification.util';
import { prisma } from '../../infrastructure/database/prisma';
import {
  lockHoldContract,
  lockHoldRoom,
  resolveTenancyContractChain,
  resolveTenancyStartedAt,
} from '../contracts/contract.repository';
import { canonicalizeUploadedEvidenceRef, resolveAssetUrl } from '../media/media.service';
import {
  calculateMeterUsage,
  calculateMonthlyRent,
  calculateWaterEstimate,
  formatBillingMonth,
  isBillingMonthBeforeActivation,
  parseBillingMonthToDate,
  roundTo3Decimals,
} from './invoice.calculator';
import { rollbackMeterReadingPhoto, uploadMeterReadingPhoto } from './invoice.cloudinary';
import {
  countBlockingPaymentProofs,
  createAdjustmentDraftInvoice,
  createDraftMonthlyInvoice,
  findActiveMonthlyInvoiceForMonth,
  findBillableRepairTickets,
  findBilledRepairTicketsForInvoice,
  findContractForMeterReading,
  findDescendantContractIds,
  findExistingMeterReadingOnInvoice,
  findInvoiceByIdForContract,
  findInvoiceForLifecycle,
  findInvoiceItemsByInvoiceId,
  findInvoicesForActor,
  findInvoiceWithDetailsById,
  findMeterReadingsOnInvoice,
  findNextMeterReading,
  findPreviousMeterReading,
  findRoomForMeterReadingAccess,
  findRoomMeterReadings,
  lockContractRow,
  lockInvoiceRow,
  markInvoiceCancelled,
  markInvoiceIssued,
  markRepairTicketsBilled,
  releaseRepairTicketsByIds,
  releaseRepairTicketsForInvoice,
  replaceInvoiceItemsAndUpdateTotals,
  runInInvoiceTransaction,
  upsertMeterReading,
  type InvoiceDbClient,
} from './invoice.repository';
import type {
  CancelInvoiceInput,
  ContractForMeterReading,
  CreateAdjustmentInvoiceInput,
  CreateInvoiceInput,
  CreateMonthlyInvoiceInput,
  InvoiceActor,
  InvoiceDetailDto,
  InvoiceDto,
  InvoiceLifecycleRow,
  InvoiceSummaryDto,
  InvoiceSummaryRow,
  InvoiceWithDetailsRow,
  IssueInvoiceInput,
  ListInvoicesQuery,
  ListInvoicesResponse,
  ListRoomMeterReadingsQuery,
  ListRoomMeterReadingsResponse,
  MeterReadingDto,
  MeterReadingWithInvoiceRow,
  RecordMeterReadingInput,
  RecordMeterReadingResponse,
  UpdateDraftInvoiceInput,
} from './invoice.types';

const ADJUSTABLE_INVOICE_STATUSES = new Set<string>([
  INVOICE_STATUS.ISSUED,
  INVOICE_STATUS.PARTIALLY_PAID,
  INVOICE_STATUS.OVERDUE,
  INVOICE_STATUS.PAID,
]);

function contractNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function roomNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng trọ');
}

function invoiceNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hóa đơn');
}

const INVOICE_EVIDENCE_ALLOWED_FOLDERS = [
  'rentmate/liquidations',
  'rentmate/meter-readings',
] as const;

function canonicalizeOptionalInvoiceEvidenceUrl(
  value: string | null | undefined,
  contractId: string,
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  let lastError: unknown;
  for (const folder of INVOICE_EVIDENCE_ALLOWED_FOLDERS) {
    try {
      return canonicalizeUploadedEvidenceRef(value, `${folder}/${contractId}/`);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
}

function assertNotLiquidationInvoice(invoiceType: string): void {
  if (invoiceType === INVOICE_TYPE.LIQUIDATION) {
    throw new ApiError(
      409,
      'LIQUIDATION_INVOICE_MANAGED_SEPARATELY',
      'Hóa đơn thanh lý được quản lý qua quy trình trả phòng/thanh lý hợp đồng',
    );
  }
}

function mapMeterReadingToDto(row: MeterReadingWithInvoiceRow): MeterReadingDto {
  const previousValue = row.previousValue.toNumber();
  const currentValue = row.currentValue.toNumber();

  return {
    id: row.id,
    invoiceId: row.invoiceId,
    contractId: row.invoice.contractId,
    billingMonth: row.invoice.billingMonth ? formatBillingMonth(row.invoice.billingMonth) : null,
    meterType: row.meterType,
    previousValue,
    currentValue,
    usage: roundTo3Decimals(currentValue - previousValue),
    unitPrice: row.unitPrice.toNumber(),
    photoUrl: resolveAssetUrl(row.photoUrl),
    recordedById: row.recordedById,
    recordedAt: row.recordedAt.toISOString(),
  };
}

function mapInvoiceToDto(row: InvoiceWithDetailsRow): InvoiceDto {
  return {
    id: row.id,
    contractId: row.contractId,
    adjustsInvoiceId: row.adjustsInvoiceId,
    invoiceType: row.invoiceType,
    billingMonth: row.billingMonth ? formatBillingMonth(row.billingMonth) : null,
    status: row.status,
    baseAmount: row.baseAmount.toNumber(),
    oldDebt: row.oldDebt.toNumber(),
    totalAmount: row.totalAmount.toNumber(),
    paidAmount: row.paidAmount.toNumber(),
    lateFee: row.lateFee.toNumber(),
    isWaterEstimated: row.isWaterEstimated,
    cancelledReason: row.cancelledReason,
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    issuedAt: row.issuedAt ? row.issuedAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    items: row.items.map((item) => ({
      id: item.id,
      invoiceId: item.invoiceId,
      itemType: item.itemType,
      description: item.description,
      quantity: item.quantity.toNumber(),
      unitPrice: item.unitPrice.toNumber(),
      amount: item.amount.toNumber(),
      reason: item.reason,
      evidenceUrl: resolveAssetUrl(item.evidenceUrl),
    })),
    meterReadings: row.meterReadings.map(mapMeterReadingToDto),
  };
}

function computeLiveInvoiceProjection(
  row: {
    status: string;
    totalAmount: Prisma.Decimal;
    lateFee: Prisma.Decimal;
    paidAmount: Prisma.Decimal;
    dueAt: Date | null;
  },
  now: Date = new Date(),
): { status: string; lateFee: number; remainingAmount: number } {
  const storedLateFee = row.lateFee.toNumber();
  const { effectiveLateFee, effectiveStatus } = computeInvoiceLateState({
    status: row.status,
    dueAt: row.dueAt,
    storedLateFee,
    atDate: now,
  });
  const remainingAmount =
    effectiveStatus === INVOICE_STATUS.CANCELLED || effectiveStatus === INVOICE_STATUS.PAID
      ? 0
      : Math.max(
          0,
          Number((row.totalAmount.toNumber() + effectiveLateFee - row.paidAmount.toNumber()).toFixed(2)),
        );
  return { status: effectiveStatus, lateFee: effectiveLateFee, remainingAmount };
}

function mapInvoiceSummaryToDto(row: InvoiceSummaryRow): InvoiceSummaryDto {
  const live = computeLiveInvoiceProjection(row);
  return {
    id: row.id,
    contractId: row.contractId,
    adjustsInvoiceId: row.adjustsInvoiceId,
    invoiceType: row.invoiceType,
    billingMonth: row.billingMonth ? formatBillingMonth(row.billingMonth) : null,
    status: live.status,
    baseAmount: row.baseAmount.toNumber(),
    oldDebt: row.oldDebt.toNumber(),
    totalAmount: row.totalAmount.toNumber(),
    paidAmount: row.paidAmount.toNumber(),
    lateFee: live.lateFee,
    remainingAmount: live.remainingAmount,
    isWaterEstimated: row.isWaterEstimated,
    cancelledReason: row.cancelledReason,
    dueAt: row.dueAt ? row.dueAt.toISOString() : null,
    issuedAt: row.issuedAt ? row.issuedAt.toISOString() : null,
    paidAt: row.paidAt ? row.paidAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    room: row.contract?.room ?? null,
  };
}

function mapInvoiceDetailToDto(row: InvoiceLifecycleRow): InvoiceDetailDto {
  const live = computeLiveInvoiceProjection(row);
  return {
    ...mapInvoiceToDto(row),
    status: live.status,
    lateFee: live.lateFee,
    remainingAmount: live.remainingAmount,
    paymentProofs: row.paymentProofs.map((proof) => ({
      id: proof.id,
      invoiceId: proof.invoiceId,
      submittedById: proof.submittedById,
      amountReported: proof.amountReported.toNumber(),
      confirmedAmount: proof.confirmedAmount ? proof.confirmedAmount.toNumber() : null,
      proofUrl: resolveAssetUrl(proof.proofUrl) ?? '',
      status: proof.status,
      confirmedById: proof.confirmedById,
      submittedAt: proof.submittedAt.toISOString(),
      reviewedAt: proof.reviewedAt ? proof.reviewedAt.toISOString() : null,
      rejectionReason: proof.rejectionReason,
    })),
    adjustmentInvoices: (row.adjustmentInvoices ?? []).map((adj) => ({
      id: adj.id,
      status: adj.status,
      totalAmount: adj.totalAmount.toNumber(),
      createdAt: adj.createdAt.toISOString(),
    })),
  };
}

function getTenantAndResidentIds(row: InvoiceLifecycleRow): string[] {
  const ids = new Set<string>([row.contract.tenantId]);
  for (const resident of row.contract.contractResidents) {
    ids.add(resident.userId);
  }
  return Array.from(ids);
}

function resolveUnitPrice(contract: ContractForMeterReading, meterType: MeterType): number {
  return meterType === METER_TYPE.ELECTRICITY
    ? contract.electricityRate.toNumber()
    : contract.waterRate.toNumber();
}

function startOfDateOnlyUtc(date: Date): number {
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
}

function resolveHandoverBaseline(
  contract: ContractForMeterReading,
  meterType: MeterType,
  rootHandover?: { electricityE0: Prisma.Decimal; waterW0: Prisma.Decimal } | null,
): number {
  const handover = contract.handoverRecord ?? rootHandover ?? null;
  if (!handover) {
    return 0;
  }
  return meterType === METER_TYPE.ELECTRICITY
    ? handover.electricityE0.toNumber()
    : handover.waterW0.toNumber();
}

async function resolvePreviousValue(
  contract: ContractForMeterReading,
  meterType: MeterType,
  billingMonthDate: Date,
  client: InvoiceDbClient = prisma,
): Promise<number> {
  const chain = contract.renewedFromId
    ? await resolveTenancyContractChain(client, contract)
    : { ids: [contract.id], rootHandover: contract.handoverRecord ?? null };
  const prevReading = await findPreviousMeterReading(
    contract.id,
    meterType,
    billingMonthDate,
    client,
    chain.ids,
  );
  if (prevReading) {
    return prevReading.currentValue.toNumber();
  }
  return resolveHandoverBaseline(contract, meterType, chain.rootHandover);
}

function isAllowedRenewedFinalMonth(
  contract: {
    status?: string;
    renewedContracts?: Array<{ id: string; startDate: Date }>;
  },
  billingMonthDate?: Date | null,
): boolean {
  const nextContract = contract.renewedContracts?.[0];
  return (
    contract.status === CONTRACT_RENEWED_STATUS &&
    nextContract !== undefined &&
    billingMonthDate !== undefined &&
    billingMonthDate !== null &&
    billingMonthDate.getTime() < startOfDateOnlyUtc(nextContract.startDate)
  );
}

function assertContractActiveAndInvoiceEditable(
  contract: ContractForMeterReading | null,
  existingInvoice: { id: string; status: string } | null,
  billingMonthDate?: Date,
): ContractForMeterReading {
  if (!contract) {
    throw contractNotFound();
  }

  if (
    contract.status !== CONTRACT_STATUS.ACTIVE &&
    !isAllowedRenewedFinalMonth(contract, billingMonthDate)
  ) {
    throw new ApiError(
      409,
      'INVALID_CONTRACT_STATUS',
      'Chỉ có thể thực hiện thao tác này cho hợp đồng đang có hiệu lực',
    );
  }

  if (existingInvoice && existingInvoice.status !== INVOICE_STATUS.DRAFT) {
    throw new ApiError(
      409,
      'INVOICE_ALREADY_ISSUED',
      'Hóa đơn tháng này đã được phát hành, không thể cập nhật',
    );
  }

  return contract;
}

export interface InvoiceServiceDeps {
  runInTransaction: typeof runInInvoiceTransaction;
  lockHoldRoom?: typeof lockHoldRoom;
  lockHoldContract?: typeof lockHoldContract;
  lockContractRow: typeof lockContractRow;
  lockInvoiceRow: typeof lockInvoiceRow;
  findContractForMeterReading: typeof findContractForMeterReading;
  findRoomForMeterReadingAccess: typeof findRoomForMeterReadingAccess;
  findPreviousMeterReading: typeof findPreviousMeterReading;
  findNextMeterReading?: typeof findNextMeterReading;
  findDescendantContractIds?: typeof findDescendantContractIds;
  findExistingMeterReadingOnInvoice: typeof findExistingMeterReadingOnInvoice;
  findMeterReadingsOnInvoice: typeof findMeterReadingsOnInvoice;
  findActiveMonthlyInvoiceForMonth: typeof findActiveMonthlyInvoiceForMonth;
  createDraftMonthlyInvoice: typeof createDraftMonthlyInvoice;
  createAdjustmentDraftInvoice: typeof createAdjustmentDraftInvoice;
  findInvoiceByIdForContract: typeof findInvoiceByIdForContract;
  findInvoiceWithDetailsById: typeof findInvoiceWithDetailsById;
  findInvoiceItemsByInvoiceId: typeof findInvoiceItemsByInvoiceId;
  findInvoiceForLifecycle: typeof findInvoiceForLifecycle;
  findInvoicesForActor: typeof findInvoicesForActor;
  countBlockingPaymentProofs: typeof countBlockingPaymentProofs;
  markInvoiceIssued: typeof markInvoiceIssued;
  markInvoiceCancelled: typeof markInvoiceCancelled;
  findBillableRepairTickets: typeof findBillableRepairTickets;
  findBilledRepairTicketsForInvoice?: typeof findBilledRepairTicketsForInvoice;
  resolveTenancyStartedAt?: typeof resolveTenancyStartedAt;
  resolveTenancyContractChain?: typeof resolveTenancyContractChain;
  markRepairTicketsBilled: typeof markRepairTicketsBilled;
  releaseRepairTicketsForInvoice: typeof releaseRepairTicketsForInvoice;
  releaseRepairTicketsByIds?: typeof releaseRepairTicketsByIds;
  replaceInvoiceItemsAndUpdateTotals: typeof replaceInvoiceItemsAndUpdateTotals;
  upsertMeterReading: typeof upsertMeterReading;
  findRoomMeterReadings: typeof findRoomMeterReadings;
  uploadPhoto: typeof uploadMeterReadingPhoto;
  rollbackPhoto: typeof rollbackMeterReadingPhoto;
  recordAuditLog: typeof recordAuditLog;
  createNotification: typeof createNotification;
  createNotificationsBatch: typeof createNotificationsBatch;
}

const defaultDeps: InvoiceServiceDeps = {
  runInTransaction: runInInvoiceTransaction,
  lockHoldRoom,
  lockHoldContract,
  lockContractRow,
  lockInvoiceRow,
  findContractForMeterReading,
  findRoomForMeterReadingAccess,
  findPreviousMeterReading,
  findNextMeterReading,
  findDescendantContractIds,
  findExistingMeterReadingOnInvoice,
  findMeterReadingsOnInvoice,
  findActiveMonthlyInvoiceForMonth,
  createDraftMonthlyInvoice,
  createAdjustmentDraftInvoice,
  findInvoiceByIdForContract,
  findInvoiceWithDetailsById,
  findInvoiceItemsByInvoiceId,
  findInvoiceForLifecycle,
  findInvoicesForActor,
  countBlockingPaymentProofs,
  markInvoiceIssued,
  markInvoiceCancelled,
  findBillableRepairTickets,
  findBilledRepairTicketsForInvoice,
  resolveTenancyStartedAt,
  resolveTenancyContractChain,
  markRepairTicketsBilled,
  releaseRepairTicketsForInvoice,
  releaseRepairTicketsByIds,
  replaceInvoiceItemsAndUpdateTotals,
  upsertMeterReading,
  findRoomMeterReadings,
  uploadPhoto: uploadMeterReadingPhoto,
  rollbackPhoto: rollbackMeterReadingPhoto,
  recordAuditLog,
  createNotification,
  createNotificationsBatch,
};

export function createInvoiceService(deps: InvoiceServiceDeps = defaultDeps) {
  async function assertNextMeterReadingBounds(
    contract: ContractForMeterReading,
    meterType: MeterType,
    billingMonthDate: Date,
    currentValue: number,
    client?: InvoiceDbClient,
  ): Promise<void> {
    const resolveDescendants = deps.findDescendantContractIds ?? findDescendantContractIds;
    const descendantIds =
      contract.renewedContracts && contract.renewedContracts.length > 0
        ? await resolveDescendants(client ?? prisma, contract)
        : [];
    const findNext = deps.findNextMeterReading ?? findNextMeterReading;
    const nextReading = await findNext(
      contract.id,
      meterType,
      billingMonthDate,
      client,
      descendantIds,
    );
    if (!nextReading) {
      return;
    }
    if (nextReading.invoice.status !== INVOICE_STATUS.DRAFT) {
      throw new ApiError(
        409,
        'LATER_INVOICE_ALREADY_ISSUED',
        'Không thể ghi bù chỉ số kỳ trước khi hóa đơn kỳ tiếp theo đã được phát hành',
      );
    }
    if (currentValue > nextReading.currentValue.toNumber()) {
      throw new ApiError(
        422,
        'INVALID_METER_READING',
        'Chỉ số mới không được lớn hơn chỉ số đã ghi nhận của kỳ tiếp theo',
      );
    }
  }

  async function validateAndComputeBeforeUpload(
    actor: InvoiceActor,
    contractId: string,
    input: RecordMeterReadingInput,
    billingMonthDate: Date,
  ) {
    const contract = await deps.findContractForMeterReading(contractId, actor);
    if (!contract) {
      throw contractNotFound();
    }

    if (actor.role === 'TENANT' && input.meterType === METER_TYPE.ELECTRICITY) {
      throw new ApiError(
        403,
        'FORBIDDEN',
        'Chỉ chủ trọ mới được ghi nhận chỉ số điện. Người thuê chỉ được nhập chỉ số nước.',
      );
    }

    const existingInvoice = await deps.findActiveMonthlyInvoiceForMonth(
      contract.id,
      billingMonthDate,
    );
    assertContractActiveAndInvoiceEditable(contract, existingInvoice, billingMonthDate);

    if (isBillingMonthBeforeActivation(input.billingMonth, contract.activatedAt)) {
      throw new ApiError(
        422,
        'INVALID_BILLING_MONTH',
        'Tháng ghi nhận chỉ số không được sớm hơn tháng kích hoạt hợp đồng',
      );
    }

    const resolveChain = deps.resolveTenancyContractChain ?? resolveTenancyContractChain;
    const chain = contract.renewedFromId
      ? await resolveChain(prisma, contract)
      : { ids: [contract.id], rootHandover: contract.handoverRecord ?? null };
    const prevReading = await deps.findPreviousMeterReading(
      contract.id,
      input.meterType,
      billingMonthDate,
      undefined,
      chain.ids,
    );
    const previousValue = prevReading
      ? prevReading.currentValue.toNumber()
      : resolveHandoverBaseline(contract, input.meterType, chain.rootHandover);
    const unitPrice = resolveUnitPrice(contract, input.meterType);

    calculateMeterUsage(previousValue, input.currentValue, unitPrice);
    await assertNextMeterReadingBounds(contract, input.meterType, billingMonthDate, input.currentValue);
  }

  async function recordMeterReading(
    actor: InvoiceActor,
    contractId: string,
    input: RecordMeterReadingInput,
    photoBuffer?: Buffer,
  ): Promise<RecordMeterReadingResponse> {
    const billingMonthDate = parseBillingMonthToDate(input.billingMonth);

    await validateAndComputeBeforeUpload(actor, contractId, input, billingMonthDate);

    const uploaded = photoBuffer ? await deps.uploadPhoto(contractId, photoBuffer) : null;

    try {
      return await deps.runInTransaction(async (tx) => {
        await deps.lockContractRow(tx, contractId);

        const contract = await deps.findContractForMeterReading(contractId, actor, tx);
        const existingInvoice = await deps.findActiveMonthlyInvoiceForMonth(
          contractId,
          billingMonthDate,
          tx,
        );
        const validContract = assertContractActiveAndInvoiceEditable(
          contract,
          existingInvoice,
          billingMonthDate,
        );

        if (isBillingMonthBeforeActivation(input.billingMonth, validContract.activatedAt)) {
          throw new ApiError(
            422,
            'INVALID_BILLING_MONTH',
            'Tháng ghi nhận chỉ số không được sớm hơn tháng kích hoạt hợp đồng',
          );
        }

        const existingReading = existingInvoice
          ? await deps.findExistingMeterReadingOnInvoice(existingInvoice.id, input.meterType, tx)
          : null;

        const resolveChain = deps.resolveTenancyContractChain ?? resolveTenancyContractChain;
        const chain = validContract.renewedFromId
          ? await resolveChain(tx, validContract)
          : { ids: [validContract.id], rootHandover: validContract.handoverRecord ?? null };
        const prevReading = await deps.findPreviousMeterReading(
          validContract.id,
          input.meterType,
          billingMonthDate,
          tx,
          chain.ids,
        );
        const previousValue = prevReading
          ? prevReading.currentValue.toNumber()
          : resolveHandoverBaseline(validContract, input.meterType, chain.rootHandover);
        const unitPrice = resolveUnitPrice(validContract, input.meterType);
        const usageCalc = calculateMeterUsage(previousValue, input.currentValue, unitPrice);
        await assertNextMeterReadingBounds(
          validContract,
          input.meterType,
          billingMonthDate,
          input.currentValue,
          tx,
        );

        const invoice =
          existingInvoice ??
          (await deps.createDraftMonthlyInvoice(tx, validContract.id, billingMonthDate));

        const now = new Date();
        const nextPhotoUrl = uploaded ? uploaded.assetRef : null;
        const savedReading = await deps.upsertMeterReading(tx, {
          invoiceId: invoice.id,
          recordedById: actor.id,
          meterType: input.meterType,
          previousValue: new Prisma.Decimal(usageCalc.previousValue.toFixed(3)),
          currentValue: new Prisma.Decimal(usageCalc.currentValue.toFixed(3)),
          unitPrice: new Prisma.Decimal(usageCalc.unitPrice.toFixed(2)),
          photoUrl: nextPhotoUrl,
          recordedAt: now,
        });

        const existingItems = existingInvoice
          ? await deps.findInvoiceItemsByInvoiceId(invoice.id, tx)
          : [];

        if (existingItems.length > 0) {
          const isElectricity = input.meterType === METER_TYPE.ELECTRICITY;
          const targetTypes = new Set<string>(
            isElectricity
              ? [INVOICE_ITEM_TYPE.ELECTRICITY]
              : [INVOICE_ITEM_TYPE.WATER, INVOICE_ITEM_TYPE.WATER_ESTIMATED],
          );
          const replacementItem: {
            itemType: string;
            description: string;
            quantity: Prisma.Decimal;
            unitPrice: Prisma.Decimal;
            amount: Prisma.Decimal;
            reason: string | null;
            evidenceUrl: string | null;
          } = {
            itemType: isElectricity ? INVOICE_ITEM_TYPE.ELECTRICITY : INVOICE_ITEM_TYPE.WATER,
            description: isElectricity
              ? `Tiền điện tháng ${input.billingMonth} (${usageCalc.previousValue} -> ${usageCalc.currentValue})`
              : `Tiền nước tháng ${input.billingMonth} (${usageCalc.previousValue} -> ${usageCalc.currentValue})`,
            quantity: new Prisma.Decimal(usageCalc.usage.toFixed(3)),
            unitPrice: new Prisma.Decimal(usageCalc.unitPrice.toFixed(2)),
            amount: new Prisma.Decimal(usageCalc.amount.toFixed(2)),
            reason: null,
            evidenceUrl: null,
          };

          const syncedItems: typeof replacementItem[] = [];
          let inserted = false;
          for (const item of existingItems) {
            if (targetTypes.has(item.itemType)) {
              if (!inserted) {
                syncedItems.push(replacementItem);
                inserted = true;
              }
              continue;
            }
            syncedItems.push({
              itemType: item.itemType,
              description: item.description,
              quantity: item.quantity,
              unitPrice: item.unitPrice,
              amount: item.amount,
              reason: item.reason,
              evidenceUrl: item.evidenceUrl,
            });
          }
          if (!inserted) {
            syncedItems.push(replacementItem);
          }

          const baseAmount = syncedItems.reduce(
            (sum, item) => sum + Math.round(item.amount.toNumber()),
            0,
          );
          const baseDecimal = new Prisma.Decimal(baseAmount.toFixed(2));

          await deps.replaceInvoiceItemsAndUpdateTotals(
            tx,
            invoice.id,
            syncedItems,
            {
              baseAmount: baseDecimal,
              oldDebt: new Prisma.Decimal('0.00'),
              totalAmount: baseDecimal,
              ...(!isElectricity ? { isWaterEstimated: false } : {}),
            },
            true,
          );
        }

        const oldPhotoSummary = existingReading
          ? toAuditAssetSummary(existingReading.photoUrl)
          : null;
        const newPhotoSummary = toAuditAssetSummary(nextPhotoUrl);
        await deps.recordAuditLog(tx, {
          actorId: actor.id,
          entityType: AUDIT_ENTITY_TYPE.METER_READING,
          entityId: savedReading.id,
          action: AUDIT_ACTION.METER_READING_RECORDED,
          ...(existingReading && oldPhotoSummary
            ? {
                oldData: {
                  previousValue: existingReading.previousValue.toNumber(),
                  currentValue: existingReading.currentValue.toNumber(),
                  unitPrice: existingReading.unitPrice.toNumber(),
                  hasPhoto: oldPhotoSummary.present,
                  photoRef: oldPhotoSummary.ref,
                  recordedById: existingReading.recordedById,
                },
              }
            : {}),
          newData: {
            invoiceId: invoice.id,
            contractId: validContract.id,
            billingMonth: input.billingMonth,
            meterType: input.meterType,
            previousValue: usageCalc.previousValue,
            currentValue: usageCalc.currentValue,
            usage: usageCalc.usage,
            unitPrice: usageCalc.unitPrice,
            amount: usageCalc.amount,
            hasPhoto: newPhotoSummary.present,
            photoRef: newPhotoSummary.ref,
          },
        });

        const isLandlord = actor.role === 'LANDLORD';
        const recipientId = isLandlord
          ? validContract.tenantId
          : validContract.room.property.landlordId;

        if (recipientId !== actor.id) {
          const meterLabel = input.meterType === METER_TYPE.ELECTRICITY ? 'điện' : 'nước';
          await deps.createNotification(tx, {
            recipientId,
            title: `Chỉ số ${meterLabel} tháng ${input.billingMonth} đã được ghi nhận`,
            eventType: BILLING_NOTIFICATION_EVENT_TYPE.METER_READING_RECORDED,
            payload: {
              content: `Phòng ${validContract.room.roomCode}: chỉ số ${meterLabel} mới ${usageCalc.currentValue} (tiêu thụ ${usageCalc.usage}).`,
              actionUrl: isLandlord
                ? '/invoices'
                : '/landlord/utilities-invoices',
              relatedEntityType: AUDIT_ENTITY_TYPE.METER_READING,
              relatedEntityId: savedReading.id,
            },
          });
        }

        return {
          meterReading: mapMeterReadingToDto(savedReading),
          invoiceId: invoice.id,
          usage: usageCalc.usage,
          amount: usageCalc.amount,
        };
      });
    } catch (error) {
      if (uploaded) {
        await deps.rollbackPhoto(uploaded.publicId);
      }
      throw error;
    }
  }

  async function listRoomMeterReadings(
    actor: InvoiceActor,
    roomId: string,
    query: ListRoomMeterReadingsQuery,
  ): Promise<ListRoomMeterReadingsResponse> {
    const access = await deps.findRoomForMeterReadingAccess(roomId, actor);
    if (!access) {
      throw roomNotFound();
    }

    const { items, totalItems } = await deps.findRoomMeterReadings(
      roomId,
      query,
      access.activeContractId,
    );

    return {
      items: items.map(mapMeterReadingToDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
      },
    };
  }

  async function createMonthlyInvoice(
    actor: InvoiceActor,
    contractId: string,
    input: CreateMonthlyInvoiceInput,
  ): Promise<InvoiceDto> {
    const billingMonthDate = parseBillingMonthToDate(input.billingMonth);

    try {
      return await deps.runInTransaction(async (tx) => {
        await deps.lockContractRow(tx, contractId);

        const contract = await deps.findContractForMeterReading(contractId, actor, tx);
        const existingInvoice = await deps.findActiveMonthlyInvoiceForMonth(
          contractId,
          billingMonthDate,
          tx,
        );
        const validContract = assertContractActiveAndInvoiceEditable(
          contract,
          existingInvoice,
          billingMonthDate,
        );

        if (isBillingMonthBeforeActivation(input.billingMonth, validContract.activatedAt)) {
          throw new ApiError(
            422,
            'INVALID_BILLING_MONTH',
            'Tháng lập hóa đơn không được sớm hơn tháng kích hoạt hợp đồng',
          );
        }

        const draftInvoice =
          existingInvoice ??
          (await deps.createDraftMonthlyInvoice(tx, validContract.id, billingMonthDate));

        const readings = await deps.findMeterReadingsOnInvoice(draftInvoice.id, tx);
        const electricityReading = readings.find((r) => r.meterType === METER_TYPE.ELECTRICITY);
        const waterReading = readings.find((r) => r.meterType === METER_TYPE.WATER);

        const itemDrafts: Array<{
          itemType: string;
          description: string;
          quantity: number;
          unitPrice: number;
          amount: number;
        }> = [];

        // 1. Tiền phòng (trọn tháng hoặc prorated theo ngày kích hoạt / ngày kết thúc khi gia hạn)
        const rentCalc = calculateMonthlyRent(
          validContract.rentSnapshot.toNumber(),
          input.billingMonth,
          validContract.activatedAt,
          validContract.status === CONTRACT_RENEWED_STATUS ? (validContract.endDate ?? null) : null,
        );
        itemDrafts.push({
          itemType: rentCalc.itemType,
          description:
            rentCalc.itemType === INVOICE_ITEM_TYPE.PRORATED_RENT
              ? `Tiền phòng tháng ${input.billingMonth} (${rentCalc.daysBilled}/${rentCalc.daysInMonth} ngày)`
              : `Tiền phòng tháng ${input.billingMonth}`,
          quantity: 1,
          unitPrice: rentCalc.amount,
          amount: rentCalc.amount,
        });

        // 2. Phí dịch vụ cố định theo hợp đồng
        for (const fee of validContract.contractServiceFees ?? []) {
          const feeAmount = Math.round(fee.monthlyAmount.toNumber());
          itemDrafts.push({
            itemType: INVOICE_ITEM_TYPE.SERVICE_FEE,
            description: fee.feeName,
            quantity: 1,
            unitPrice: feeAmount,
            amount: feeAmount,
          });
        }

        // 3. Tiền điện (nếu đã ghi chỉ số)
        if (electricityReading) {
          const prev = electricityReading.previousValue.toNumber();
          const curr = electricityReading.currentValue.toNumber();
          const unitPrice = electricityReading.unitPrice.toNumber();
          const usageCalc = calculateMeterUsage(prev, curr, unitPrice);
          itemDrafts.push({
            itemType: INVOICE_ITEM_TYPE.ELECTRICITY,
            description: `Tiền điện tháng ${input.billingMonth} (${usageCalc.previousValue} -> ${usageCalc.currentValue})`,
            quantity: usageCalc.usage,
            unitPrice: usageCalc.unitPrice,
            amount: usageCalc.amount,
          });
        }

        // 4. Tiền nước (ưu tiên chỉ số thực tế; nếu chưa có thì khoán 5m3)
        let isWaterEstimated = false;
        if (waterReading) {
          const prev = waterReading.previousValue.toNumber();
          const curr = waterReading.currentValue.toNumber();
          const unitPrice = waterReading.unitPrice.toNumber();
          const usageCalc = calculateMeterUsage(prev, curr, unitPrice);
          itemDrafts.push({
            itemType: INVOICE_ITEM_TYPE.WATER,
            description: `Tiền nước tháng ${input.billingMonth} (${usageCalc.previousValue} -> ${usageCalc.currentValue})`,
            quantity: usageCalc.usage,
            unitPrice: usageCalc.unitPrice,
            amount: usageCalc.amount,
          });
        } else {
          if (input.useWaterEstimate === false) {
            throw new ApiError(
              422,
              'WATER_READING_REQUIRED',
              'Bắt buộc phải có chỉ số nước khi không áp dụng mức khoán 5m³',
            );
          }
          const waterEst = calculateWaterEstimate(validContract.waterRate.toNumber());
          isWaterEstimated = true;
          itemDrafts.push({
            itemType: waterEst.itemType,
            description: `Tiền nước khoán tháng ${input.billingMonth} (${waterEst.quantity}m³)`,
            quantity: waterEst.quantity,
            unitPrice: waterEst.unitPrice,
            amount: waterEst.amount,
          });
        }

        // 5. Chi phí sửa chữa do người thuê chịu chưa được gắn hóa đơn
        const tenancyStartedAt = await (deps.resolveTenancyStartedAt ?? resolveTenancyStartedAt)(
          tx,
          validContract,
        );
        const repairTickets = await deps.findBillableRepairTickets(
          validContract.roomId,
          draftInvoice.id,
          tx,
          tenancyStartedAt,
        );
        const ticketIdsToMark: string[] = [];
        for (const ticket of repairTickets) {
          const cost = ticket.repairCost ? ticket.repairCost.toNumber() : 0;
          if (cost <= 0) continue;
          const roundedCost = Math.round(cost);
          itemDrafts.push({
            itemType: INVOICE_ITEM_TYPE.REPAIR,
            description: `Chi phí sửa chữa: ${ticket.title}`,
            quantity: 1,
            unitPrice: roundedCost,
            amount: roundedCost,
          });
          if (ticket.billedInvoiceId !== draftInvoice.id) {
            ticketIdsToMark.push(ticket.id);
          }
        }
        await deps.markRepairTicketsBilled(tx, ticketIdsToMark, draftInvoice.id);

        // 6. Các khoản phụ thu thêm (nếu có)
        for (const extra of input.additionalItems ?? []) {
          const amount = Math.round(extra.quantity * extra.unitPrice);
          itemDrafts.push({
            itemType: INVOICE_ITEM_TYPE.OTHER,
            description: extra.description,
            quantity: roundTo3Decimals(extra.quantity),
            unitPrice: extra.unitPrice,
            amount,
          });
        }

        const baseAmount = itemDrafts.reduce((sum, item) => sum + item.amount, 0);
        const prismaItems = itemDrafts.map((item) => ({
          itemType: item.itemType,
          description: item.description,
          quantity: new Prisma.Decimal(item.quantity.toFixed(3)),
          unitPrice: new Prisma.Decimal(item.unitPrice.toFixed(2)),
          amount: new Prisma.Decimal(item.amount.toFixed(2)),
        }));

        await deps.replaceInvoiceItemsAndUpdateTotals(
          tx,
          draftInvoice.id,
          prismaItems,
          {
            baseAmount: new Prisma.Decimal(baseAmount.toFixed(2)),
            oldDebt: new Prisma.Decimal('0.00'),
            totalAmount: new Prisma.Decimal(baseAmount.toFixed(2)),
            isWaterEstimated,
            ...(input.dueAt !== undefined ? { dueAt: input.dueAt } : {}),
          },
          true,
        );

        await deps.recordAuditLog(tx, {
          actorId: actor.id,
          entityType: AUDIT_ENTITY_TYPE.INVOICE,
          entityId: draftInvoice.id,
          action: existingInvoice ? 'INVOICE_UPDATED' : 'INVOICE_CREATED',
          newData: {
            contractId: validContract.id,
            invoiceType: INVOICE_TYPE.MONTHLY,
            billingMonth: input.billingMonth,
            baseAmount,
            oldDebt: 0,
            totalAmount: baseAmount,
            isWaterEstimated,
            itemCount: prismaItems.length,
          },
        });

        const fullInvoice = await deps.findInvoiceWithDetailsById(draftInvoice.id, tx);
        if (!fullInvoice) {
          throw invoiceNotFound();
        }
        return mapInvoiceToDto(fullInvoice);
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        throw new ApiError(
          409,
          'INVOICE_ALREADY_EXISTS',
          'Hóa đơn tháng này đã tồn tại cho hợp đồng',
        );
      }
      throw error;
    }
  }

  async function createAdjustmentInvoice(
    actor: InvoiceActor,
    contractId: string,
    input: CreateAdjustmentInvoiceInput,
  ): Promise<InvoiceDto> {
    return deps.runInTransaction(async (tx) => {
      await deps.lockContractRow(tx, contractId);

      const contract = await deps.findContractForMeterReading(contractId, actor, tx);
      if (!contract) {
        throw contractNotFound();
      }

      const canAdjustForContract =
        contract.status === CONTRACT_STATUS.ACTIVE ||
        contract.status === CONTRACT_STATUS.LIQUIDATING ||
        (contract.status === CONTRACT_STATUS.EXPIRED && contract.pendingMoveout === true) ||
        contract.status === CONTRACT_RENEWED_STATUS;
      if (!canAdjustForContract) {
        throw new ApiError(
          409,
          'INVALID_CONTRACT_STATUS',
          'Trạng thái hợp đồng hiện tại không cho phép tạo hóa đơn điều chỉnh',
        );
      }

      const targetInvoice = await deps.findInvoiceByIdForContract(
        input.adjustsInvoiceId,
        contractId,
        tx,
      );
      if (!targetInvoice) {
        throw invoiceNotFound();
      }

      assertNotLiquidationInvoice(targetInvoice.invoiceType);

      if (!ADJUSTABLE_INVOICE_STATUSES.has(targetInvoice.status)) {
        throw new ApiError(
          409,
          'INVALID_ADJUSTMENT_TARGET',
          'Chỉ có thể tạo hóa đơn điều chỉnh cho hóa đơn đã phát hành hoặc đã thanh toán',
        );
      }

      const canonicalEvidenceUrl = canonicalizeOptionalInvoiceEvidenceUrl(
        input.evidenceUrl,
        contract.id,
      );

      const prismaItems = input.items.map((item) => {
        const quantity = roundTo3Decimals(item.quantity);
        const amount = Math.round(quantity * item.unitPrice);
        return {
          itemType: INVOICE_ITEM_TYPE.ADJUSTMENT,
          description: item.description,
          quantity: new Prisma.Decimal(quantity.toFixed(3)),
          unitPrice: new Prisma.Decimal(item.unitPrice.toFixed(2)),
          amount: new Prisma.Decimal(amount.toFixed(2)),
          reason: input.reason,
          evidenceUrl: canonicalEvidenceUrl,
        };
      });

      const baseAmount = prismaItems.reduce((sum, item) => sum + item.amount.toNumber(), 0);
      const baseDecimal = new Prisma.Decimal(baseAmount.toFixed(2));

      const created = await deps.createAdjustmentDraftInvoice(tx, {
        contractId: contract.id,
        adjustsInvoiceId: targetInvoice.id,
        billingMonth: targetInvoice.billingMonth,
        baseAmount: baseDecimal,
        totalAmount: baseDecimal,
        dueAt: input.dueAt ?? null,
      });

      await deps.replaceInvoiceItemsAndUpdateTotals(tx, created.id, prismaItems, {}, true);

      await deps.recordAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.INVOICE,
        entityId: created.id,
        action: 'INVOICE_CREATED',
        newData: {
          contractId: contract.id,
          invoiceType: INVOICE_TYPE.ADJUSTMENT,
          adjustsInvoiceId: targetInvoice.id,
          reason: input.reason,
          baseAmount,
          totalAmount: baseAmount,
          itemCount: prismaItems.length,
        },
      });

      const fullInvoice = await deps.findInvoiceWithDetailsById(created.id, tx);
      if (!fullInvoice) {
        throw invoiceNotFound();
      }
      return mapInvoiceToDto(fullInvoice);
    });
  }

  async function createInvoice(
    actor: InvoiceActor,
    contractId: string,
    input: CreateInvoiceInput,
  ): Promise<InvoiceDto> {
    if (input.invoiceType === INVOICE_TYPE.MONTHLY) {
      return createMonthlyInvoice(actor, contractId, input);
    }
    return createAdjustmentInvoice(actor, contractId, input);
  }

  async function updateDraftInvoice(
    actor: InvoiceActor,
    invoiceId: string,
    input: UpdateDraftInvoiceInput,
  ): Promise<InvoiceDto> {
    return deps.runInTransaction(async (tx) => {
      await deps.lockInvoiceRow(tx, invoiceId);

      const existing = await deps.findInvoiceWithDetailsById(invoiceId, tx);
      if (!existing || existing.contract?.room.property.landlordId !== actor.id) {
        throw invoiceNotFound();
      }

      assertNotLiquidationInvoice(existing.invoiceType);

      if (existing.status !== INVOICE_STATUS.DRAFT) {
        throw new ApiError(
          409,
          'INVOICE_NOT_EDITABLE',
          'Chỉ có thể chỉnh sửa hóa đơn đang ở trạng thái nháp',
        );
      }

      const replaceItems = input.items !== undefined;
      const prismaItems = (input.items ?? []).map((item) => {
        const quantity = roundTo3Decimals(item.quantity);
        const amount = Math.round(quantity * item.unitPrice);
        return {
          itemType: item.itemType,
          description: item.description,
          quantity: new Prisma.Decimal(quantity.toFixed(3)),
          unitPrice: new Prisma.Decimal(item.unitPrice.toFixed(2)),
          amount: new Prisma.Decimal(amount.toFixed(2)),
          reason: item.reason ?? null,
          evidenceUrl: canonicalizeOptionalInvoiceEvidenceUrl(
            item.evidenceUrl,
            existing.contractId,
          ),
        };
      });

      const updates: {
        baseAmount?: Prisma.Decimal;
        oldDebt?: Prisma.Decimal;
        totalAmount?: Prisma.Decimal;
        isWaterEstimated?: boolean;
        dueAt?: Date | null;
      } = {};

      if (replaceItems) {
        const baseAmount = prismaItems.reduce((sum, item) => sum + item.amount.toNumber(), 0);
        const baseDecimal = new Prisma.Decimal(baseAmount.toFixed(2));
        updates.baseAmount = baseDecimal;
        updates.oldDebt = new Prisma.Decimal('0.00');
        updates.totalAmount = baseDecimal;
        if (existing.invoiceType === INVOICE_TYPE.MONTHLY) {
          updates.isWaterEstimated = prismaItems.some(
            (item) => item.itemType === INVOICE_ITEM_TYPE.WATER_ESTIMATED,
          );
        }
      }

      if (input.dueAt !== undefined) {
        updates.dueAt = input.dueAt;
      }

      await deps.replaceInvoiceItemsAndUpdateTotals(
        tx,
        invoiceId,
        prismaItems,
        updates,
        replaceItems,
      );

      if (replaceItems && existing.invoiceType === INVOICE_TYPE.MONTHLY) {
        const remainingRepairItems = input.items!.filter(
          (item) => item.itemType === INVOICE_ITEM_TYPE.REPAIR,
        );
        if (remainingRepairItems.length === 0) {
          await deps.releaseRepairTicketsForInvoice(tx, invoiceId);
        } else {
          const remainingCounts = new Map<string, number>();
          for (const item of remainingRepairItems) {
            const key = `${item.description.trim()}::${Math.round(roundTo3Decimals(item.quantity) * item.unitPrice)}`;
            remainingCounts.set(key, (remainingCounts.get(key) ?? 0) + 1);
          }

          const findBilled =
            deps.findBilledRepairTicketsForInvoice ?? findBilledRepairTicketsForInvoice;
          const linkedTickets = await findBilled(tx, invoiceId);
          const ticketIdsToRelease: string[] = [];
          for (const ticket of linkedTickets) {
            const key = `Chi phí sửa chữa: ${ticket.title.trim()}::${Math.round(
              ticket.repairCost ? ticket.repairCost.toNumber() : 0,
            )}`;
            const count = remainingCounts.get(key) ?? 0;
            if (count > 0) {
              remainingCounts.set(key, count - 1);
            } else {
              ticketIdsToRelease.push(ticket.id);
            }
          }

          if (ticketIdsToRelease.length > 0) {
            const releaseByIds = deps.releaseRepairTicketsByIds ?? releaseRepairTicketsByIds;
            await releaseByIds(tx, invoiceId, ticketIdsToRelease);
          }
        }
      }

      await deps.recordAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.INVOICE,
        entityId: invoiceId,
        action: 'INVOICE_UPDATED',
        oldData: {
          baseAmount: existing.baseAmount.toNumber(),
          totalAmount: existing.totalAmount.toNumber(),
          isWaterEstimated: existing.isWaterEstimated,
          dueAt: existing.dueAt ? existing.dueAt.toISOString() : null,
          itemCount: existing.items.length,
        },
        newData: {
          baseAmount: updates.baseAmount
            ? updates.baseAmount.toNumber()
            : existing.baseAmount.toNumber(),
          totalAmount: updates.totalAmount
            ? updates.totalAmount.toNumber()
            : existing.totalAmount.toNumber(),
          isWaterEstimated: updates.isWaterEstimated ?? existing.isWaterEstimated,
          dueAt:
            input.dueAt !== undefined
              ? input.dueAt
                ? input.dueAt.toISOString()
                : null
              : existing.dueAt
                ? existing.dueAt.toISOString()
                : null,
          itemCount: replaceItems ? prismaItems.length : existing.items.length,
        },
      });

      const updated = await deps.findInvoiceWithDetailsById(invoiceId, tx);
      if (!updated) {
        throw invoiceNotFound();
      }
      return mapInvoiceToDto(updated);
    });
  }

  async function issueInvoice(
    actor: InvoiceActor,
    invoiceId: string,
    input: IssueInvoiceInput,
  ): Promise<InvoiceDetailDto> {
    return deps.runInTransaction(async (tx) => {
      await deps.lockInvoiceRow(tx, invoiceId);

      const existing = await deps.findInvoiceForLifecycle(invoiceId, tx);
      if (!existing || existing.contract.room.property.landlordId !== actor.id) {
        throw invoiceNotFound();
      }

      assertNotLiquidationInvoice(existing.invoiceType);

      if (existing.status !== INVOICE_STATUS.DRAFT) {
        throw new ApiError(
          409,
          'INVALID_INVOICE_STATUS',
          'Chỉ có thể phát hành hóa đơn đang ở trạng thái nháp',
        );
      }

      const contractStatus = existing.contract.status;
      const canIssueForContract =
        contractStatus === CONTRACT_STATUS.ACTIVE ||
        contractStatus === CONTRACT_STATUS.LIQUIDATING ||
        (contractStatus === CONTRACT_STATUS.EXPIRED && existing.contract.pendingMoveout === true) ||
        (contractStatus === CONTRACT_RENEWED_STATUS &&
          (existing.invoiceType === INVOICE_TYPE.ADJUSTMENT ||
            isAllowedRenewedFinalMonth(existing.contract, existing.billingMonth)));
      if (!canIssueForContract) {
        throw new ApiError(
          409,
          'INVALID_CONTRACT_STATUS',
          'Trạng thái hợp đồng hiện tại không cho phép phát hành hóa đơn',
        );
      }

      if (
        existing.invoiceType === INVOICE_TYPE.MONTHLY &&
        !existing.meterReadings.some((r) => r.meterType === METER_TYPE.ELECTRICITY)
      ) {
        throw new ApiError(
          422,
          'ELECTRICITY_READING_REQUIRED',
          'Hóa đơn tháng bắt buộc phải có chỉ số điện trước khi phát hành',
        );
      }

      if (existing.totalAmount.toNumber() <= 0 || existing.items.length === 0) {
        throw new ApiError(
          422,
          'INVALID_INVOICE_TOTAL',
          'Hóa đơn phải có ít nhất 1 khoản mục và tổng tiền lớn hơn 0 để phát hành',
        );
      }

      const issuedAt = new Date();
      const resolvedDueAt =
        input.dueAt ??
        existing.dueAt ??
        new Date(issuedAt.getTime() + BILLING_RULES.DEFAULT_INVOICE_DUE_DAYS * 24 * 60 * 60 * 1000);

      if (resolvedDueAt.getTime() < issuedAt.getTime()) {
        throw new ApiError(400, 'VALIDATION_ERROR', 'Hạn thanh toán phải từ thời điểm phát hành trở đi', {
          dueAt: ['Hạn thanh toán không được nhỏ hơn thời điểm phát hành'],
        });
      }

      await deps.markInvoiceIssued(tx, invoiceId, issuedAt, resolvedDueAt);

      const recipients = getTenantAndResidentIds(existing);
      const monthLabel = existing.billingMonth
        ? ` tháng ${formatBillingMonth(existing.billingMonth)}`
        : '';
      await deps.createNotificationsBatch(
        tx,
        recipients.map((recipientId) => ({
          recipientId,
          title: `Hóa đơn${monthLabel} đã được phát hành`,
          eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_ISSUED,
          payload: {
            content: `Phòng ${existing.contract.room.roomCode}: tổng thanh toán ${existing.totalAmount.toNumber().toLocaleString('vi-VN')}đ, hạn đóng ${resolvedDueAt.toISOString().slice(0, 10)}.`,
            actionUrl: `/invoices/${invoiceId}`,
            relatedEntityType: AUDIT_ENTITY_TYPE.INVOICE,
            relatedEntityId: invoiceId,
          },
        })),
      );

      await deps.recordAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.INVOICE,
        entityId: invoiceId,
        action: AUDIT_ACTION.INVOICE_ISSUED,
        oldData: {
          status: existing.status,
          dueAt: existing.dueAt ? existing.dueAt.toISOString() : null,
        },
        newData: {
          status: INVOICE_STATUS.ISSUED,
          issuedAt: issuedAt.toISOString(),
          dueAt: resolvedDueAt.toISOString(),
          totalAmount: existing.totalAmount.toNumber(),
        },
      });

      const updated = await deps.findInvoiceForLifecycle(invoiceId, tx);
      if (!updated) {
        throw invoiceNotFound();
      }
      return mapInvoiceDetailToDto(updated);
    });
  }

  async function cancelInvoice(
    actor: InvoiceActor,
    invoiceId: string,
    input: CancelInvoiceInput,
  ): Promise<InvoiceDetailDto> {
    const preRead = await deps.findInvoiceForLifecycle(invoiceId);
    if (!preRead || preRead.contract.room.property.landlordId !== actor.id) {
      throw invoiceNotFound();
    }

    return deps.runInTransaction(async (tx) => {
      await (deps.lockHoldRoom ?? lockHoldRoom)(tx, preRead.contract.room.id);
      await (deps.lockHoldContract ?? lockHoldContract)(tx, preRead.contractId);
      await deps.lockInvoiceRow(tx, invoiceId);

      const existing = await deps.findInvoiceForLifecycle(invoiceId, tx);
      if (!existing || existing.contract.room.property.landlordId !== actor.id) {
        throw invoiceNotFound();
      }

      if (existing.contractId !== preRead.contractId) {
        throw new ApiError(
          409,
          'INVOICE_CONFLICT',
          'Hóa đơn vừa thay đổi liên kết hợp đồng, vui lòng thử lại',
        );
      }

      assertNotLiquidationInvoice(existing.invoiceType);

      if (existing.paidAmount.toNumber() > 0) {
        throw new ApiError(
          409,
          'INVOICE_HAS_PAYMENTS',
          'Không thể hủy hóa đơn đã phát sinh thanh toán',
        );
      }

      if (
        existing.status !== INVOICE_STATUS.DRAFT &&
        existing.status !== INVOICE_STATUS.ISSUED
      ) {
        throw new ApiError(
          409,
          'INVOICE_NOT_CANCELLABLE',
          'Chỉ có thể hủy hóa đơn đang ở trạng thái nháp hoặc đã phát hành chưa thanh toán',
        );
      }

      if (existing.status === INVOICE_STATUS.ISSUED) {
        const blockingProofs = await deps.countBlockingPaymentProofs(invoiceId, tx);
        if (blockingProofs > 0) {
          throw new ApiError(
            409,
            'INVOICE_HAS_PAYMENTS',
            'Không thể hủy hóa đơn đang có chứng từ thanh toán chờ duyệt hoặc đã xác nhận',
          );
        }
      }

      await deps.markInvoiceCancelled(tx, invoiceId, input.cancelledReason);
      const releasedRepairTicketCount = await deps.releaseRepairTicketsForInvoice(tx, invoiceId);

      if (existing.status === INVOICE_STATUS.ISSUED) {
        const recipients = getTenantAndResidentIds(existing);
        const monthLabel = existing.billingMonth
          ? ` tháng ${formatBillingMonth(existing.billingMonth)}`
          : '';
        await deps.createNotificationsBatch(
          tx,
          recipients.map((recipientId) => ({
            recipientId,
            title: `Hóa đơn${monthLabel} đã bị hủy`,
            eventType: BILLING_NOTIFICATION_EVENT_TYPE.INVOICE_CANCELLED,
            payload: {
              content: `Phòng ${existing.contract.room.roomCode}: ${input.cancelledReason}`,
              actionUrl: `/invoices/${invoiceId}`,
              relatedEntityType: AUDIT_ENTITY_TYPE.INVOICE,
              relatedEntityId: invoiceId,
            },
          })),
        );
      }

      await deps.recordAuditLog(tx, {
        actorId: actor.id,
        entityType: AUDIT_ENTITY_TYPE.INVOICE,
        entityId: invoiceId,
        action: AUDIT_ACTION.INVOICE_CANCELLED,
        oldData: {
          status: existing.status,
        },
        newData: {
          status: INVOICE_STATUS.CANCELLED,
          cancelledReason: input.cancelledReason,
          releasedRepairTicketCount,
        },
      });

      const updated = await deps.findInvoiceForLifecycle(invoiceId, tx);
      if (!updated) {
        throw invoiceNotFound();
      }
      return mapInvoiceDetailToDto(updated);
    });
  }

  async function listInvoices(
    actor: InvoiceActor,
    query: ListInvoicesQuery,
  ): Promise<ListInvoicesResponse> {
    const billingMonthDate = query.billingMonth
      ? parseBillingMonthToDate(query.billingMonth)
      : undefined;
    const { items, totalItems } = await deps.findInvoicesForActor(actor, query, billingMonthDate);

    return {
      items: items.map(mapInvoiceSummaryToDto),
      pagination: {
        page: query.page,
        limit: query.limit,
        totalItems,
        totalPages: totalItems === 0 ? 0 : Math.ceil(totalItems / query.limit),
      },
    };
  }

  async function getInvoiceDetail(
    actor: InvoiceActor,
    invoiceId: string,
  ): Promise<InvoiceDetailDto> {
    const invoice = await deps.findInvoiceForLifecycle(invoiceId);
    if (!invoice) {
      throw invoiceNotFound();
    }

    if (actor.role === 'LANDLORD') {
      if (invoice.contract.room.property.landlordId !== actor.id) {
        throw invoiceNotFound();
      }
      return mapInvoiceDetailToDto(invoice);
    }

    if (invoice.status === INVOICE_STATUS.DRAFT) {
      throw invoiceNotFound();
    }

    const isTenantOrActiveResident =
      invoice.contract.tenantId === actor.id ||
      invoice.contract.contractResidents.some((resident) => resident.userId === actor.id);
    if (!isTenantOrActiveResident) {
      throw invoiceNotFound();
    }

    return mapInvoiceDetailToDto(invoice);
  }

  return {
    recordMeterReading,
    listRoomMeterReadings,
    resolvePreviousValue,
    createInvoice,
    updateDraftInvoice,
    issueInvoice,
    cancelInvoice,
    listInvoices,
    getInvoiceDetail,
  };
}

export const invoiceService = createInvoiceService();
