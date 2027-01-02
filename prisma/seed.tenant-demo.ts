import {
  COMPLAINT_REASON_CODE,
  COMPLAINT_STATUS,
} from '../src/common/constants/admin-complaint.constants';
import {
  INVOICE_ITEM_TYPE,
  INVOICE_STATUS,
  INVOICE_TYPE,
  METER_TYPE,
  PAYMENT_PROOF_STATUS,
} from '../src/common/constants/billing.constants';
import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
} from '../src/common/constants/chat.constants';
import {
  LIQUIDATION_STATUS,
  LIQUIDATION_TARGET_ROOM_STATUS,
  TERMINATION_NOTICE_STATUS,
} from '../src/common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  DEPOSIT_RECEIPT_STATUS,
  NOTIFICATION_EVENT_TYPE,
  REPAIR_ATTACHMENT_STAGE,
  REPAIR_COST_BEARER,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
  RESIDENT_INVITATION_STATUS,
} from '../src/common/constants/phase3-status';
import {
  COOKING_FREQUENCY,
  NOISE_LEVEL,
  PREFERRED_GENDER,
  ROOMMATE_CONNECTION_STATUS,
  ROOMMATE_GENDER,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
} from '../src/common/constants/roommate.constants';
import { assertPiiKeysConfigured } from '../src/common/utils/pii-crypto.util';
import { prisma } from '../src/infrastructure/database/prisma';
import { shiftCalendarDate } from '../src/modules/admin-dashboard/admin-dashboard.helpers';
import { parseBillingMonthToDate } from '../src/modules/invoices/invoice.calculator';
import { VIEWING_SOURCE, VIEWING_STATUS } from '../src/modules/viewing-appointments/viewing-appointment.types';
import { EXTRA_ROOM_IDS } from './seed.catalog';
import {
  SEED_IDS,
  buildPlaceholderImageUrl,
  buildSeedIdCardUpdate,
  type SeedDates,
} from './seed.helpers';

const DAY_MS = 24 * 60 * 60 * 1000;
const tid = (prefix: string, seq: number): string =>
  `${prefix}-0000-4000-8000-${String(seq).padStart(12, '0')}`;

const DEMO_IDS = {
  viewings: {
    pending: tid('50000000', 1),
    pendingSlot: tid('50000000', 2),
    confirmed: tid('50000000', 3),
    confirmedSlot: tid('50000000', 4),
    completed: tid('50000000', 5),
    completedSlot: tid('50000000', 6),
    cancelled: tid('50000000', 7),
    cancelledSlot: tid('50000000', 8),
  },
  rentalRequests: {
    pending: tid('51000000', 1),
    rejected: tid('51000000', 2),
    cancelled: tid('51000000', 3),
  },
  contracts: {
    pendingConfirm: tid('52000000', 1),
    awaitingDeposit: tid('52000000', 2),
    terminatedRefunded: tid('52000000', 3),
  },
  contractFees: {
    c7Trash: tid('53000000', 1),
    c7Wifi: tid('53000000', 2),
    c8Trash: tid('53000000', 3),
    c9Wifi: tid('53000000', 4),
  },
  handovers: {
    c9: tid('54000000', 1),
  },
  depositReceipts: {
    c1Confirmed: tid('55000000', 1),
    c8Rejected: tid('55000000', 2),
    c8Pending: tid('55000000', 3),
  },
  residentInvitations: {
    toTenant1: tid('56000000', 1),
  },
  invoices: {
    prevOverdue: tid('57000000', 1),
    prev2Paid: tid('57000000', 2),
    adjustmentIssued: tid('57000000', 3),
    c9LiquidationPaid: tid('57000000', 4),
  },
  invoiceItems: {
    p1Rent: tid('58000000', 1),
    p1Elec: tid('58000000', 2),
    p1Water: tid('58000000', 3),
    p1Wifi: tid('58000000', 4),
    p2Rent: tid('58000000', 5),
    p2Elec: tid('58000000', 6),
    p2Water: tid('58000000', 7),
    p2Trash: tid('58000000', 8),
    adjFee: tid('58000000', 9),
    liqProrated: tid('58000000', 10),
    liqElec: tid('58000000', 11),
  },
  meterReadings: {
    p1Elec: tid('59000000', 1),
    p1Water: tid('59000000', 2),
    p2Elec: tid('59000000', 3),
    p2Water: tid('59000000', 4),
  },
  paymentProofs: {
    p1Rejected: tid('60000000', 1),
    p1Pending: tid('60000000', 2),
    p2Confirmed: tid('60000000', 3),
  },
  terminations: {
    c9Completed: tid('61000000', 1),
  },
  liquidations: {
    c9Confirmed: tid('61000000', 2),
  },
  repairTickets: {
    inProgress: tid('62000000', 1),
    awaitingConfirm: tid('62000000', 2),
  },
  repairAttachments: {
    inProgressInit: tid('62000000', 11),
    awaitingInit: tid('62000000', 12),
    awaitingDone: tid('62000000', 13),
  },
  complaints: {
    needMoreInfo: tid('63000000', 1),
    resolved: tid('63000000', 2),
  },
  roommate: {
    profileTenant2: tid('64000000', 1),
    connT3ToT1Pending: tid('64000000', 2),
  },
  conversations: {
    roomInquiryA202: tid('65000000', 1),
    inqMsg1: tid('65000000', 2),
    inqMsg2: tid('65000000', 3),
  },
  notifications: {
    viewingConfirmed: tid('66000000', 1),
    invoiceIssued: tid('66000000', 2),
    invoiceOverdue: tid('66000000', 3),
    repairCompleted: tid('66000000', 4),
    residentInvited: tid('66000000', 5),
    roommateIncoming: tid('66000000', 6),
  },
  ai: {
    convTenant1: tid('67000000', 1),
    msg1: tid('67000000', 2),
    msg2: tid('67000000', 3),
    msg3: tid('67000000', 4),
    msg4: tid('67000000', 5),
  },
} as const;

