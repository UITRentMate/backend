import bcrypt from 'bcrypt';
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
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
} from '../src/common/constants/chat.constants';
import {
  ACTIVE_TERMINATION_NOTICE_STATUSES,
  LIQUIDATION_STATUS,
  LIQUIDATION_TARGET_ROOM_STATUS,
  RENEWAL_STATUS,
  TERMINATION_NOTICE_STATUS,
} from '../src/common/constants/contract-lifecycle.constants';
import {
  CONTRACT_STATUS,
  DEPOSIT_RECEIPT_STATUS,
  LANDLORD_APPLICATION_STATUS,
  LIVE_CONTRACT_STATUSES,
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
  ROOMMATE_GROUP_INVITATION_STATUS,
  ROOMMATE_GROUP_MEMBER_ROLE,
  ROOMMATE_GROUP_STATUS,
  ROOMMATE_PROFILE_STATUS,
  SLEEP_SCHEDULE,
} from '../src/common/constants/roommate.constants';
import { prisma } from '../src/infrastructure/database/prisma';
import { shiftCalendarDate } from '../src/modules/admin-dashboard/admin-dashboard.helpers';
import { BCRYPT_ROUNDS } from '../src/modules/auth/auth.service';
import {
  VIEWING_SOURCE,
  VIEWING_STATUS,
} from '../src/modules/viewing-appointments/viewing-appointment.types';
import {
  SEED_IDS,
  assertSeedAllowed,
  assertSeedPassword,
  buildPlaceholderImageUrl,
  buildSeedDates,
  type SeedDates,
} from './seed.helpers';

const DAY_MS = 24 * 60 * 60 * 1000;

async function seedUsers(passwordHash: string): Promise<void> {
  const users = [
    {
      id: SEED_IDS.users.admin,
      fullName: 'Quản Trị Viên RentMate',
      email: 'admin@rentmate.local',
      phone: '0901000001',
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.landlord1,
      fullName: 'Nguyễn Văn Minh',
      email: 'landlord1@rentmate.local',
      phone: '0901000002',
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.landlord2,
      fullName: 'Trần Thị Hoa',
      email: 'landlord2@rentmate.local',
      phone: '0901000003',
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant1,
      fullName: 'Lê Hoàng An',
      email: 'tenant1@rentmate.local',
      phone: '0901000004',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant2,
      fullName: 'Phạm Thu Hà',
      email: 'tenant2@rentmate.local',
      phone: '0901000005',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant3,
      fullName: 'Võ Đức Anh',
      email: 'tenant3@rentmate.local',
      phone: '0901000006',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant4,
      fullName: 'Đặng Gia Huy',
      email: 'tenant4@rentmate.local',
      phone: '0901000007',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant5,
      fullName: 'Bùi Ngọc Linh',
      email: 'tenant5@rentmate.local',
      phone: '0901000008',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: false,
    },
    {
      id: SEED_IDS.users.tenant6,
      fullName: 'Hoàng Quốc Bảo',
      email: 'tenant6@rentmate.local',
      phone: '0901000009',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      hasBadDebt: true,
    },
  ];

  for (const user of users) {
    const existingByEmail = await prisma.user.findUnique({
      where: { email: user.email },
      select: { id: true },
    });
    if (existingByEmail) {
      continue;
    }
    const existingByPhone = await prisma.user.findUnique({
      where: { phone: user.phone },
      select: { id: true, email: true },
    });
    if (existingByPhone) {
      console.warn(
        `[SEED_WARN] Bo qua user ${user.email} vi so dien thoai da duoc dung boi ${existingByPhone.email}.`,
      );
      continue;
    }
    await prisma.user.create({
      data: {
        ...user,
        passwordHash,
      },
    });
  }
}

async function seedAmenities(): Promise<void> {
  const amenities = [
    { id: SEED_IDS.amenities.parking, name: 'Gửi xe', scope: 'PROPERTY' },
    { id: SEED_IDS.amenities.security, name: 'Bảo vệ 24/7', scope: 'PROPERTY' },
    { id: SEED_IDS.amenities.camera, name: 'Camera an ninh', scope: 'PROPERTY' },
    { id: SEED_IDS.amenities.ac, name: 'Máy lạnh', scope: 'ROOM' },
    { id: SEED_IDS.amenities.balcony, name: 'Ban công', scope: 'ROOM' },
    { id: SEED_IDS.amenities.fridge, name: 'Tủ lạnh', scope: 'ROOM' },
    { id: SEED_IDS.amenities.wifi, name: 'Wi-Fi', scope: 'BOTH' },
    { id: SEED_IDS.amenities.washer, name: 'Máy giặt', scope: 'BOTH' },
  ];

  for (const amenity of amenities) {
    await prisma.amenity.upsert({
      where: { name: amenity.name },
      update: { scope: amenity.scope },
      create: amenity,
    });
  }
}

async function ensureRoom(data: {
  id: string;
  propertyId: string;
  roomCode: string;
  floor: number;
  areaM2: number;
  maxOccupants: number;
  monthlyRent: number;
  depositRequired: number;
  electricityRate: number;
  waterRate: number;
  occupancyStatus: string;
  visibilityStatus: 'VISIBLE' | 'HIDDEN';
  adminLocked?: boolean;
  adminLockReason?: string | null;
  adminLockedAt?: Date | null;
}): Promise<string> {
  const existingById = await prisma.room.findUnique({
    where: { id: data.id },
    select: { id: true },
  });
  if (existingById) {
    return existingById.id;
  }
  const existingByCode = await prisma.room.findFirst({
    where: {
      propertyId: data.propertyId,
      roomCode: { equals: data.roomCode, mode: 'insensitive' },
    },
    select: { id: true },
  });
  if (existingByCode) {
    return existingByCode.id;
  }
  await prisma.room.create({
    data: {
      ...data,
      isArchived: false,
      adminLocked: data.adminLocked ?? false,
      adminLockReason: data.adminLockReason ?? null,
      adminLockedAt: data.adminLockedAt ?? null,
    },
  });
  return data.id;
}

