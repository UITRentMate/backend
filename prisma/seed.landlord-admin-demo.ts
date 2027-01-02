import { Prisma } from '@prisma/client';
import {
  AUDIT_ACTION,
  AUDIT_ENTITY_TYPE,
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
  LIQUIDATION_STATUS,
  LIQUIDATION_TARGET_ROOM_STATUS,
  TERMINATION_NOTICE_STATUS,
} from '../src/common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  DEPOSIT_RECEIPT_STATUS,
  LANDLORD_APPLICATION_STATUS,
  NOTIFICATION_EVENT_TYPE,
  REPAIR_ATTACHMENT_STAGE,
  REPAIR_TICKET_PRIORITY,
  REPAIR_TICKET_STATUS,
} from '../src/common/constants/phase3-status';
import {
  assertPiiKeysConfigured,
  computeIdCardBlindIndex,
  encryptIdCardNumber,
} from '../src/common/utils/pii-crypto.util';
import { prisma } from '../src/infrastructure/database/prisma';
import { shiftCalendarDate } from '../src/modules/admin-dashboard/admin-dashboard.helpers';
import { parseBillingMonthToDate } from '../src/modules/invoices/invoice.calculator';
import {
  VIEWING_SOURCE,
  VIEWING_STATUS,
} from '../src/modules/viewing-appointments/viewing-appointment.types';
import { EXTRA_PROPERTY_IDS, EXTRA_ROOM_IDS, VERIFIED_ROOM_PHOTOS } from './seed.catalog';
import {
  SEED_IDS,
  SEED_PORTRAIT_AVATARS,
  applySeedAvatarIfMissing,
  buildPlaceholderImageUrl,
  buildSeedIdCardUpdate,
  type SeedDates,
} from './seed.helpers';

const DAY_MS = 24 * 60 * 60 * 1000;
const lid = (prefix: string, seq: number): string =>
  `${prefix}-0000-4000-8000-${String(seq).padStart(12, '0')}`;

const DEMO_LL_ADMIN_IDS = {
  users: {
    lockedTenant: lid('70000000', 1),
    kycPendingTenant: lid('70000000', 2),
    incompleteCt01Tenant: lid('70000000', 3),
  },
  properties: {
    landlord1Archived: lid('71000000', 1),
  },
  rooms: {
    a303HeldDepositConfirmed: lid('72000000', 1),
    d302AdminLocked: lid('72000000', 2),
    d303Liquidating: lid('72000000', 3),
  },
  roomImages: {
    a303: [lid('73000000', 1), lid('73000000', 2)],
    d302: [lid('73000000', 3), lid('73000000', 4)],
    d303: [lid('73000000', 5), lid('73000000', 6)],
  },
  roomFees: {
    a303Trash: lid('74000000', 1),
    d302Trash: lid('74000000', 2),
    d303Trash: lid('74000000', 3),
  },
  kycApps: {
    extraPending: lid('75000000', 1),
  },
  viewings: {
    rejected: lid('76000000', 1),
    rejectedSlot: lid('76000000', 2),
    cancelled: lid('76000000', 3),
    cancelledSlot: lid('76000000', 4),
  },
  rentalRequests: {
    cancelled: lid('77000000', 1),
  },
  contracts: {
    depositConfirmed: lid('78000000', 1),
    liquidating: lid('78000000', 2),
    cancelledHold: lid('78000000', 3),
  },
  contractFees: {
    c10Trash: lid('79000000', 1),
    c11Trash: lid('79000000', 2),
  },
  handovers: {
    c11: lid('80000000', 1),
  },
  depositReceipts: {
    c10Confirmed: lid('81000000', 1),
  },
  terminations: {
    c11Acknowledged: lid('82000000', 1),
  },
  liquidations: {
    c11AwaitingRefund: lid('82000000', 2),
  },
  invoices: {
    c2DraftNextMonth: lid('83000000', 1),
    c1AdjCancelled: lid('83000000', 2),
    c6BadDebtMonthly: lid('83000000', 3),
    c2PrevPaid: lid('83000000', 4),
    c11LiquidationPaid: lid('83000000', 5),
  },
  invoiceItems: {
    draftRent: lid('84000000', 1),
    draftElec: lid('84000000', 2),
    cancelAdj: lid('84000000', 3),
    badDebtRent: lid('84000000', 4),
    badDebtElec: lid('84000000', 5),
    c2PrevRent: lid('84000000', 6),
    c2PrevElec: lid('84000000', 7),
    c2PrevWater: lid('84000000', 8),
    c11LiqProrated: lid('84000000', 9),
  },
  meterReadings: {
    draftElec: lid('85000000', 1),
    c2PrevElec: lid('85000000', 2),
    c2PrevWater: lid('85000000', 3),
  },
  paymentProofs: {
    c2PrevConfirmed: lid('86000000', 1),
  },
  repairs: {
    reopenedTicket: lid('87000000', 1),
    attInit: lid('87000000', 2),
    attDone: lid('87000000', 3),
    attReopen: lid('87000000', 4),
  },
  complaints: {
    rejectedFraud: lid('88000000', 1),
    submittedPriceChange: lid('88000000', 2),
    investigatingMisrep: lid('88000000', 3),
  },
  notifications: {
    llContractAccepted: lid('89000000', 1),
    llRenewalRequested: lid('89000000', 2),
    llRepairReopened: lid('89000000', 3),
    llLiquidationConfirmed: lid('89000000', 4),
    admKycPending: lid('89000000', 11),
    admComplaintPrice: lid('89000000', 12),
    admListingLocked: lid('89000000', 13),
    admUserLocked: lid('89000000', 14),
    admBadDebtAlert: lid('89000000', 15),
  },
  auditLogs: {
    userLocked: lid('89000000', 21),
    roomLockedD302: lid('89000000', 22),
    invoiceIssued: lid('89000000', 23),
    proofRejected: lid('89000000', 24),
    contractRenewed: lid('89000000', 25),
    liquidationCreated: lid('89000000', 26),
    complaintInvestigated: lid('89000000', 27),
    complaintResolved: lid('89000000', 28),
  },
} as const;