function getPreviousMonth(billingMonth: string): string {
  const [yRaw, mRaw] = billingMonth.split('-');
  const y = Number(yRaw);
  const m = Number(mRaw);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

async function seedTenantProfilesForCt01(): Promise<void> {
  assertPiiKeysConfigured();

  const profiles = [
    {
      id: SEED_IDS.users.tenant1,
      dateOfBirth: new Date('2004-05-14T00:00:00.000Z'),
      address: '24 Nguyễn Ái Quốc, P. Tân Tiến, TP. Biên Hòa, Đồng Nai',
      idCardNumber: '075204008812',
      idCardIssuedDate: new Date('2021-08-20T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
    },
    {
      id: SEED_IDS.users.tenant4,
      dateOfBirth: new Date('2004-11-02T00:00:00.000Z'),
      address: '18 Đại lộ Bình Dương, P. Phú Hòa, TP. Thủ Dầu Một, Bình Dương',
      idCardNumber: '074204005591',
      idCardIssuedDate: new Date('2021-12-10T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
    },
  ];
  for (const p of profiles) {
    const existing = await prisma.user.findUnique({
      where: { id: p.id },
      select: {
        id: true,
        idCardNumber: true,
        idCardNumberHash: true,
        idCardIssuedDate: true,
        idCardIssuedPlace: true,
        dateOfBirth: true,
        address: true,
      },
    });
    if (!existing) continue;
    const idCardData = buildSeedIdCardUpdate(existing, p.idCardNumber);
    const updateData = {
      ...(existing.dateOfBirth ? {} : { dateOfBirth: p.dateOfBirth }),
      ...(existing.address ? {} : { address: p.address }),
      ...idCardData,
      ...(existing.idCardIssuedDate ? {} : { idCardIssuedDate: p.idCardIssuedDate }),
      ...(existing.idCardIssuedPlace ? {} : { idCardIssuedPlace: p.idCardIssuedPlace }),
    };
    if (Object.keys(updateData).length === 0) continue;
    await prisma.user.update({
      where: { id: p.id },
      data: updateData,
    });
  }
}

async function seedTenant1ViewingsAndRequests(dates: SeedDates): Promise<void> {
  const appointments = [
    {
      id: DEMO_IDS.viewings.pending,
      slotId: DEMO_IDS.viewings.pendingSlot,
      roomId: EXTRA_ROOM_IDS.b202,
      status: VIEWING_STATUS.PENDING,
      startAt: dates.vietnamDateTime(dates.tomorrowDate, '14:00'),
      isSelected: false,
      note: 'Em muốn xem ánh sáng phòng B202 và khu vực để xe.',
      cancellationReason: null,
    },
    {
      id: DEMO_IDS.viewings.confirmed,
      slotId: DEMO_IDS.viewings.confirmedSlot,
      roomId: SEED_IDS.rooms.a203,
      status: VIEWING_STATUS.CONFIRMED,
      startAt: dates.vietnamDateTime(dates.todayDate, '16:30'),
      isSelected: true,
      note: 'Đã hẹn chủ trọ xem trực tiếp phòng góc A203.',
      cancellationReason: null,
    },
    {
      id: DEMO_IDS.viewings.completed,
      slotId: DEMO_IDS.viewings.completedSlot,
      roomId: SEED_IDS.rooms.a101,
      status: VIEWING_STATUS.COMPLETED,
      startAt: new Date(dates.now.getTime() - 65 * DAY_MS),
      isSelected: true,
      note: 'Đã đi xem và chốt thuê phòng A101.',
      cancellationReason: null,
    },
    {
      id: DEMO_IDS.viewings.cancelled,
      slotId: DEMO_IDS.viewings.cancelledSlot,
      roomId: EXTRA_ROOM_IDS.e101,
      status: VIEWING_STATUS.CANCELLED,
      startAt: new Date(dates.now.getTime() - 10 * DAY_MS),
      isSelected: false,
      note: 'Hẹn xem thử khu Bình Thạnh.',
      cancellationReason: 'Trùng lịch học đột xuất nên em xin hủy lịch hẹn.',
    },
  ];

  for (const appt of appointments) {
    await prisma.viewingAppointment.upsert({
      where: { id: appt.id },
      update: {},
      create: {
        id: appt.id,
        roomId: appt.roomId,
        tenantId: SEED_IDS.users.tenant1,
        source: VIEWING_SOURCE.INTERNAL,
        contactPhone: '0901000004',
        status: appt.status,
        note: appt.note,
        cancellationReason: appt.cancellationReason,
      },
    });
    await prisma.viewingTimeOption.upsert({
      where: { id: appt.slotId },
      update: { startAt: appt.startAt, isSelected: appt.isSelected },
      create: {
        id: appt.slotId,
        appointmentId: appt.id,
        proposedBy: SEED_IDS.users.tenant1,
        startAt: appt.startAt,
        isSelected: appt.isSelected,
      },
    });
    if (appt.isSelected) {
      await prisma.viewingAppointment.update({
        where: { id: appt.id },
        data: { selectedSlotId: appt.slotId },
      });
    }
  }

  const requests = [
    {
      id: DEMO_IDS.rentalRequests.pending,
      roomId: EXTRA_ROOM_IDS.b202,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 14)),
      durationMonths: 12,
      message: 'Em muốn gửi yêu cầu thuê dự phòng phòng B202 cho em trai sắp nhập học.',
      status: 'PENDING',
      rejectionReason: null,
      reviewedAt: null,
    },
    {
      id: DEMO_IDS.rentalRequests.rejected,
      roomId: EXTRA_ROOM_IDS.d201,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -20)),
      durationMonths: 6,
      message: 'Em xin thuê phòng D201 trong 6 tháng.',
      status: 'REJECTED',
      rejectionReason: 'Chủ trọ ưu tiên hợp đồng tối thiểu 12 tháng cho căn studio này.',
      reviewedAt: new Date(dates.now.getTime() - 19 * DAY_MS),
    },
    {
      id: DEMO_IDS.rentalRequests.cancelled,
      roomId: EXTRA_ROOM_IDS.f101,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -15)),
      durationMonths: 12,
      message: 'Xin giữ phòng F101 khu Gò Vấp.',
      status: 'CANCELLED',
      rejectionReason: null,
      reviewedAt: new Date(dates.now.getTime() - 14 * DAY_MS),
    },
  ];

  for (const req of requests) {
    const exists = await prisma.rentalRequest.findUnique({ where: { id: req.id }, select: { id: true } });
    if (exists) continue;
    await prisma.rentalRequest.create({
      data: {
        ...req,
        tenantId: SEED_IDS.users.tenant1,
      },
    });
  }
}

