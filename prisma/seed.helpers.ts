import type { PrismaClient } from '@prisma/client';
import {
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
} from '../src/common/utils/pii-crypto.util';
import {
  formatVietnamDate,
  shiftCalendarDate,
} from '../src/modules/admin-dashboard/admin-dashboard.helpers';
import { parseBillingMonthToDate } from '../src/modules/invoices/invoice.calculator';

export interface SeedDates {
  now: Date;
  todayDate: string;
  tomorrowDate: string;
  billingMonth: string;
  prevBillingMonth: string;
  currentBillingMonthDate: Date;
  prevBillingMonthDate: Date;
  vietnamDateTime: (dateStr: string, hhmm: string) => Date;
  calendarDateUtc: (dateStr: string) => Date;
}

const seedId = (prefix: string, seq: number): string =>
  `${prefix}-0000-4000-8000-${String(seq).padStart(12, '0')}`;

export const SEED_IDS = {
  users: {
    admin: seedId('10000000', 1),
    landlord1: seedId('10000000', 2),
    landlord2: seedId('10000000', 3),
    tenant1: seedId('10000000', 4),
    tenant2: seedId('10000000', 5),
    tenant3: seedId('10000000', 6),
    tenant4: seedId('10000000', 7),
    tenant5: seedId('10000000', 8),
    tenant6: seedId('10000000', 9),
  },
  amenities: {
    parking: seedId('11000000', 1),
    security: seedId('11000000', 2),
    camera: seedId('11000000', 3),
    ac: seedId('11000000', 4),
    balcony: seedId('11000000', 5),
    fridge: seedId('11000000', 6),
    wifi: seedId('11000000', 7),
    washer: seedId('11000000', 8),
  },
  properties: {
    propA: seedId('12000000', 1),
    propB: seedId('12000000', 2),
    propC: seedId('12000000', 3),
  },
  rooms: {
    a101: seedId('13000000', 1),
    a102: seedId('13000000', 2),
    a201: seedId('13000000', 3),
    a202: seedId('13000000', 4),
    a203: seedId('13000000', 5),
    a301: seedId('13000000', 6),
    b101: seedId('13000000', 7),
    b102: seedId('13000000', 8),
    b201: seedId('13000000', 9),
    c101: seedId('13000000', 10),
    c102: seedId('13000000', 11),
  },
  roomImages: {
    a101: seedId('14000000', 1),
    a102: seedId('14000000', 2),
    a201: seedId('14000000', 3),
    a202: seedId('14000000', 4),
    a203: seedId('14000000', 5),
    a301: seedId('14000000', 6),
    b101: seedId('14000000', 7),
    b102: seedId('14000000', 8),
    b201: seedId('14000000', 9),
    c101: seedId('14000000', 10),
    c102: seedId('14000000', 11),
  },
  roomServiceFees: {
    a101Trash: seedId('15000000', 1),
    a101Wifi: seedId('15000000', 2),
    a102Trash: seedId('15000000', 3),
    a102Wifi: seedId('15000000', 4),
    a201Trash: seedId('15000000', 5),
    a202Trash: seedId('15000000', 6),
    a203Trash: seedId('15000000', 7),
    a301Trash: seedId('15000000', 8),
    b101Wifi: seedId('15000000', 9),
    b102Wifi: seedId('15000000', 10),
    b201Wifi: seedId('15000000', 11),
    c101Wifi: seedId('15000000', 12),
    c102Wifi: seedId('15000000', 13),
  },
  landlordApplications: {
    landlord1: seedId('16000000', 1),
    landlord2: seedId('16000000', 2),
    tenant3Pending: seedId('16000000', 3),
    tenant5Rejected: seedId('16000000', 4),
  },
  viewingAppointments: {
    appt1: seedId('17000000', 1),
    appt2External: seedId('17000000', 2),
    appt3: seedId('17000000', 3),
    appt4Completed: seedId('17000000', 4),
  },
  viewingSlots: {
    appt1Slot: seedId('18000000', 1),
    appt2Slot: seedId('18000000', 2),
    appt3Slot: seedId('18000000', 3),
    appt4Slot: seedId('18000000', 4),
  },
  rentalRequests: {
    rr1Pending: seedId('19000000', 1),
    rr2Approved: seedId('19000000', 2),
    rr3Approved: seedId('19000000', 3),
  },
  contracts: {
    c1Active: seedId('20000000', 1),
    c2Active: seedId('20000000', 2),
    c3AwaitingDeposit: seedId('20000000', 3),
    c4Draft: seedId('20000000', 4),
    c5Active: seedId('20000000', 5),
    c6Terminated: seedId('20000000', 6),
  },
  contractServiceFees: {
    c1Trash: seedId('21000000', 1),
    c1Wifi: seedId('21000000', 2),
    c2Trash: seedId('21000000', 3),
    c2Wifi: seedId('21000000', 4),
    c5Wifi: seedId('21000000', 5),
  },
  handoverRecords: {
    c1: seedId('22000000', 1),
    c2: seedId('22000000', 2),
    c5: seedId('22000000', 3),
  },
  residentInvitations: {
    invTenant3: seedId('23000000', 1),
  },
  depositReceipts: {
    c3Pending: seedId('24000000', 1),
  },
  invoices: {
    inv1Paid: seedId('25000000', 1),
    inv2PartialOverdue: seedId('25000000', 2),
    inv3LiquidationOverdue: seedId('25000000', 3),
    inv4Draft: seedId('25000000', 4),
  },
  invoiceItems: {
    inv1Rent: seedId('26000000', 1),
    inv1Elec: seedId('26000000', 2),
    inv1Water: seedId('26000000', 3),
    inv1Repair: seedId('26000000', 4),
    inv2Rent: seedId('26000000', 5),
    inv2Elec: seedId('26000000', 6),
    inv2Water: seedId('26000000', 7),
    inv3Damage: seedId('26000000', 8),
    inv4Rent: seedId('26000000', 9),
    inv4Wifi: seedId('26000000', 10),
  },
  meterReadings: {
    inv1Elec: seedId('27000000', 1),
    inv1Water: seedId('27000000', 2),
    inv2Elec: seedId('27000000', 3),
    inv2Water: seedId('27000000', 4),
  },
  paymentProofs: {
    inv1Confirmed: seedId('28000000', 1),
    inv2Pending: seedId('28000000', 2),
  },
  renewals: {
    c1Pending: seedId('29000000', 1),
  },
  terminationNotices: {
    c2Pending: seedId('30000000', 1),
  },
  liquidations: {
    c6Unilateral: seedId('31000000', 1),
  },
  repairTickets: {
    rt1UrgentOpen: seedId('32000000', 1),
    rt2CommonInProgress: seedId('32000000', 2),
    rt3AwaitingConfirm: seedId('32000000', 3),
    rt4ClosedBilled: seedId('32000000', 4),
  },
  repairAttachments: {
    rt1Initial: seedId('33000000', 1),
    rt3Initial: seedId('33000000', 2),
    rt3Completion: seedId('33000000', 3),
  },
  complaints: {
    cmp1Submitted: seedId('34000000', 1),
    cmp2Investigating: seedId('34000000', 2),
  },
  roommateProfiles: {
    tenant1: seedId('35000000', 1),
    tenant3: seedId('35000000', 2),
    tenant4: seedId('35000000', 3),
    tenant5: seedId('35000000', 4),
  },
  roommateConnections: {
    t1T4Accepted: seedId('36000000', 1),
    t3T5Pending: seedId('36000000', 2),
  },
  roommateGroups: {
    grp1: seedId('37000000', 1),
  },
  roommateGroupMembers: {
    leaderT1: seedId('38000000', 1),
    memberT4: seedId('38000000', 2),
  },
  roommateGroupInvitations: {
    inviteT3: seedId('39000000', 1),
  },
  conversations: {
    contractC1: seedId('40000000', 1),
    roommateT1T4: seedId('40000000', 2),
    groupGrp1: seedId('40000000', 3),
  },
  messages: {
    c1Msg1: seedId('41000000', 1),
    c1Msg2: seedId('41000000', 2),
    rmMsg1: seedId('41000000', 3),
    rmMsg2: seedId('41000000', 4),
    grpMsg1: seedId('41000000', 5),
  },
  notifications: {
    n1AdminComplaint: seedId('42000000', 1),
    n2LandlordDeposit: seedId('42000000', 2),
    n3LandlordProof: seedId('42000000', 3),
    n4Tenant1Repair: seedId('42000000', 4),
    n5Tenant2Invoice: seedId('42000000', 5),
    n6Tenant3GroupInvite: seedId('42000000', 6),
  },
  auditLogs: {
    a1UserWarned: seedId('43000000', 1),
    a2RoomLocked: seedId('43000000', 2),
    a3ProofConfirmed: seedId('43000000', 3),
  },
} as const;

