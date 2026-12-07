import { Prisma } from '@prisma/client';

import { AUDIT_ACTION, AUDIT_ENTITY_TYPE } from '../../common/constants/admin-complaint.constants';
import {
  BILLING_NOTIFICATION_EVENT_TYPE,
  INVOICE_STATUS,
  METER_TYPE,
  type MeterType,
} from '../../common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { recordAuditLog } from '../../common/utils/audit-log.util';
import { createNotification } from '../../common/utils/notification.util';
import {
  calculateMeterUsage,
  formatBillingMonth,
  parseBillingMonthToDate,
  roundTo3Decimals,
} from './invoice.calculator';
import { rollbackMeterReadingPhoto, uploadMeterReadingPhoto } from './invoice.cloudinary';
import {
  createDraftMonthlyInvoice,
  findActiveMonthlyInvoiceForMonth,
  findContractForMeterReading,
  findPreviousMeterReading,
  findRoomForMeterReadingAccess,
  findRoomMeterReadings,
  lockContractRow,
  runInInvoiceTransaction,
  upsertMeterReading,
  type InvoiceDbClient,
} from './invoice.repository';
import type {
  ContractForMeterReading,
  InvoiceActor,
  ListRoomMeterReadingsQuery,
  ListRoomMeterReadingsResponse,
  MeterReadingDto,
  MeterReadingWithInvoiceRow,
  RecordMeterReadingInput,
  RecordMeterReadingResponse,
} from './invoice.types';

function contractNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng');
}

function roomNotFound(): ApiError {
  return new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng trọ');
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
    photoUrl: row.photoUrl,
    recordedById: row.recordedById,
    recordedAt: row.recordedAt.toISOString(),
  };
}

function resolveUnitPrice(contract: ContractForMeterReading, meterType: MeterType): number {
  return meterType === METER_TYPE.ELECTRICITY
    ? contract.electricityRate.toNumber()
    : contract.waterRate.toNumber();
}

function resolveHandoverBaseline(contract: ContractForMeterReading, meterType: MeterType): number {
  if (!contract.handoverRecord) {
    return 0;
  }
  return meterType === METER_TYPE.ELECTRICITY
    ? contract.handoverRecord.electricityE0.toNumber()
    : contract.handoverRecord.waterW0.toNumber();
}

async function resolvePreviousValue(
  contract: ContractForMeterReading,
  meterType: MeterType,
  billingMonthDate: Date,
  client?: InvoiceDbClient,
): Promise<number> {
  const prevReading = await findPreviousMeterReading(
    contract.id,
    meterType,
    billingMonthDate,
    client,
  );
  if (prevReading) {
    return prevReading.currentValue.toNumber();
  }
  return resolveHandoverBaseline(contract, meterType);
}

function assertContractActiveAndInvoiceEditable(
  contract: ContractForMeterReading | null,
  existingInvoice: { id: string; status: string } | null,
): ContractForMeterReading {
  if (!contract) {
    throw contractNotFound();
  }

  if (contract.status !== CONTRACT_STATUS.ACTIVE) {
    throw new ApiError(
      409,
      'INVALID_CONTRACT_STATUS',
      'Chỉ có thể ghi nhận chỉ số đồng hồ cho hợp đồng đang có hiệu lực',
    );
  }

  if (existingInvoice && existingInvoice.status !== INVOICE_STATUS.DRAFT) {
    throw new ApiError(
      409,
      'INVOICE_ALREADY_ISSUED',
      'Hóa đơn tháng này đã được phát hành, không thể cập nhật chỉ số đồng hồ',
    );
  }

  return contract;
}

export interface InvoiceServiceDeps {
  runInTransaction: typeof runInInvoiceTransaction;
  lockContractRow: typeof lockContractRow;
  findContractForMeterReading: typeof findContractForMeterReading;
  findRoomForMeterReadingAccess: typeof findRoomForMeterReadingAccess;
  findPreviousMeterReading: typeof findPreviousMeterReading;
  findActiveMonthlyInvoiceForMonth: typeof findActiveMonthlyInvoiceForMonth;
  createDraftMonthlyInvoice: typeof createDraftMonthlyInvoice;
  upsertMeterReading: typeof upsertMeterReading;
  findRoomMeterReadings: typeof findRoomMeterReadings;
  uploadPhoto: typeof uploadMeterReadingPhoto;
  rollbackPhoto: typeof rollbackMeterReadingPhoto;
  recordAuditLog: typeof recordAuditLog;
  createNotification: typeof createNotification;
}