async function seedTenant1ContractsResidentsDeposits(dates: SeedDates): Promise<void> {
  // 1. Hợp đồng chờ người thuê xác nhận điều khoản (A302)
  await prisma.contract.upsert({
    where: { id: DEMO_IDS.contracts.pendingConfirm },
    update: {},
    create: {
      id: DEMO_IDS.contracts.pendingConfirm,
      roomId: EXTRA_ROOM_IDS.a302,
      tenantId: SEED_IDS.users.tenant1,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 7)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 372)),
      status: CONTRACT_STATUS.PENDING_TENANT_CONFIRMATION,
      rentSnapshot: 3600000,
      depositSnapshot: 3600000,
      electricityRate: 3800,
      waterRate: 18000,
      holdExpiresAt: new Date(dates.now.getTime() + 2 * DAY_MS),
    },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_IDS.contractFees.c7Trash },
    update: {},
    create: { id: DEMO_IDS.contractFees.c7Trash, contractId: DEMO_IDS.contracts.pendingConfirm, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000 },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_IDS.contractFees.c7Wifi },
    update: {},
    create: { id: DEMO_IDS.contractFees.c7Wifi, contractId: DEMO_IDS.contracts.pendingConfirm, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000 },
  });

  // 2. Hợp đồng chờ nộp/duyệt cọc (D301)
  await prisma.contract.upsert({
    where: { id: DEMO_IDS.contracts.awaitingDeposit },
    update: {},
    create: {
      id: DEMO_IDS.contracts.awaitingDeposit,
      roomId: EXTRA_ROOM_IDS.d301,
      tenantId: SEED_IDS.users.tenant1,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 10)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 375)),
      status: CONTRACT_STATUS.AWAITING_DEPOSIT,
      rentSnapshot: 4100000,
      depositSnapshot: 4100000,
      electricityRate: 3800,
      waterRate: 18000,
      acceptedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
      depositDeadlineAt: new Date(dates.now.getTime() + 2 * DAY_MS),
    },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_IDS.contractFees.c8Trash },
    update: {},
    create: { id: DEMO_IDS.contractFees.c8Trash, contractId: DEMO_IDS.contracts.awaitingDeposit, feeName: 'Phí rác & vệ sinh', monthlyAmount: 60000 },
  });

  // 3. Hợp đồng cũ đã thanh lý và hoàn cọc đầy đủ (C101)
  await prisma.contract.upsert({
    where: { id: DEMO_IDS.contracts.terminatedRefunded },
    update: {},
    create: {
      id: DEMO_IDS.contracts.terminatedRefunded,
      roomId: SEED_IDS.rooms.c101,
      tenantId: SEED_IDS.users.tenant1,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -395)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -70)),
      status: CONTRACT_STATUS.TERMINATED,
      rentSnapshot: 3900000,
      depositSnapshot: 3900000,
      electricityRate: 3800,
      waterRate: 18000,
      acceptedAt: new Date(dates.now.getTime() - 396 * DAY_MS),
      activatedAt: new Date(dates.now.getTime() - 395 * DAY_MS),
    },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_IDS.contractFees.c9Wifi },
    update: {},
    create: { id: DEMO_IDS.contractFees.c9Wifi, contractId: DEMO_IDS.contracts.terminatedRefunded, feeName: 'Wi-Fi chung', monthlyAmount: 100000 },
  });
  await prisma.handoverRecord.upsert({
    where: { contractId: DEMO_IDS.contracts.terminatedRefunded },
    update: {},
    create: {
      id: DEMO_IDS.handovers.c9,
      contractId: DEMO_IDS.contracts.terminatedRefunded,
      electricityE0: 210,
      waterW0: 12,
      electricPhotoUrl: buildPlaceholderImageUrl('E0 C101'),
      waterPhotoUrl: buildPlaceholderImageUrl('W0 C101'),
    },
  });

  // Biên nhận cọc: c1 (đã duyệt), c8 (1 bị từ chối + 1 chờ duyệt)
  await prisma.depositReceipt.upsert({
    where: { id: DEMO_IDS.depositReceipts.c1Confirmed },
    update: {},
    create: {
      id: DEMO_IDS.depositReceipts.c1Confirmed,
      contractId: SEED_IDS.contracts.c1Active,
      amount: 3800000,
      proofUrl: buildPlaceholderImageUrl('Coc da duyet A101'),
      status: DEPOSIT_RECEIPT_STATUS.CONFIRMED,
      submittedAt: new Date(dates.now.getTime() - 61 * DAY_MS),
      confirmedById: SEED_IDS.users.landlord1,
      confirmedAt: new Date(dates.now.getTime() - 60 * DAY_MS),
    },
  });
  await prisma.depositReceipt.upsert({
    where: { id: DEMO_IDS.depositReceipts.c8Rejected },
    update: {},
    create: {
      id: DEMO_IDS.depositReceipts.c8Rejected,
      contractId: DEMO_IDS.contracts.awaitingDeposit,
      amount: 4100000,
      proofUrl: buildPlaceholderImageUrl('Bien nhan mo D301'),
      status: DEPOSIT_RECEIPT_STATUS.REJECTED,
      submittedAt: new Date(dates.now.getTime() - 18 * 60 * 60 * 1000),
      confirmedById: SEED_IDS.users.landlord1,
      confirmedAt: new Date(dates.now.getTime() - 16 * 60 * 60 * 1000),
      rejectionReason: 'Ảnh chụp bị cắt mất mã giao dịch ngân hàng, vui lòng tải lại ảnh rõ nét.',
    },
  });
  await prisma.depositReceipt.upsert({
    where: { id: DEMO_IDS.depositReceipts.c8Pending },
    update: {},
    create: {
      id: DEMO_IDS.depositReceipts.c8Pending,
      contractId: DEMO_IDS.contracts.awaitingDeposit,
      amount: 4100000,
      proofUrl: buildPlaceholderImageUrl('Bien nhan coc D301'),
      status: DEPOSIT_RECEIPT_STATUS.PENDING,
      submittedAt: new Date(dates.now.getTime() - 3 * 60 * 60 * 1000),
    },
  });

  // Người ở cùng trên hợp đồng c1Active (2/2) + lời mời đến cho tenant1 trên c2Active
  await prisma.contractResident.upsert({
    where: {
      contractId_userId: {
        contractId: SEED_IDS.contracts.c1Active,
        userId: SEED_IDS.users.tenant4,
      },
    },
    update: { leftAt: null },
    create: {
      contractId: SEED_IDS.contracts.c1Active,
      userId: SEED_IDS.users.tenant4,
      joinedAt: new Date(dates.now.getTime() - 50 * DAY_MS),
    },
  });
  await prisma.residentInvitation.upsert({
    where: { id: DEMO_IDS.residentInvitations.toTenant1 },
    update: {},
    create: {
      id: DEMO_IDS.residentInvitations.toTenant1,
      contractId: SEED_IDS.contracts.c2Active,
      invitedUserId: SEED_IDS.users.tenant1,
      invitedById: SEED_IDS.users.tenant2,
      status: RESIDENT_INVITATION_STATUS.PENDING,
      expiresAt: new Date(dates.now.getTime() + 5 * DAY_MS),
    },
  });
}

