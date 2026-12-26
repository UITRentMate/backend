import assert from 'node:assert/strict';
import { describe, it, afterEach } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import {
  conversationEvents,
  registerConversationEventHooks,
  resetConversationEventHooks,
} from '../../src/modules/conversations/conversation.events';
import {
  buildMessagePreview,
  IMAGE_MESSAGE_PREVIEW,
} from '../../src/modules/conversations/conversation.mapper';
import { sanitizeAttachmentName } from '../../src/modules/conversations/conversation.upload';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  validateListConversationsQuery,
  validateListMessagesQuery,
  validateOpenConversationBody,
  validateSendMessageBody,
} from '../../src/modules/conversations/conversation.validation';
import {
  ConversationRepository,
  getConversationContextKey,
} from '../../src/modules/conversations/conversation.repository';
import { ConversationService } from '../../src/modules/conversations/conversation.service';
import type {
  RawConversation,
  RawMessage,
  ResolvedConversationContext,
} from '../../src/modules/conversations/conversation.types';
import { mediaService } from '../../src/modules/media/media.service';

const USER_A = '11111111-1111-4111-8111-111111111111';
const USER_B = '22222222-2222-4222-8222-222222222222';
const OUTSIDER = '33333333-3333-4333-8333-333333333333';
const CONV_ID = '44444444-4444-4444-8444-444444444444';
const RELATED_ID = '55555555-5555-4555-8555-555555555555';
const MSG_ID = '66666666-6666-4666-8666-666666666666';

const PNG_BUFFER = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

function makeConversation(overrides: Partial<RawConversation> = {}): RawConversation {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: CONV_ID,
    category: 'ROOM_TOUR',
    relatedType: 'VIEWING_APPOINTMENT',
    relatedId: RELATED_ID,
    roomId: null,
    roommateGroupId: null,
    title: 'Xem phòng P101',
    lastMessagePreview: null,
    lastMessageAt: null,
    createdAt: now,
    updatedAt: now,
    participants: [
      {
        conversationId: CONV_ID,
        userId: USER_A,
        lastReadAt: null,
        deletedAt: null,
        joinedAt: now,
        user: { id: USER_A, fullName: 'Nguyen A', role: 'TENANT', avatarUrl: null },
      },
      {
        conversationId: CONV_ID,
        userId: USER_B,
        lastReadAt: null,
        deletedAt: null,
        joinedAt: now,
        user: { id: USER_B, fullName: 'Tran B', role: 'LANDLORD', avatarUrl: null },
      },
    ],
    ...overrides,
  };
}

function makeContext(
  overrides: Partial<ResolvedConversationContext> = {},
): ResolvedConversationContext {
  return {
    exists: true,
    category: 'ROOM_TOUR',
    relatedType: 'VIEWING_APPOINTMENT',
    relatedId: RELATED_ID,
    relatedStatus: 'CONFIRMED',
    eligibleToOpen: true,
    isLocked: false,
    lockReason: null,
    participantIds: [USER_A, USER_B],
    roomId: null,
    roomCode: 'P101',
    propertyName: 'Nhà trọ Xanh',
    roommateGroupId: null,
    roommateGroupName: null,
    defaultTitle: 'Xem phòng P101 - Nhà trọ Xanh',
    ...overrides,
  };
}

function makeMessage(overrides: Partial<RawMessage> = {}): RawMessage {
  return {
    id: MSG_ID,
    conversationId: CONV_ID,
    senderId: USER_A,
    content: 'Xin chào',
    attachmentUrl: null,
    attachmentName: null,
    attachmentPublicId: null,
    createdAt: new Date('2026-12-19T04:05:00.000Z'),
    sender: { id: USER_A, fullName: 'Nguyen A', avatarUrl: null },
    ...overrides,
  };
}

function makeRepo(overrides: Partial<ConversationRepository>): ConversationRepository {
  return overrides as unknown as ConversationRepository;
}

describe('buildMessagePreview', () => {
  it('returns [Hình ảnh] when content is empty and has attachment', () => {
    assert.equal(buildMessagePreview('   ', true), IMAGE_MESSAGE_PREVIEW);
  });

  it('normalizes whitespace and keeps short content intact', () => {
    assert.equal(buildMessagePreview('Xin   chào\nbạn', false), 'Xin chào bạn');
  });

  it('truncates content longer than 120 characters with ellipsis', () => {
    const longText = 'a'.repeat(150);
    const preview = buildMessagePreview(longText, false);
    assert.equal(Array.from(preview).length, 120);
    assert.ok(preview.endsWith('…'));
  });
});

