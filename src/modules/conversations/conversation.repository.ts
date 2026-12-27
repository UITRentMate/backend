import { Prisma } from '@prisma/client';
import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
  type ConversationCategory,
  type ConversationRelatedType,
} from '../../common/constants/chat.constants';
import {
  LIQUIDATION_STATUS,
  type LiquidationStatus,
} from '../../common/constants/contract-lifecycle.constants';
import { ApiError } from '../../common/errors/api-error';
import { prisma } from '../../infrastructure/database/prisma';
import type {
  CategoryCountsDto,
  ListConversationsQuery,
  ListMessagesQuery,
  RawConversation,
  RawMessage,
  ResolvedConversationContext,
  UploadedConversationAttachment,
} from './conversation.types';

const CONVERSATION_INCLUDE = {
  participants: {
    where: { deletedAt: null },
    select: {
      conversationId: true,
      userId: true,
      lastReadAt: true,
      deletedAt: true,
      joinedAt: true,
      user: {
        select: {
          id: true,
          fullName: true,
          role: true,
          avatarUrl: true,
        },
      },
    },
  },
} satisfies Prisma.ConversationInclude;

const MESSAGE_INCLUDE = {
  sender: {
    select: {
      id: true,
      fullName: true,
      avatarUrl: true,
    },
  },
} satisfies Prisma.MessageInclude;

const VIEWING_OPEN_STATUSES = new Set(['CONFIRMED', 'COMPLETED']);
const VIEWING_LOCKED_STATUSES = new Set(['REJECTED', 'CANCELLED']);

const RENTAL_REQUEST_OPEN_STATUSES = new Set(['PENDING', 'APPROVED']);
const RENTAL_REQUEST_LOCKED_STATUSES = new Set(['REJECTED', 'CANCELLED']);

const CONTRACT_OPEN_STATUSES = new Set([
  'DRAFT',
  'PENDING_TENANT_CONFIRMATION',
  'AWAITING_DEPOSIT',
  'DEPOSIT_CONFIRMED',
  'ACTIVE',
  'LIQUIDATING',
]);
const CLOSED_LIQUIDATION_STATUSES = new Set<LiquidationStatus>([
  LIQUIDATION_STATUS.CONFIRMED,
  LIQUIDATION_STATUS.UNILATERALLY_LIQUIDATED,
]);

type DbClient = typeof prisma | Prisma.TransactionClient;

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function getConversationContextKey(
  relatedType: string,
  relatedId: string,
  inquiryTenantId?: string | null,
): string {
  return relatedType === CONVERSATION_RELATED_TYPE.ROOM_INQUIRY
    ? `${relatedType}:${relatedId}:${inquiryTenantId ?? ''}`
    : `${relatedType}:${relatedId}`;
}

function getCategoryForRelatedType(relatedType: ConversationRelatedType): ConversationCategory {
  switch (relatedType) {
    case CONVERSATION_RELATED_TYPE.ROOM_INQUIRY:
    case CONVERSATION_RELATED_TYPE.VIEWING_APPOINTMENT:
      return CONVERSATION_CATEGORY.ROOM_TOUR;
    case CONVERSATION_RELATED_TYPE.RENTAL_REQUEST:
    case CONVERSATION_RELATED_TYPE.CONTRACT:
    case CONVERSATION_RELATED_TYPE.REPAIR_TICKET:
      return CONVERSATION_CATEGORY.ROOM_RENTAL;
    case CONVERSATION_RELATED_TYPE.ROOMMATE_CONNECTION:
    case CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP:
      return CONVERSATION_CATEGORY.ROOMMATE;
  }
}

function buildMissingContext(
  relatedType: ConversationRelatedType,
  relatedId: string,
): ResolvedConversationContext {
  return {
    exists: false,
    category: getCategoryForRelatedType(relatedType),
    relatedType,
    relatedId,
    relatedStatus: null,
    eligibleToOpen: false,
    isLocked: true,
    lockReason: 'Ngữ cảnh liên quan không còn tồn tại',
    participantIds: [],
    roomId: null,
    roomCode: null,
    propertyName: null,
    roommateGroupId: null,
    roommateGroupName: null,
    defaultTitle: null,
  };
}

function uniqueIds(ids: readonly (string | null | undefined)[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const id of ids) {
    if (id && !seen.has(id)) {
      seen.add(id);
      result.push(id);
    }
  }
  return result;
}