async function seedTenant1InvoicesAndLiquidation(dates: SeedDates): Promise<void> {
  const prev2MonthStr = getPreviousMonth(dates.prevBillingMonth);
  const prev2MonthDate = parseBillingMonthToDate(prev2MonthStr);

  // Tháng trước (PARTIALLY_PAID + quá hạn + 1 proof REJECTED + 1 PENDING)
  await prisma.invoice.upsert({
    where: { id: DEMO_IDS.invoices.prevOverdue },
    update: {},
    create: {
      id: DEMO_IDS.invoices.prevOverdue,
      contractId: SEED_IDS.contracts.c1Active,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth: dates.prevBillingMonthDate,
      status: INVOICE_STATUS.PARTIALLY_PAID,
      baseAmount: 4328000,
      totalAmount: 4328000,
      paidAmount: 2000000,
      lateFee: 200000,
      issuedAt: new Date(dates.now.getTime() - 32 * DAY_MS),
      dueAt: new Date(dates.now.getTime() - 4 * DAY_MS),
    },
  });
  for (const item of [
    { id: DEMO_IDS.invoiceItems.p1Rent, itemType: INVOICE_ITEM_TYPE.RENT, description: `Tiền phòng tháng ${dates.prevBillingMonth}`, quantity: 1, unitPrice: 3800000, amount: 3800000 },
    { id: DEMO_IDS.invoiceItems.p1Elec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (90 kWh)', quantity: 90, unitPrice: 3800, amount: 342000 },
    { id: DEMO_IDS.invoiceItems.p1Water, itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước (4.8 m³)', quantity: 4.8, unitPrice: 18000, amount: 86000 },
    { id: DEMO_IDS.invoiceItems.p1Wifi, itemType: INVOICE_ITEM_TYPE.SERVICE_FEE, description: 'Wi-Fi tốc độ cao', quantity: 1, unitPrice: 100000, amount: 100000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_IDS.invoices.prevOverdue },
    });
  }
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_IDS.invoices.prevOverdue, meterType: METER_TYPE.ELECTRICITY } },
    update: {},
    create: {
      id: DEMO_IDS.meterReadings.p1Elec,
      invoiceId: DEMO_IDS.invoices.prevOverdue,
      recordedById: SEED_IDS.users.landlord1,
      meterType: METER_TYPE.ELECTRICITY,
      previousValue: 1110,
      currentValue: 1200,
      unitPrice: 3800,
      photoUrl: buildPlaceholderImageUrl(`Elec A101 ${dates.prevBillingMonth}`),
      recordedAt: new Date(dates.now.getTime() - 33 * DAY_MS),
    },
  });
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_IDS.invoices.prevOverdue, meterType: METER_TYPE.WATER } },
    update: {},
    create: {
      id: DEMO_IDS.meterReadings.p1Water,
      invoiceId: DEMO_IDS.invoices.prevOverdue,
      recordedById: SEED_IDS.users.tenant1,
      meterType: METER_TYPE.WATER,
      previousValue: 35.2,
      currentValue: 40,
      unitPrice: 18000,
      photoUrl: buildPlaceholderImageUrl(`Water A101 ${dates.prevBillingMonth}`),
      recordedAt: new Date(dates.now.getTime() - 33 * DAY_MS),
    },
  });
  await prisma.invoicePaymentProof.upsert({
    where: { id: DEMO_IDS.paymentProofs.p1Rejected },
    update: {},
    create: {
      id: DEMO_IDS.paymentProofs.p1Rejected,
      invoiceId: DEMO_IDS.invoices.prevOverdue,
      submittedById: SEED_IDS.users.tenant1,
      amountReported: 2328000,
      proofUrl: buildPlaceholderImageUrl('Bill mo A101'),
      status: PAYMENT_PROOF_STATUS.REJECTED,
      confirmedById: SEED_IDS.users.landlord1,
      submittedAt: new Date(dates.now.getTime() - 5 * DAY_MS),
      reviewedAt: new Date(dates.now.getTime() - 4 * DAY_MS),
      rejectionReason: 'Không thấy tên người nhận và thời gian chuyển khoản.',
    },
  });
  await prisma.invoicePaymentProof.upsert({
    where: { id: DEMO_IDS.paymentProofs.p1Pending },
    update: {},
    create: {
      id: DEMO_IDS.paymentProofs.p1Pending,
      invoiceId: DEMO_IDS.invoices.prevOverdue,
      submittedById: SEED_IDS.users.tenant1,
      amountReported: 2528000,
      proofUrl: buildPlaceholderImageUrl('Bill bo sung A101'),
      status: PAYMENT_PROOF_STATUS.PENDING,
      submittedAt: new Date(dates.now.getTime() - 2 * 60 * 60 * 1000),
    },
  });

  // 2 tháng trước (PAID đầy đủ — lịch sử thanh toán nhiều tháng)
  await prisma.invoice.upsert({
    where: { id: DEMO_IDS.invoices.prev2Paid },
    update: {},
    create: {
      id: DEMO_IDS.invoices.prev2Paid,
      contractId: SEED_IDS.contracts.c1Active,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth: prev2MonthDate,
      status: INVOICE_STATUS.PAID,
      baseAmount: 4236000,
      totalAmount: 4236000,
      paidAmount: 4236000,
      issuedAt: new Date(dates.now.getTime() - 58 * DAY_MS),
      dueAt: new Date(dates.now.getTime() - 51 * DAY_MS),
      paidAt: new Date(dates.now.getTime() - 54 * DAY_MS),
    },
  });
  for (const item of [
    { id: DEMO_IDS.invoiceItems.p2Rent, itemType: INVOICE_ITEM_TYPE.RENT, description: `Tiền phòng tháng ${prev2MonthStr}`, quantity: 1, unitPrice: 3800000, amount: 3800000 },
    { id: DEMO_IDS.invoiceItems.p2Elec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (80 kWh)', quantity: 80, unitPrice: 3800, amount: 304000 },
    { id: DEMO_IDS.invoiceItems.p2Water, itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước (4.5 m³)', quantity: 4.5, unitPrice: 18000, amount: 81000 },
    { id: DEMO_IDS.invoiceItems.p2Trash, itemType: INVOICE_ITEM_TYPE.SERVICE_FEE, description: 'Phí rác sinh hoạt', quantity: 1, unitPrice: 51000, amount: 51000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_IDS.invoices.prev2Paid },
    });
  }
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_IDS.invoices.prev2Paid, meterType: METER_TYPE.ELECTRICITY } },
    update: {},
    create: {
      id: DEMO_IDS.meterReadings.p2Elec,
      invoiceId: DEMO_IDS.invoices.prev2Paid,
      recordedById: SEED_IDS.users.landlord1,
      meterType: METER_TYPE.ELECTRICITY,
      previousValue: 1030,
      currentValue: 1110,
      unitPrice: 3800,
      photoUrl: null,
      recordedAt: new Date(dates.now.getTime() - 59 * DAY_MS),
    },
  });
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_IDS.invoices.prev2Paid, meterType: METER_TYPE.WATER } },
    update: {},
    create: {
      id: DEMO_IDS.meterReadings.p2Water,
      invoiceId: DEMO_IDS.invoices.prev2Paid,
      recordedById: SEED_IDS.users.tenant1,
      meterType: METER_TYPE.WATER,
      previousValue: 30.7,
      currentValue: 35.2,
      unitPrice: 18000,
      photoUrl: null,
      recordedAt: new Date(dates.now.getTime() - 59 * DAY_MS),
    },
  });
  await prisma.invoicePaymentProof.upsert({
    where: { id: DEMO_IDS.paymentProofs.p2Confirmed },
    update: {},
    create: {
      id: DEMO_IDS.paymentProofs.p2Confirmed,
      invoiceId: DEMO_IDS.invoices.prev2Paid,
      submittedById: SEED_IDS.users.tenant1,
      amountReported: 4236000,
      confirmedAmount: 4236000,
      proofUrl: buildPlaceholderImageUrl(`Bill da duyet ${prev2MonthStr}`),
      status: PAYMENT_PROOF_STATUS.CONFIRMED,
      confirmedById: SEED_IDS.users.landlord1,
      submittedAt: new Date(dates.now.getTime() - 55 * DAY_MS),
      reviewedAt: new Date(dates.now.getTime() - 54 * DAY_MS),
    },
  });

  // Hóa đơn ADJUSTMENT đang ISSUED (chưa thanh toán, hạn +6 ngày -> demo bấm Nộp biên nhận!)
  await prisma.invoice.upsert({
    where: { id: DEMO_IDS.invoices.adjustmentIssued },
    update: {},
    create: {
      id: DEMO_IDS.invoices.adjustmentIssued,
      contractId: SEED_IDS.contracts.c1Active,
      adjustsInvoiceId: SEED_IDS.invoices.inv1Paid,
      invoiceType: INVOICE_TYPE.ADJUSTMENT,
      billingMonth: dates.currentBillingMonthDate,
      status: INVOICE_STATUS.ISSUED,
      baseAmount: 250000,
      totalAmount: 250000,
      paidAmount: 0,
      issuedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
      dueAt: new Date(dates.now.getTime() + 6 * DAY_MS),
    },
  });
  await prisma.invoiceItem.upsert({
    where: { id: DEMO_IDS.invoiceItems.adjFee },
    update: {},
    create: {
      id: DEMO_IDS.invoiceItems.adjFee,
      invoiceId: DEMO_IDS.invoices.adjustmentIssued,
      itemType: INVOICE_ITEM_TYPE.ADJUSTMENT,
      description: 'Phụ thu thêm 1 thẻ từ hầm xe & chi phí làm chìa khóa dự phòng',
      quantity: 1,
      unitPrice: 250000,
      amount: 250000,
      reason: 'Điều chỉnh bổ sung chi phí ngoài kỳ sau khi cấp thêm thẻ xe.',
    },
  });

  // Hóa đơn thanh lý + Thông báo trả phòng + Bảng thanh lý hoàn cọc cho c9TerminatedRefunded
  await prisma.terminationNotice.upsert({
    where: { id: DEMO_IDS.terminations.c9Completed },
    update: {},
    create: {
      id: DEMO_IDS.terminations.c9Completed,
      contractId: DEMO_IDS.contracts.terminatedRefunded,
      requestedById: SEED_IDS.users.tenant1,
      noticeDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -105)),
      plannedMoveout: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -70)),
      reason: 'Chuyển sang ở gần cơ sở học tập tại Quận 3.',
      isShortNotice: false,
      status: TERMINATION_NOTICE_STATUS.COMPLETED,
    },
  });
  await prisma.invoice.upsert({
    where: { id: DEMO_IDS.invoices.c9LiquidationPaid },
    update: {},
    create: {
      id: DEMO_IDS.invoices.c9LiquidationPaid,
      contractId: DEMO_IDS.contracts.terminatedRefunded,
      invoiceType: INVOICE_TYPE.LIQUIDATION,
      billingMonth: prev2MonthDate,
      status: INVOICE_STATUS.PAID,
      baseAmount: 1450000,
      totalAmount: 0,
      paidAmount: 0,
      issuedAt: new Date(dates.now.getTime() - 69 * DAY_MS),
      paidAt: new Date(dates.now.getTime() - 67 * DAY_MS),
    },
  });
  for (const item of [
    { id: DEMO_IDS.invoiceItems.liqProrated, itemType: INVOICE_ITEM_TYPE.PRORATED_RENT, description: 'Tiền phòng 10 ngày cuối trước bàn giao', quantity: 10, unitPrice: 130000, amount: 1300000 },
    { id: DEMO_IDS.invoiceItems.liqElec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện chốt công tơ trả phòng', quantity: 39.5, unitPrice: 3800, amount: 150000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_IDS.invoices.c9LiquidationPaid },
    });
  }
  await prisma.liquidation.upsert({
    where: { contractId: DEMO_IDS.contracts.terminatedRefunded },
    update: {},
    create: {
      id: DEMO_IDS.liquidations.c9Confirmed,
      contractId: DEMO_IDS.contracts.terminatedRefunded,
      invoiceId: DEMO_IDS.invoices.c9LiquidationPaid,
      actualMoveout: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -70)),
      depositCredit: 3900000,
      finalBalance: -2450000,
      status: LIQUIDATION_STATUS.CONFIRMED,
      targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
      inspectionUrl: buildPlaceholderImageUrl('Bien ban ban giao C101'),
      refundProofUrl: buildPlaceholderImageUrl('Hoan coc 2450000 C101'),
      refundConfirmedAt: new Date(dates.now.getTime() - 67 * DAY_MS),
      finalizedAt: new Date(dates.now.getTime() - 67 * DAY_MS),
    },
  });
}