async function seedPropertiesAndRooms(dates: SeedDates): Promise<void> {
  const properties = [
    {
      id: SEED_IDS.properties.propA,
      landlordId: SEED_IDS.users.landlord1,
      name: 'Khu trọ Hòa Hưng',
      address: '120 Cách Mạng Tháng 8, Phường 10, Quận 3, TP.HCM',
      houseRules: 'Giữ yên tĩnh sau 22h30, không nuôi thú cưng lớn trong phòng.',
      coverImageUrl: buildPlaceholderImageUrl('Khu tro Hoa Hung'),
      status: 'ACTIVE',
    },
    {
      id: SEED_IDS.properties.propB,
      landlordId: SEED_IDS.users.landlord1,
      name: 'Căn hộ Mini Làng Đại Học',
      address: 'Đường Hàn Thuyên, Khu phố 6, TP. Thủ Đức, TP.HCM',
      houseRules: 'Cổng khóa vân tay 24/7, khách ở qua đêm cần đăng ký tạm trú.',
      coverImageUrl: buildPlaceholderImageUrl('Can ho Mini Lang Dai Hoc'),
      status: 'ACTIVE',
    },
    {
      id: SEED_IDS.properties.propC,
      landlordId: SEED_IDS.users.landlord2,
      name: 'Nhà trọ Tân Bình',
      address: '45 Nguyễn Thái Bình, Phường 4, Quận Tân Bình, TP.HCM',
      houseRules: 'Không hút thuốc tại hành lang chung.',
      coverImageUrl: buildPlaceholderImageUrl('Nha tro Tan Binh'),
      status: 'ACTIVE',
    },
  ];

  for (const prop of properties) {
    await prisma.property.upsert({
      where: { id: prop.id },
      update: {
        name: prop.name,
        address: prop.address,
        status: prop.status,
      },
      create: prop,
    });
  }

  const rooms = [
    { id: SEED_IDS.rooms.a101, propertyId: SEED_IDS.properties.propA, roomCode: 'A101', floor: 1, areaM2: 24, maxOccupants: 2, monthlyRent: 3800000, depositRequired: 3800000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.a102, propertyId: SEED_IDS.properties.propA, roomCode: 'A102', floor: 1, areaM2: 26, maxOccupants: 2, monthlyRent: 4200000, depositRequired: 4200000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.a201, propertyId: SEED_IDS.properties.propA, roomCode: 'A201', floor: 2, areaM2: 22, maxOccupants: 2, monthlyRent: 3500000, depositRequired: 3500000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.a202, propertyId: SEED_IDS.properties.propA, roomCode: 'A202', floor: 2, areaM2: 25, maxOccupants: 2, monthlyRent: 4000000, depositRequired: 4000000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.a203, propertyId: SEED_IDS.properties.propA, roomCode: 'A203', floor: 2, areaM2: 28, maxOccupants: 3, monthlyRent: 4600000, depositRequired: 4600000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.a301, propertyId: SEED_IDS.properties.propA, roomCode: 'A301', floor: 3, areaM2: 22, maxOccupants: 2, monthlyRent: 3400000, depositRequired: 3400000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'MAINTENANCE', visibilityStatus: 'HIDDEN' as const },
    { id: SEED_IDS.rooms.b101, propertyId: SEED_IDS.properties.propB, roomCode: 'B101', floor: 1, areaM2: 25, maxOccupants: 2, monthlyRent: 3200000, depositRequired: 3200000, electricityRate: 3500, waterRate: 15000, occupancyStatus: 'HELD', visibilityStatus: 'VISIBLE' as const },
    {
      id: SEED_IDS.rooms.b102,
      propertyId: SEED_IDS.properties.propB,
      roomCode: 'B102',
      floor: 1,
      areaM2: 27,
      maxOccupants: 2,
      monthlyRent: 3500000,
      depositRequired: 3500000,
      electricityRate: 3500,
      waterRate: 15000,
      occupancyStatus: 'VACANT',
      visibilityStatus: 'VISIBLE' as const,
      adminLocked: true,
      adminLockReason: 'Chờ xác minh phản ánh thông tin tin đăng phòng.',
      adminLockedAt: new Date(dates.now.getTime() - 2 * DAY_MS),
    },
    { id: SEED_IDS.rooms.b201, propertyId: SEED_IDS.properties.propB, roomCode: 'B201', floor: 2, areaM2: 26, maxOccupants: 2, monthlyRent: 3600000, depositRequired: 3600000, electricityRate: 3500, waterRate: 15000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.c101, propertyId: SEED_IDS.properties.propC, roomCode: 'C101', floor: 1, areaM2: 23, maxOccupants: 2, monthlyRent: 3900000, depositRequired: 3900000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'VACANT', visibilityStatus: 'VISIBLE' as const },
    { id: SEED_IDS.rooms.c102, propertyId: SEED_IDS.properties.propC, roomCode: 'C102', floor: 1, areaM2: 29, maxOccupants: 3, monthlyRent: 4800000, depositRequired: 4800000, electricityRate: 3800, waterRate: 18000, occupancyStatus: 'RENTED', visibilityStatus: 'VISIBLE' as const },
  ];

  for (const room of rooms) {
    await ensureRoom(room);
  }

  const imageEntries = Object.entries(SEED_IDS.roomImages) as Array<
    [keyof typeof SEED_IDS.rooms, string]
  >;
  for (const [key, imageId] of imageEntries) {
    await prisma.roomImage.upsert({
      where: { id: imageId },
      update: {},
      create: {
        id: imageId,
        roomId: SEED_IDS.rooms[key],
        imageUrl: buildPlaceholderImageUrl(`Room ${key.toUpperCase()}`),
        sortOrder: 0,
      },
    });
  }

  const serviceFees = [
    { id: SEED_IDS.roomServiceFees.a101Trash, roomId: SEED_IDS.rooms.a101, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.a101Wifi, roomId: SEED_IDS.rooms.a101, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000, isRequired: false },
    { id: SEED_IDS.roomServiceFees.a102Trash, roomId: SEED_IDS.rooms.a102, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.a102Wifi, roomId: SEED_IDS.rooms.a102, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000, isRequired: false },
    { id: SEED_IDS.roomServiceFees.a201Trash, roomId: SEED_IDS.rooms.a201, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.a202Trash, roomId: SEED_IDS.rooms.a202, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.a203Trash, roomId: SEED_IDS.rooms.a203, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.a301Trash, roomId: SEED_IDS.rooms.a301, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.b101Wifi, roomId: SEED_IDS.rooms.b101, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.b102Wifi, roomId: SEED_IDS.rooms.b102, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.b201Wifi, roomId: SEED_IDS.rooms.b201, feeName: 'Wi-Fi chung', monthlyAmount: 80000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.c101Wifi, roomId: SEED_IDS.rooms.c101, feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true },
    { id: SEED_IDS.roomServiceFees.c102Wifi, roomId: SEED_IDS.rooms.c102, feeName: 'Wi-Fi chung', monthlyAmount: 100000, isRequired: true },
  ];
  for (const fee of serviceFees) {
    await prisma.roomServiceFee.upsert({
      where: { id: fee.id },
      update: {},
      create: fee,
    });
  }

  for (const propertyId of Object.values(SEED_IDS.properties)) {
    for (const amenityId of [
      SEED_IDS.amenities.parking,
      SEED_IDS.amenities.security,
      SEED_IDS.amenities.camera,
      SEED_IDS.amenities.wifi,
    ]) {
      await prisma.propertyAmenity.upsert({
        where: { propertyId_amenityId: { propertyId, amenityId } },
        update: {},
        create: { propertyId, amenityId },
      });
    }
  }

  for (const roomId of Object.values(SEED_IDS.rooms)) {
    for (const amenityId of [
      SEED_IDS.amenities.ac,
      SEED_IDS.amenities.fridge,
      SEED_IDS.amenities.wifi,
    ]) {
      await prisma.roomAmenity.upsert({
        where: { roomId_amenityId: { roomId, amenityId } },
        update: {},
        create: { roomId, amenityId },
      });
    }
  }
}

async function seedLandlordApplications(dates: SeedDates): Promise<void> {
  const approvedApps = [
    {
      id: SEED_IDS.landlordApplications.landlord1,
      userId: SEED_IDS.users.landlord1,
      reviewerId: SEED_IDS.users.admin,
      status: LANDLORD_APPLICATION_STATUS.APPROVED,
      rejectionReason: null,
      reviewedAt: new Date(dates.now.getTime() - 40 * DAY_MS),
    },
    {
      id: SEED_IDS.landlordApplications.landlord2,
      userId: SEED_IDS.users.landlord2,
      reviewerId: SEED_IDS.users.admin,
      status: LANDLORD_APPLICATION_STATUS.APPROVED,
      rejectionReason: null,
      reviewedAt: new Date(dates.now.getTime() - 35 * DAY_MS),
    },
    {
      id: SEED_IDS.landlordApplications.tenant5Rejected,
      userId: SEED_IDS.users.tenant5,
      reviewerId: SEED_IDS.users.admin,
      status: LANDLORD_APPLICATION_STATUS.REJECTED,
      rejectionReason: 'Ảnh mặt sau CCCD bị mờ, vui lòng chụp lại rõ nét.',
      reviewedAt: new Date(dates.now.getTime() - 5 * DAY_MS),
    },
  ];

  for (const app of approvedApps) {
    await prisma.landlordApplication.upsert({
      where: { id: app.id },
      update: {},
      create: {
        ...app,
        cccdFrontUrl: buildPlaceholderImageUrl('CCCD Front'),
        cccdBackUrl: buildPlaceholderImageUrl('CCCD Back'),
        ownershipProofUrl: buildPlaceholderImageUrl('Ownership Proof'),
        submittedAt: new Date(dates.now.getTime() - 45 * DAY_MS),
      },
    });
  }

  const existingPending = await prisma.landlordApplication.findFirst({
    where: {
      userId: SEED_IDS.users.tenant3,
      status: LANDLORD_APPLICATION_STATUS.PENDING,
    },
    select: { id: true },
  });
  if (!existingPending) {
    await prisma.landlordApplication.create({
      data: {
        id: SEED_IDS.landlordApplications.tenant3Pending,
        userId: SEED_IDS.users.tenant3,
        cccdFrontUrl: buildPlaceholderImageUrl('KYC Pending Front'),
        cccdBackUrl: buildPlaceholderImageUrl('KYC Pending Back'),
        ownershipProofUrl: buildPlaceholderImageUrl('KYC Pending Proof'),
        status: LANDLORD_APPLICATION_STATUS.PENDING,
        submittedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
      },
    });
  }
}

