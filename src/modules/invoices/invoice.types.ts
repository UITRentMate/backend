import type { Prisma } from '@prisma/client';
import type { InvoiceItemType, MeterType } from '../../common/constants/billing.constants';

export interface InvoiceActor {
  id: string;
  role: string;
}

export interface MeterUsageCalculation {
  previousValue: number;
  currentValue: number;
  usage: number;
  unitPrice: number;
  amount: number;
}

export interface WaterEstimateCalculation {
  itemType: InvoiceItemType;
  quantity: number;
  unitPrice: number;
  amount: number;
}

export interface MonthlyRentCalculation {
  itemType: InvoiceItemType;
  daysBilled: number;
  daysInMonth: number;
  amount: number;
}

export interface RecordMeterReadingInput {
  billingMonth: string;
  meterType: MeterType;
  currentValue: number;
}

export interface ListRoomMeterReadingsQuery {
  meterType?: MeterType;
  page: number;
  limit: number;
}

export interface MeterReadingDto {
  id: string;
  invoiceId: string;
  contractId: string;
  billingMonth: string | null;
  meterType: string;
  previousValue: number;
  currentValue: number;
  usage: number;
  unitPrice: number;
  photoUrl: string;
  recordedById: string | null;
  recordedAt: string;
}

export interface RecordMeterReadingResponse {
  meterReading: MeterReadingDto;
  invoiceId: string;
  usage: number;
  amount: number;
}

export interface PaginationMeta {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
}

export interface ListRoomMeterReadingsResponse {
  items: MeterReadingDto[];
  pagination: PaginationMeta;
}

export interface ContractForMeterReading {
  id: string;
  roomId: string;
  tenantId: string;
  status: string;
  electricityRate: Prisma.Decimal;
  waterRate: Prisma.Decimal;
  rentSnapshot: Prisma.Decimal;
  activatedAt: Date | null;
  room: {
    id: string;
    roomCode: string;
    property: {
      id: string;
      landlordId: string;
    };
  };
  handoverRecord: {
    electricityE0: Prisma.Decimal;
    waterW0: Prisma.Decimal;
  } | null;
  contractServiceFees?: Array<{
    id: string;
    feeName: string;
    monthlyAmount: Prisma.Decimal;
  }>;
}

export interface RoomAccessResult {
  id: string;
  activeContractId: string | null;
}

export interface InvoiceItemInput {
  itemType: InvoiceItemType;
  description: string;
  quantity: number;
  unitPrice: number;
  reason?: string | null;
  evidenceUrl?: string | null;
}

export interface CreateMonthlyInvoiceInput {
  invoiceType: 'MONTHLY';
  billingMonth: string;
  dueAt?: Date | null;
  useWaterEstimate?: boolean;
  additionalItems?: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
  }>;
}

export interface CreateAdjustmentInvoiceInput {
  invoiceType: 'ADJUSTMENT';
  adjustsInvoiceId: string;
  reason: string;
  evidenceUrl?: string | null;
  dueAt?: Date | null;
  items: Array<{
    description: string;
    quantity: number;
    unitPrice: number;
  }>;
}

export type CreateInvoiceInput = CreateMonthlyInvoiceInput | CreateAdjustmentInvoiceInput;

export interface UpdateDraftInvoiceInput {
  dueAt?: Date | null;
  items?: InvoiceItemInput[];
}

export interface InvoiceItemDto {
  id: string;
  invoiceId: string;
  itemType: string;
  description: string;
  quantity: number;
  unitPrice: number;
  amount: number;
  reason: string | null;
  evidenceUrl: string | null;
}

export interface InvoiceDto {
  id: string;
  contractId: string;
  adjustsInvoiceId: string | null;
  invoiceType: string;
  billingMonth: string | null;
  status: string;
  baseAmount: number;
  oldDebt: number;
  totalAmount: number;
  paidAmount: number;
  lateFee: number;
  isWaterEstimated: boolean;
  cancelledReason: string | null;
  dueAt: string | null;
  issuedAt: string | null;
  paidAt: string | null;
  createdAt: string;
  updatedAt: string;
  items: InvoiceItemDto[];
  meterReadings: MeterReadingDto[];
}

export interface InvoiceItemRow {
  id: string;
  invoiceId: string;
  itemType: string;
  description: string;
  quantity: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  amount: Prisma.Decimal;
  reason: string | null;
  evidenceUrl: string | null;
}

export interface InvoiceWithDetailsRow {
  id: string;
  contractId: string;
  adjustsInvoiceId: string | null;
  invoiceType: string;
  billingMonth: Date | null;
  status: string;
  baseAmount: Prisma.Decimal;
  oldDebt: Prisma.Decimal;
  totalAmount: Prisma.Decimal;
  paidAmount: Prisma.Decimal;
  lateFee: Prisma.Decimal;
  isWaterEstimated: boolean;
  cancelledReason: string | null;
  dueAt: Date | null;
  issuedAt: Date | null;
  paidAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  items: InvoiceItemRow[];
  meterReadings: MeterReadingWithInvoiceRow[];
  contract?: {
    room: {
      property: {
        landlordId: string;
      };
    };
  };
}

export interface ExistingMeterReadingSnapshot {
  id: string;
  previousValue: Prisma.Decimal;
  currentValue: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  photoUrl: string;
  recordedById: string | null;
}

export interface BillableRepairTicketRow {
  id: string;
  title: string;
  repairCost: Prisma.Decimal | null;
  billedInvoiceId: string | null;
}

export interface MeterReadingWithInvoiceRow {
  id: string;
  invoiceId: string;
  recordedById: string | null;
  meterType: string;
  previousValue: Prisma.Decimal;
  currentValue: Prisma.Decimal;
  unitPrice: Prisma.Decimal;
  photoUrl: string;
  recordedAt: Date;
  invoice: {
    contractId: string;
    billingMonth: Date | null;
  };
}