describe('ConversationService', () => {
  const originalUploadStream = mediaService.uploadStream.bind(mediaService);
  const originalDeleteResource = mediaService.deleteResource.bind(mediaService);

  afterEach(() => {
    resetConversationEventHooks();
    mediaService.uploadStream = originalUploadStream;
    mediaService.deleteResource = originalDeleteResource;
  });

  it('openOrGetConversation rejects ineligible context status with 422', async () => {
    const repo = makeRepo({
      resolveContext: async () =>
        makeContext({ relatedStatus: 'PENDING', eligibleToOpen: false, isLocked: false }),
      findByRelatedContext: async () => null,
    });
    const service = new ConversationService(repo);

    await assert.rejects(
      () =>
        service.openOrGetConversation(USER_A, {
          relatedType: 'VIEWING_APPOINTMENT',
          relatedId: RELATED_ID,
        }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.statusCode, 422);
        assert.equal(error.code, 'CONVERSATION_CONTEXT_NOT_ELIGIBLE');
        return true;
      },
    );
  });

  it('openOrGetConversation returns 404 for outsider (Anti-IDOR)', async () => {
    const repo = makeRepo({
      resolveContext: async () => makeContext(),
    });
    const service = new ConversationService(repo);

    await assert.rejects(
      () =>
        service.openOrGetConversation(OUTSIDER, {
          relatedType: 'VIEWING_APPOINTMENT',
          relatedId: RELATED_ID,
        }),
      (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.statusCode, 404);
        assert.equal(error.code, 'NOT_FOUND');
        return true;
      },
    );
  });

  it('openOrGetConversation returns existing conversation idempotently', async () => {
    const repo = makeRepo({
      resolveContext: async () => makeContext(),
      findByRelatedContext: async () => makeConversation(),
      getUnreadCountsByConversation: async () => new Map([[CONV_ID, 2]]),
    });
    const service = new ConversationService(repo);

    const result = await service.openOrGetConversation(USER_A, {
      relatedType: 'VIEWING_APPOINTMENT',
      relatedId: RELATED_ID,
    });

    assert.equal(result.created, false);
    assert.equal(result.conversation.id, CONV_ID);
    assert.equal(result.conversation.unreadCount, 2);
  });

  it('sendMessage rejects locked conversation with 409 CONVERSATION_LOCKED', async () => {
    const repo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext({ isLocked: true, relatedStatus: 'CANCELLED' }),
    });
    const service = new ConversationService(repo);

    await assert.rejects(
      () => service.sendMessage(USER_A, CONV_ID, 'Alo'),
      (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.code, 'CONVERSATION_LOCKED');
        return true;
      },
    );
  });

  it('sendMessage creates message, emits realtime hooks, and rolls back Cloudinary on DB error', async () => {
    let createdEventPayload: unknown = null;
    registerConversationEventHooks({
      onMessageCreated: (payload) => {
        createdEventPayload = payload;
      },
    });

    const repo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext(),
      createMessageInTransaction: async () => ({
        message: makeMessage({ content: 'Chào anh' }),
        lastMessageAt: new Date('2026-12-19T04:05:00.000Z'),
      }),
    });
    const service = new ConversationService(repo);

    const dto = await service.sendMessage(USER_A, CONV_ID, 'Chào anh');
    assert.equal(dto.content, 'Chào anh');
    assert.equal(dto.direction, 'outgoing');
    assert.ok(createdEventPayload);

    // Rollback check
    const deletedPublicIds: string[] = [];
    mediaService.uploadStream = async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/rentmate/conversations/test.png',
      publicId: 'rentmate/conversations/test',
    });
    mediaService.deleteResource = async (publicId: string) => {
      deletedPublicIds.push(publicId);
      return true;
    };

    const failingRepo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext(),
      createMessageInTransaction: async () => {
        throw new Error('DB write failed');
      },
    });
    const failingService = new ConversationService(failingRepo);

    await assert.rejects(() =>
      failingService.sendMessage(USER_A, CONV_ID, '', {
        buffer: PNG_BUFFER,
        originalname: 'photo.png',
        mimetype: 'image/png',
      } as Express.Multer.File),
    );
    assert.deepEqual(deletedPublicIds, ['rentmate/conversations/test']);
  });

  it('deleteConversation blocks active conversation with 409 CONVERSATION_STILL_ACTIVE', async () => {
    const repo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext({ isLocked: false }),
    });
    const service = new ConversationService(repo);

    await assert.rejects(
      () => service.deleteConversation(USER_A, CONV_ID),
      (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.statusCode, 409);
        assert.equal(error.code, 'CONVERSATION_STILL_ACTIVE');
        return true;
      },
    );
  });

  it('deleteConversation hard-deletes when last participant deletes, cleans Cloudinary, and emits event', async () => {
    const cleaned: string[] = [];
    const deletedEvents: Array<{ conversationId: string; hardDeleted?: boolean; removedUserId?: string }> = [];

    mediaService.deleteResource = async (publicId: string) => {
      cleaned.push(publicId);
      return true;
    };
    registerConversationEventHooks({
      onConversationDeleted: (payload) => {
        deletedEvents.push({
          conversationId: payload.conversationId,
          hardDeleted: payload.hardDeleted,
          removedUserId: payload.removedUserId,
        });
      },
    });

    const repo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext({ isLocked: true, relatedStatus: 'CANCELLED' }),
      deleteConversationAndCollectAttachments: async () => ({
        hardDeleted: true,
        attachmentPublicIds: ['rentmate/conversations/att-1'],
        participantIds: [USER_A],
      }),
    });
    const service = new ConversationService(repo);

    const result = await service.deleteConversation(USER_A, CONV_ID);
    assert.deepEqual(result, { conversationId: CONV_ID, deleted: true });
    assert.deepEqual(deletedEvents, [
      { conversationId: CONV_ID, hardDeleted: true, removedUserId: undefined },
    ]);
    // Allow microtask queue for best-effort cleanup
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(cleaned, ['rentmate/conversations/att-1']);
  });

  it('deleteConversation soft-deletes one side without cleaning Cloudinary and targets removedUserId', async () => {
    const cleaned: string[] = [];
    const deletedEvents: Array<{
      conversationId: string;
      participantIds: string[];
      hardDeleted?: boolean;
      removedUserId?: string;
    }> = [];

    mediaService.deleteResource = async (publicId: string) => {
      cleaned.push(publicId);
      return true;
    };
    registerConversationEventHooks({
      onConversationDeleted: (payload) => {
        deletedEvents.push({
          conversationId: payload.conversationId,
          participantIds: payload.participantIds,
          hardDeleted: payload.hardDeleted,
          removedUserId: payload.removedUserId,
        });
      },
    });

    const repo = makeRepo({
      findById: async () => makeConversation(),
      resolveContext: async () => makeContext({ isLocked: true, relatedStatus: 'CANCELLED' }),
      deleteConversationAndCollectAttachments: async () => ({
        hardDeleted: false,
        attachmentPublicIds: ['rentmate/conversations/should-not-delete'],
        participantIds: [USER_A],
      }),
    });
    const service = new ConversationService(repo);

    const result = await service.deleteConversation(USER_A, CONV_ID);
    assert.deepEqual(result, { conversationId: CONV_ID, deleted: true });
    assert.deepEqual(deletedEvents, [
      {
        conversationId: CONV_ID,
        participantIds: [USER_A],
        hardDeleted: false,
        removedUserId: USER_A,
      },
    ]);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(cleaned, []);
  });

  it('conversationEvents supports multiple subscribers and swallows listener errors', () => {
    const seen: string[] = [];
    const unsub1 = registerConversationEventHooks({
      onMessagesRead: () => {
        seen.push('sub1');
        throw new Error('socket failure');
      },
    });
    registerConversationEventHooks({
      onMessagesRead: () => {
        seen.push('sub2');
      },
    });

    assert.doesNotThrow(() => {
      conversationEvents.emitMessagesRead({
        conversationId: CONV_ID,
        userId: USER_A,
        participantIds: [USER_A, USER_B],
        lastReadAt: new Date().toISOString(),
        unreadCount: 0,
      });
    });
    assert.deepEqual(seen, ['sub1', 'sub2']);

    unsub1();
    seen.length = 0;
    conversationEvents.emitMessagesRead({
      conversationId: CONV_ID,
      userId: USER_A,
      participantIds: [USER_A, USER_B],
      lastReadAt: new Date().toISOString(),
      unreadCount: 0,
    });
    assert.deepEqual(seen, ['sub2']);
  });

  it('sanitizeAttachmentName strips path separators, null bytes, CRLF, and control chars', () => {
    assert.equal(sanitizeAttachmentName('../../etc/passwd\r\n\0.png'), 'passwd.png');
    assert.equal(sanitizeAttachmentName('C:\\Users\\alice\\photo.jpg'), 'photo.jpg');
    assert.equal(sanitizeAttachmentName('\x00\x1f   '), 'image');
  });

  it('validation enforces page max 10000, strict before cursor, and empty content fallback', () => {
    assert.throws(() => validateListConversationsQuery({ page: 10001 }));
    assert.throws(() => validateListMessagesQuery({ before: 'not-a-cursor' }));
    assert.equal(
      validateListMessagesQuery({ before: '2026-12-19T04:00:00.000Z' }).before,
      '2026-12-19T04:00:00.000Z',
    );
    assert.equal(validateSendMessageBody({ content: '', text: 'hello' }, false), 'hello');
  });

  it('openOrGetConversation supports ROOM_INQUIRY scoped by caller tenant and blocks landlord self-inquiry', async () => {
    let capturedInquiryTenantId: string | null | undefined;
    const repo = makeRepo({
      resolveContext: async (relatedType, relatedId, _db, inquiryTenantId) => {
        capturedInquiryTenantId = inquiryTenantId;
        return makeContext({
          relatedType,
          relatedId,
          category: 'ROOM_TOUR',
          participantIds: inquiryTenantId === USER_B ? [] : [inquiryTenantId ?? USER_A, USER_B],
          eligibleToOpen: inquiryTenantId !== USER_B,
        });
      },
      findByRelatedContext: async () => null,
      createWithParticipants: async (data) => {
        assert.equal(data.relatedType, 'ROOM_INQUIRY');
        assert.equal(data.inquiryTenantId, USER_A);
        return {
          conversation: makeConversation(),
          created: true,
        };
      },
    });
    const service = new ConversationService(repo);

    const opened = await service.openOrGetConversation(USER_A, {
      relatedType: 'ROOM_INQUIRY',
      relatedId: RELATED_ID,
    });
    assert.equal(opened.created, true);
    assert.equal(capturedInquiryTenantId, USER_A);

    await assert.rejects(
      () =>
        service.openOrGetConversation(USER_B, {
          relatedType: 'ROOM_INQUIRY',
          relatedId: RELATED_ID,
        }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 422 && err.code === 'CANNOT_INQUIRE_OWN_ROOM',
    );
  });

  it('ROOM_INQUIRY enforces context key isolation, validation strictness, locked landlord, and 404 on non-public rooms', async () => {
    assert.notEqual(
      getConversationContextKey('ROOM_INQUIRY', RELATED_ID, USER_A),
      getConversationContextKey('ROOM_INQUIRY', RELATED_ID, USER_B),
    );
    assert.equal(
      getConversationContextKey('VIEWING_APPOINTMENT', RELATED_ID, USER_A),
      `VIEWING_APPOINTMENT:${RELATED_ID}`,
    );

    assert.deepEqual(
      validateOpenConversationBody({ relatedType: 'ROOM_INQUIRY', relatedId: RELATED_ID }),
      { relatedType: 'ROOM_INQUIRY', relatedId: RELATED_ID },
    );
    assert.throws(() =>
      validateOpenConversationBody({
        relatedType: 'ROOM_INQUIRY',
        relatedId: RELATED_ID,
        inquiryTenantId: USER_B,
      }),
    );

    const repoWithMock = new ConversationRepository();
    const originalFindRoom = prisma.room.findUnique;
    const originalFindFirst = prisma.conversation.findFirst;
    try {
      let capturedWhere: unknown;
      prisma.conversation.findFirst = (async (args: { where: unknown }) => {
        capturedWhere = args.where;
        return null;
      }) as typeof prisma.conversation.findFirst;
      await repoWithMock.findByRelatedContext('ROOM_INQUIRY', RELATED_ID);
      assert.deepEqual(capturedWhere, {
        relatedType: 'ROOM_INQUIRY',
        relatedId: RELATED_ID,
        inquiryTenantId: null,
      });

      prisma.room.findUnique = (async () => ({
        id: RELATED_ID,
        roomCode: 'A101',
        occupancyStatus: 'VACANT',
        visibilityStatus: 'VISIBLE',
        isArchived: false,
        adminLocked: false,
        property: {
          name: 'Khu A',
          status: 'ACTIVE',
          landlordId: USER_B,
          landlord: { accountStatus: 'LOCKED' },
        },
      })) as unknown as typeof prisma.room.findUnique;

      const lockedCtx = await repoWithMock.resolveContext(
        'ROOM_INQUIRY',
        RELATED_ID,
        prisma,
        USER_A,
      );
      assert.equal(lockedCtx.isLocked, true);
      assert.equal(lockedCtx.eligibleToOpen, false);

      const service = new ConversationService(repoWithMock);
      await assert.rejects(
        () =>
          service.openOrGetConversation(USER_A, {
            relatedType: 'ROOM_INQUIRY',
            relatedId: RELATED_ID,
          }),
        (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'ROOM_NOT_FOUND',
      );
    } finally {
      prisma.room.findUnique = originalFindRoom;
      prisma.conversation.findFirst = originalFindFirst;
    }
  });
});