export class ConversationRepository {
  async findById(conversationId: string): Promise<RawConversation | null> {
    return prisma.conversation.findUnique({
      where: { id: conversationId },
      include: CONVERSATION_INCLUDE,
    }) as Promise<RawConversation | null>;
  }

  async findByRelatedContext(
    relatedType: ConversationRelatedType,
    relatedId: string,
    inquiryTenantId?: string | null,
  ): Promise<RawConversation | null> {
    return prisma.conversation.findFirst({
      where:
        relatedType === CONVERSATION_RELATED_TYPE.ROOM_INQUIRY
          ? { relatedType, relatedId, inquiryTenantId: inquiryTenantId ?? null }
          : { relatedType, relatedId },
      include: CONVERSATION_INCLUDE,
    }) as Promise<RawConversation | null>;
  }

  async isParticipant(conversationId: string, userId: string): Promise<boolean> {
    const record = await prisma.conversationParticipant.findUnique({
      where: {
        conversationId_userId: { conversationId, userId },
      },
      select: { deletedAt: true },
    });
    return record !== null && record.deletedAt === null;
  }

  async listForUser(
    userId: string,
    query: ListConversationsQuery,
  ): Promise<{ items: RawConversation[]; total: number }> {
    const where: Prisma.ConversationWhereInput = {
      participants: {
        some: {
          userId,
          deletedAt: null,
        },
      },
      ...(query.category ? { category: query.category } : {}),
      ...(query.search
        ? {
            OR: [
              { title: { contains: query.search, mode: 'insensitive' } },
              { lastMessagePreview: { contains: query.search, mode: 'insensitive' } },
              {
                participants: {
                  some: {
                    deletedAt: null,
                    userId: { not: userId },
                    user: {
                      fullName: { contains: query.search, mode: 'insensitive' },
                    },
                  },
                },
              },
            ],
          }
        : {}),
    };

    const skip = (query.page - 1) * query.limit;

    const [items, total] = await Promise.all([
      prisma.conversation.findMany({
        where,
        include: CONVERSATION_INCLUDE,
        orderBy: [
          { lastMessageAt: { sort: 'desc', nulls: 'last' } },
          { updatedAt: 'desc' },
          { id: 'desc' },
        ],
        skip,
        take: query.limit,
      }),
      prisma.conversation.count({ where }),
    ]);

    return { items: items as RawConversation[], total };
  }

  async getCategoryCountsForUser(userId: string): Promise<CategoryCountsDto> {
    const rows = await prisma.conversation.groupBy({
      by: ['category'],
      where: {
        participants: {
          some: {
            userId,
            deletedAt: null,
          },
        },
      },
      _count: { _all: true },
    });

    const counts: CategoryCountsDto = {
      ROOM_TOUR: 0,
      ROOM_RENTAL: 0,
      ROOMMATE: 0,
    };

    for (const row of rows) {
      if (row.category === CONVERSATION_CATEGORY.ROOM_TOUR) {
        counts.ROOM_TOUR = row._count._all;
      } else if (row.category === CONVERSATION_CATEGORY.ROOM_RENTAL) {
        counts.ROOM_RENTAL = row._count._all;
      } else if (row.category === CONVERSATION_CATEGORY.ROOMMATE) {
        counts.ROOMMATE = row._count._all;
      }
    }

    return counts;
  }

  async getAllUnreadCountsForUser(userId: string): Promise<Map<string, number>> {
    const rows = await prisma.$queryRaw<Array<{ conversation_id: string; unread_count: bigint }>>(
      Prisma.sql`
        SELECT m.conversation_id, COUNT(*)::bigint AS unread_count
        FROM conversation_participants cp
        INNER JOIN messages m
          ON m.conversation_id = cp.conversation_id
        WHERE cp.user_id = ${userId}::uuid
          AND cp.deleted_at IS NULL
          AND m.sender_id <> ${userId}::uuid
          AND (cp.last_read_at IS NULL OR m.created_at > cp.last_read_at)
        GROUP BY m.conversation_id
      `,
    );

    const result = new Map<string, number>();
    for (const row of rows) {
      result.set(row.conversation_id, Number(row.unread_count));
    }
    return result;
  }

