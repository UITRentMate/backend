import { z } from 'zod';
import { AI_TOOL_LOOP_LIMITS } from '../../common/constants/ai.constants';
import { INVOICE_STATUS } from '../../common/constants/billing.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import type { CurrentUser } from '../../common/middleware/require-role';
import { computeInvoiceLateState } from '../../common/utils/billing.util';
import type { GeminiFunctionDeclaration } from '../../infrastructure/ai/gemini.client';
import { prisma } from '../../infrastructure/database/prisma';
import { formatBillingMonth, parseBillingMonthToDate } from '../invoices/invoice.calculator';
import { PUBLIC_ROOM_VISIBILITY_WHERE, ROOM_CARD_SELECT, ROOM_DETAIL_SELECT } from '../rooms/room.repository';
import { maskPersonName, sanitizePiiDeep, type SuggestedLink } from './ai.shared';
import { buildAiRoomSearchWhere } from './room-search.repository';
import type {
  AssistantPendingAction,
  AssistantReference,
  AssistantReferenceType,
  AssistantRoomCard,
  RepairTicketDraftPayload,
  ViewingAppointmentDraftPayload,
} from './assistant.types';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SAFE_INTERNAL_PREFIXES = [
  '/?',
  '/rooms',
  '/contracts',
  '/invoices',
  '/incidents',
  '/repair-tickets',
  '/complaints',
  '/my-requests',
  '/viewing-appointments',
  '/rental-requests',
  '/roommates',
  '/messages',
  '/notifications',
  '/profile',
] as const;

const TENANT_ACTIVE_CONTRACT_STATUSES: readonly string[] = [
  CONTRACT_STATUS.ACTIVE,
  CONTRACT_STATUS.LIQUIDATING,
];