const defaultDeps: InvoiceServiceDeps = {
  runInTransaction: runInInvoiceTransaction,
  lockContractRow,
  findContractForMeterReading,
  findRoomForMeterReadingAccess,
  findPreviousMeterReading,
  findActiveMonthlyInvoiceForMonth,
  createDraftMonthlyInvoice,
  upsertMeterReading,
  findRoomMeterReadings,
  uploadPhoto: uploadMeterReadingPhoto,
  rollbackPhoto: rollbackMeterReadingPhoto,
  recordAuditLog,
  createNotification,
};

export function createInvoiceService(deps: InvoiceServiceDeps = defaultDeps) {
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

    const existingInvoice = await deps.findActiveMonthlyInvoiceForMonth(
      contract.id,
      billingMonthDate,
    );
    assertContractActiveAndInvoiceEditable(contract, existingInvoice);

    const prevReading = await deps.findPreviousMeterReading(
      contract.id,
      input.meterType,
      billingMonthDate,
    );
    const previousValue = prevReading
      ? prevReading.currentValue.toNumber()
      : resolveHandoverBaseline(contract, input.meterType);
    const unitPrice = resolveUnitPrice(contract, input.meterType);

    calculateMeterUsage(previousValue, input.currentValue, unitPrice);
  }

  async function recordMeterReading(
    actor: InvoiceActor,
    contractId: string,
    input: RecordMeterReadingInput,
    photoBuffer: Buffer,
  ): Promise<RecordMeterReadingResponse> {
    const billingMonthDate = parseBillingMonthToDate(input.billingMonth);

    await validateAndComputeBeforeUpload(actor, contractId, input, billingMonthDate);

    const uploaded = await deps.uploadPhoto(contractId, photoBuffer);

    try {
      return await deps.runInTransaction(async (tx) => {
        await deps.lockContractRow(tx, contractId);

        const contract = await deps.findContractForMeterReading(contractId, actor, tx);
        const existingInvoice = await deps.findActiveMonthlyInvoiceForMonth(
          contractId,
          billingMonthDate,
          tx,
        );
        const validContract = assertContractActiveAndInvoiceEditable(contract, existingInvoice);

        const prevReading = await deps.findPreviousMeterReading(
          validContract.id,
          input.meterType,
          billingMonthDate,
          tx,
        );
        const previousValue = prevReading
          ? prevReading.currentValue.toNumber()
          : resolveHandoverBaseline(validContract, input.meterType);
        const unitPrice = resolveUnitPrice(validContract, input.meterType);
        const usageCalc = calculateMeterUsage(previousValue, input.currentValue, unitPrice);

        const invoice =
          existingInvoice ??
          (await deps.createDraftMonthlyInvoice(tx, validContract.id, billingMonthDate));

        const now = new Date();
        const savedReading = await deps.upsertMeterReading(tx, {
          invoiceId: invoice.id,
          recordedById: actor.id,
          meterType: input.meterType,
          previousValue: new Prisma.Decimal(usageCalc.previousValue.toFixed(3)),
          currentValue: new Prisma.Decimal(usageCalc.currentValue.toFixed(3)),
          unitPrice: new Prisma.Decimal(usageCalc.unitPrice.toFixed(2)),
          photoUrl: uploaded.secureUrl,
          recordedAt: now,
        });

        await deps.recordAuditLog(tx, {
          actorId: actor.id,
          entityType: AUDIT_ENTITY_TYPE.METER_READING,
          entityId: savedReading.id,
          action: AUDIT_ACTION.METER_READING_RECORDED,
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
            photoUrl: uploaded.secureUrl,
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
                ? `/contracts/${validContract.id}/invoices/${invoice.id}`
                : `/landlord/contracts/${validContract.id}/invoices/${invoice.id}`,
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
      await deps.rollbackPhoto(uploaded.publicId);
      throw error;
    }
  }

  async function listRoomMeterReadings(
    actor: InvoiceActor,
    roomId: string,
    query: ListRoomMeterReadingsQuery,
  ): Promise<ListRoomMeterReadingsResponse> {
    const room = await deps.findRoomForMeterReadingAccess(roomId, actor);
    if (!room) {
      throw roomNotFound();
    }

    const { items, totalItems } = await deps.findRoomMeterReadings(roomId, query);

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

  return {
    recordMeterReading,
    listRoomMeterReadings,
    resolvePreviousValue,
  };
}

export const invoiceService = createInvoiceService();