  async getUnreadCountsByConversation(
    userId: string,
    conversations: readonly { id: string; lastReadAt: Date | null }[],
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (conversations.length === 0) {
      return result;
    }

    const conversationIds = conversations.map((c) => c.id);
    const idParams = conversationIds.map((id) => Prisma.sql`${id}::uuid`);
    const rows = await prisma.$queryRaw<Array<{ conversation_id: string; unread_count: bigint }>>(
      Prisma.sql`
        SELECT m.conversation_id, COUNT(*)::bigint AS unread_count
        FROM conversation_participants cp
        INNER JOIN messages m
          ON m.conversation_id = cp.conversation_id
        WHERE cp.user_id = ${userId}::uuid
          AND cp.deleted_at IS NULL
          AND cp.conversation_id IN (${Prisma.join(idParams)})
          AND m.sender_id <> ${userId}::uuid
          AND (cp.last_read_at IS NULL OR m.created_at > cp.last_read_at)
        GROUP BY m.conversation_id
      `,
    );

    for (const id of conversationIds) {
      result.set(id, 0);
    }
    for (const row of rows) {
      result.set(row.conversation_id, Number(row.unread_count));
    }
    return result;
  }

  async getTotalUnreadCountForUser(userId: string): Promise<number> {
    const map = await this.getAllUnreadCountsForUser(userId);
    let total = 0;
    for (const count of map.values()) {
      total += count;
    }
    return total;
  }