function toNum(val: unknown): number {
  if (val === null || val === undefined) return 0;
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (typeof val === 'string') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  if (typeof val === 'object' && val !== null && 'toNumber' in val) {
    const num = (val as { toNumber: () => number }).toNumber();
    return Number.isFinite(num) ? num : 0;
  }
  const parsed = Number(val);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toIsoDate(val: Date | string | null | undefined): string | null {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString();
  return val;
}

export function isSafeInternalAssistantPath(path: string): boolean {
  const trimmed = path.trim();
  if (!trimmed || trimmed.length > 240 || !trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return false;
  }
  if (/[\x00-\x1f\x7f\\]/.test(trimmed) || /javascript:/i.test(trimmed)) {
    return false;
  }
  if (trimmed === '/') {
    return true;
  }
  return SAFE_INTERNAL_PREFIXES.some(
    (prefix) => trimmed === prefix || trimmed.startsWith(prefix === '/?' ? '/?' : `${prefix}/`) || trimmed.startsWith(`${prefix}?`),
  );
}

export function resolveReferenceRoute(type: AssistantReferenceType, id: string): string | null {
  if (!id || id.length > 100) return null;
  switch (type) {
    case 'ROOM':
      return `/rooms/${id}`;
    case 'CONTRACT':
      return `/contracts/${id}`;
    case 'INVOICE':
      return `/invoices/${id}`;
    case 'REPAIR_TICKET':
      return `/incidents/${id}`;
    case 'COMPLAINT':
      return `/complaints/${id}`;
    case 'VIEWING_APPOINTMENT':
      return `/viewing-appointments/${id}`;
    case 'RENTAL_REQUEST':
      return `/rental-requests/${id}`;
    default:
      return null;
  }
}

export function buildTenantToolDeclarations(): GeminiFunctionDeclaration[] {
  return [
    {
      name: 'search_rooms',
      description:
        'Tìm kiếm phòng trọ đang trống, hiển thị công khai trên RentMate theo từ khóa, quận/khu vực, khoảng giá (VNĐ/tháng), diện tích tối thiểu (m²), số người ở và tên tiện ích.',
      parameters: {
        type: 'OBJECT',
        properties: {
          keyword: {
            type: 'STRING',
            description: 'Từ khóa tự do hoặc tên khu trọ/đường/phường/quận (ví dụ: Thủ Đức, Gò Vấp, Làng Đại Học).',
          },
          minPrice: { type: 'NUMBER', description: 'Giá thuê tối thiểu mỗi tháng (VNĐ).' },
          maxPrice: { type: 'NUMBER', description: 'Giá thuê tối đa mỗi tháng (VNĐ).' },
          minArea: { type: 'NUMBER', description: 'Diện tích tối thiểu (m²).' },
          capacity: { type: 'INTEGER', description: 'Số người ở tối thiểu.' },
          amenityNames: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Danh sách tên tiện ích cần có (ví dụ: ["Máy lạnh", "Ban công", "Wi-Fi"]).',
          },
          limit: { type: 'INTEGER', description: 'Số phòng tối đa trả về (1–6, mặc định 6).' },
        },
      },
    },
    {
      name: 'get_room_detail',
      description: 'Xem chi tiết 1 phòng trọ công khai theo UUID hoặc mã phòng (ví dụ: B202, F101).',
      parameters: {
        type: 'OBJECT',
        properties: {
          roomIdOrCode: {
            type: 'STRING',
            description: 'UUID của phòng hoặc mã/tên phòng.',
          },
        },
        required: ['roomIdOrCode'],
      },
    },
    {
      name: 'get_my_invoices',
      description:
        'Lấy danh sách hóa đơn của người thuê hiện tại (không gồm bản nháp) kèm tổng tiền còn nợ, tổng tiền đã trả, phí phạt và số hóa đơn chưa thanh toán/quá hạn.',
      parameters: {
        type: 'OBJECT',
        properties: {
          billingMonth: {
            type: 'STRING',
            description: 'Lọc theo tháng hóa đơn định dạng YYYY-MM (ví dụ: 2026-12).',
          },
          status: {
            type: 'STRING',
            description: 'Lọc trạng thái: ISSUED, PARTIALLY_PAID, PAID, OVERDUE, CANCELLED.',
          },
        },
      },
    },
    {
      name: 'get_my_contracts',
      description:
        'Lấy danh sách hợp đồng thuê (và ở cùng) của người thuê hiện tại, kèm yêu cầu gia hạn, thông báo trả phòng, thanh lý, chỉ số điện/nước bàn giao và người ở cùng.',
      parameters: {
        type: 'OBJECT',
        properties: {
          status: {
            type: 'STRING',
            description: 'Lọc theo trạng thái hợp đồng nếu cần (ví dụ: ACTIVE, LIQUIDATING, EXPIRED, TERMINATED).',
          },
        },
      },
    },
    {
      name: 'get_my_repair_tickets_and_complaints',
      description: 'Lấy danh sách phiếu báo sự cố sửa chữa và khiếu nại liên quan đến người thuê hiện tại.',
      parameters: {
        type: 'OBJECT',
        properties: {
          status: {
            type: 'STRING',
            description: 'Lọc theo trạng thái phiếu sự cố hoặc khiếu nại nếu cần.',
          },
        },
      },
    },
    {
      name: 'get_my_viewing_and_rental_requests',
      description: 'Lấy lịch sử đặt lịch hẹn xem phòng và yêu cầu thuê phòng của người thuê hiện tại.',
    },
    {
      name: 'draft_repair_ticket',
      description:
        'Tạo bản nháp thẻ xác nhận báo cáo sự cố cho phòng người thuê đang ở (hoặc khu vực chung). Chỉ gọi khi người dùng có ý định báo hỏng/sự cố; KHÔNG ghi dữ liệu trực tiếp vào DB.',
      parameters: {
        type: 'OBJECT',
        properties: {
          title: {
            type: 'STRING',
            description: 'Tiêu đề ngắn gọn (5–200 ký tự), ví dụ: "Rò rỉ vòi nước bồn rửa".',
          },
          description: {
            type: 'STRING',
            description: 'Mô tả chi tiết tình trạng sự cố (10–2000 ký tự).',
          },
          priority: {
            type: 'STRING',
            description: 'Mức ưu tiên: LOW, MEDIUM, HIGH, URGENT (mặc định MEDIUM).',
          },
          scope: {
            type: 'STRING',
            description: 'ROOM (phòng đang thuê, mặc định) hoặc COMMON_AREA (khu vực chung khu trọ).',
          },
        },
      },
    },
    {
      name: 'draft_viewing_appointment',
      description:
        'Tạo bản nháp thẻ xác nhận đặt lịch xem phòng trống. Bắt buộc truyền roomQuery hoặc roomId; nếu thiếu ngày giờ xem tương lai thì tool sẽ báo MISSING_SLOT để hỏi lại người dùng. KHÔNG ghi dữ liệu trực tiếp vào DB.',
      parameters: {
        type: 'OBJECT',
        properties: {
          roomId: { type: 'STRING', description: 'UUID của phòng muốn xem (nếu đã biết).' },
          roomQuery: {
            type: 'STRING',
            description: 'Mã phòng hoặc tên phòng/khu trọ người dùng nhắc tới (ví dụ: B202, Làng Đại Học).',
          },
          proposedSlots: {
            type: 'ARRAY',
            items: { type: 'STRING' },
            description: 'Tối đa 3 khung giờ ISO-8601 có múi giờ +07:00 nằm trong tương lai, cách nhau ít nhất 30 phút (ví dụ: ["2026-12-28T15:00:00+07:00"]).',
          },
          note: { type: 'STRING', description: 'Ghi chú cho chủ trọ (nếu người dùng có nhắc).' },
        },
      },
    },
    {
      name: 'suggest_navigation',
      description:
        'Đính kèm 1 nút mở nhanh trang nội bộ hữu ích trong RentMate bên dưới câu trả lời (ví dụ: mở bản đồ lọc khu Thủ Đức, trang hóa đơn, trang tìm phòng).',
      parameters: {
        type: 'OBJECT',
        properties: {
          label: { type: 'STRING', description: 'Nhãn ngắn tiếng Việt trên nút (ví dụ: "Mở bản đồ Thủ Đức").' },
          path: {
            type: 'STRING',
            description: 'Đường dẫn nội bộ bắt đầu bằng "/" (ví dụ: "/rooms?view=map&keyword=Thủ+Đức", "/invoices", "/rooms/<id>").',
          },
        },
        required: ['label', 'path'],
      },
    },
  ];
}

export class AssistantToolCollector {
  private readonly referencesMap = new Map<string, AssistantReference>();
  private readonly linksMap = new Map<string, SuggestedLink>();
  private readonly roomCardsMap = new Map<string, AssistantRoomCard>();
  private pendingAction: AssistantPendingAction | null = null;

  addReference(type: AssistantReferenceType, id: string, label: string): void {
    const key = `${type}:${id}`;
    if (!this.referencesMap.has(key)) {
      this.referencesMap.set(key, { type, id, label });
    }
  }

  addSuggestedLink(link: SuggestedLink): boolean {
    const rawPath = link.path.trim();
    const normalizedPath = rawPath.startsWith('/?') ? `/rooms${rawPath.slice(1)}` : rawPath;
    if (!isSafeInternalAssistantPath(normalizedPath)) {
      return false;
    }
    if (this.linksMap.size >= AI_TOOL_LOOP_LIMITS.MAX_SUGGESTED_LINKS && !this.linksMap.has(normalizedPath)) {
      return false;
    }
    this.linksMap.set(normalizedPath, {
      label: link.label.trim().slice(0, 80) || 'Xem chi tiết',
      path: normalizedPath,
    });
    return true;
  }