async function seedViewingsAndRentalRequests(dates: SeedDates): Promise<void> {
  const appointments = [
    {
      id: SEED_IDS.viewingAppointments.appt1,
      slotId: SEED_IDS.viewingSlots.appt1Slot,
      roomId: SEED_IDS.rooms.a202,
      tenantId: SEED_IDS.users.tenant5,
      proposedBy: SEED_IDS.users.tenant5,
      source: VIEWING_SOURCE.INTERNAL,
      guestName: null,
      contactPhone: '0901000008',
      status: VIEWING_STATUS.CONFIRMED,
      startAt: dates.vietnamDateTime(dates.todayDate, '10:00'),
      isSelected: true,
      note: 'Hẹn xem phòng A202 buổi sáng.',
    },
    {
      id: SEED_IDS.viewingAppointments.appt2External,
      slotId: SEED_IDS.viewingSlots.appt2Slot,
      roomId: SEED_IDS.rooms.a203,
      tenantId: null,
      proposedBy: SEED_IDS.users.landlord1,
      source: VIEWING_SOURCE.EXTERNAL,
      guestName: 'Trần Minh Tuấn',
      contactPhone: '0909888777',
      status: VIEWING_STATUS.PENDING,
      startAt: dates.vietnamDateTime(dates.todayDate, '15:00'),
      isSelected: false,
      note: 'Khách vãng lai gọi điện hẹn xem phòng buổi chiều.',
    },
    {
      id: SEED_IDS.viewingAppointments.appt3,
      slotId: SEED_IDS.viewingSlots.appt3Slot,
      roomId: SEED_IDS.rooms.b201,
      tenantId: SEED_IDS.users.tenant4,
      proposedBy: SEED_IDS.users.tenant4,
      source: VIEWING_SOURCE.INTERNAL,
      guestName: null,
      contactPhone: '0901000007',
      status: VIEWING_STATUS.PENDING,
      startAt: dates.vietnamDateTime(dates.tomorrowDate, '09:30'),
      isSelected: false,
      note: 'Muốn kiểm tra ánh sáng ban công và chỗ để xe.',
    },
    {
      id: SEED_IDS.viewingAppointments.appt4Completed,
      slotId: SEED_IDS.viewingSlots.appt4Slot,
      roomId: SEED_IDS.rooms.c101,
      tenantId: SEED_IDS.users.tenant4,
      proposedBy: SEED_IDS.users.tenant4,
      source: VIEWING_SOURCE.INTERNAL,
      guestName: null,
      contactPhone: '0901000007',
      status: VIEWING_STATUS.COMPLETED,
      startAt: new Date(dates.now.getTime() - 2 * DAY_MS),
      isSelected: true,
      note: 'Đã khảo sát trực tiếp phòng C101.',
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
        source: appt.source,
        guestName: appt.guestName,
        contactPhone: appt.contactPhone,
        status: appt.status,
        note: appt.note,
      },
    });
    await prisma.viewingTimeOption.upsert({
      where: { id: appt.slotId },
      update: { startAt: appt.startAt, isSelected: appt.isSelected },
      create: {
        id: appt.slotId,
        appointmentId: appt.id,
        proposedBy: appt.proposedBy,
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
      id: SEED_IDS.rentalRequests.rr1Pending,
      roomId: SEED_IDS.rooms.a202,
      tenantId: SEED_IDS.users.tenant4,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 7)),
      durationMonths: 12,
      message: 'Em là sinh viên năm 3, muốn thuê lâu dài từ tuần sau.',
      status: 'PENDING',
      reviewedAt: null,
    },
    {
      id: SEED_IDS.rentalRequests.rr2Approved,
      roomId: SEED_IDS.rooms.a101,
      tenantId: SEED_IDS.users.tenant1,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -60)),
      durationMonths: 12,
      message: 'Thuê phòng A101.',
      status: 'APPROVED',
      reviewedAt: new Date(dates.now.getTime() - 62 * DAY_MS),
    },
    {
      id: SEED_IDS.rentalRequests.rr3Approved,
      roomId: SEED_IDS.rooms.a201,
      tenantId: SEED_IDS.users.tenant3,
      desiredStartDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 5)),
      durationMonths: 6,
      message: 'Đồng ý mức cọc và giá phòng A201.',
      status: 'APPROVED',
      reviewedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
    },
  ];

  for (const req of requests) {
    const existingById = await prisma.rentalRequest.findUnique({
      where: { id: req.id },
      select: { id: true },
    });
    if (existingById) {
      continue;
    }
    if (req.status === 'PENDING') {
      const existingPending = await prisma.rentalRequest.findFirst({
        where: {
          tenantId: req.tenantId,
          roomId: req.roomId,
          status: 'PENDING',
        },
        select: { id: true },
      });
      if (existingPending) {
        continue;
      }
    }
    await prisma.rentalRequest.create({ data: req });
  }
}

async function ensureContract(data: {
  id: string;
  roomId: string;
  tenantId: string;
  rentalRequestId?: string | null;
  startDate: Date;
  endDate: Date;
  status: string;
  rentSnapshot: number;
  depositSnapshot: number;
  electricityRate: number;
  waterRate: number;
  acceptedAt?: Date | null;
  depositDeadlineAt?: Date | null;
  activatedAt?: Date | null;
}): Promise<boolean> {
  const existingById = await prisma.contract.findUnique({
    where: { id: data.id },
    select: { id: true },
  });
  if (existingById) {
    return true;
  }
  if ((LIVE_CONTRACT_STATUSES as readonly string[]).includes(data.status)) {
    const existingLive = await prisma.contract.findFirst({
      where: {
        roomId: data.roomId,
        status: { in: [...LIVE_CONTRACT_STATUSES] },
      },
      select: { id: true },
    });
    if (existingLive) {
      return false;
    }
  }
  await prisma.contract.create({
    data: {
      ...data,
      rentalRequestId: data.rentalRequestId ?? null,
      acceptedAt: data.acceptedAt ?? null,
      depositDeadlineAt: data.depositDeadlineAt ?? null,
      activatedAt: data.activatedAt ?? null,
    },
  });
  return true;
}