async function seedTenant1RepairsAndComplaints(dates: SeedDates): Promise<void> {
  const tickets = [
    {
      id: DEMO_IDS.repairTickets.inProgress,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a101,
      createdById: SEED_IDS.users.tenant1,
      title: 'Máy lạnh làm lạnh chậm, cần vệ sinh',
      description: 'Điều hòa chạy 30 phút mới hơi mát, có tiếng rung nhẹ ở dàn lạnh.',
      priority: REPAIR_TICKET_PRIORITY.HIGH,
      status: REPAIR_TICKET_STATUS.IN_PROGRESS,
      resolutionPlan: 'Thợ điện lạnh đã hẹn ghé vệ sinh lưới lọc và kiểm tra gas.',
      scheduledAt: dates.vietnamDateTime(dates.tomorrowDate, '09:00'),
    },
    {
      id: DEMO_IDS.repairTickets.awaitingConfirm,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a101,
      createdById: SEED_IDS.users.tenant1,
      title: 'Thay công tắc đèn nhà tắm bị kẹt',
      description: 'Nút bật tắt đèn nhà vệ sinh bị cứng, khó bấm.',
      priority: REPAIR_TICKET_PRIORITY.MEDIUM,
      status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
      resolutionPlan: 'Đã thay mặt công tắc Panasonic mới và kiểm tra an toàn điện.',
      repairCost: 180000,
      costBearer: REPAIR_COST_BEARER.LANDLORD,
      completedAt: new Date(dates.now.getTime() - 6 * 60 * 60 * 1000),
    },
  ];
  for (const ticket of tickets) {
    await prisma.repairTicket.upsert({
      where: { id: ticket.id },
      update: {},
      create: ticket,
    });
  }
  for (const att of [
    {
      id: DEMO_IDS.repairAttachments.inProgressInit,
      ticketId: DEMO_IDS.repairTickets.inProgress,
      uploadedById: SEED_IDS.users.tenant1,
      fileUrl: buildPlaceholderImageUrl('May lanh A101'),
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
    },
    {
      id: DEMO_IDS.repairAttachments.awaitingInit,
      ticketId: DEMO_IDS.repairTickets.awaitingConfirm,
      uploadedById: SEED_IDS.users.tenant1,
      fileUrl: buildPlaceholderImageUrl('Cong tac cu A101'),
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
    },
    {
      id: DEMO_IDS.repairAttachments.awaitingDone,
      ticketId: DEMO_IDS.repairTickets.awaitingConfirm,
      uploadedById: SEED_IDS.users.landlord1,
      fileUrl: buildPlaceholderImageUrl('Da thay cong tac A101'),
      stage: REPAIR_ATTACHMENT_STAGE.COMPLETION,
    },
  ]) {
    await prisma.repairAttachment.upsert({
      where: { id: att.id },
      update: {},
      create: att,
    });
  }

  for (const cmp of [
    {
      id: DEMO_IDS.complaints.needMoreInfo,
      reporterId: SEED_IDS.users.tenant1,
      targetUserId: SEED_IDS.users.landlord1,
      contractId: SEED_IDS.contracts.c1Active,
      subject: 'Cần đối chiếu lại chỉ số điện tháng trước',
      reason: COMPLAINT_REASON_CODE.OTHER,
      description: 'Tình huống: Sản lượng điện trên hóa đơn tháng trước của phòng A101 tăng mạnh bất thường so với tháng đầu vào ở dù thiết bị và thói quen sinh hoạt không thay đổi.\n\nDiễn biến: Người thuê đã đối chiếu lại số kWh ghi nhận trên hóa đơn và muốn kiểm tra chéo với ảnh chụp đồng hồ điện trước khi hoàn tất phần tiền còn lại.\n\nĐề nghị hỗ trợ: Đề nghị chủ trọ cung cấp ảnh rõ số seri cùng chỉ số công tơ để hai bên xác nhận minh bạch.',
      status: COMPLAINT_STATUS.NEED_MORE_INFO,
      handledById: SEED_IDS.users.admin,
      evidenceRequestMessage: 'Vui lòng gửi thêm ảnh chụp rõ số seri công tơ điện phòng A101.',
    },
    {
      id: DEMO_IDS.complaints.resolved,
      reporterId: SEED_IDS.users.tenant1,
      targetUserId: SEED_IDS.users.landlord2,
      contractId: DEMO_IDS.contracts.terminatedRefunded,
      subject: 'Xác nhận chậm hoàn cọc hợp đồng cũ C101',
      reason: COMPLAINT_REASON_CODE.LIQUIDATION_DISPUTE,
      description: 'Tình huống: Hợp đồng phòng C101 đã hoàn tất kiểm tra bàn giao trả phòng và thống nhất số tiền hoàn cọc còn lại là 2.450.000đ.\n\nDiễn biến: Sau 5 ngày kể từ thời điểm chốt biên bản thanh lý, người thuê vẫn chưa nhận được khoản chuyển khoản hoàn trả nên đã gửi yêu cầu hỗ trợ xác minh.\n\nĐề nghị hỗ trợ: Mong quản trị viên theo dõi đến khi chủ trọ chuyển khoản đầy đủ và cập nhật biên lai xác nhận trên hệ thống.',
      status: COMPLAINT_STATUS.RESOLVED,
      handledById: SEED_IDS.users.admin,
      resolution: 'Chủ trọ đã chuyển khoản hoàn đủ 2.450.000đ và đính kèm biên lai xác nhận.',
    },
  ]) {
    await prisma.complaint.upsert({
      where: { id: cmp.id },
      update: { description: cmp.description },
      create: cmp,
    });
  }
}