function getPreviousMonth(billingMonth: string): string {
  const [yRaw, mRaw] = billingMonth.split('-');
  const y = Number(yRaw);
  const m = Number(mRaw);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

function getNextMonth(billingMonth: string): string {
  const [yRaw, mRaw] = billingMonth.split('-');
  const y = Number(yRaw);
  const m = Number(mRaw);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}

async function seedAdminAndResidentUsers(passwordHash: string): Promise<void> {
  assertPiiKeysConfigured();

  const extraUsers = [
    {
      id: DEMO_LL_ADMIN_IDS.users.lockedTenant,
      fullName: 'Trần Minh Khoa',
      email: 'locked1@rentmate.local',
      phone: '0901000010',
      role: 'TENANT',
      accountStatus: 'LOCKED',
      hasBadDebt: true,
    },
    {
      id: DEMO_LL_ADMIN_IDS.users.kycPendingTenant,
      fullName: 'Lê Thị Mai',
      email: 'kyc.pending@rentmate.local',
      phone: '0901000011',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
      dateOfBirth: new Date('1995-03-18T00:00:00.000Z'),
      address: '89 Lê Văn Việt, P. Hiệp Phú, TP. Thủ Đức, TP.HCM',
      idCardNumber: '079195003412',
      idCardIssuedDate: new Date('2022-04-15T00:00:00.000Z'),
      idCardIssuedPlace: 'Cục Cảnh sát QLHC về TTXH',
    },
    {
      id: DEMO_LL_ADMIN_IDS.users.incompleteCt01Tenant,
      fullName: 'Nguyễn Minh Thư',
      email: 'incomplete.ct01@rentmate.local',
      phone: '0901000012',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
  ];

  for (const user of extraUsers) {
    const avatarUrl = SEED_PORTRAIT_AVATARS[user.email];
    const existingByEmail = await prisma.user.findUnique({
      where: { email: user.email },
      select: { id: true, idCardNumber: true, idCardNumberHash: true },
    });
    if (existingByEmail) {
      if ('idCardNumber' in user && user.idCardNumber) {
        const idCardUpdate = buildSeedIdCardUpdate(existingByEmail, user.idCardNumber);
        if (Object.keys(idCardUpdate).length > 0) {
          await prisma.user.update({
            where: { id: existingByEmail.id },
            data: idCardUpdate,
          });
        }
      }
      if (avatarUrl) {
        await applySeedAvatarIfMissing(prisma, existingByEmail.id, avatarUrl);
      }
      continue;
    }
    const existingByPhone = await prisma.user.findUnique({
      where: { phone: user.phone },
      select: { id: true },
    });
    if (existingByPhone) continue;
    const idCardData =
      'idCardNumber' in user && user.idCardNumber
        ? {
            idCardNumber: encryptIdCardNumber(user.idCardNumber),
            idCardNumberHash: computeIdCardBlindIndex(user.idCardNumber),
          }
        : {};
    const created = await prisma.user.create({
      data: { ...user, ...idCardData, passwordHash },
      select: { id: true },
    });
    if (avatarUrl) {
      await applySeedAvatarIfMissing(prisma, created.id, avatarUrl);
    }
  }
}

async function seedPropertiesRoomsAndKyc(dates: SeedDates): Promise<void> {
  // 1 khu trọ ARCHIVED cho landlord1 (demo lọc & khôi phục khu trọ)
  await prisma.property.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.properties.landlord1Archived },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.properties.landlord1Archived,
      landlordId: SEED_IDS.users.landlord1,
      name: 'Nhà trọ cũ Linh Trung (Lưu trữ)',
      address: '15 Đường số 17, P. Linh Trung, TP. Thủ Đức, TP.HCM',
      latitude: 10.86154,
      longitude: 106.77492,
      houseRules: 'Khu trọ tạm ngưng khai thác để nâng cấp toàn bộ hệ thống điện nước.',
      coverImageUrl: VERIFIED_ROOM_PHOTOS[24],
      status: 'ARCHIVED',
    },
  });

  // 3 phòng mới phục vụ đủ trạng thái hợp đồng & adminLocked
  const extraRooms = [
    {
      id: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed,
      propertyId: SEED_IDS.properties.propA,
      roomCode: 'A303',
      description: 'Phòng tầng 3 diện tích 24m² tại Khu trọ Hòa Hưng, cửa sổ thoáng đón gió trên cao nên mát mẻ và ít bụi hơn các tầng dưới.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh, Wi-Fi tốc độ cao và máy giặt tiện lợi.\n- Mặt bằng sạch đẹp, nhà vệ sinh khép kín và hiện đang chờ bàn giao chỉ số điện nước đầu kỳ E0/W0 sau khi đã xác nhận tiền cọc.\n\nVị trí và nội quy: Ngay khu vực Cách Mạng Tháng 8 (Quận 3), thuận tiện đi học và đi làm trung tâm. Tuân thủ giờ yên tĩnh sau 22h30 và không nuôi thú cưng lớn trong phòng.',
      floor: 3,
      areaM2: 24,
      maxOccupants: 2,
      monthlyRent: 3700000,
      depositRequired: 3700000,
      electricityRate: 3800,
      waterRate: 18000,
      occupancyStatus: 'HELD',
      visibilityStatus: 'VISIBLE',
      adminLocked: false,
      adminLockReason: null,
      adminLockedAt: null,
      imageIds: DEMO_LL_ADMIN_IDS.roomImages.a303,
      photos: [VERIFIED_ROOM_PHOTOS[6], VERIFIED_ROOM_PHOTOS[14]],
      feeId: DEMO_LL_ADMIN_IDS.roomFees.a303Trash,
      feeName: 'Phí rác sinh hoạt',
      feeAmount: 50000,
    },
    {
      id: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked,
      propertyId: EXTRA_PROPERTY_IDS.propD,
      roomCode: 'D302',
      description: 'Phòng tầng 3 diện tích 25m² tại Khu trọ Sư Vạn Hạnh, không gian vuông vắn đủ sáng và yên tĩnh, phù hợp tối đa 2 người ở lâu dài.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, tủ lạnh và đường truyền Wi-Fi ổn định.\n- Nhà vệ sinh riêng khép kín, tường sơn sáng sạch và đồng hồ điện nước đo riêng từng phòng.\n\nVị trí và nội quy: Trung tâm Quận 10 gần Vạn Hạnh Mall, ra vào bằng thẻ từ tự do và phân loại rác tại tầng trệt. Lưu ý tin đăng hiện đang tạm khóa bởi quản trị viên để xác minh khiếu nại chênh lệch giá thuê.',
      floor: 3,
      areaM2: 25,
      maxOccupants: 2,
      monthlyRent: 4600000,
      depositRequired: 4600000,
      electricityRate: 3800,
      waterRate: 18000,
      occupancyStatus: 'VACANT',
      visibilityStatus: 'VISIBLE',
      adminLocked: true,
      adminLockReason: 'Tạm khóa do có khiếu nại thay đổi giá thuê ngoài hợp đồng.',
      adminLockedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
      imageIds: DEMO_LL_ADMIN_IDS.roomImages.d302,
      photos: [VERIFIED_ROOM_PHOTOS[15], VERIFIED_ROOM_PHOTOS[21]],
      feeId: DEMO_LL_ADMIN_IDS.roomFees.d302Trash,
      feeName: 'Phí rác & vệ sinh',
      feeAmount: 60000,
    },
    {
      id: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating,
      propertyId: EXTRA_PROPERTY_IDS.propD,
      roomCode: 'D303',
      description: 'Phòng tầng 3 diện tích 26m² thuộc Khu trọ Sư Vạn Hạnh, có ban công thoáng giúp đón nắng nhẹ buổi sáng và phơi đồ dễ dàng.\n\nNội thất và tiện ích sẵn có:\n- Máy lạnh, ban công riêng, tủ lạnh và kết nối Wi-Fi đầy đủ.\n- Phòng bố trí gọn gàng cho 2 người, thuận tiện sinh hoạt và hiện đang trong giai đoạn bàn giao thanh lý, hoàn trả tiền cọc cho người thuê cũ.\n\nVị trí và nội quy: Cách Vạn Hạnh Mall và cụm trường đại học Quận 10 chỉ vài phút đi xe. Cư dân ra vào bằng thẻ từ giờ giấc tự do và giữ vệ sinh, phân loại rác tại tầng trệt.',
      floor: 3,
      areaM2: 26,
      maxOccupants: 2,
      monthlyRent: 4500000,
      depositRequired: 4500000,
      electricityRate: 3800,
      waterRate: 18000,
      occupancyStatus: 'RENTED',
      visibilityStatus: 'VISIBLE',
      adminLocked: false,
      adminLockReason: null,
      adminLockedAt: null,
      imageIds: DEMO_LL_ADMIN_IDS.roomImages.d303,
      photos: [VERIFIED_ROOM_PHOTOS[16], VERIFIED_ROOM_PHOTOS[22]],
      feeId: DEMO_LL_ADMIN_IDS.roomFees.d303Trash,
      feeName: 'Phí rác & vệ sinh',
      feeAmount: 60000,
    },
  ];

  for (const room of extraRooms) {
    await prisma.room.upsert({
      where: { id: room.id },
      update: { description: room.description },
      create: {
        id: room.id,
        propertyId: room.propertyId,
        roomCode: room.roomCode,
        description: room.description,
        floor: room.floor,
        areaM2: room.areaM2,
        maxOccupants: room.maxOccupants,
        monthlyRent: room.monthlyRent,
        depositRequired: room.depositRequired,
        electricityRate: room.electricityRate,
        waterRate: room.waterRate,
        occupancyStatus: room.occupancyStatus,
        visibilityStatus: room.visibilityStatus,
        isArchived: false,
        adminLocked: room.adminLocked,
        adminLockReason: room.adminLockReason,
        adminLockedAt: room.adminLockedAt,
      },
    });
    for (let i = 0; i < room.imageIds.length; i += 1) {
      await prisma.roomImage.upsert({
        where: { id: room.imageIds[i] },
        update: {},
        create: {
          id: room.imageIds[i],
          roomId: room.id,
          imageUrl: room.photos[i],
          sortOrder: i,
        },
      });
    }
    await prisma.roomServiceFee.upsert({
      where: { id: room.feeId },
      update: {},
      create: {
        id: room.feeId,
        roomId: room.id,
        feeName: room.feeName,
        monthlyAmount: room.feeAmount,
        isRequired: true,
      },
    });
  }

  await prisma.roomAmenity.createMany({
    data: [
      { roomId: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed, amenityId: SEED_IDS.amenities.ac },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed, amenityId: SEED_IDS.amenities.fridge },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed, amenityId: SEED_IDS.amenities.wifi },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed, amenityId: SEED_IDS.amenities.washer },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked, amenityId: SEED_IDS.amenities.ac },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked, amenityId: SEED_IDS.amenities.fridge },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked, amenityId: SEED_IDS.amenities.wifi },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating, amenityId: SEED_IDS.amenities.ac },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating, amenityId: SEED_IDS.amenities.balcony },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating, amenityId: SEED_IDS.amenities.fridge },
      { roomId: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating, amenityId: SEED_IDS.amenities.wifi },
    ],
    skipDuplicates: true,
  });

  // Hồ sơ KYC PENDING bổ sung cho Admin duyệt
  const kycUser = await prisma.user.findUnique({
    where: { id: DEMO_LL_ADMIN_IDS.users.kycPendingTenant },
    select: { id: true },
  });
  if (kycUser) {
    await prisma.landlordApplication.upsert({
      where: { id: DEMO_LL_ADMIN_IDS.kycApps.extraPending },
      update: {},
      create: {
        id: DEMO_LL_ADMIN_IDS.kycApps.extraPending,
        userId: kycUser.id,
        cccdFrontUrl: buildPlaceholderImageUrl('CCCD Front Le Thi Mai'),
        cccdBackUrl: buildPlaceholderImageUrl('CCCD Back Le Thi Mai'),
        ownershipProofUrl: buildPlaceholderImageUrl('Giay to nha Le Thi Mai'),
        status: LANDLORD_APPLICATION_STATUS.PENDING,
        submittedAt: new Date(dates.now.getTime() - 4 * 60 * 60 * 1000),
      },
    });
  }
}