export function assertSeedAllowed(opts: {
  nodeEnv?: string;
  argv: readonly string[];
}): void {
  if (opts.nodeEnv === 'production' && !opts.argv.includes('--allow-prod')) {
    throw new Error(
      'Từ chối chạy seed trên môi trường production. Nếu thật sự chủ đích, hãy truyền thêm cờ --allow-prod.',
    );
  }
}

export function assertSeedPassword(rawPassword: string | undefined): string {
  if (!rawPassword || rawPassword.trim().length < 8) {
    throw new Error(
      'Thiếu biến môi trường SEED_DEFAULT_PASSWORD (hoặc mật khẩu ngắn hơn 8 ký tự).',
    );
  }
  return rawPassword;
}

export const SEED_PORTRAIT_AVATARS: Readonly<Record<string, string>> = {
  'admin@rentmate.local': 'https://randomuser.me/api/portraits/men/32.jpg',
  'landlord1@rentmate.local': 'https://randomuser.me/api/portraits/men/41.jpg',
  'landlord2@rentmate.local': 'https://randomuser.me/api/portraits/women/44.jpg',
  'tenant1@rentmate.local': 'https://randomuser.me/api/portraits/men/11.jpg',
  'tenant2@rentmate.local': 'https://randomuser.me/api/portraits/women/12.jpg',
  'tenant3@rentmate.local': 'https://randomuser.me/api/portraits/men/22.jpg',
  'tenant4@rentmate.local': 'https://randomuser.me/api/portraits/men/27.jpg',
  'tenant5@rentmate.local': 'https://randomuser.me/api/portraits/women/28.jpg',
  'tenant6@rentmate.local': 'https://randomuser.me/api/portraits/men/35.jpg',
  'locked1@rentmate.local': 'https://randomuser.me/api/portraits/men/52.jpg',
  'kyc.pending@rentmate.local': 'https://randomuser.me/api/portraits/women/55.jpg',
  'incomplete.ct01@rentmate.local': 'https://randomuser.me/api/portraits/women/63.jpg',
};