async function seedTenant1SocialChatNotificationsAndAi(dates: SeedDates): Promise<void> {
  // Thêm 1 ứng viên ở ghép (tenant2) + 1 lời mời kết nối đến cho tenant1 (từ tenant3)
  await prisma.roommateProfile.upsert({
    where: { userId: SEED_IDS.users.tenant2 },
    update: {},
    create: {
      id: DEMO_IDS.roommate.profileTenant2,
      userId: SEED_IDS.users.tenant2,
      gender: ROOMMATE_GENDER.FEMALE,
      preferredGender: PREFERRED_GENDER.FEMALE,
      districtKeyword: 'Quận 3',
      maxBudget: 3800000,
      sleepSchedule: SLEEP_SCHEDULE.EARLY,
      smoking: false,
      hasPets: false,
      cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
      noiseLevel: NOISE_LEVEL.QUIET,
      university: 'ĐH Kinh tế TP.HCM',
      major: 'Tài chính',
      hometown: 'Khánh Hòa',
      bio: 'Sạch sẽ, thích nấu ăn nhẹ buổi tối, tìm bạn nữ ở lâu dài.',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    },
  });

  const existingIncoming = await prisma.roommateConnection.findFirst({
    where: {
      status: { in: [ROOMMATE_CONNECTION_STATUS.PENDING, ROOMMATE_CONNECTION_STATUS.ACCEPTED] },
      OR: [
        { senderProfileId: SEED_IDS.roommateProfiles.tenant3, receiverProfileId: SEED_IDS.roommateProfiles.tenant1 },
        { senderProfileId: SEED_IDS.roommateProfiles.tenant1, receiverProfileId: SEED_IDS.roommateProfiles.tenant3 },
      ],
    },
    select: { id: true },
  });
  if (!existingIncoming) {
    await prisma.roommateConnection.create({
      data: {
        id: DEMO_IDS.roommate.connT3ToT1Pending,
        senderProfileId: SEED_IDS.roommateProfiles.tenant3,
        receiverProfileId: SEED_IDS.roommateProfiles.tenant1,
        matchScore: 84.5,
        message: 'Chào An, mình thấy gu sinh hoạt và ngân sách hai bên khá hợp nhau!',
        status: ROOMMATE_CONNECTION_STATUS.PENDING,
      },
    });
  }

  // Hội thoại hỏi thuê phòng trống A202 (ROOM_INQUIRY — thỏa CHECK constraint inquiry_tenant_id)
  const existingInquiry = await prisma.conversation.findFirst({
    where: {
      relatedType: CONVERSATION_RELATED_TYPE.ROOM_INQUIRY,
      relatedId: SEED_IDS.rooms.a202,
      inquiryTenantId: SEED_IDS.users.tenant1,
    },
    select: { id: true },
  });
  const inquiryConvId = existingInquiry
    ? existingInquiry.id
    : (
        await prisma.conversation.create({
          data: {
            id: DEMO_IDS.conversations.roomInquiryA202,
            category: CONVERSATION_CATEGORY.ROOM_TOUR,
            relatedType: CONVERSATION_RELATED_TYPE.ROOM_INQUIRY,
            relatedId: SEED_IDS.rooms.a202,
            inquiryTenantId: SEED_IDS.users.tenant1,
            roomId: SEED_IDS.rooms.a202,
            title: 'Hỏi thuê phòng A202 · Khu trọ Hòa Hưng',
            lastMessagePreview: 'Phòng A202 vẫn đang trống, cuối tuần em ghé xem được nhé!',
            lastMessageAt: new Date(dates.now.getTime() - 12 * 60 * 1000),
          },
          select: { id: true },
        })
      ).id;

  await prisma.conversationParticipant.upsert({
    where: { conversationId_userId: { conversationId: inquiryConvId, userId: SEED_IDS.users.tenant1 } },
    update: {},
    create: {
      conversationId: inquiryConvId,
      userId: SEED_IDS.users.tenant1,
      lastReadAt: new Date(dates.now.getTime() - 60 * 60 * 1000),
    },
  });
  await prisma.conversationParticipant.upsert({
    where: { conversationId_userId: { conversationId: inquiryConvId, userId: SEED_IDS.users.landlord1 } },
    update: {},
    create: {
      conversationId: inquiryConvId,
      userId: SEED_IDS.users.landlord1,
      lastReadAt: new Date(dates.now.getTime() - 10 * 60 * 1000),
    },
  });
  for (const msg of [
    {
      id: DEMO_IDS.conversations.inqMsg1,
      senderId: SEED_IDS.users.tenant1,
      content: 'Anh ơi phòng A202 có ban công phơi đồ riêng không ạ? Em hỏi giúp bạn cùng khóa.',
      offsetMinutes: 25,
    },
    {
      id: DEMO_IDS.conversations.inqMsg2,
      senderId: SEED_IDS.users.landlord1,
      content: 'Phòng A202 vẫn đang trống, cuối tuần em ghé xem được nhé!',
      offsetMinutes: 12,
    },
  ]) {
    await prisma.message.upsert({
      where: { id: msg.id },
      update: {},
      create: {
        id: msg.id,
        conversationId: inquiryConvId,
        senderId: msg.senderId,
        content: msg.content,
        createdAt: new Date(dates.now.getTime() - msg.offsetMinutes * 60 * 1000),
      },
    });
  }

  // Thông báo phong phú cho tenant1 (4 chưa đọc, 2 đã đọc)
  const notifications = [
    {
      id: DEMO_IDS.notifications.viewingConfirmed,
      title: 'Lịch xem phòng A203 đã được xác nhận',
      eventType: NOTIFICATION_EVENT_TYPE.VIEWING_APPOINTMENT_CONFIRMED,
      payload: {
        content: 'Chủ trọ đã xác nhận lịch xem phòng A203 vào 16:30 hôm nay.',
        actionUrl: `/viewing-appointments/${DEMO_IDS.viewings.confirmed}`,
      },
      isRead: false,
    },
    {
      id: DEMO_IDS.notifications.invoiceIssued,
      title: 'Có hóa đơn điều chỉnh chờ thanh toán',
      eventType: NOTIFICATION_EVENT_TYPE.INVOICE_ISSUED,
      payload: {
        content: 'Hóa đơn điều chỉnh 250.000đ cho phòng A101 đã được phát hành.',
        actionUrl: `/invoices/${DEMO_IDS.invoices.adjustmentIssued}`,
      },
      isRead: false,
    },
    {
      id: DEMO_IDS.notifications.repairCompleted,
      title: 'Sự cố thay công tắc đèn đã sửa xong',
      eventType: NOTIFICATION_EVENT_TYPE.REPAIR_TICKET_COMPLETED,
      payload: {
        content: 'Vui lòng kiểm tra và xác nhận hoàn tất phiếu sửa chữa phòng A101.',
        actionUrl: `/repair-tickets/${DEMO_IDS.repairTickets.awaitingConfirm}`,
      },
      isRead: false,
    },
    {
      id: DEMO_IDS.notifications.roommateIncoming,
      title: 'Lời mời kết nối ở ghép mới',
      eventType: NOTIFICATION_EVENT_TYPE.ROOMMATE_CONNECTION_RECEIVED,
      payload: {
        content: 'Võ Đức Anh vừa gửi lời mời kết nối ở ghép (84.5% tương thích).',
        actionUrl: '/roommates',
      },
      isRead: false,
    },
    {
      id: DEMO_IDS.notifications.residentInvited,
      title: 'Bạn nhận được lời mời ở cùng phòng A102',
      eventType: NOTIFICATION_EVENT_TYPE.RESIDENT_INVITATION_RECEIVED,
      payload: {
        content: 'Phạm Thu Hà mời bạn tham gia làm người ở cùng tại phòng A102.',
        actionUrl: '/resident-invitations',
      },
      isRead: true,
    },
    {
      id: DEMO_IDS.notifications.invoiceOverdue,
      title: 'Nhắc thanh toán hóa đơn quá hạn tháng trước',
      eventType: NOTIFICATION_EVENT_TYPE.INVOICE_OVERDUE,
      payload: {
        content: 'Hóa đơn tháng trước của phòng A101 còn khoản chờ đối soát.',
        actionUrl: `/invoices/${DEMO_IDS.invoices.prevOverdue}`,
      },
      isRead: true,
    },
  ];
  for (const n of notifications) {
    await prisma.notification.upsert({
      where: { id: n.id },
      update: {},
      create: {
        ...n,
        recipientId: SEED_IDS.users.tenant1,
      },
    });
  }

  // Lịch sử Trợ lý AI cho tenant1
  await prisma.aiConversation.upsert({
    where: { userId: SEED_IDS.users.tenant1 },
    update: {},
    create: {
      id: DEMO_IDS.ai.convTenant1,
      userId: SEED_IDS.users.tenant1,
    },
  });
  const aiConv = await prisma.aiConversation.findUnique({
    where: { userId: SEED_IDS.users.tenant1 },
    select: { id: true },
  });
  if (aiConv) {
    for (const [offsetMin, item] of [
      [18, { id: DEMO_IDS.ai.msg1, role: 'user', content: 'Tìm giúp mình phòng trọ dưới 3,5 triệu ở Thủ Đức.' }],
      [
        17,
        {
          id: DEMO_IDS.ai.msg2,
          role: 'assistant',
          content:
            'Mình tìm thấy 3 phòng còn trống dưới 3,5 triệu tại TP. Thủ Đức (Làng Đại Học):\n- **Phòng B202** — 2.500.000đ/tháng (20m²)\n- **Phòng B201** — 2.900.000đ/tháng (26m², có ban công)\n- **Phòng B301** — 3.600.000đ/tháng (30m², hơi vượt nhẹ ngân sách).',
        },
      ],
      [6, { id: DEMO_IDS.ai.msg3, role: 'user', content: 'Kiểm tra giúp mình có hóa đơn nào chưa thanh toán không?' }],
      [
        5,
        {
          id: DEMO_IDS.ai.msg4,
          role: 'assistant',
          content:
            'Hiện tại phòng **A101** của bạn có:\n- **1 hóa đơn điều chỉnh** đang chờ thanh toán: **250.000đ**.\n- **1 hóa đơn tháng trước** đang chờ chủ trọ đối soát biên nhận bổ sung.',
        },
      ],
    ] as const) {
      await prisma.aiMessage.upsert({
        where: { id: item.id },
        update: {},
        create: {
          id: item.id,
          conversationId: aiConv.id,
          role: item.role,
          content: item.content,
          createdAt: new Date(dates.now.getTime() - offsetMin * 60 * 1000),
        },
      });
    }
  }
}

export async function seedTenantDemoData(dates: SeedDates): Promise<void> {
  await seedTenantProfilesForCt01();
  await seedTenant1ViewingsAndRequests(dates);
  await seedTenant1ContractsResidentsDeposits(dates);
  await seedTenant1InvoicesAndLiquidation(dates);
  await seedTenant1RepairsAndComplaints(dates);
  await seedTenant1SocialChatNotificationsAndAi(dates);
}