async function seedContractsDepositsAndResidents(dates: SeedDates): Promise<void> {
  const c1Ok = await ensureContract({
    id: SEED_IDS.contracts.c1Active,
    roomId: SEED_IDS.rooms.a101,
    tenantId: SEED_IDS.users.tenant1,
    rentalRequestId: SEED_IDS.rentalRequests.rr2Approved,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -60)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 305)),
    status: CONTRACT_STATUS.ACTIVE,
    rentSnapshot: 3800000,
    depositSnapshot: 3800000,
    electricityRate: 3800,
    waterRate: 18000,
    acceptedAt: new Date(dates.now.getTime() - 61 * DAY_MS),
    activatedAt: new Date(dates.now.getTime() - 60 * DAY_MS),
  });
  const c2Ok = await ensureContract({
    id: SEED_IDS.contracts.c2Active,
    roomId: SEED_IDS.rooms.a102,
    tenantId: SEED_IDS.users.tenant2,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -45)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 320)),
    status: CONTRACT_STATUS.ACTIVE,
    rentSnapshot: 4200000,
    depositSnapshot: 4200000,
    electricityRate: 3800,
    waterRate: 18000,
    acceptedAt: new Date(dates.now.getTime() - 46 * DAY_MS),
    activatedAt: new Date(dates.now.getTime() - 45 * DAY_MS),
  });
  const c3Ok = await ensureContract({
    id: SEED_IDS.contracts.c3AwaitingDeposit,
    roomId: SEED_IDS.rooms.a201,
    tenantId: SEED_IDS.users.tenant3,
    rentalRequestId: SEED_IDS.rentalRequests.rr3Approved,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 5)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 370)),
    status: CONTRACT_STATUS.AWAITING_DEPOSIT,
    rentSnapshot: 3500000,
    depositSnapshot: 3500000,
    electricityRate: 3800,
    waterRate: 18000,
    acceptedAt: new Date(dates.now.getTime() - 1 * DAY_MS),
    depositDeadlineAt: new Date(dates.now.getTime() + 2 * DAY_MS),
  });
  await ensureContract({
    id: SEED_IDS.contracts.c4Draft,
    roomId: SEED_IDS.rooms.b101,
    tenantId: SEED_IDS.users.tenant4,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 10)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 375)),
    status: CONTRACT_STATUS.DRAFT,
    rentSnapshot: 3200000,
    depositSnapshot: 3200000,
    electricityRate: 3500,
    waterRate: 15000,
  });
  const c5Ok = await ensureContract({
    id: SEED_IDS.contracts.c5Active,
    roomId: SEED_IDS.rooms.c102,
    tenantId: SEED_IDS.users.tenant5,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -30)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 335)),
    status: CONTRACT_STATUS.ACTIVE,
    rentSnapshot: 4800000,
    depositSnapshot: 4800000,
    electricityRate: 3800,
    waterRate: 18000,
    acceptedAt: new Date(dates.now.getTime() - 31 * DAY_MS),
    activatedAt: new Date(dates.now.getTime() - 30 * DAY_MS),
  });
  await ensureContract({
    id: SEED_IDS.contracts.c6Terminated,
    roomId: SEED_IDS.rooms.b201,
    tenantId: SEED_IDS.users.tenant6,
    startDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -180)),
    endDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -20)),
    status: CONTRACT_STATUS.TERMINATED,
    rentSnapshot: 3600000,
    depositSnapshot: 3600000,
    electricityRate: 3500,
    waterRate: 15000,
    acceptedAt: new Date(dates.now.getTime() - 181 * DAY_MS),
    activatedAt: new Date(dates.now.getTime() - 180 * DAY_MS),
  });

  if (c1Ok) {
    await prisma.contractServiceFee.upsert({
      where: { id: SEED_IDS.contractServiceFees.c1Trash },
      update: {},
      create: { id: SEED_IDS.contractServiceFees.c1Trash, contractId: SEED_IDS.contracts.c1Active, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000 },
    });
    await prisma.contractServiceFee.upsert({
      where: { id: SEED_IDS.contractServiceFees.c1Wifi },
      update: {},
      create: { id: SEED_IDS.contractServiceFees.c1Wifi, contractId: SEED_IDS.contracts.c1Active, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000 },
    });
    await prisma.handoverRecord.upsert({
      where: { contractId: SEED_IDS.contracts.c1Active },
      update: {},
      create: {
        id: SEED_IDS.handoverRecords.c1,
        contractId: SEED_IDS.contracts.c1Active,
        electricityE0: 1200,
        waterW0: 40,
        electricPhotoUrl: buildPlaceholderImageUrl('E0 A101'),
        waterPhotoUrl: buildPlaceholderImageUrl('W0 A101'),
      },
    });
    await prisma.contractResident.upsert({
      where: { contractId_userId: { contractId: SEED_IDS.contracts.c1Active, userId: SEED_IDS.users.tenant1 } },
      update: {},
      create: { contractId: SEED_IDS.contracts.c1Active, userId: SEED_IDS.users.tenant1 },
    });
  }

  if (c2Ok) {
    await prisma.contractServiceFee.upsert({
      where: { id: SEED_IDS.contractServiceFees.c2Trash },
      update: {},
      create: { id: SEED_IDS.contractServiceFees.c2Trash, contractId: SEED_IDS.contracts.c2Active, feeName: 'Phí rác sinh hoạt', monthlyAmount: 50000 },
    });
    await prisma.contractServiceFee.upsert({
      where: { id: SEED_IDS.contractServiceFees.c2Wifi },
      update: {},
      create: { id: SEED_IDS.contractServiceFees.c2Wifi, contractId: SEED_IDS.contracts.c2Active, feeName: 'Wi-Fi tốc độ cao', monthlyAmount: 100000 },
    });
    await prisma.handoverRecord.upsert({
      where: { contractId: SEED_IDS.contracts.c2Active },
      update: {},
      create: {
        id: SEED_IDS.handoverRecords.c2,
        contractId: SEED_IDS.contracts.c2Active,
        electricityE0: 850,
        waterW0: 25,
        electricPhotoUrl: buildPlaceholderImageUrl('E0 A102'),
        waterPhotoUrl: buildPlaceholderImageUrl('W0 A102'),
      },
    });
    await prisma.contractResident.upsert({
      where: { contractId_userId: { contractId: SEED_IDS.contracts.c2Active, userId: SEED_IDS.users.tenant2 } },
      update: {},
      create: { contractId: SEED_IDS.contracts.c2Active, userId: SEED_IDS.users.tenant2 },
    });
    await prisma.residentInvitation.upsert({
      where: { id: SEED_IDS.residentInvitations.invTenant3 },
      update: {},
      create: {
        id: SEED_IDS.residentInvitations.invTenant3,
        contractId: SEED_IDS.contracts.c2Active,
        invitedUserId: SEED_IDS.users.tenant3,
        invitedById: SEED_IDS.users.tenant2,
        status: RESIDENT_INVITATION_STATUS.PENDING,
        expiresAt: new Date(dates.now.getTime() + 3 * DAY_MS),
      },
    });
  }

  if (c5Ok) {
    await prisma.contractServiceFee.upsert({
      where: { id: SEED_IDS.contractServiceFees.c5Wifi },
      update: {},
      create: { id: SEED_IDS.contractServiceFees.c5Wifi, contractId: SEED_IDS.contracts.c5Active, feeName: 'Wi-Fi chung', monthlyAmount: 100000 },
    });
    await prisma.handoverRecord.upsert({
      where: { contractId: SEED_IDS.contracts.c5Active },
      update: {},
      create: {
        id: SEED_IDS.handoverRecords.c5,
        contractId: SEED_IDS.contracts.c5Active,
        electricityE0: 500,
        waterW0: 15,
        electricPhotoUrl: buildPlaceholderImageUrl('E0 C102'),
        waterPhotoUrl: buildPlaceholderImageUrl('W0 C102'),
      },
    });
    await prisma.contractResident.upsert({
      where: { contractId_userId: { contractId: SEED_IDS.contracts.c5Active, userId: SEED_IDS.users.tenant5 } },
      update: {},
      create: { contractId: SEED_IDS.contracts.c5Active, userId: SEED_IDS.users.tenant5 },
    });
  }

  if (c3Ok) {
    const existingPendingDeposit = await prisma.depositReceipt.findFirst({
      where: {
        contractId: SEED_IDS.contracts.c3AwaitingDeposit,
        status: DEPOSIT_RECEIPT_STATUS.PENDING,
      },
      select: { id: true },
    });
    if (!existingPendingDeposit) {
      await prisma.depositReceipt.create({
        data: {
          id: SEED_IDS.depositReceipts.c3Pending,
          contractId: SEED_IDS.contracts.c3AwaitingDeposit,
          amount: 3500000,
          proofUrl: buildPlaceholderImageUrl('Bien nhan coc A201'),
          status: DEPOSIT_RECEIPT_STATUS.PENDING,
          submittedAt: new Date(dates.now.getTime() - 2 * 60 * 60 * 1000),
        },
      });
    }
  }
}

async function ensureInvoice(data: {
  id: string;
  contractId: string;
  invoiceType: string;
  billingMonth: Date;
  status: string;
  baseAmount: number;
  oldDebt?: number;
  totalAmount: number;
  paidAmount: number;
  lateFee?: number;
  dueAt?: Date | null;
  issuedAt?: Date | null;
  paidAt?: Date | null;
}): Promise<string | null> {
  const existingById = await prisma.invoice.findUnique({
    where: { id: data.id },
    select: { id: true },
  });
  if (existingById) {
    return existingById.id;
  }
  const contractExists = await prisma.contract.findUnique({
    where: { id: data.contractId },
    select: { id: true },
  });
  if (!contractExists) {
    return null;
  }
  if (data.invoiceType === INVOICE_TYPE.MONTHLY && data.status !== INVOICE_STATUS.CANCELLED) {
    const existingMonthly = await prisma.invoice.findFirst({
      where: {
        contractId: data.contractId,
        billingMonth: data.billingMonth,
        invoiceType: INVOICE_TYPE.MONTHLY,
        status: { not: INVOICE_STATUS.CANCELLED },
      },
      select: { id: true },
    });
    if (existingMonthly) {
      return existingMonthly.id;
    }
  }
  await prisma.invoice.create({
    data: {
      ...data,
      oldDebt: data.oldDebt ?? 0,
      lateFee: data.lateFee ?? 0,
      dueAt: data.dueAt ?? null,
      issuedAt: data.issuedAt ?? null,
      paidAt: data.paidAt ?? null,
    },
  });
  return data.id;
}