  addRoomCard(card: AssistantRoomCard): void {
    if (this.roomCardsMap.has(card.roomId) || this.roomCardsMap.size >= AI_TOOL_LOOP_LIMITS.MAX_ROOM_CARDS) {
      return;
    }
    this.roomCardsMap.set(card.roomId, card);
  }

  setPendingAction(action: AssistantPendingAction): void {
    this.pendingAction = action;
  }

  getReferences(): AssistantReference[] {
    return Array.from(this.referencesMap.values()).slice(0, 8);
  }

  getSuggestedLinks(): SuggestedLink[] {
    return Array.from(this.linksMap.values());
  }

  getRoomCards(): AssistantRoomCard[] {
    return Array.from(this.roomCardsMap.values());
  }

  getPendingAction(): AssistantPendingAction | null {
    return this.pendingAction;
  }

  hasFoundRelevantData(): boolean {
    return this.referencesMap.size > 0 || this.roomCardsMap.size > 0 || this.pendingAction !== null;
  }
}

const searchRoomsArgsSchema = z.object({
  keyword: z.string().trim().max(120).optional(),
  minPrice: z.number().nonnegative().max(1_000_000_000).optional(),
  maxPrice: z.number().nonnegative().max(1_000_000_000).optional(),
  minArea: z.number().nonnegative().max(10_000).optional(),
  capacity: z.number().int().min(1).max(20).optional(),
  amenityNames: z.array(z.string().trim().min(1).max(60)).max(10).optional(),
  limit: z.number().int().min(1).max(AI_TOOL_LOOP_LIMITS.MAX_ROOM_CARDS).optional(),
});

const getRoomDetailArgsSchema = z.object({
  roomIdOrCode: z.string().trim().min(1).max(120),
});

const getMyInvoicesArgsSchema = z.object({
  billingMonth: z.string().trim().regex(/^\d{4}-\d{2}$/).optional(),
  status: z.enum(['ISSUED', 'PARTIALLY_PAID', 'PAID', 'OVERDUE', 'CANCELLED']).optional(),
});

const getMyContractsArgsSchema = z.object({
  status: z.string().trim().max(40).optional(),
});

const getMyTicketsArgsSchema = z.object({
  status: z.string().trim().max(40).optional(),
});

const draftRepairTicketArgsSchema = z.object({
  title: z.string().trim().max(200).optional(),
  description: z.string().trim().max(2000).optional(),
  priority: z.enum(['LOW', 'MEDIUM', 'HIGH', 'URGENT']).optional(),
  scope: z.enum(['ROOM', 'COMMON_AREA']).optional(),
});

const draftViewingArgsSchema = z.object({
  roomId: z.string().trim().regex(UUID_REGEX).optional(),
  roomQuery: z.string().trim().max(120).optional(),
  proposedSlots: z.array(z.string().trim()).max(3).optional(),
  note: z.string().trim().max(500).optional(),
});

const suggestNavigationArgsSchema = z.object({
  label: z.string().trim().min(1).max(80),
  path: z.string().trim().min(1).max(240),
});

const ISO_DATETIME_TZ_REGEX =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/;

function normalizeIsoSlot(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = ISO_DATETIME_TZ_REGEX.test(trimmed)
    ? trimmed
    : /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(trimmed)
      ? `${trimmed.length === 16 ? `${trimmed}:00` : trimmed}+07:00`
      : null;
  if (!candidate) return null;
  const datePart = /^(\d{4})-(\d{2})-(\d{2})T/.exec(candidate);
  if (!datePart) return null;
  const y = Number(datePart[1]);
  const m = Number(datePart[2]);
  const d = Number(datePart[3]);
  const check = new Date(Date.UTC(y, m - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() !== m - 1 || check.getUTCDate() !== d) {
    return null;
  }
  const date = new Date(candidate);
  if (Number.isNaN(date.getTime()) || date.getTime() <= Date.now()) {
    return null;
  }
  return candidate;
}

function filterValidSlotsWithMinGap(rawSlots: string[], minGapMinutes = 30): string[] {
  const minGapMs = minGapMinutes * 60 * 1000;
  const kept: string[] = [];
  const keptTimes: number[] = [];
  for (const raw of rawSlots) {
    const normalized = normalizeIsoSlot(raw);
    if (!normalized) continue;
    const ms = new Date(normalized).getTime();
    if (keptTimes.some((t) => Math.abs(t - ms) < minGapMs)) continue;
    kept.push(normalized);
    keptTimes.push(ms);
  }
  return kept;
}

function safeFormatBillingMonth(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return formatBillingMonth(value);
  }
  if (/^\d{4}-\d{2}/.test(value)) {
    return value.slice(0, 7);
  }
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? null : formatBillingMonth(parsed);
}

function formatRoomCard(row: {
  id: string;
  roomCode: string;
  monthlyRent: unknown;
  areaM2: unknown;
  property: { name: string; address: string };
  images: Array<{ imageUrl: string }>;
}): AssistantRoomCard {
  return {
    roomId: row.id,
    roomCode: row.roomCode,
    title: `${row.property.name} - Phòng ${row.roomCode}`,
    monthlyRent: toNum(row.monthlyRent),
    areaM2: toNum(row.areaM2),
    address: row.property.address,
    propertyName: row.property.name,
    coverImageUrl: row.images[0]?.imageUrl ?? null,
  };
}

export interface TenantToolExecutorDeps {
  user: CurrentUser;
  collector: AssistantToolCollector;
  db?: typeof prisma;
}