  async resolveContext(
    relatedType: ConversationRelatedType,
    relatedId: string,
    db: DbClient = prisma,
    inquiryTenantId?: string | null,
  ): Promise<ResolvedConversationContext> {
    switch (relatedType) {
      case CONVERSATION_RELATED_TYPE.ROOM_INQUIRY: {
        const room = await db.room.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            roomCode: true,
            occupancyStatus: true,
            visibilityStatus: true,
            isArchived: true,
            adminLocked: true,
            property: {
              select: {
                name: true,
                status: true,
                landlordId: true,
                landlord: {
                  select: {
                    accountStatus: true,
                  },
                },
              },
            },
          },
        });
        if (!room) {
          return buildMissingContext(relatedType, relatedId);
        }
        const isSelfInquiry = Boolean(
          inquiryTenantId && inquiryTenantId === room.property.landlordId,
        );
        const isLocked =
          room.isArchived ||
          room.adminLocked ||
          room.property.status !== 'ACTIVE' ||
          room.property.landlord.accountStatus !== 'ACTIVE';
        const eligibleToOpen =
          !isSelfInquiry &&
          !isLocked &&
          room.occupancyStatus === 'VACANT' &&
          room.visibilityStatus === 'VISIBLE';
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOM_TOUR,
          relatedType,
          relatedId,
          relatedStatus: room.occupancyStatus,
          eligibleToOpen,
          isLocked,
          lockReason: isLocked
            ? 'Cuộc trò chuyện đã bị khóa vì phòng hoặc khu trọ hiện không còn hoạt động'
            : null,
          participantIds:
            !inquiryTenantId || isSelfInquiry
              ? []
              : uniqueIds([inquiryTenantId, room.property.landlordId]),
          roomId: room.id,
          roomCode: room.roomCode,
          propertyName: room.property.name,
          roommateGroupId: null,
          roommateGroupName: null,
          defaultTitle: `Hỏi phòng ${room.roomCode} - ${room.property.name}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.VIEWING_APPOINTMENT: {
        const appointment = await db.viewingAppointment.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            status: true,
            tenantId: true,
            roomId: true,
            room: {
              select: {
                roomCode: true,
                property: {
                  select: {
                    name: true,
                    landlordId: true,
                  },
                },
              },
            },
          },
        });
        if (!appointment) {
          return buildMissingContext(relatedType, relatedId);
        }
        const hasTenant = appointment.tenantId !== null;
        const isLocked = !hasTenant || VIEWING_LOCKED_STATUSES.has(appointment.status);
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOM_TOUR,
          relatedType,
          relatedId,
          relatedStatus: appointment.status,
          eligibleToOpen: hasTenant && VIEWING_OPEN_STATUSES.has(appointment.status),
          isLocked,
          lockReason: !hasTenant
            ? 'Khách xem phòng vãng lai không có tài khoản để mở cuộc trò chuyện'
            : isLocked
              ? 'Cuộc trò chuyện đã bị khóa vì lịch hẹn xem phòng đã kết thúc hoặc bị hủy'
              : null,
          participantIds: hasTenant
            ? uniqueIds([appointment.tenantId, appointment.room.property.landlordId])
            : [],
          roomId: appointment.roomId,
          roomCode: appointment.room.roomCode,
          propertyName: appointment.room.property.name,
          roommateGroupId: null,
          roommateGroupName: null,
          defaultTitle: `Xem phòng ${appointment.room.roomCode} - ${appointment.room.property.name}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.RENTAL_REQUEST: {
        const request = await db.rentalRequest.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            status: true,
            tenantId: true,
            roomId: true,
            roommateGroupId: true,
            room: {
              select: {
                roomCode: true,
                property: {
                  select: {
                    name: true,
                    landlordId: true,
                  },
                },
              },
            },
            roommateGroup: {
              select: { name: true },
            },
          },
        });
        if (!request) {
          return buildMissingContext(relatedType, relatedId);
        }
        const isLocked = RENTAL_REQUEST_LOCKED_STATUSES.has(request.status);
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOM_RENTAL,
          relatedType,
          relatedId,
          relatedStatus: request.status,
          eligibleToOpen: RENTAL_REQUEST_OPEN_STATUSES.has(request.status),
          isLocked,
          lockReason: isLocked
            ? 'Cuộc trò chuyện đã bị khóa vì yêu cầu thuê phòng đã bị từ chối hoặc hủy'
            : null,
          participantIds: uniqueIds([request.tenantId, request.room.property.landlordId]),
          roomId: request.roomId,
          roomCode: request.room.roomCode,
          propertyName: request.room.property.name,
          roommateGroupId: request.roommateGroupId,
          roommateGroupName: request.roommateGroup?.name ?? null,
          defaultTitle: `Yêu cầu thuê phòng ${request.room.roomCode} - ${request.room.property.name}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.CONTRACT: {
        const contract = await db.contract.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            status: true,
            tenantId: true,
            roomId: true,
            room: {
              select: {
                roomCode: true,
                property: {
                  select: {
                    name: true,
                    landlordId: true,
                  },
                },
              },
            },
            liquidation: {
              select: {
                status: true,
              },
            },
          },
        });
        if (!contract) {
          return buildMissingContext(relatedType, relatedId);
        }
        const hasOpenLiquidation =
          contract.liquidation !== null &&
          !CLOSED_LIQUIDATION_STATUSES.has(contract.liquidation.status as LiquidationStatus);
        const isLocked =
          contract.status === 'TERMINATED' ||
          contract.status === 'CANCELLED' ||
          (contract.status === 'EXPIRED' && !hasOpenLiquidation);
        const lockReason = isLocked
          ? contract.status === 'EXPIRED'
            ? 'Cuộc trò chuyện đã bị khóa vì hợp đồng đã hết hạn và hoàn tất thanh lý'
            : 'Cuộc trò chuyện đã bị khóa vì hợp đồng đã chấm dứt hoặc hủy'
          : null;
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOM_RENTAL,
          relatedType,
          relatedId,
          relatedStatus: contract.status,
          eligibleToOpen: CONTRACT_OPEN_STATUSES.has(contract.status),
          isLocked,
          lockReason,
          participantIds: uniqueIds([contract.tenantId, contract.room.property.landlordId]),
          roomId: contract.roomId,
          roomCode: contract.room.roomCode,
          propertyName: contract.room.property.name,
          roommateGroupId: null,
          roommateGroupName: null,
          defaultTitle: `Hợp đồng phòng ${contract.room.roomCode} - ${contract.room.property.name}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.REPAIR_TICKET: {
        const ticket = await db.repairTicket.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            title: true,
            status: true,
            createdById: true,
            roomId: true,
            property: {
              select: {
                name: true,
                landlordId: true,
              },
            },
            room: {
              select: {
                roomCode: true,
                contracts: {
                  where: { status: { in: ['ACTIVE', 'LIQUIDATING'] } },
                  orderBy: { startDate: 'desc' },
                  take: 1,
                  select: { tenantId: true },
                },
              },
            },
          },
        });
        if (!ticket) {
          return buildMissingContext(relatedType, relatedId);
        }
        const isLocked = ticket.status === 'CLOSED';
        const activeContractTenantId = ticket.room?.contracts[0]?.tenantId ?? null;
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOM_RENTAL,
          relatedType,
          relatedId,
          relatedStatus: ticket.status,
          eligibleToOpen: !isLocked,
          isLocked,
          lockReason: isLocked
            ? 'Cuộc trò chuyện đã bị khóa vì yêu cầu sửa chữa đã đóng'
            : null,
          participantIds: uniqueIds([
            ticket.createdById,
            activeContractTenantId,
            ticket.property.landlordId,
          ]),
          roomId: ticket.roomId,
          roomCode: ticket.room?.roomCode ?? null,
          propertyName: ticket.property.name,
          roommateGroupId: null,
          roommateGroupName: null,
          defaultTitle: `Sự cố: ${ticket.title}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.ROOMMATE_CONNECTION: {
        const connection = await db.roommateConnection.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            status: true,
            senderProfile: {
              select: {
                userId: true,
                user: { select: { fullName: true } },
              },
            },
            receiverProfile: {
              select: {
                userId: true,
                user: { select: { fullName: true } },
              },
            },
          },
        });
        if (!connection) {
          return buildMissingContext(relatedType, relatedId);
        }
        const isLocked = connection.status === 'REJECTED' || connection.status === 'CANCELLED';
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOMMATE,
          relatedType,
          relatedId,
          relatedStatus: connection.status,
          eligibleToOpen: connection.status === 'ACCEPTED',
          isLocked,
          lockReason: isLocked
            ? 'Cuộc trò chuyện đã bị khóa vì kết nối ở ghép đã bị từ chối hoặc hủy'
            : null,
          participantIds: uniqueIds([
            connection.senderProfile.userId,
            connection.receiverProfile.userId,
          ]),
          roomId: null,
          roomCode: null,
          propertyName: null,
          roommateGroupId: null,
          roommateGroupName: null,
          defaultTitle: `${connection.senderProfile.user.fullName} & ${connection.receiverProfile.user.fullName}`.slice(0, 200),
        };
      }

      case CONVERSATION_RELATED_TYPE.ROOMMATE_GROUP: {
        const group = await db.roommateGroup.findUnique({
          where: { id: relatedId },
          select: {
            id: true,
            name: true,
            status: true,
            members: {
              where: { leftAt: null },
              select: {
                profile: {
                  select: { userId: true },
                },
              },
            },
          },
        });
        if (!group) {
          return buildMissingContext(relatedType, relatedId);
        }
        const isLocked = group.status === 'DISSOLVED';
        return {
          exists: true,
          category: CONVERSATION_CATEGORY.ROOMMATE,
          relatedType,
          relatedId,
          relatedStatus: group.status,
          eligibleToOpen: !isLocked,
          isLocked,
          lockReason: isLocked
            ? 'Cuộc trò chuyện đã bị khóa vì nhóm ở ghép đã giải tán'
            : null,
          participantIds: uniqueIds(group.members.map((m) => m.profile.userId)),
          roomId: null,
          roomCode: null,
          propertyName: null,
          roommateGroupId: group.id,
          roommateGroupName: group.name,
          defaultTitle: group.name.slice(0, 200),
        };
      }
    }
  }

  async resolveContextMap(
    conversations: readonly {
      relatedType: string;
      relatedId: string;
      inquiryTenantId?: string | null;
    }[],
  ): Promise<Map<string, ResolvedConversationContext>> {
    const map = new Map<string, ResolvedConversationContext>();
    const uniquePairs = new Map<
      string,
      {
        relatedType: ConversationRelatedType;
        relatedId: string;
        inquiryTenantId?: string | null;
      }
    >();

    for (const conv of conversations) {
      const key = getConversationContextKey(
        conv.relatedType,
        conv.relatedId,
        conv.inquiryTenantId,
      );
      if (!uniquePairs.has(key)) {
        uniquePairs.set(key, {
          relatedType: conv.relatedType as ConversationRelatedType,
          relatedId: conv.relatedId,
          inquiryTenantId: conv.inquiryTenantId ?? null,
        });
      }
    }

    const entries = await Promise.all(
      Array.from(uniquePairs.entries()).map(async ([key, pair]) => {
        const ctx = await this.resolveContext(
          pair.relatedType,
          pair.relatedId,
          prisma,
          pair.inquiryTenantId,
        );
        return [key, ctx] as const;
      }),
    );

    for (const [key, ctx] of entries) {
      map.set(key, ctx);
    }

    return map;
  }

  async createWithParticipants(data: {
    category: ConversationCategory;
    relatedType: ConversationRelatedType;
    relatedId: string;
    inquiryTenantId?: string | null;
    roomId: string | null;
    roommateGroupId: string | null;
    title: string | null;
    participantIds: string[];
    creatorUserId: string;
  }): Promise<{ conversation: RawConversation; created: boolean }> {
    const now = new Date();
    try {
      const created = await prisma.conversation.create({
        data: {
          category: data.category,
          relatedType: data.relatedType,
          relatedId: data.relatedId,
          inquiryTenantId: data.inquiryTenantId ?? null,
          roomId: data.roomId,
          roommateGroupId: data.roommateGroupId,
          title: data.title,
          participants: {
            create: data.participantIds.map((uid) => ({
              userId: uid,
              lastReadAt: uid === data.creatorUserId ? now : null,
            })),
          },
        },
        include: CONVERSATION_INCLUDE,
      });
      return { conversation: created as RawConversation, created: true };
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
        const existing = await this.findByRelatedContext(
          data.relatedType,
          data.relatedId,
          data.inquiryTenantId,
        );
        if (existing) {
          return { conversation: existing, created: false };
        }
      }
      throw error;
    }
  }

  async listMessages(
    conversationId: string,
    userId: string,
    query: ListMessagesQuery,
  ): Promise<{ items: RawMessage[]; nextBefore: string | null; hasMore: boolean }> {
    const where: Prisma.MessageWhereInput = {
      conversationId,
      ...(query.direction === 'outgoing'
        ? { senderId: userId }
        : query.direction === 'incoming'
          ? { senderId: { not: userId } }
          : {}),
      ...(query.attachment === true
        ? { attachmentUrl: { not: null } }
        : query.attachment === false
          ? { attachmentUrl: null }
          : {}),
    };

    if (query.before) {
      if (UUID_REGEX.test(query.before)) {
        const cursorMsg = await prisma.message.findFirst({
          where: { id: query.before, conversationId },
          select: { id: true, createdAt: true },
        });
        if (cursorMsg) {
          where.OR = [
            { createdAt: { lt: cursorMsg.createdAt } },
            {
              AND: [
                { createdAt: cursorMsg.createdAt },
                { id: { lt: cursorMsg.id } },
              ],
            },
          ];
        } else {
          return { items: [], nextBefore: null, hasMore: false };
        }
      } else {
        const parsedDate = new Date(query.before);
        if (Number.isNaN(parsedDate.getTime())) {
          throw new ApiError(400, 'VALIDATION_ERROR', 'Con trỏ before không hợp lệ', {
            before: ['before phải là UUID tin nhắn hoặc chuỗi ISO datetime hợp lệ'],
          });
        }
        where.createdAt = { lt: parsedDate };
      }
    }

    const rows = (await prisma.message.findMany({
      where,
      include: MESSAGE_INCLUDE,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: query.limit + 1,
    })) as RawMessage[];

    const hasMore = rows.length > query.limit;
    const sliced = hasMore ? rows.slice(0, query.limit) : rows;
    const nextBefore =
      hasMore && sliced.length > 0 ? sliced[sliced.length - 1].id : null;

    return { items: sliced, nextBefore, hasMore };
  }

  async createMessageInTransaction(data: {
    conversationId: string;
    senderId: string;
    content: string;
    preview: string;
    attachment?: UploadedConversationAttachment | null;
  }): Promise<{ message: RawMessage; lastMessageAt: Date }> {
    const now = new Date();
    try {
      const message = await prisma.$transaction(async (tx) => {
        const conversation = await tx.conversation.findUnique({
          where: { id: data.conversationId },
          include: CONVERSATION_INCLUDE,
        });
        if (!conversation) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
        const isMember = conversation.participants.some(
          (p) => p.userId === data.senderId && p.deletedAt === null,
        );
        if (!isMember) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }

        const context = await this.resolveContext(
          conversation.relatedType as ConversationRelatedType,
          conversation.relatedId,
          tx,
          conversation.inquiryTenantId,
        );
        if (context.isLocked) {
          throw new ApiError(
            409,
            'CONVERSATION_LOCKED',
            'Cuộc trò chuyện đã bị khóa vì ngữ cảnh liên quan đã kết thúc',
          );
        }

        const created = await tx.message.create({
          data: {
            conversationId: data.conversationId,
            senderId: data.senderId,
            content: data.content,
            attachmentUrl: data.attachment?.url ?? null,
            attachmentName: data.attachment?.name ?? null,
            attachmentPublicId: data.attachment?.publicId ?? null,
            createdAt: now,
          },
          include: MESSAGE_INCLUDE,
        });

        await tx.conversation.update({
          where: { id: data.conversationId },
          data: {
            lastMessagePreview: data.preview,
            lastMessageAt: now,
          },
        });

        await tx.conversationParticipant.update({
          where: {
            conversationId_userId: {
              conversationId: data.conversationId,
              userId: data.senderId,
            },
          },
          data: {
            lastReadAt: now,
          },
        });

        return created as RawMessage;
      });

      return { message, lastMessageAt: now };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2025' || error.code === 'P2003')
      ) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
      }
      throw error;
    }
  }

  async markAsRead(conversationId: string, userId: string): Promise<Date> {
    const now = new Date();
    await prisma.conversationParticipant.update({
      where: {
        conversationId_userId: { conversationId, userId },
      },
      data: {
        lastReadAt: now,
      },
    });
    return now;
  }

  async restoreParticipant(
    conversationId: string,
    userId: string,
  ): Promise<RawConversation | null> {
    await prisma.conversationParticipant.updateMany({
      where: {
        conversationId,
        userId,
        deletedAt: { not: null },
      },
      data: {
        deletedAt: null,
      },
    });
    return this.findById(conversationId);
  }

  async deleteConversationAndCollectAttachments(
    conversationId: string,
    userId: string,
  ): Promise<{ hardDeleted: boolean; attachmentPublicIds: string[]; participantIds: string[] }> {
    try {
      return await prisma.$transaction(async (tx) => {
        // Khóa dòng conversation FOR UPDATE để tránh 2 request DELETE đồng thời
        // cùng nhìn thấy remainingActiveCount > 0 rồi bỏ sót bản ghi mồ côi.
        await tx.$queryRaw`SELECT id FROM conversations WHERE id = ${conversationId}::uuid FOR UPDATE`;

        const conversation = await tx.conversation.findUnique({
          where: { id: conversationId },
          select: {
            id: true,
            relatedType: true,
            relatedId: true,
            inquiryTenantId: true,
            participants: {
              select: {
                userId: true,
                deletedAt: true,
              },
            },
          },
        });
        if (!conversation) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
        const isMember = conversation.participants.some(
          (p) => p.userId === userId && p.deletedAt === null,
        );
        if (!isMember) {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }

        const context = await this.resolveContext(
          conversation.relatedType as ConversationRelatedType,
          conversation.relatedId,
          tx,
          conversation.inquiryTenantId,
        );
        if (!context.isLocked) {
          throw new ApiError(
            409,
            'CONVERSATION_STILL_ACTIVE',
            'Không thể xóa cuộc trò chuyện khi ngữ cảnh liên quan vẫn đang hoạt động',
          );
        }

        await tx.conversationParticipant.update({
          where: {
            conversationId_userId: { conversationId, userId },
          },
          data: {
            deletedAt: new Date(),
          },
        });

        const remainingActiveCount = conversation.participants.filter(
          (p) => p.userId !== userId && p.deletedAt === null,
        ).length;
        if (remainingActiveCount > 0) {
          return {
            hardDeleted: false,
            attachmentPublicIds: [],
            participantIds: [userId],
          };
        }

        const messagesWithAttachments = await tx.message.findMany({
          where: {
            conversationId,
            attachmentPublicId: { not: null },
          },
          select: { attachmentPublicId: true },
        });

        const attachmentPublicIds = messagesWithAttachments
          .map((m) => m.attachmentPublicId)
          .filter((id): id is string => Boolean(id));

        await tx.conversation.delete({
          where: { id: conversationId },
        });

        return {
          hardDeleted: true,
          attachmentPublicIds,
          participantIds: [userId],
        };
      });
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        (error.code === 'P2025' || error.code === 'P2003')
      ) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
      }
      throw error;
    }
  }
}

export const conversationRepository = new ConversationRepository();