async function seedInvoicesAndMeters(dates: SeedDates): Promise<{
  inv1Id: string | null;
  inv2Id: string | null;
  inv3Id: string | null;
}> {
  const inv1Id = await ensureInvoice({
    id: SEED_IDS.invoices.inv1Paid,
    contractId: SEED_IDS.contracts.c1Active,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: dates.currentBillingMonthDate,
    status: INVOICE_STATUS.PAID,
    baseAmount: 4524000,
    totalAmount: 4524000,
    paidAmount: 4524000,
    issuedAt: new Date(dates.now.getTime() - 10 * DAY_MS),
    dueAt: new Date(dates.now.getTime() - 3 * DAY_MS),
    paidAt: new Date(dates.now.getTime() - 5 * DAY_MS),
  });
  const inv2Id = await ensureInvoice({
    id: SEED_IDS.invoices.inv2PartialOverdue,
    contractId: SEED_IDS.contracts.c2Active,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: dates.currentBillingMonthDate,
    status: INVOICE_STATUS.PARTIALLY_PAID,
    baseAmount: 4726000,
    totalAmount: 4726000,
    paidAmount: 2000000,
    lateFee: 150000,
    issuedAt: new Date(dates.now.getTime() - 10 * DAY_MS),
    dueAt: new Date(dates.now.getTime() - 3 * DAY_MS),
  });
  const inv3Id = await ensureInvoice({
    id: SEED_IDS.invoices.inv3LiquidationOverdue,
    contractId: SEED_IDS.contracts.c6Terminated,
    invoiceType: INVOICE_TYPE.LIQUIDATION,
    billingMonth: dates.prevBillingMonthDate,
    status: INVOICE_STATUS.OVERDUE,
    baseAmount: 1850000,
    totalAmount: 1850000,
    paidAmount: 0,
    lateFee: 750000,
    issuedAt: new Date(dates.now.getTime() - 22 * DAY_MS),
    dueAt: new Date(dates.now.getTime() - 15 * DAY_MS),
  });
  const inv4Id = await ensureInvoice({
    id: SEED_IDS.invoices.inv4Draft,
    contractId: SEED_IDS.contracts.c5Active,
    invoiceType: INVOICE_TYPE.MONTHLY,
    billingMonth: dates.currentBillingMonthDate,
    status: INVOICE_STATUS.DRAFT,
    baseAmount: 4900000,
    totalAmount: 4900000,
    paidAmount: 0,
  });

  if (inv1Id) {
    for (const item of [
      { id: SEED_IDS.invoiceItems.inv1Rent, itemType: INVOICE_ITEM_TYPE.RENT, description: 'Tiền phòng tháng hiện tại', quantity: 1, unitPrice: 3800000, amount: 3800000 },
      { id: SEED_IDS.invoiceItems.inv1Elec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (120 kWh)', quantity: 120, unitPrice: 3800, amount: 456000 },
      { id: SEED_IDS.invoiceItems.inv1Water, itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước (6 m³)', quantity: 6, unitPrice: 18000, amount: 108000 },
      { id: SEED_IDS.invoiceItems.inv1Repair, itemType: INVOICE_ITEM_TYPE.REPAIR, description: 'Thay khóa cửa phụ', quantity: 1, unitPrice: 160000, amount: 160000 },
    ]) {
      await prisma.invoiceItem.upsert({
        where: { id: item.id },
        update: {},
        create: { ...item, invoiceId: inv1Id },
      });
    }
    await prisma.meterReading.upsert({
      where: { invoiceId_meterType: { invoiceId: inv1Id, meterType: METER_TYPE.ELECTRICITY } },
      update: {},
      create: {
        id: SEED_IDS.meterReadings.inv1Elec,
        invoiceId: inv1Id,
        recordedById: SEED_IDS.users.landlord1,
        meterType: METER_TYPE.ELECTRICITY,
        previousValue: 1200,
        currentValue: 1320,
        unitPrice: 3800,
        photoUrl: null,
      },
    });
    await prisma.meterReading.upsert({
      where: { invoiceId_meterType: { invoiceId: inv1Id, meterType: METER_TYPE.WATER } },
      update: {},
      create: {
        id: SEED_IDS.meterReadings.inv1Water,
        invoiceId: inv1Id,
        recordedById: SEED_IDS.users.tenant1,
        meterType: METER_TYPE.WATER,
        previousValue: 40,
        currentValue: 46,
        unitPrice: 18000,
        photoUrl: buildPlaceholderImageUrl('Water A101'),
      },
    });
    await prisma.invoicePaymentProof.upsert({
      where: { id: SEED_IDS.paymentProofs.inv1Confirmed },
      update: {},
      create: {
        id: SEED_IDS.paymentProofs.inv1Confirmed,
        invoiceId: inv1Id,
        submittedById: SEED_IDS.users.tenant1,
        amountReported: 4524000,
        confirmedAmount: 4524000,
        proofUrl: buildPlaceholderImageUrl('Bill da duyet A101'),
        status: PAYMENT_PROOF_STATUS.CONFIRMED,
        confirmedById: SEED_IDS.users.landlord1,
        submittedAt: new Date(dates.now.getTime() - 6 * DAY_MS),
        reviewedAt: new Date(dates.now.getTime() - 5 * DAY_MS),
      },
    });
  }

  if (inv2Id) {
    for (const item of [
      { id: SEED_IDS.invoiceItems.inv2Rent, itemType: INVOICE_ITEM_TYPE.RENT, description: 'Tiền phòng tháng hiện tại', quantity: 1, unitPrice: 4200000, amount: 4200000 },
      { id: SEED_IDS.invoiceItems.inv2Elec, itemType: INVOICE_ITEM_TYPE.ELECTRICITY, description: 'Tiền điện (110 kWh)', quantity: 110, unitPrice: 3800, amount: 418000 },
      { id: SEED_IDS.invoiceItems.inv2Water, itemType: INVOICE_ITEM_TYPE.WATER, description: 'Tiền nước (6 m³)', quantity: 6, unitPrice: 18000, amount: 108000 },
    ]) {
      await prisma.invoiceItem.upsert({
        where: { id: item.id },
        update: {},
        create: { ...item, invoiceId: inv2Id },
      });
    }
    await prisma.meterReading.upsert({
      where: { invoiceId_meterType: { invoiceId: inv2Id, meterType: METER_TYPE.ELECTRICITY } },
      update: {},
      create: {
        id: SEED_IDS.meterReadings.inv2Elec,
        invoiceId: inv2Id,
        recordedById: SEED_IDS.users.landlord1,
        meterType: METER_TYPE.ELECTRICITY,
        previousValue: 850,
        currentValue: 960,
        unitPrice: 3800,
        photoUrl: null,
      },
    });
    await prisma.meterReading.upsert({
      where: { invoiceId_meterType: { invoiceId: inv2Id, meterType: METER_TYPE.WATER } },
      update: {},
      create: {
        id: SEED_IDS.meterReadings.inv2Water,
        invoiceId: inv2Id,
        recordedById: SEED_IDS.users.tenant2,
        meterType: METER_TYPE.WATER,
        previousValue: 25,
        currentValue: 31,
        unitPrice: 18000,
        photoUrl: buildPlaceholderImageUrl('Water A102'),
      },
    });

    const existingPendingProof = await prisma.invoicePaymentProof.findFirst({
      where: { invoiceId: inv2Id, status: PAYMENT_PROOF_STATUS.PENDING },
      select: { id: true },
    });
    if (!existingPendingProof) {
      await prisma.invoicePaymentProof.create({
        data: {
          id: SEED_IDS.paymentProofs.inv2Pending,
          invoiceId: inv2Id,
          submittedById: SEED_IDS.users.tenant2,
          amountReported: 2876000,
          proofUrl: buildPlaceholderImageUrl('Bill chuyen khoan A102'),
          status: PAYMENT_PROOF_STATUS.PENDING,
          submittedAt: new Date(dates.now.getTime() - 60 * 60 * 1000),
        },
      });
    }
  }

  if (inv3Id) {
    await prisma.invoiceItem.upsert({
      where: { id: SEED_IDS.invoiceItems.inv3Damage },
      update: {},
      create: {
        id: SEED_IDS.invoiceItems.inv3Damage,
        invoiceId: inv3Id,
        itemType: INVOICE_ITEM_TYPE.DAMAGE,
        description: 'Bồi thường hư hỏng nội thất sau khi rời phòng',
        quantity: 1,
        unitPrice: 1850000,
        amount: 1850000,
      },
    });
  }

  if (inv4Id) {
    for (const item of [
      {
        id: SEED_IDS.invoiceItems.inv4Rent,
        itemType: INVOICE_ITEM_TYPE.RENT,
        description: 'Tiền phòng dự thảo tháng hiện tại',
        quantity: 1,
        unitPrice: 4800000,
        amount: 4800000,
      },
      {
        id: SEED_IDS.invoiceItems.inv4Wifi,
        itemType: INVOICE_ITEM_TYPE.SERVICE_FEE,
        description: 'Wi-Fi chung',
        quantity: 1,
        unitPrice: 100000,
        amount: 100000,
      },
    ]) {
      await prisma.invoiceItem.upsert({
        where: { id: item.id },
        update: {},
        create: { ...item, invoiceId: inv4Id },
      });
    }
  }

  return { inv1Id, inv2Id, inv3Id };
}

async function seedLifecycleRepairsAndComplaints(
  dates: SeedDates,
  inv1Id: string | null,
  inv3Id: string | null,
): Promise<void> {
  const [c1Exists, c2Exists] = await Promise.all([
    prisma.contract.findUnique({ where: { id: SEED_IDS.contracts.c1Active }, select: { id: true } }),
    prisma.contract.findUnique({ where: { id: SEED_IDS.contracts.c2Active }, select: { id: true } }),
  ]);

  if (c1Exists) {
    const existingPendingRenewal = await prisma.renewalRequest.findFirst({
      where: { contractId: SEED_IDS.contracts.c1Active, status: RENEWAL_STATUS.PENDING },
      select: { id: true },
    });
    if (!existingPendingRenewal) {
      await prisma.renewalRequest.create({
        data: {
          id: SEED_IDS.renewals.c1Pending,
          contractId: SEED_IDS.contracts.c1Active,
          requestedById: SEED_IDS.users.tenant1,
          proposedEndDate: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 485)),
          proposedRent: 3800000,
          note: 'Xin gia hạn thêm 6 tháng giữ nguyên giá thuê.',
          status: RENEWAL_STATUS.PENDING,
        },
      });
    }
  }

  if (c2Exists) {
    const existingActiveNotice = await prisma.terminationNotice.findFirst({
      where: {
        contractId: SEED_IDS.contracts.c2Active,
        status: { in: [...ACTIVE_TERMINATION_NOTICE_STATUSES] },
      },
      select: { id: true },
    });
    if (!existingActiveNotice) {
      await prisma.terminationNotice.create({
        data: {
          id: SEED_IDS.terminationNotices.c2Pending,
          contractId: SEED_IDS.contracts.c2Active,
          requestedById: SEED_IDS.users.tenant2,
          noticeDate: dates.calendarDateUtc(dates.todayDate),
          plannedMoveout: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, 40)),
          reason: 'Chuyển công tác sang quận 7.',
          isShortNotice: false,
          status: TERMINATION_NOTICE_STATUS.PENDING,
        },
      });
    }
  }

  if (inv3Id) {
    await prisma.liquidation.upsert({
      where: { contractId: SEED_IDS.contracts.c6Terminated },
      update: {},
      create: {
        id: SEED_IDS.liquidations.c6Unilateral,
        contractId: SEED_IDS.contracts.c6Terminated,
        invoiceId: inv3Id,
        actualMoveout: dates.calendarDateUtc(shiftCalendarDate(dates.todayDate, -20)),
        depositCredit: 3600000,
        finalBalance: 1850000,
        status: LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
        targetRoomStatus: LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
        unilateralReason: 'Người thuê ngừng liên lạc và không thanh toán phần thiếu.',
        finalizedAt: new Date(dates.now.getTime() - 18 * DAY_MS),
      },
    });
  }

  const tickets = [
    {
      id: SEED_IDS.repairTickets.rt1UrgentOpen,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a101,
      createdById: SEED_IDS.users.tenant1,
      billedInvoiceId: null,
      title: 'Rò rỉ đường ống nước nhà tắm',
      description: 'Nước chảy liên tục dưới chậu rửa mặt, cần xử lý gấp.',
      priority: REPAIR_TICKET_PRIORITY.URGENT,
      status: REPAIR_TICKET_STATUS.OPEN,
    },
    {
      id: SEED_IDS.repairTickets.rt2CommonInProgress,
      propertyId: SEED_IDS.properties.propA,
      roomId: null,
      createdById: SEED_IDS.users.tenant2,
      billedInvoiceId: null,
      title: 'Bóng đèn hành lang tầng 2 nhấp nháy',
      description: 'Đèn cảm biến trước cầu thang tầng 2 chập chờn buổi tối.',
      priority: REPAIR_TICKET_PRIORITY.MEDIUM,
      status: REPAIR_TICKET_STATUS.IN_PROGRESS,
      resolutionPlan: 'Thay bóng LED mới trong ngày mai.',
    },
    {
      id: SEED_IDS.repairTickets.rt3AwaitingConfirm,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a102,
      createdById: SEED_IDS.users.tenant2,
      billedInvoiceId: null,
      title: 'Hỏng bản lề tủ bếp',
      description: 'Cánh tủ bếp bên phải bị xệ.',
      priority: REPAIR_TICKET_PRIORITY.LOW,
      status: REPAIR_TICKET_STATUS.AWAITING_CONFIRMATION,
      resolutionPlan: 'Đã thay cặp bản lề inox mới.',
      repairCost: 250000,
      costBearer: REPAIR_COST_BEARER.TENANT,
      completedAt: new Date(dates.now.getTime() - 12 * 60 * 60 * 1000),
    },
    {
      id: SEED_IDS.repairTickets.rt4ClosedBilled,
      propertyId: SEED_IDS.properties.propA,
      roomId: SEED_IDS.rooms.a101,
      createdById: SEED_IDS.users.tenant1,
      billedInvoiceId: inv1Id,
      title: 'Thay ổ khóa cửa phụ',
      description: 'Người thuê làm mất chìa khóa phụ.',
      priority: REPAIR_TICKET_PRIORITY.LOW,
      status: REPAIR_TICKET_STATUS.CLOSED,
      repairCost: 160000,
      costBearer: REPAIR_COST_BEARER.TENANT,
      completedAt: new Date(dates.now.getTime() - 15 * DAY_MS),
      closedAt: new Date(dates.now.getTime() - 14 * DAY_MS),
    },
  ];

  for (const ticket of tickets) {
    await prisma.repairTicket.upsert({
      where: { id: ticket.id },
      update: {},
      create: ticket,
    });
  }

  for (const attachment of [
    {
      id: SEED_IDS.repairAttachments.rt1Initial,
      ticketId: SEED_IDS.repairTickets.rt1UrgentOpen,
      uploadedById: SEED_IDS.users.tenant1,
      fileUrl: buildPlaceholderImageUrl('Su co ong nuoc'),
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
    },
    {
      id: SEED_IDS.repairAttachments.rt3Initial,
      ticketId: SEED_IDS.repairTickets.rt3AwaitingConfirm,
      uploadedById: SEED_IDS.users.tenant2,
      fileUrl: buildPlaceholderImageUrl('Ban le cu'),
      stage: REPAIR_ATTACHMENT_STAGE.INITIAL,
    },
    {
      id: SEED_IDS.repairAttachments.rt3Completion,
      ticketId: SEED_IDS.repairTickets.rt3AwaitingConfirm,
      uploadedById: SEED_IDS.users.landlord1,
      fileUrl: buildPlaceholderImageUrl('Da thay ban le'),
      stage: REPAIR_ATTACHMENT_STAGE.COMPLETION,
    },
  ]) {
    await prisma.repairAttachment.upsert({
      where: { id: attachment.id },
      update: {},
      create: attachment,
    });
  }

  for (const cmp of [
    {
      id: SEED_IDS.complaints.cmp1Submitted,
      reporterId: SEED_IDS.users.tenant1,
      targetRoomId: SEED_IDS.rooms.a101,
      originTicketId: SEED_IDS.repairTickets.rt1UrgentOpen,
      contractId: c1Exists ? SEED_IDS.contracts.c1Active : null,
      subject: 'Chưa xử lý rò rỉ nước quá 72 giờ',
      reason: COMPLAINT_REASON_CODE.UNRESOLVED_REPAIR_72H,
      description: 'Sự cố rò rỉ nước ảnh hưởng sinh hoạt nhiều ngày nhưng chưa có thợ đến.',
      evidenceUrl: buildPlaceholderImageUrl('Bang chung khieu nai 1'),
      status: COMPLAINT_STATUS.SUBMITTED,
    },
    {
      id: SEED_IDS.complaints.cmp2Investigating,
      reporterId: SEED_IDS.users.tenant2,
      targetUserId: SEED_IDS.users.landlord1,
      contractId: c2Exists ? SEED_IDS.contracts.c2Active : null,
      subject: 'Cần làm rõ khoản phí phạt quá hạn',
      reason: COMPLAINT_REASON_CODE.OTHER,
      description: 'Đã chuyển khoản đúng hạn nhưng hệ thống báo quá hạn do chờ duyệt.',
      status: COMPLAINT_STATUS.INVESTIGATING,
      handledById: SEED_IDS.users.admin,
    },
  ]) {
    await prisma.complaint.upsert({
      where: { id: cmp.id },
      update: {},
      create: cmp,
    });
  }
}