async function seedLandlordViewingsAndRequests(dates: SeedDates): Promise<void> {
  const appointments = [
    {
      id: DEMO_LL_ADMIN_IDS.viewings.rejected,
      slotId: DEMO_LL_ADMIN_IDS.viewings.rejectedSlot,
      roomId: SEED_IDS.rooms.a202,
      tenantId: SEED_IDS.users.tenant5,
      contactPhone: '0901000008',
      status: VIEWING_STATUS.REJECTED,
      startAt: new Date(dates.now.getTime() - 3 * DAY_MS),
      note: 'Xin xem phòng A202 vào buổi tối muộn 22h.',
      rejectionReason: 'Ngoài giờ hỗ trợ dẫn xem phòng (08:00 – 20:00). Vui lòng đặt khung giờ khác.',
      cancellationReason: null,
    },
    {
      id: DEMO_LL_ADMIN_IDS.viewings.cancelled,
      slotId: DEMO_LL_ADMIN_IDS.viewings.cancelledSlot,
      roomId: SEED_IDS.rooms.a203,
      tenantId: SEED_IDS.users.tenant3,
      contactPhone: '0901000006',
      status: VIEWING_STATUS.CANCELLED,
      startAt: new Date(dates.now.getTime() - 1 * DAY_MS),
      note: 'Hẹn xem phòng A203 cùng bạn.',
      rejectionReason: null,
      cancellationReason: 'Người thuê báo bận lịch thi đột xuất.',
    },
  ];
  for (const appt of appointments) {
    await prisma.viewingAppointment.upsert({
      where: { id: appt.id },
      update: {},
      create: {
        id: appt.id,
        roomId: appt.roomId,
        tenantId: appt.tenantId,
        source: VIEWING_SOURCE.INTERNAL,
        contactPhone: appt.contactPhone,
        status: appt.status,
        note: appt.note,
        rejectionReason: appt.rejectionReason,
        cancellationReason: appt.cancellationReason,
      },
    });
    await prisma.viewingTimeOption.upsert({
      where: { id: appt.slotId },
      update: {},
      create: {
        id: appt.slotId,
        appointmentId: appt.id,
        proposedBy: appt.tenantId,
        startAt: appt.startAt,
        isSelected: false,
      },
    });
  }

  const existingCancelled = await prisma.rentalRequest.findUnique({
    where: { id: DEMO_LL_ADMIN_IDS.rentalRequests.cancelled },
    select: { id: true },
  });
  if (!existingCancelled) {
    await prisma.rentalRequest.create({
      data: {
        id: DEMO_LL_ADMIN_IDS.rentalRequests.cancelled,
        roomId: EXTRA_ROOM_IDS.d102,
        tenantId: SEED_IDS.users.tenant5,
        desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 12)),
        durationMonths: 12,
        message: 'Em xin đăng ký thuê phòng D102 nhưng đã đổi sang gần công ty hơn.',
        status: 'CANCELLED',
        reviewedAt: new Date(dates.now.getTime() - 2 * DAY_MS),
      },
    });
  }
}