/**
 * Tạo executor cho 9 tool của người thuê (TENANT).
 * Mọi query cá nhân luôn khóa cứng user.id từ phiên đăng nhập đã xác thực — LLM không thể truyền userId.
 */
export function createTenantToolExecutor(deps: TenantToolExecutorDeps) {
  const db = deps.db ?? prisma;
  const { user, collector } = deps;

  async function loadTenantContractScope(statusFilter?: string) {
    return db.contract.findMany({
      where: {
        OR: [
          { tenantId: user.id },
          { contractResidents: { some: { userId: user.id, leftAt: null } } },
        ],
        ...(statusFilter ? { status: statusFilter.toUpperCase() } : {}),
      },
      orderBy: [{ activatedAt: { sort: 'desc', nulls: 'last' } }, { startDate: 'desc' }],
      take: 20,
      select: {
        id: true,
        roomId: true,
        tenantId: true,
        status: true,
        startDate: true,
        endDate: true,
        pendingMoveout: true,
        rentSnapshot: true,
        depositSnapshot: true,
        electricityRate: true,
        waterRate: true,
        depositCarried: true,
        room: {
          select: {
            id: true,
            roomCode: true,
            property: {
              select: {
                id: true,
                name: true,
                address: true,
              },
            },
          },
        },
        handoverRecord: {
          select: {
            electricityE0: true,
            waterW0: true,
            handoverAt: true,
          },
        },
        contractResidents: {
          where: { leftAt: null },
          select: {
            userId: true,
            user: {
              select: { fullName: true },
            },
          },
        },
      },
    });
  }

  return async function executeTool(
    name: string,
    rawArgs: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    try {
      switch (name) {
        case 'search_rooms': {
          const parsed = searchRoomsArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Tham số tìm phòng không hợp lệ.' };
          }
          const args = parsed.data;
          let amenityIds: string[] = [];
          const unmatchedAmenities: string[] = [];
          if (args.amenityNames && args.amenityNames.length > 0) {
            const allAmenities = await db.amenity.findMany({
              select: { id: true, name: true },
              take: 100,
            });
            for (const rawName of args.amenityNames) {
              const target = rawName.toLowerCase();
              const exact = allAmenities.find((a) => a.name.toLowerCase() === target);
              const partial = exact
                ? exact
                : allAmenities
                    .filter((a) => a.name.toLowerCase().includes(target))
                    .sort((a, b) => a.name.length - b.name.length)[0];
              if (!partial) {
                unmatchedAmenities.push(rawName);
              } else if (!amenityIds.includes(partial.id)) {
                amenityIds.push(partial.id);
              }
            }
            if (unmatchedAmenities.length > 0) {
              return sanitizePiiDeep({
                ok: true,
                totalItems: 0,
                returnedCount: 0,
                rooms: [],
                unmatchedAmenities,
              });
            }
          }

          const where = buildAiRoomSearchWhere({
            locationKeyword: args.keyword ?? null,
            minPrice: args.minPrice ?? null,
            maxPrice: args.maxPrice ?? null,
            minArea: args.minArea ?? null,
            capacity: args.capacity ?? null,
            amenityIds,
          });

          const take = args.limit ?? AI_TOOL_LOOP_LIMITS.MAX_ROOM_CARDS;
          const [rows, totalItems] = await Promise.all([
            db.room.findMany({
              where,
              orderBy: { createdAt: 'desc' },
              take,
              select: ROOM_CARD_SELECT,
            }),
            db.room.count({ where }),
          ]);

          const rooms = rows.map((row) => {
            const card = formatRoomCard(row);
            collector.addRoomCard(card);
            collector.addReference('ROOM', row.id, card.title);
            const amenitySet = new Set<string>();
            for (const item of row.roomAmenities) amenitySet.add(item.amenity.name);
            for (const item of row.property.propertyAmenities) amenitySet.add(item.amenity.name);
            return {
              roomId: row.id,
              roomCode: row.roomCode,
              title: card.title,
              propertyName: row.property.name,
              address: row.property.address,
              monthlyRent: card.monthlyRent,
              areaM2: card.areaM2,
              maxOccupants: row.maxOccupants,
              amenities: Array.from(amenitySet),
            };
          });

          return sanitizePiiDeep({
            ok: true,
            totalItems,
            returnedCount: rooms.length,
            rooms,
          });
        }

        case 'get_room_detail': {
          const parsed = getRoomDetailArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Thiếu mã phòng cần xem chi tiết.' };
          }
          const target = parsed.data.roomIdOrCode;
          let room = null;
          if (UUID_REGEX.test(target)) {
            room = await db.room.findFirst({
              where: { ...PUBLIC_ROOM_VISIBILITY_WHERE, id: target },
              select: ROOM_DETAIL_SELECT,
            });
          } else {
            room = await db.room.findFirst({
              where: {
                ...PUBLIC_ROOM_VISIBILITY_WHERE,
                roomCode: { equals: target, mode: 'insensitive' as const },
              },
              orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
              select: ROOM_DETAIL_SELECT,
            });
            if (!room) {
              room = await db.room.findFirst({
                where: {
                  ...PUBLIC_ROOM_VISIBILITY_WHERE,
                  OR: [
                    { roomCode: { contains: target, mode: 'insensitive' as const } },
                    { property: { name: { contains: target, mode: 'insensitive' as const } } },
                  ],
                },
                orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
                select: ROOM_DETAIL_SELECT,
              });
            }
          }

          if (!room) {
            return { ok: false, error: 'Không tìm thấy phòng trọ công khai phù hợp.' };
          }

          const card = formatRoomCard(room);
          collector.addRoomCard(card);
          collector.addReference('ROOM', room.id, card.title);

          const amenitySet = new Set<string>();
          for (const item of room.roomAmenities) amenitySet.add(item.amenity.name);
          for (const item of room.property.propertyAmenities) amenitySet.add(item.amenity.name);

          return sanitizePiiDeep({
            ok: true,
            room: {
              roomId: room.id,
              roomCode: room.roomCode,
              title: card.title,
              propertyName: room.property.name,
              address: room.property.address,
              description: room.description,
              floor: room.floor,
              areaM2: toNum(room.areaM2),
              maxOccupants: room.maxOccupants,
              monthlyRent: toNum(room.monthlyRent),
              depositRequired: toNum(room.depositRequired),
              electricityRate: toNum(room.electricityRate),
              waterRate: toNum(room.waterRate),
              houseRules: room.property.houseRules,
              amenities: Array.from(amenitySet),
              serviceFees: room.serviceFees.map((fee) => ({
                feeName: fee.feeName,
                monthlyAmount: toNum(fee.monthlyAmount),
                isRequired: fee.isRequired,
              })),
            },
          });
        }

        case 'get_my_invoices': {
          if (rawArgs && typeof rawArgs === 'object' && rawArgs.status === INVOICE_STATUS.DRAFT) {
            return sanitizePiiDeep({
              ok: true,
              summary: {
                totalCount: 0,
                unpaidCount: 0,
                overdueCount: 0,
                totalBilled: 0,
                totalPaid: 0,
                totalRemainingDebt: 0,
                totalLateFee: 0,
              },
              truncated: false,
              invoices: [],
            });
          }

          const parsed = getMyInvoicesArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Tham số tra cứu hóa đơn không hợp lệ.' };
          }
          const contracts = await loadTenantContractScope();
          const contractIds = contracts.map((c) => c.id);
          if (contractIds.length === 0) {
            return { ok: true, invoices: [], summary: { totalCount: 0, totalRemainingDebt: 0 } };
          }

          let billingMonthDate: Date | undefined;
          if (parsed.data.billingMonth) {
            try {
              billingMonthDate = parseBillingMonthToDate(parsed.data.billingMonth);
            } catch {
              return { ok: false, error: 'Tháng lập hóa đơn phải có định dạng YYYY-MM hợp lệ.' };
            }
          }

          const invoices = await db.invoice.findMany({
            where: {
              contractId: { in: contractIds },
              AND: [
                { status: { not: INVOICE_STATUS.DRAFT } },
                ...(parsed.data.status ? [{ status: parsed.data.status }] : []),
              ],
              ...(billingMonthDate ? { billingMonth: billingMonthDate } : {}),
            },
            orderBy: [{ billingMonth: 'desc' }, { createdAt: 'desc' }],
            take: 201,
            select: {
              id: true,
              invoiceType: true,
              billingMonth: true,
              status: true,
              baseAmount: true,
              oldDebt: true,
              totalAmount: true,
              paidAmount: true,
              lateFee: true,
              dueAt: true,
              paidAt: true,
              contract: {
                select: {
                  room: {
                    select: {
                      roomCode: true,
                      property: { select: { name: true } },
                    },
                  },
                },
              },
            },
          });

          const totalsTruncated = invoices.length > 200;
          const boundedInvoices = totalsTruncated ? invoices.slice(0, 200) : invoices;

          const now = new Date();
          let totalBilled = 0;
          let totalPaid = 0;
          let totalRemainingDebt = 0;
          let totalLateFee = 0;
          let unpaidCount = 0;
          let overdueCount = 0;

          const items = boundedInvoices.map((inv) => {
            const total = toNum(inv.totalAmount);
            const paid = toNum(inv.paidAmount);
            const lateState = computeInvoiceLateState({
              status: inv.status,
              dueAt: inv.dueAt,
              storedLateFee: toNum(inv.lateFee),
              atDate: now,
            });
            const lateFee = lateState.effectiveLateFee;
            const dueTotal = total + lateFee;
            const remaining =
              inv.status === INVOICE_STATUS.CANCELLED || inv.status === INVOICE_STATUS.PAID
                ? 0
                : Math.max(0, dueTotal - paid);

            if (inv.status !== INVOICE_STATUS.CANCELLED) {
              totalBilled += dueTotal;
              totalPaid += paid;
              totalRemainingDebt += remaining;
              totalLateFee += lateFee;
            }
            if (
              lateState.effectiveStatus === INVOICE_STATUS.ISSUED ||
              lateState.effectiveStatus === INVOICE_STATUS.PARTIALLY_PAID ||
              lateState.effectiveStatus === INVOICE_STATUS.OVERDUE
            ) {
              unpaidCount += 1;
            }
            if (lateState.isOverdue) {
              overdueCount += 1;
            }

            const roomCode = inv.contract.room.roomCode;
            const billingMonthLabel = safeFormatBillingMonth(inv.billingMonth);
            const referenceLabel = billingMonthLabel
              ? `Hóa đơn ${billingMonthLabel} · Phòng ${roomCode}`
              : `Hóa đơn (${inv.invoiceType === 'DEPOSIT' ? 'đặt cọc' : 'thanh lý'}) · Phòng ${roomCode}`;
            collector.addReference('INVOICE', inv.id, referenceLabel);

            return {
              id: inv.id,
              roomCode,
              propertyName: inv.contract.room.property.name,
              billingMonth: billingMonthLabel,
              invoiceType: inv.invoiceType,
              status: lateState.effectiveStatus,
              totalAmount: total,
              paidAmount: paid,
              remainingAmount: remaining,
              lateFee,
              dueAt: toIsoDate(inv.dueAt),
              paidAt: toIsoDate(inv.paidAt),
            };
          });

          return sanitizePiiDeep({
            ok: true,
            summary: {
              totalCount: items.length,
              unpaidCount,
              overdueCount,
              totalBilled,
              totalPaid,
              totalRemainingDebt,
              totalLateFee,
            },
            truncated: items.length > 12,
            totalsTruncated,
            invoices: items.slice(0, 12),
          });
        }

        case 'get_my_contracts': {
          const parsed = getMyContractsArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Tham số tra cứu hợp đồng không hợp lệ.' };
          }
          const contracts = await loadTenantContractScope(parsed.data.status);

          const contractIds = contracts.map((c) => c.id);
          const [renewals, terminations, liquidations] =
            contractIds.length > 0
              ? await Promise.all([
                  db.renewalRequest.findMany({
                    where: { contractId: { in: contractIds } },
                    orderBy: { createdAt: 'desc' },
                    take: 10,
                    select: {
                      id: true,
                      contractId: true,
                      status: true,
                      proposedEndDate: true,
                      proposedRent: true,
                      responseNote: true,
                    },
                  }),
                  db.terminationNotice.findMany({
                    where: { contractId: { in: contractIds } },
                    orderBy: { createdAt: 'desc' },
                    take: 10,
                    select: {
                      id: true,
                      contractId: true,
                      status: true,
                      plannedMoveout: true,
                      reason: true,
                    },
                  }),
                  db.liquidation.findMany({
                    where: { contractId: { in: contractIds } },
                    orderBy: { createdAt: 'desc' },
                    take: 10,
                    select: {
                      id: true,
                      contractId: true,
                      status: true,
                      actualMoveout: true,
                      depositCredit: true,
                      finalBalance: true,
                    },
                  }),
                ])
              : [[], [], []];

          const mapped = contracts.map((c) => {
            collector.addReference(
              'CONTRACT',
              c.id,
              `Hợp đồng phòng ${c.room.roomCode} · ${c.room.property.name}`,
            );
            const coResidents = c.contractResidents.filter((r) => r.userId !== user.id);
            return {
              id: c.id,
              roomCode: c.room.roomCode,
              propertyName: c.room.property.name,
              address: c.room.property.address,
              status: c.status,
              startDate: toIsoDate(c.startDate),
              endDate: toIsoDate(c.endDate),
              pendingMoveout: c.pendingMoveout,
              monthlyRent: toNum(c.rentSnapshot),
              deposit: toNum(c.depositSnapshot),
              electricityRate: toNum(c.electricityRate),
              waterRate: toNum(c.waterRate),
              handover: c.handoverRecord
                ? {
                    electricityE0: toNum(c.handoverRecord.electricityE0),
                    waterW0: toNum(c.handoverRecord.waterW0),
                    handoverAt: toIsoDate(c.handoverRecord.handoverAt),
                  }
                : null,
              isPrimaryTenant: c.tenantId === user.id,
              coResidentCount: coResidents.length,
              coResidents: coResidents.map((r) => maskPersonName(r.user.fullName) ?? 'Cư dân'),
              residentCount: c.contractResidents.length,
              residents: c.contractResidents.map((r) => maskPersonName(r.user.fullName) ?? 'Cư dân'),
            };
          });

          return sanitizePiiDeep({
            ok: true,
            contracts: mapped,
            renewalRequests: renewals.map((r) => ({
              id: r.id,
              contractId: r.contractId,
              status: r.status,
              proposedEndDate: toIsoDate(r.proposedEndDate),
              proposedRent: toNum(r.proposedRent),
              responseNote: r.responseNote,
            })),
            terminationNotices: terminations.map((t) => ({
              id: t.id,
              contractId: t.contractId,
              status: t.status,
              plannedMoveout: toIsoDate(t.plannedMoveout),
              reason: t.reason,
            })),
            liquidations: liquidations.map((l) => ({
              id: l.id,
              contractId: l.contractId,
              status: l.status,
              actualMoveout: toIsoDate(l.actualMoveout),
              depositCredit: toNum(l.depositCredit),
              finalBalance: toNum(l.finalBalance),
            })),
          });
        }

        case 'get_my_repair_tickets_and_complaints': {
          const parsed = getMyTicketsArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Tham số tra cứu sự cố không hợp lệ.' };
          }
          const contracts = await loadTenantContractScope();
          const activeContracts = contracts.filter((c) => TENANT_ACTIVE_CONTRACT_STATUSES.includes(c.status));
          const contractIds = contracts.map((c) => c.id);
          const activeRoomIds = [...new Set(activeContracts.map((c) => c.roomId))];
          const activePropertyIds = [...new Set(activeContracts.map((c) => c.room.property.id))];
          const statusFilter = parsed.data.status?.toUpperCase();

          const ticketOr: Array<Record<string, unknown>> = [{ createdById: user.id }];
          if (activeRoomIds.length > 0) ticketOr.push({ roomId: { in: activeRoomIds } });
          if (activePropertyIds.length > 0) ticketOr.push({ roomId: null, propertyId: { in: activePropertyIds } });

          const complaintOr: Array<Record<string, unknown>> = [{ reporterId: user.id }];
          if (contractIds.length > 0) complaintOr.push({ contractId: { in: contractIds } });

          const [tickets, complaints] = await Promise.all([
            db.repairTicket.findMany({
              where: {
                OR: ticketOr,
                ...(statusFilter ? { status: statusFilter } : {}),
              },
              orderBy: { createdAt: 'desc' },
              take: 12,
              select: {
                id: true,
                title: true,
                description: true,
                priority: true,
                status: true,
                scheduledAt: true,
                completedAt: true,
                repairCost: true,
                costBearer: true,
                createdAt: true,
                room: { select: { roomCode: true } },
                property: { select: { name: true } },
              },
            }),
            db.complaint.findMany({
              where: {
                OR: complaintOr,
                ...(statusFilter ? { status: statusFilter } : {}),
              },
              orderBy: { createdAt: 'desc' },
              take: 10,
              select: {
                id: true,
                subject: true,
                reason: true,
                status: true,
                resolution: true,
                createdAt: true,
              },
            }),
          ]);

          for (const ticket of tickets) {
            collector.addReference(
              'REPAIR_TICKET',
              ticket.id,
              `Sự cố: ${ticket.title}`,
            );
          }
          for (const complaint of complaints) {
            collector.addReference(
              'COMPLAINT',
              complaint.id,
              `Khiếu nại: ${complaint.subject}`,
            );
          }

          return sanitizePiiDeep({
            ok: true,
            repairTickets: tickets.map((t) => ({
              id: t.id,
              title: t.title,
              description: t.description,
              roomCode: t.room?.roomCode ?? 'Khu vực chung',
              propertyName: t.property.name,
              priority: t.priority,
              status: t.status,
              scheduledAt: toIsoDate(t.scheduledAt),
              completedAt: toIsoDate(t.completedAt),
              repairCost: toNum(t.repairCost),
              costBearer: t.costBearer,
              createdAt: toIsoDate(t.createdAt),
            })),
            complaints: complaints.map((c) => ({
              id: c.id,
              subject: c.subject,
              reason: c.reason,
              status: c.status,
              resolution: c.resolution,
              createdAt: toIsoDate(c.createdAt),
            })),
          });
        }

        case 'get_my_viewing_and_rental_requests': {
          const [appointments, rentalRequests] = await Promise.all([
            db.viewingAppointment.findMany({
              where: { tenantId: user.id },
              orderBy: { createdAt: 'desc' },
              take: 12,
              select: {
                id: true,
                status: true,
                note: true,
                rejectionReason: true,
                createdAt: true,
                room: {
                  select: {
                    roomCode: true,
                    property: { select: { name: true, address: true } },
                  },
                },
                selectedSlot: { select: { startAt: true } },
              },
            }),
            db.rentalRequest.findMany({
              where: { tenantId: user.id },
              orderBy: { createdAt: 'desc' },
              take: 12,
              select: {
                id: true,
                status: true,
                desiredStartDate: true,
                durationMonths: true,
                rejectionReason: true,
                createdAt: true,
                room: {
                  select: {
                    roomCode: true,
                    property: { select: { name: true, address: true } },
                  },
                },
              },
            }),
          ]);

          for (const appt of appointments) {
            collector.addReference(
              'VIEWING_APPOINTMENT',
              appt.id,
              `Lịch xem phòng ${appt.room.roomCode}`,
            );
          }
          for (const req of rentalRequests) {
            collector.addReference(
              'RENTAL_REQUEST',
              req.id,
              `Yêu cầu thuê phòng ${req.room.roomCode}`,
            );
          }

          return sanitizePiiDeep({
            ok: true,
            viewingAppointments: appointments.map((a) => ({
              id: a.id,
              roomCode: a.room.roomCode,
              propertyName: a.room.property.name,
              address: a.room.property.address,
              status: a.status,
              selectedStartAt: toIsoDate(a.selectedSlot?.startAt),
              note: a.note,
              rejectionReason: a.rejectionReason,
              createdAt: toIsoDate(a.createdAt),
            })),
            rentalRequests: rentalRequests.map((r) => ({
              id: r.id,
              roomCode: r.room.roomCode,
              propertyName: r.room.property.name,
              address: r.room.property.address,
              status: r.status,
              desiredStartDate: toIsoDate(r.desiredStartDate),
              durationMonths: r.durationMonths,
              rejectionReason: r.rejectionReason,
              createdAt: toIsoDate(r.createdAt),
            })),
          });
        }

        case 'draft_repair_ticket': {
          const parsed = draftRepairTicketArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Thông tin bản nháp sự cố không hợp lệ.' };
          }
          const contracts = await loadTenantContractScope(CONTRACT_STATUS.ACTIVE);
          const activeContract = contracts[0];
          if (!activeContract) {
            return {
              ok: false,
              reason: 'NO_ACTIVE_CONTRACT',
              message: 'Bạn hiện chưa có hợp đồng đang thuê ở trạng thái hoạt động nên chưa thể gửi báo cáo sự cố.',
            };
          }

          const title = (parsed.data.title ?? '').trim();
          const description = (parsed.data.description ?? '').trim();
          if (!title && !description) {
            return {
              ok: false,
              reason: 'MISSING_DETAILS',
              message: 'Cần hỏi người dùng mô tả ngắn gọn sự cố đang gặp phải trong phòng.',
            };
          }

          const scope = parsed.data.scope ?? 'ROOM';
          const payload: RepairTicketDraftPayload = {
            roomId: scope === 'COMMON_AREA' ? null : activeContract.roomId,
            propertyId: activeContract.room.property.id,
            roomLabel:
              scope === 'COMMON_AREA'
                ? `Khu vực chung · ${activeContract.room.property.name}`
                : `Phòng ${activeContract.room.roomCode} · ${activeContract.room.property.name}`,
            scope,
            title: title || description.slice(0, 80),
            description: description || title,
            priority: parsed.data.priority ?? 'MEDIUM',
          };

          collector.setPendingAction({
            type: 'CREATE_REPAIR_TICKET',
            status: 'DRAFT',
            summary: `Báo cáo sự cố: ${payload.title}`,
            payload,
          });

          return sanitizePiiDeep({
            ok: true,
            draftCreated: true,
            note: 'Đã tạo thẻ bản nháp báo sự cố cho người dùng kiểm tra, chỉnh sửa nếu cần rồi bấm Gửi.',
            roomLabel: payload.roomLabel,
            title: payload.title,
            priority: payload.priority,
          });
        }

        case 'draft_viewing_appointment': {
          const parsed = draftViewingArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Thông tin đặt lịch xem phòng không hợp lệ.' };
          }
          const { roomId, roomQuery, proposedSlots, note } = parsed.data;
          if (!roomId && !roomQuery) {
            return {
              ok: false,
              reason: 'MISSING_ROOM',
              message: 'Cần hỏi người dùng muốn xem phòng nào (mã phòng hoặc tên khu trọ).',
            };
          }

          let matchedRoom: {
            id: string;
            roomCode: string;
            property: { name: string; address: string };
          } | null = null;

          if (roomId) {
            matchedRoom = await db.room.findFirst({
              where: { ...PUBLIC_ROOM_VISIBILITY_WHERE, id: roomId },
              select: {
                id: true,
                roomCode: true,
                property: { select: { name: true, address: true } },
              },
            });
          } else if (roomQuery) {
            const exact = await db.room.findFirst({
              where: {
                ...PUBLIC_ROOM_VISIBILITY_WHERE,
                roomCode: { equals: roomQuery, mode: 'insensitive' },
              },
              select: {
                id: true,
                roomCode: true,
                property: { select: { name: true, address: true } },
              },
            });
            if (exact) {
              matchedRoom = exact;
            } else {
              const candidates = await db.room.findMany({
                where: {
                  ...PUBLIC_ROOM_VISIBILITY_WHERE,
                  OR: [
                    { roomCode: { contains: roomQuery, mode: 'insensitive' } },
                    { property: { name: { contains: roomQuery, mode: 'insensitive' } } },
                    { property: { address: { contains: roomQuery, mode: 'insensitive' } } },
                  ],
                },
                take: 5,
                select: {
                  id: true,
                  roomCode: true,
                  property: { select: { name: true, address: true } },
                },
              });
              if (candidates.length === 1) {
                matchedRoom = candidates[0];
              } else if (candidates.length > 1) {
                return sanitizePiiDeep({
                  ok: false,
                  reason: 'AMBIGUOUS_ROOM',
                  message: 'Tìm thấy nhiều phòng phù hợp. Hãy hỏi người dùng chọn cụ thể phòng nào.',
                  candidates: candidates.map((c) => ({
                    roomId: c.id,
                    roomCode: c.roomCode,
                    title: `${c.property.name} - Phòng ${c.roomCode}`,
                  })),
                });
              }
            }
          }

          if (!matchedRoom) {
            return {
              ok: false,
              reason: 'ROOM_NOT_FOUND',
              message: 'Không tìm thấy phòng trống phù hợp để đặt lịch xem.',
            };
          }

          const validSlots = filterValidSlotsWithMinGap(proposedSlots ?? [], 30);

          if (validSlots.length === 0) {
            return sanitizePiiDeep({
              ok: false,
              reason: 'MISSING_SLOT',
              message: 'Đã xác định được phòng nhưng chưa có ngày giờ xem trong tương lai. Hãy hỏi người dùng muốn xem lúc nào.',
              room: {
                roomId: matchedRoom.id,
                roomCode: matchedRoom.roomCode,
                title: `${matchedRoom.property.name} - Phòng ${matchedRoom.roomCode}`,
              },
            });
          }

          // Lấy SĐT của chính user để điền sẵn trên thẻ nháp (KHÔNG gửi lại SĐT vào LLM tool response!)
          const profile = await db.user.findUnique({
            where: { id: user.id },
            select: { phone: true },
          });
          const defaultPhone = profile?.phone && /^0\d{9}$/.test(profile.phone) ? profile.phone : '';

          const roomTitle = `${matchedRoom.property.name} - Phòng ${matchedRoom.roomCode}`;
          const payload: ViewingAppointmentDraftPayload = {
            roomId: matchedRoom.id,
            roomCode: matchedRoom.roomCode,
            roomTitle,
            propertyName: matchedRoom.property.name,
            address: matchedRoom.property.address,
            proposedSlots: validSlots,
            contactPhone: defaultPhone,
            note: note ?? '',
          };

          collector.addReference('ROOM', matchedRoom.id, roomTitle);
          collector.setPendingAction({
            type: 'CREATE_VIEWING_APPOINTMENT',
            status: 'DRAFT',
            summary: `Đặt lịch xem phòng ${matchedRoom.roomCode}`,
            payload,
          });

          return sanitizePiiDeep({
            ok: true,
            draftCreated: true,
            note: 'Đã tạo thẻ bản nháp đặt lịch xem phòng để người dùng kiểm tra giờ, SĐT và bấm Gửi.',
            roomTitle,
            proposedSlots: validSlots,
          });
        }

        case 'suggest_navigation': {
          const parsed = suggestNavigationArgsSchema.safeParse(rawArgs);
          if (!parsed.success) {
            return { ok: false, error: 'Đường dẫn điều hướng không hợp lệ.' };
          }
          const added = collector.addSuggestedLink(parsed.data);
          return added
            ? { ok: true, added: true }
            : { ok: false, error: 'Đường dẫn không nằm trong danh sách trang nội bộ cho phép.' };
        }

        default:
          return { ok: false, error: 'Công cụ không được hỗ trợ.' };
      }
    } catch (err) {
      console.error(
        JSON.stringify({
          scope: 'ai.tool',
          toolName: name,
          errorName: err instanceof Error ? err.name : typeof err,
          errorCode: (err as { code?: unknown })?.code ?? null,
        }),
      );
      return { ok: false, error: 'Không thể tra cứu dữ liệu lúc này.' };
    }
  };
}