async function seedRoommatesAndChat(dates: SeedDates): Promise<void> {
  const profiles = [
    {
      id: SEED_IDS.roommateProfiles.tenant1,
      userId: SEED_IDS.users.tenant1,
      gender: ROOMMATE_GENDER.MALE,
      preferredGender: PREFERRED_GENDER.MALE,
      districtKeyword: 'Quận 3',
      maxBudget: 3500000,
      sleepSchedule: SLEEP_SCHEDULE.EARLY,
      smoking: false,
      hasPets: false,
      cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
      noiseLevel: NOISE_LEVEL.QUIET,
      university: 'ĐH Công nghệ Thông tin (UIT)',
      major: 'Kỹ thuật phần mềm',
      hometown: 'Đồng Nai',
      bio: 'Thích không gian yên tĩnh, gọn gàng, ngủ trước 23h.',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    },
    {
      id: SEED_IDS.roommateProfiles.tenant3,
      userId: SEED_IDS.users.tenant3,
      gender: ROOMMATE_GENDER.MALE,
      preferredGender: PREFERRED_GENDER.ANY,
      districtKeyword: 'Quận 10',
      maxBudget: 3000000,
      sleepSchedule: SLEEP_SCHEDULE.FLEXIBLE,
      smoking: false,
      hasPets: false,
      cookingFrequency: COOKING_FREQUENCY.FREQUENTLY,
      noiseLevel: NOISE_LEVEL.MODERATE,
      university: 'ĐH Bách Khoa TP.HCM',
      major: 'Khoa học máy tính',
      hometown: 'Đà Nẵng',
      bio: 'Hòa đồng, thích nấu ăn chung cuối tuần.',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    },
    {
      id: SEED_IDS.roommateProfiles.tenant4,
      userId: SEED_IDS.users.tenant4,
      gender: ROOMMATE_GENDER.MALE,
      preferredGender: PREFERRED_GENDER.MALE,
      districtKeyword: 'Quận 3',
      maxBudget: 3200000,
      sleepSchedule: SLEEP_SCHEDULE.EARLY,
      smoking: false,
      hasPets: false,
      cookingFrequency: COOKING_FREQUENCY.OCCASIONALLY,
      noiseLevel: NOISE_LEVEL.QUIET,
      university: 'ĐH Công nghệ Thông tin (UIT)',
      major: 'Hệ thống thông tin',
      hometown: 'Bình Dương',
      bio: 'Sinh viên năm 3, tìm bạn ở ghép sạch sẽ khu Quận 3/10.',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    },
    {
      id: SEED_IDS.roommateProfiles.tenant5,
      userId: SEED_IDS.users.tenant5,
      gender: ROOMMATE_GENDER.FEMALE,
      preferredGender: PREFERRED_GENDER.FEMALE,
      districtKeyword: 'Tân Bình',
      maxBudget: 3500000,
      sleepSchedule: SLEEP_SCHEDULE.LATE,
      smoking: false,
      hasPets: true,
      cookingFrequency: COOKING_FREQUENCY.RARELY,
      noiseLevel: NOISE_LEVEL.MODERATE,
      university: 'ĐH Kinh tế TP.HCM',
      major: 'Marketing',
      hometown: 'Cần Thơ',
      bio: 'Có nuôi mèo nhỏ hiền lành, ưu tiên gần sân bay.',
      status: ROOMMATE_PROFILE_STATUS.SEARCHING,
    },
  ];

  for (const profile of profiles) {
    await prisma.roommateProfile.upsert({
      where: { userId: profile.userId },
      update: {},
      create: profile,
    });
  }

  const ensureConnection = async (data: {
    id: string;
    senderProfileId: string;
    receiverProfileId: string;
    matchScore: number;
    message: string;
    status: string;
    respondedAt?: Date | null;
    acceptedAt?: Date | null;
  }): Promise<string> => {
    const existing = await prisma.roommateConnection.findFirst({
      where: {
        status: { in: [ROOMMATE_CONNECTION_STATUS.PENDING, ROOMMATE_CONNECTION_STATUS.ACCEPTED] },
        OR: [
          { senderProfileId: data.senderProfileId, receiverProfileId: data.receiverProfileId },
          { senderProfileId: data.receiverProfileId, receiverProfileId: data.senderProfileId },
        ],
      },
      select: { id: true },
    });
    if (existing) {
      return existing.id;
    }
    await prisma.roommateConnection.create({
      data: {
        ...data,
        respondedAt: data.respondedAt ?? null,
        acceptedAt: data.acceptedAt ?? null,
      },
    });
    return data.id;
  };

  const connId = await ensureConnection({
    id: SEED_IDS.roommateConnections.t1T4Accepted,
    senderProfileId: SEED_IDS.roommateProfiles.tenant1,
    receiverProfileId: SEED_IDS.roommateProfiles.tenant4,
    matchScore: 92.5,
    message: 'Chào Huy, lịch sinh hoạt của hai anh em khá giống nhau!',
    status: ROOMMATE_CONNECTION_STATUS.ACCEPTED,
    respondedAt: new Date(dates.now.getTime() - 4 * DAY_MS),
    acceptedAt: new Date(dates.now.getTime() - 4 * DAY_MS),
  });
  await ensureConnection({
    id: SEED_IDS.roommateConnections.t3T5Pending,
    senderProfileId: SEED_IDS.roommateProfiles.tenant3,
    receiverProfileId: SEED_IDS.roommateProfiles.tenant5,
    matchScore: 68.0,
    message: 'Xin chào, mình muốn trao đổi thêm về khu vực thuê.',
    status: ROOMMATE_CONNECTION_STATUS.PENDING,
  });

  await prisma.roommateGroup.upsert({
    where: { groupCode: 'RM2026AB' },
    update: {},
    create: {
      id: SEED_IDS.roommateGroups.grp1,
      name: 'Nhóm tìm trọ UIT Quận 3',
      description: 'Tìm phòng rộng 2-3 người gần trung tâm Quận 3 hoặc Quận 10.',
      groupCode: 'RM2026AB',
      leaderProfileId: SEED_IDS.roommateProfiles.tenant1,
      districtKeyword: 'Quận 3',
      budgetPerPerson: 3000000,
      maxMembers: 4,
      status: ROOMMATE_GROUP_STATUS.OPEN,
    },
  });

  for (const member of [
    {
      id: SEED_IDS.roommateGroupMembers.leaderT1,
      profileId: SEED_IDS.roommateProfiles.tenant1,
      role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
    },
    {
      id: SEED_IDS.roommateGroupMembers.memberT4,
      profileId: SEED_IDS.roommateProfiles.tenant4,
      role: ROOMMATE_GROUP_MEMBER_ROLE.MEMBER,
    },
  ]) {
    const active = await prisma.roommateGroupMember.findFirst({
      where: { profileId: member.profileId, leftAt: null },
      select: { id: true },
    });
    if (active) {
      continue;
    }
    if (member.role === ROOMMATE_GROUP_MEMBER_ROLE.LEADER) {
      const existingLeader = await prisma.roommateGroupMember.findFirst({
        where: {
          groupId: SEED_IDS.roommateGroups.grp1,
          role: ROOMMATE_GROUP_MEMBER_ROLE.LEADER,
          leftAt: null,
        },
        select: { id: true },
      });
      if (existingLeader) {
        continue;
      }
    }
    await prisma.roommateGroupMember.create({
      data: {
        id: member.id,
        groupId: SEED_IDS.roommateGroups.grp1,
        profileId: member.profileId,
        role: member.role,
      },
    });
  }

  const existingInvite = await prisma.roommateGroupInvitation.findFirst({
    where: {
      groupId: SEED_IDS.roommateGroups.grp1,
      invitedProfileId: SEED_IDS.roommateProfiles.tenant3,
      status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
    },
    select: { id: true },
  });
  if (!existingInvite) {
    await prisma.roommateGroupInvitation.create({
      data: {
        id: SEED_IDS.roommateGroupInvitations.inviteT3,
        groupId: SEED_IDS.roommateGroups.grp1,
        invitedProfileId: SEED_IDS.roommateProfiles.tenant3,
        invitedByProfileId: SEED_IDS.roommateProfiles.tenant1,
        message: 'Vào nhóm tìm phòng cùng tụi mình nhé!',
        status: ROOMMATE_GROUP_INVITATION_STATUS.PENDING,
      },
    });
  }

  const ensureConversation = async (params: {
    id: string;
    category: string;
    relatedType: string;
    relatedId: string;
    roomId?: string | null;
    roommateGroupId?: string | null;
    title: string;
    participantIds: readonly string[];
    messages: ReadonlyArray<{ id: string; senderId: string; content: string; offsetMinutes: number }>;
  }): Promise<void> => {
    const existing = await prisma.conversation.findFirst({
      where: { relatedType: params.relatedType, relatedId: params.relatedId },
      select: { id: true },
    });
    const lastMsg = params.messages[params.messages.length - 1];
    const convId = existing
      ? existing.id
      : (
          await prisma.conversation.create({
            data: {
              id: params.id,
              category: params.category,
              relatedType: params.relatedType,
              relatedId: params.relatedId,
              roomId: params.roomId ?? null,
              roommateGroupId: params.roommateGroupId ?? null,
              title: params.title,
              lastMessagePreview: lastMsg.content,
              lastMessageAt: new Date(dates.now.getTime() - lastMsg.offsetMinutes * 60 * 1000),
            },
            select: { id: true },
          })
        ).id;

    for (const userId of params.participantIds) {
      await prisma.conversationParticipant.upsert({
        where: { conversationId_userId: { conversationId: convId, userId } },
        update: {},
        create: {
          conversationId: convId,
          userId,
          lastReadAt: new Date(dates.now.getTime() - 240 * 60 * 1000),
        },
      });
    }

    for (const message of params.messages) {
      await prisma.message.upsert({
        where: { id: message.id },
        update: {},
        create: {
          id: message.id,
          conversationId: convId,
          senderId: message.senderId,
          content: message.content,
          createdAt: new Date(dates.now.getTime() - message.offsetMinutes * 60 * 1000),
        },
      });
    }
  };

  await ensureConversation({
    id: SEED_IDS.conversations.contractC1,
    category: CONVERSATION_CATEGORY.ROOM_RENTAL,
    relatedType: CONVERSATION_RELATED_TYPE.CONTRACT,
    relatedId: SEED_IDS.contracts.c1Active,
    roomId: SEED_IDS.rooms.a101,
    title: 'Hợp đồng phòng A101',
    participantIds: [SEED_IDS.users.landlord1, SEED_IDS.users.tenant1],
    messages: [
      { id: SEED_IDS.messages.c1Msg1, senderId: SEED_IDS.users.tenant1, content: 'Anh ơi, vòi nước nhà tắm bị rò rỉ em đã gửi báo sự cố ạ.', offsetMinutes: 180 },
      { id: SEED_IDS.messages.c1Msg2, senderId: SEED_IDS.users.landlord1, content: 'Anh nhận được rồi, sáng mai thợ sẽ ghé kiểm tra nhé.', offsetMinutes: 120 },
    ],
  });

  await ensureConversation({
    id: SEED_IDS.conversations.roommateT1T4,
    category: CONVERSATION_CATEGORY.ROOMMATE,
    relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_CONNECTION,
    relatedId: connId,
    title: 'Trao đổi ở ghép · An & Huy',
    participantIds: [SEED_IDS.users.tenant1, SEED_IDS.users.tenant4],
    messages: [
      { id: SEED_IDS.messages.rmMsg1, senderId: SEED_IDS.users.tenant1, content: 'Chào Huy, cuối tuần đi xem phòng khu Quận 3 không?', offsetMinutes: 90 },
      { id: SEED_IDS.messages.rmMsg2, senderId: SEED_IDS.users.tenant4, content: 'Ok anh, sáng thứ 7 em rảnh nhé!', offsetMinutes: 45 },
    ],
  });

  await ensureConversation({
    id: SEED_IDS.conversations.groupGrp1,
    category: CONVERSATION_CATEGORY.ROOMMATE,
    relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP,
    relatedId: SEED_IDS.roommateGroups.grp1,
    roommateGroupId: SEED_IDS.roommateGroups.grp1,
    title: 'Nhóm tìm trọ UIT Quận 3',
    participantIds: [SEED_IDS.users.tenant1, SEED_IDS.users.tenant4],
    messages: [
      { id: SEED_IDS.messages.grpMsg1, senderId: SEED_IDS.users.tenant1, content: 'Mình vừa mời thêm Đức Anh vào nhóm tìm phòng chung.', offsetMinutes: 30 },
    ],
  });
}