export async function applySeedAvatarIfMissing(
  db: { user: { updateMany: PrismaClient['user']['updateMany'] } },
  userId: string,
  avatarUrl: string,
): Promise<void> {
  await db.user.updateMany({
    where: {
      id: userId,
      avatarCloudinaryPublicId: null,
      accountStatus: { not: 'DELETED' },
    },
    data: { avatarUrl },
  });
}

export function buildPlaceholderImageUrl(label: string): string {
  return `https://placehold.co/800x600/png?text=${encodeURIComponent(label)}`;
}

export function buildSeedIdCardUpdate(
  existing: {
    idCardNumber: string | null;
    idCardNumberHash: string | null;
  },
  fallbackPlain: string,
): { idCardNumber?: string; idCardNumberHash?: string } {
  const raw = existing.idCardNumber?.trim() ?? '';
  if (!raw) {
    return {
      idCardNumber: encryptIdCardNumber(fallbackPlain),
      idCardNumberHash: computeIdCardBlindIndex(fallbackPlain),
    };
  }
  if (raw.startsWith('v1:')) {
    const plain = decryptIdCardNumber(raw);
    if (!plain) {
      return {
        idCardNumber: encryptIdCardNumber(fallbackPlain),
        idCardNumberHash: computeIdCardBlindIndex(fallbackPlain),
      };
    }
    const expectedHash = computeIdCardBlindIndex(plain);
    return existing.idCardNumberHash === expectedHash ? {} : { idCardNumberHash: expectedHash };
  }
  return {
    idCardNumber: encryptIdCardNumber(raw),
    idCardNumberHash: computeIdCardBlindIndex(raw),
  };
}

function getPreviousBillingMonth(billingMonth: string): string {
  const [yearRaw, monthRaw] = billingMonth.split('-');
  const year = Number(yearRaw);
  const month = Number(monthRaw);
  if (month === 1) {
    return `${year - 1}-12`;
  }
  return `${year}-${String(month - 1).padStart(2, '0')}`;
}

export function buildSeedDates(now: Date = new Date()): SeedDates {
  const todayDate = formatVietnamDate(now);
  const tomorrowDate = shiftCalendarDate(todayDate, 1);
  const billingMonth = todayDate.slice(0, 7);
  const prevBillingMonth = getPreviousBillingMonth(billingMonth);

  return {
    now,
    todayDate,
    tomorrowDate,
    billingMonth,
    prevBillingMonth,
    currentBillingMonthDate: parseBillingMonthToDate(billingMonth),
    prevBillingMonthDate: parseBillingMonthToDate(prevBillingMonth),
    vietnamDateTime: (dateStr: string, hhmm: string): Date =>
      new Date(`${dateStr}T${hhmm}:00+07:00`),
    calendarDateUtc: (dateStr: string): Date => new Date(`${dateStr}T00:00:00.000Z`),
  };
}
