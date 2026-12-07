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