async function seedNotificationsAndAuditLogs(dates: SeedDates): Promise<void> {
  const notifications = [
    {
      id: SEED_IDS.notifications.n1AdminKyc,
      recipientId: SEED_IDS.users.admin,
      title: 'Có khiếu nại mới chờ tiếp nhận',
      eventType: NOTIFICATION_EVENT_TYPE.COMPLAINT_SUBMITTED,
      payload: {
        content: 'Lê Hoàng An vừa gửi khiếu nại về sự cố rò rỉ nước chưa xử lý quá 72 giờ.',
        actionUrl: `/admin/complaints/${SEED_IDS.complaints.cmp1Submitted}`,
      },
      isRead: false,
    },
    {
      id: SEED_IDS.notifications.n2LandlordDeposit,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Biên nhận tiền cọc mới phòng A201',
      eventType: NOTIFICATION_EVENT_TYPE.DEPOSIT_RECEIPT_SUBMITTED,
      payload: {
        content: 'Võ Đức Anh vừa gửi biên nhận đặt cọc 3.500.000đ.',
        actionUrl: `/landlord/contracts/${SEED_IDS.contracts.c3AwaitingDeposit}`,
      },
      isRead: false,
    },
    {
      id: SEED_IDS.notifications.n3LandlordProof,
      recipientId: SEED_IDS.users.landlord1,
      title: 'Chứng từ thanh toán hóa đơn phòng A102',
      eventType: NOTIFICATION_EVENT_TYPE.PAYMENT_PROOF_SUBMITTED,
      payload: {
        content: 'Phạm Thu Hà vừa tải ảnh chuyển khoản 2.876.000đ.',
        actionUrl: '/landlord/utilities-invoices',
      },
      isRead: false,
    },
    {
      id: SEED_IDS.notifications.n4Tenant1Repair,
      recipientId: SEED_IDS.users.tenant1,
      title: 'Báo cáo sự cố đang chờ xử lý',
      eventType: NOTIFICATION_EVENT_TYPE.REPAIR_TICKET_CREATED,
      payload: {
        content: 'Yêu cầu sửa rò rỉ đường ống nước đã gửi tới chủ trọ.',
        actionUrl: `/repair-tickets/${SEED_IDS.repairTickets.rt1UrgentOpen}`,
      },
      isRead: false,
    },
    {
      id: SEED_IDS.notifications.n5Tenant2Invoice,
      recipientId: SEED_IDS.users.tenant2,
      title: 'Hóa đơn phòng A102 đã quá hạn',
      eventType: NOTIFICATION_EVENT_TYPE.INVOICE_OVERDUE,
      payload: {
        content: 'Vui lòng hoàn tất phần còn lại để tránh phát sinh thêm phí phạt.',
        actionUrl: `/invoices/${SEED_IDS.invoices.inv2PartialOverdue}`,
      },
      isRead: false,
    },
    {
      id: SEED_IDS.notifications.n6Tenant3GroupInvite,
      recipientId: SEED_IDS.users.tenant3,
      title: 'Bạn nhận được lời mời tham gia nhóm ở ghép',
      eventType: NOTIFICATION_EVENT_TYPE.ROOMMATE_GROUP_INVITED,
      payload: {
        content: 'Lê Hoàng An mời bạn vào Nhóm tìm trọ UIT Quận 3.',
        actionUrl: '/roommates/groups',
      },
      isRead: false,
    },
  ];

  for (const notification of notifications) {
    await prisma.notification.upsert({
      where: { id: notification.id },
      update: {},
      create: notification,
    });
  }

  const auditLogs = [
    {
      id: SEED_IDS.auditLogs.a1UserWarned,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.USER,
      entityId: SEED_IDS.users.tenant6,
      action: AUDIT_ACTION.USER_WARNED,
      oldData: { hasBadDebt: false },
      newData: { hasBadDebt: true, reason: 'Chưa thanh toán công nợ thanh lý phòng B201.' },
      createdAt: new Date(dates.now.getTime() - 17 * DAY_MS),
    },
    {
      id: SEED_IDS.auditLogs.a2RoomLocked,
      actorId: SEED_IDS.users.admin,
      entityType: AUDIT_ENTITY_TYPE.ROOM,
      entityId: SEED_IDS.rooms.b102,
      action: AUDIT_ACTION.ROOM_ADMIN_LOCKED,
      oldData: { adminLocked: false },
      newData: { adminLocked: true, reason: 'Chờ xác minh phản ánh thông tin tin đăng phòng.' },
      createdAt: new Date(dates.now.getTime() - 2 * DAY_MS),
    },
    {
      id: SEED_IDS.auditLogs.a3ProofConfirmed,
      actorId: SEED_IDS.users.landlord1,
      entityType: AUDIT_ENTITY_TYPE.INVOICE_PAYMENT_PROOF,
      entityId: SEED_IDS.paymentProofs.inv1Confirmed,
      action: AUDIT_ACTION.PAYMENT_PROOF_CONFIRMED,
      oldData: { status: PAYMENT_PROOF_STATUS.PENDING },
      newData: { status: PAYMENT_PROOF_STATUS.CONFIRMED, confirmedAmount: 4524000 },
      createdAt: new Date(dates.now.getTime() - 5 * DAY_MS),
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

async function main(): Promise<void> {
  assertSeedAllowed({ nodeEnv: process.env.NODE_ENV, argv: process.argv });
  const rawPassword = assertSeedPassword(process.env.SEED_DEFAULT_PASSWORD);
  const passwordHash = await bcrypt.hash(rawPassword, BCRYPT_ROUNDS);
  const dates = buildSeedDates(new Date());

  await seedUsers(passwordHash);
  await seedAmenities();
  await seedPropertiesAndRooms(dates);
  await seedLandlordApplications(dates);
  await seedViewingsAndRentalRequests(dates);
  await seedContractsDepositsAndResidents(dates);
  const { inv1Id, inv3Id } = await seedInvoicesAndMeters(dates);
  await seedLifecycleRepairsAndComplaints(dates, inv1Id, inv3Id);
  await seedRoommatesAndChat(dates);
  await seedNotificationsAndAuditLogs(dates);

  const [users, properties, rooms, contracts, invoices, repairTickets, notifications] =
    await Promise.all([
      prisma.user.count(),
      prisma.property.count(),
      prisma.room.count(),
      prisma.contract.count(),
      prisma.invoice.count(),
      prisma.repairTicket.count(),
      prisma.notification.count(),
    ]);

  console.log(
    JSON.stringify(
      {
        status: 'SEED_COMPLETE',
        billingMonth: dates.billingMonth,
        todayDate: dates.todayDate,
        counts: { users, properties, rooms, contracts, invoices, repairTickets, notifications },
      },
      null,
      2,
    ),
  );
}

main()
  .catch((error: unknown) => {
    console.error('[SEED_ERROR]', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