async function seedLandlordContractsResidentsAndInvoices(dates: SeedDates): Promise<void> {
  const prev2MonthStr = getPreviousMonth(dates.prevBillingMonth);
  const prev2MonthDate = parseBillingMonthToDate(prev2MonthStr);
  const nextMonthStr = getNextMonth(dates.billingMonth);
  const nextMonthDate = parseBillingMonthToDate(nextMonthStr);

  // 1. DEPOSIT_CONFIRMED (A303) -> demo bàn giao E0/W0 & kích hoạt hợp đồng
  await prisma.contract.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.contracts.depositConfirmed },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.contracts.depositConfirmed,
      roomId: DEMO_LL_ADMIN_IDS.rooms.a303HeldDepositConfirmed,
      tenantId: SEED_IDS.users.tenant5,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 2)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 367)),
      status: CONTRACT_STATUS.DEPOSIT_CONFIRMED,
      rentSnapshot: 3700000,
      depositSnapshot: 3700000,
      electricityRate: 3800,
      waterRate: 18000,
      acceptedAt: new Date(dates.now.getTime() - 2 * DAY_MS),
    },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.contractFees.c10Trash },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.contractFees.c10Trash,
      contractId: DEMO_LL_ADMIN_IDS.contracts.depositConfirmed,
      feeName: 'Phí rác sinh hoạt',
      monthlyAmount: 50000,
    },
  });
  await prisma.depositReceipt.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.depositReceipts.c10Confirmed },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.depositReceipts.c10Confirmed,
      contractId: DEMO_LL_ADMIN_IDS.contracts.depositConfirmed,
      amount: 3700000,
      proofUrl: buildPlaceholderImageUrl('Bien nhan coc da duyet A303'),
      status: DEPOSIT_RECEIPT_STATUS.CONFIRMED,
      submittedAt: new Date(dates.now.getTime() - 2 * DAY_MS),
      confirmedById: SEED_IDS.users.landlord1,
      confirmedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
    },
  });

  // 2. LIQUIDATING (D303) + Liquidation AWAITING_REFUND -> demo tải biên lai hoàn cọc
  await prisma.contract.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.contracts.liquidating },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      roomId: DEMO_LL_ADMIN_IDS.rooms.d303Liquidating,
      tenantId: SEED_IDS.users.tenant2,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -200)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 10)),
      status: CONTRACT_STATUS.LIQUIDATING,
      pendingMoveout: true,
      rentSnapshot: 4500000,
      depositSnapshot: 4500000,
      electricityRate: 3800,
      waterRate: 18000,
      acceptedAt: new Date(dates.now.getTime() - 201 * DAY_MS),
      activatedAt: new Date(dates.now.getTime() - 200 * DAY_MS),
    },
  });
  await prisma.contractServiceFee.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.contractFees.c11Trash },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.contractFees.c11Trash,
      contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      feeName: 'Phí rác & vệ sinh',
      monthlyAmount: 60000,
    },
  });
  await prisma.handoverRecord.upsert({
    where: { contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.handovers.c11,
      contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      electricityE0: 610,
      waterW0: 18,
      electricPhotoUrl: buildPlaceholderImageUrl('E0 D303'),
      waterPhotoUrl: buildPlaceholderImageUrl('W0 D303'),
    },
  });
  await prisma.terminationNotice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.terminations.c11Acknowledged },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.terminations.c11Acknowledged,
      contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      requestedById: SEED_IDS.users.tenant2,
      noticeDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -35)),
      plannedMoveout: dates.calendarDateUtc(dates.todayDate),
      reason: 'Chuyển sang ký túc xá gần nơi thực tập.',
      isShortNotice: false,
      status: TERMINATION_NOTICE_STATUS.ACKNOWLEDGED,
    },
  });
  await prisma.invoice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoices.c11LiquidationPaid },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoices.c11LiquidationPaid,
      contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      invoiceType: INVOICE_TYPE.LIQUIDATION,
      billingMonth: dates.currentBillingMonthDate,
      status: INVOICE_STATUS.PAID,
      baseAmount: 3000000,
      totalAmount: 0,
      paidAmount: 0,
      issuedAt: new Date(dates.now.getTime() - 2 * DAY_MS),
      paidAt: new Date(dates.now.getTime() - 1 * DAY_MS),
    },
  });
  await prisma.invoiceItem.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoiceItems.c11LiqProrated },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoiceItems.c11LiqProrated,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c11LiquidationPaid,
      itemType: INVOICE_ITEM_TYPE.PRORATED_RENT,
      description: 'Tiền phòng 20 ngày cuối trước bàn giao D303',
      quantity: 20,
      unitPrice: 150000,
      amount: 3000000,
    },
  });
  await prisma.liquidation.upsert({
    where: { contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.liquidations.c11AwaitingRefund,
      contractId: DEMO_LL_ADMIN_IDS.contracts.liquidating,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c11LiquidationPaid,
      actualMoveout: dates.calendarDateUtc(dates.todayDate),
      depositCredit: 4500000,
      finalBalance: -1500000,
      status: LIQUIDATION_STATUS.AWAITING_REFUND,
      targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
      inspectionUrl: buildPlaceholderImageUrl('Bien ban D303'),
    },
  });

  // 3. CANCELLED hold contract (quá khứ trên A202)
  await prisma.contract.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.contracts.cancelledHold },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.contracts.cancelledHold,
      roomId: SEED_IDS.rooms.a202,
      tenantId: SEED_IDS.users.tenant6,
      startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -40)),
      endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 325)),
      status: CONTRACT_STATUS.CANCELLED,
      rentSnapshot: 4000000,
      depositSnapshot: 4000000,
      electricityRate: 3800,
      waterRate: 18000,
      cancellationReason: 'Người thuê hủy giữ chỗ trước thời hạn nộp cọc.',
    },
  });

  // Cư dân thiếu thông tin CT01 trên c2Active (A102: 2/2) -> demo nhắc cập nhật CCCD
  const incompleteUser = await prisma.user.findUnique({
    where: { id: DEMO_LL_ADMIN_IDS.users.incompleteCt01Tenant },
    select: { id: true },
  });
  if (incompleteUser) {
    await prisma.contractResident.upsert({
      where: {
        contractId_userId: {
          contractId: SEED_IDS.contracts.c2Active,
          userId: incompleteUser.id,
        },
      },
      update: { leftAt: null },
      create: {
        contractId: SEED_IDS.contracts.c2Active,
        userId: incompleteUser.id,
        joinedAt: new Date(dates.now.getTime() - 20 * DAY_MS),
      },
    });
  }

  // 4. Hóa đơn DRAFT tháng tiếp theo cho landlord1 (demo tab Hóa đơn nháp & Phát hành hàng loạt)
  await prisma.invoice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoices.c2DraftNextMonth },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoices.c2DraftNextMonth,
      contractId: SEED_IDS.contracts.c2Active,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth: nextMonthDate,
      status: INVOICE_STATUS.DRAFT,
      baseAmount: 4580000,
      totalAmount: 4580000,
      paidAmount: 0,
    },
  });
  for (const item of [
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.draftRent, itemType: INVOICE_ITEM_TYPE.RENT, description: `Tiền phòng tháng ${nextMonthStr}`, quantity: 1, unitPrice: 4200000, amount: 4200000 },
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.draftElec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện dự thảo (100 kWh)', quantity: 100, unitPrice: 3800, amount: 380000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2DraftNextMonth },
    });
  }
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2DraftNextMonth, meterType: METER_TYPE.ELECTRICITY } },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.meterReadings.draftElec,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2DraftNextMonth,
      recordedById: SEED_IDS.users.landlord1,
      meterType: METER_TYPE.ELECTRICITY,
      previousValue: 960,
      currentValue: 1060,
      unitPrice: 3800,
      photoUrl: buildPlaceholderImageUrl(`Elec A102 ${nextMonthStr}`),
    },
  });

  // 5. Hóa đơn CANCELLED cho landlord1
  await prisma.invoice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoices.c1AdjCancelled },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoices.c1AdjCancelled,
      contractId: SEED_IDS.contracts.c1Active,
      adjustsInvoiceId: SEED_IDS.invoices.inv1Paid,
      invoiceType: INVOICE_TYPE.ADJUSTMENT,
      billingMonth: dates.currentBillingMonthDate,
      status: INVOICE_STATUS.CANCELLED,
      baseAmount: 100000,
      totalAmount: 100000,
      paidAmount: 0,
      cancelledReason: 'Lập nhầm phí giữ xe cho phòng miễn phí xe đầu tiên.',
    },
  });
  await prisma.invoiceItem.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoiceItems.cancelAdj },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoiceItems.cancelAdj,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c1AdjCancelled,
      itemType: INVOICE_ITEM_TYPE.ADJUSTMENT,
      description: 'Phí gửi xe lập nhầm (đã hủy)',
      quantity: 1,
      unitPrice: 100000,
      amount: 100000,
    },
  });

  // 6. Hóa đơn MONTHLY quá hạn >= 5 ngày (BAD_DEBT eligible trên sổ nợ)
  await prisma.invoice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoices.c6BadDebtMonthly },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoices.c6BadDebtMonthly,
      contractId: SEED_IDS.contracts.c6Terminated,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth: prev2MonthDate,
      status: INVOICE_STATUS.OVERDUE,
      baseAmount: 3950000,
      totalAmount: 3950000,
      paidAmount: 0,
      lateFee: 900000,
      issuedAt: new Date(dates.now.getTime() - 25 * DAY_MS),
      dueAt: new Date(dates.now.getTime() - 18 * DAY_MS),
    },
  });
  for (const item of [
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.badDebtRent, itemType: INVOICE_ITEM_TYPE.RENT, description: `Tiền phòng tháng ${prev2MonthStr}`, quantity: 1, unitPrice: 3600000, amount: 3600000 },
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.badDebtElec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (100 kWh)', quantity: 100, unitPrice: 3500, amount: 350000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_LL_ADMIN_IDS.invoices.c6BadDebtMonthly },
    });
  }

  // 7. Hóa đơn PAID tháng trước của A102 để làm giàu doanh thu dashboard landlord1
  await prisma.invoice.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid,
      contractId: SEED_IDS.contracts.c2Active,
      invoiceType: INVOICE_TYPE.MONTHLY,
      billingMonth: dates.prevBillingMonthDate,
      status: INVOICE_STATUS.PAID,
      baseAmount: 4654000,
      totalAmount: 4654000,
      paidAmount: 4654000,
      issuedAt: new Date(dates.now.getTime() - 35 * DAY_MS),
      dueAt: new Date(dates.now.getTime() - 28 * DAY_MS),
      paidAt: new Date(dates.now.getTime() - 30 * DAY_MS),
    },
  });
  for (const item of [
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.c2PrevRent, itemType: INVOICE_ITEM_TYPE.RENT, description: `Tiền phòng tháng ${dates.prevBillingMonth}`, quantity: 1, unitPrice: 4200000, amount: 4200000 },
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.c2PrevElec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (95 kWh)', quantity: 95, unitPrice: 3800, amount: 361000 },
    { id: DEMO_LL_ADMIN_IDS.invoiceItems.c2PrevWater, itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước (5.2 m³)', quantity: 5.2, unitPrice: 18000, amount: 93000 },
  ]) {
    await prisma.invoiceItem.upsert({
      where: { id: item.id },
      update: {},
      create: { ...item, invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid },
    });
  }
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid, meterType: METER_TYPE.ELECTRICITY } },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.meterReadings.c2PrevElec,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid,
      recordedById: SEED_IDS.users.landlord1,
      meterType: METER_TYPE.ELECTRICITY,
      previousValue: 755,
      currentValue: 850,
      unitPrice: 3800,
      photoUrl: null,
      recordedAt: new Date(dates.now.getTime() - 36 * DAY_MS),
    },
  });
  await prisma.meterReading.upsert({
    where: { invoiceId_meterType: { invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid, meterType: METER_TYPE.WATER } },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.meterReadings.c2PrevWater,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid,
      recordedById: SEED_IDS.users.tenant2,
      meterType: METER_TYPE.WATER,
      previousValue: 19.8,
      currentValue: 25,
      unitPrice: 18000,
      photoUrl: null,
      recordedAt: new Date(dates.now.getTime() - 36 * DAY_MS),
    },
  });
  await prisma.invoicePaymentProof.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.paymentProofs.c2PrevConfirmed },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.paymentProofs.c2PrevConfirmed,
      invoiceId: DEMO_LL_ADMIN_IDS.invoices.c2PrevPaid,
      submittedById: SEED_IDS.users.tenant2,
      amountReported: 4654000,
      confirmedAmount: 4654000,
      proofUrl: buildPlaceholderImageUrl(`Bill da duyet A102 ${dates.prevBillingMonth}`),
      status: PAYMENT_PROOF_STATUS.CONFIRMED,
      confirmedById: SEED_IDS.users.landlord1,
      submittedAt: new Date(dates.now.getTime() - 31 * DAY_MS),
      reviewedAt: new Date(dates.now.getTime() - 30 * DAY_MS),
    },
  });
}

async function seedRepairsComplaintsNotificationsAndAudits(dates: SeedDates): Promise<void> {
  // Phiếu sự cố bị mở lại (có bằng chứng REOPEN_EVIDENCE) cho landlord1
  await prisma.repairTicket.upsert({
    where: { id: DEMO_LL_ADMIN_IDS.repairs.reopenedTicket },
    update: {},
    create: {
      id: DEMO_LL_ADMIN_IDS.repairs.reopenedTicket,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a102,
      createdById: SEED_IDS.users.tenant2,
      title: 'Cửa sổ nhà vệ sinh bị hở gioăng, nước mưa tạt vào',
      description: 'Sau cơn mưa tối qua nước vẫn rỉ qua khe cửa sổ dù đã dán silicon lần 1.',
      priority: REPAIR_TICKET_PRIORITY.HIGH,
      status: REPAIR_TICKET_STATUS.IN_PROGRESS,
      resolutionPlan: 'Thợ sẽ thay toàn bộ gioăng cao su mới chiều nay.',
      scheduledAt: dates.vietnamDateTime(dates.todayDate, '17:00'),
    },
  });
  for (const att of [
    {
      id: DEMO_LL_ADMIN_IDS.repairs.attInit,
      uploadedById: SEED_IDS.users.tenant2,
      fileUrl: buildPlaceholderImageUrl('Khe cua so A102'),
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
      reason: null,
    },
    {
      id: DEMO_LL_ADMIN_IDS.repairs.attDone,
      uploadedById: SEED_IDS.users.landlord1,
      fileUrl: buildPlaceholderImageUrl('Da dan silicon A102'),
      stage: REPAIR_ATTACHMENT_STAGE.COMPLETION,
      reason: null,
    },
    {
      id: DEMO_LL_ADMIN_IDS.repairs.attReopen,
      uploadedById: SEED_IDS.users.tenant2,
      fileUrl: buildPlaceholderImageUrl('Van bi ri nuoc A102'),
      stage: REPAIR_ATTACHMENT_STAGE.REOPEN_EVIDENCE,
      reason: 'Nước vẫn nhỏ giọt qua góc dưới bên phải khi mưa lớn.',
    },
  ]) {
    await prisma.repairAttachment.upsert({
      where: { id: att.id },
      update: {},
      create: { ...att, ticketId: DEMO_LL_ADMIN_IDS.repairs.reopenedTicket },
    });
  }

  // Khiếu nại phủ đủ 5/5 trạng thái và các reason code cho Admin
  for (const cmp of [
    {
      id: DEMO_LL_ADMIN_IDS.complaints.rejectedFraud,
      reporterId: SEED_IDS.users.tenant3,
      targetRoomId: SEED_IDS.rooms.c101,
      subject: 'Nghi ngờ hình ảnh phòng C101 không đúng thực tế',
      reason: COMPLAINT_REASON_CODE.FRAUD,
      description: 'Tình huống: Người thuê gửi phản ánh nghi ngờ tin đăng phòng C101 sử dụng hình ảnh cũ đã chỉnh sửa khiến diện tích và ánh sáng thực tế khác mô tả.\n\nDiễn biến: Khiếu nại được gửi sau buổi khảo sát phòng và chuyển tới quản trị viên đối chiếu với ảnh chụp bàn giao cũng như thông tin do chủ trọ cung cấp.\n\nKết quả mong đợi: Đề nghị kiểm tra tính xác thực của bộ ảnh đăng tải và công khai kết luận để các bên yên tâm giao dịch.',
      status: COMPLAINT_STATUS.REJECTED,
      handledById: SEED_IDS.users.admin,
      resolution: 'Admin đã xác minh ảnh thực tế và biên bản bàn giao trùng khớp, khiếu nại không đủ căn cứ.',
    },
    {
      id: DEMO_LL_ADMIN_IDS.complaints.submittedPriceChange,
      reporterId: SEED_IDS.users.tenant4,
      targetUserId: SEED_IDS.users.landlord1,
      targetRoomId: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked,
      subject: 'Phản ánh báo giá điện nước khác tin đăng',
      reason: COMPLAINT_REASON_CODE.ILLEGAL_PRICE_CHANGE,
      description: 'Tình huống: Phát sinh chênh lệch đơn giá điện giữa thông tin công khai trên tin đăng phòng D302 và mức báo giá khi trao đổi trực tiếp.\n\nDiễn biến: Tin đăng hiển thị giá điện 3.500đ/kWh nhưng khi hỏi ký hợp đồng, người thuê lại được thông báo 3.800đ/kWh nên đã đính kèm ảnh chụp làm bằng chứng.\n\nĐề nghị hỗ trợ: Quản trị viên kiểm tra lịch sử cập nhật giá, tạm khóa tin đăng nếu cần thiết và yêu cầu chủ trọ giữ đúng mức giá đã niêm yết.',
      evidenceUrl: buildPlaceholderImageUrl('Bang chung gia D302'),
      status: COMPLAINT_STATUS.SUBMITTED,
    },
    {
      id: DEMO_LL_ADMIN_IDS.complaints.investigatingMisrep,
      reporterId: SEED_IDS.users.tenant5,
      targetUserId: SEED_IDS.users.landlord2,
      targetRoomId: EXTRA_ROOM_IDS.c202,
      subject: 'Thông tin chỗ để xe máy trong tin đăng chưa rõ ràng',
      reason: COMPLAINT_REASON_CODE.PROPERTY_MISREPRESENTATION,
      description: 'Tình huống: Tin đăng phòng C202 giới thiệu có chỗ để xe trong nhà nhưng không nêu giới hạn số lượng xe tối đa cho mỗi phòng.\n\nDiễn biến: Khi người thuê đến xem phòng thực tế thì được thông báo hầm xe đã hết suất cho xe máy thứ hai, ảnh hưởng trực tiếp tới kế hoạch ở ghép.\n\nĐề nghị hỗ trợ: Mong quản trị viên nhắc chủ trọ bổ sung rõ quy định gửi xe trên tin đăng để người thuê tiếp theo nắm thông tin chính xác trước khi đặt lịch xem.',
      status: COMPLAINT_STATUS.INVESTIGATING,
      handledById: SEED_IDS.users.admin,
    },
  ]) {
    await prisma.complaint.upsert({
      where: { id: cmp.id },
      update: { description: cmp.description },
      create: cmp,
    });
  }

  // Thông báo cho landlord1 & admin
  const notifications = [
    {
      id: DEMO_LL_ADMIN_IDS.notifications.llContractAccepted,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Khách đã xác nhận hợp đồng phòng A303',
      eventType: NOTIFICATION_EVENT_TYPE.CONTRACT_ACCEPTED,
      payload: {
        content: 'Bùi Ngọc Linh đã hoàn tất nộp cọc phòng A303, chờ bàn giao E0/W0.',
        actionUrl: `/landlord/contracts/${DEMO_LL_ADMIN_IDS.contracts.depositConfirmed}`,
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.llRenewalRequested,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Yêu cầu gia hạn hợp đồng phòng A101',
      eventType: NOTIFICATION_EVENT_TYPE.RENEWAL_REQUESTED,
      payload: {
        content: 'Lê Hoàng An gửi đề nghị gia hạn hợp đồng thêm 6 tháng.',
        actionUrl: `/landlord/contracts/${SEED_IDS.contracts.c1Active}`,
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.llRepairReopened,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Phiếu sự cố phòng A102 được mở lại',
      eventType: NOTIFICATION_EVENT_TYPE.REPAIR_TICKET_REOPENED,
      payload: {
        content: 'Phạm Thu Hà gửi thêm ảnh bằng chứng nước mưa vẫn rỉ qua khe cửa sổ.',
        actionUrl: '/landlord/incidents',
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.llLiquidationConfirmed,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Hợp đồng D303 chờ tải biên lai hoàn cọc',
      eventType: NOTIFICATION_EVENT_TYPE.LIQUIDATION_CONFIRMED,
      payload: {
        content: 'Cần hoàn lại 1.500.000đ tiền cọc dư sau đối soát.',
        actionUrl: `/landlord/contracts/${DEMO_LL_ADMIN_IDS.contracts.liquidating}`,
      },
      isRead: true,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.admKycPending,
      recipientId: SEED_IDS.users.admin,
      title: 'Hồ sơ xác minh chủ trọ mới từ Lê Thị Mai',
      eventType: NOTIFICATION_EVENT_TYPE.LANDLORD_VERIFICATION_SUBMITTED,
      payload: {
        content: 'Có hồ sơ KYC đang chờ thẩm định giấy tờ sở hữu.',
        actionUrl: `/admin/landlord-kyc/${DEMO_LL_ADMIN_IDS.kycApps.extraPending}`,
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.admComplaintPrice,
      recipientId: SEED_IDS.users.admin,
      title: 'Khiếu nại mới về giá điện nước phòng D302',
      eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED,
      payload: {
        content: 'Đặng Gia Huy gửi phản ánh chênh lệch đơn giá điện nước.',
        actionUrl: `/admin/complaints/${DEMO_LL_ADMIN_IDS.complaints.submittedPriceChange}`,
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.admListingLocked,
      recipientId: SEED_IDS.users.admin,
      title: 'Tin đăng phòng D302 đang tạm khóa',
      eventType: NOTIFICATION_EVENT_TYPE.ROOM_ADMIN_LOCKED,
      payload: {
        content: 'Tin đăng bị tạm ẩn khỏi công khai để xác minh khiếu nại.',
        actionUrl: `/admin/listings/${DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked}`,
      },
      isRead: false,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.admUserLocked,
      recipientId: SEED_IDS.users.admin,
      title: 'Tài khoản Trần Minh Khoa đã bị khóa',
      eventType: NOTIFICATION_EVENT_TYPE.ACCOUNT_LOCKED,
      payload: {
        content: 'Khóa tạm thời do nợ xấu kéo dài chưa khắc phục.',
        actionUrl: `/admin/users/${DEMO_LL_ADMIN_IDS.users.lockedTenant}`,
      },
      isRead: true,
    },
    {
      id: DEMO_LL_ADMIN_IDS.notifications.admBadDebtAlert,
      recipientId: SEED_IDS.users.admin,
      title: 'Phát sinh công nợ quá hạn trên 5 ngày',
      eventType: NOTIFICATION_EVENT_TYPE.INVOICE_OVERDUE,
      payload: {
        content: 'Hóa đơn phòng B201 quá hạn 18 ngày, đủ điều kiện cảnh báo nợ xấu.',
        actionUrl: '/admin/dashboard',
      },
      isRead: true,
    },
  ];
  for (const n of notifications) {
    await prisma.notification.upsert({
      where: { id: n.id },
      update: {},
      create: n,
    });
  }

  // Audit logs đa dạng loại action & trải đều ngày cho /admin/audit-logs
  const auditLogs = [
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.userLocked,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.USER,
      entityId: DEMO_LL_ADMIN_IDS.users.lockedTenant,
      action: AUDIT_ACTION.USER_LOCKED,
      oldData: { accountStatus: 'ACTIVE' },
      newData: { accountStatus: 'LOCKED', reason: 'Nợ xấu kéo dài chưa thanh toán.' },
      createdAt: new Date(dates.now.getTime() - 12 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.roomLockedD302,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.ROOM,
      entityId: DEMO_LL_ADMIN_IDS.rooms.d302AdminLocked,
      action: AUDIT_ACTION.ROOM_ADMIN_LOCKED,
      oldData: { adminLocked: false },
      newData: { adminLocked: true, reason: 'Xác minh khiếu nại báo giá điện nước.' },
      createdAt: new Date(dates.now.getTime() - 1 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.invoiceIssued,
      actorId: SEED_IDS.users.landlord1,
      entityType: AUDIT_ENTITY_TYPE.INVOICE,
      entityId: SEED_IDS.invoices.inv1Paid,
      action: AUDIT_ACTION.INVOICE_ISSUED,
      oldData: { status: 'DRAFT' },
      newData: { status: 'ISSUED', totalAmount: 4524000 },
      createdAt: new Date(dates.now.getTime() - 10 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.proofRejected,
      actorId: SEED_IDS.users.landlord1,
      entityType: AUDIT_ENTITY_TYPE.INVOICE_PAYMENT_PROOF,
      entityId: SEED_IDS.paymentProofs.inv2Pending,
      action: AUDIT_ACTION.PAYMENT_PROOF_REJECTED,
      oldData: { status: 'PENDING' },
      newData: { status: 'REJECTED', reason: 'Ảnh chụp mờ mã tham chiếu giao dịch.' },
      createdAt: new Date(dates.now.getTime() - 4 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.contractRenewed,
      actorId: SEED_IDS.users.landlord1,
      entityType: AUDIT_ENTITY_TYPE.CONTRACT,
      entityId: SEED_IDS.contracts.c1Active,
      action: AUDIT_ACTION.CONTRACT_RENEWED,
      oldData: { durationMonths: 6 },
      newData: { durationMonths: 12 },
      createdAt: new Date(dates.now.getTime() - 20 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.liquidationCreated,
      actorId: SEED_IDS.users.landlord1,
      entityType: AUDIT_ENTITY_TYPE.LIQUIDATION,
      entityId: DEMO_LL_ADMIN_IDS.liquidations.c11AwaitingRefund,
      action: AUDIT_ACTION.LIQUIDATION_CREATED,
      oldData: Prisma.DbNull,
      newData: { status: 'AWAITING_REFUND', finalBalance: -1500000 },
      createdAt: new Date(dates.now.getTime() - 2 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.complaintInvestigated,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
      entityId: DEMO_LL_ADMIN_IDS.complaints.investigatingMisrep,
      action: AUDIT_ACTION.COMPLAINT_INVESTIGATED,
      oldData: { status: 'SUBMITTED' },
      newData: { status: 'INVESTIGATING' },
      createdAt: new Date(dates.now.getTime() - 3 * DAY_MS),
    },
    {
      id: DEMO_LL_ADMIN_IDS.auditLogs.complaintResolved,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.COMPLAINT,
      entityId: DEMO_LL_ADMIN_IDS.complaints.rejectedFraud,
      action: AUDIT_ACTION.COMPLAINT_RESOLVED,
      oldData: { status: 'INVESTIGATING' },
      newData: { status: 'REJECTED', resolution: 'Ảnh thực tế khớp tin đăng.' },
      createdAt: new Date(dates.now.getTime() - 6 * DAY_MS),
    },
  ];
  for (const log of auditLogs) {
    await prisma.auditLog.upsert({
      where: { id: log.id },
      update: {},
      create: log,
    });
  }
}

export async function seedLandlordAndAdminDemoData(
  passwordHash: string,
  dates: SeedDates,
): Promise<void> {
  await seedAdminAndResidentUsers(passwordHash);
  await seedPropertiesRoomsAndKyc(dates);
  await seedLandlordViewingsAndRequests(dates);
  await seedLandlordContractsResidentsAndInvoices(dates);
  await seedRepairsComplaintsNotificationsAndAudits(dates);
}
