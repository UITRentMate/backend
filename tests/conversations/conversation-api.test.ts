import assert from 'node:assert/strict';
import http from 'node:http';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { conversationRepository } from '../../src/modules/conversations/conversation.repository';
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

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);

function makeConversation(): RawConversation {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: CONV_ID,
    category: 'ROOM_TOUR',
    relatedType: 'VIEWING_APPOINTMENT',
    relatedId: RELATED_ID,
    roomId: null,
    roommateGroupId: null,
    title: 'Xem phòng P101',
    lastMessagePreview: 'Xin chào',
    lastMessageAt: now,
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

describe('Conversations REST API (HTTP)', () => {
  let server: http.Server;
  let baseUrl = '';
  const origJwtSecret = process.env.JWT_SECRET;
  const origFindUser = prisma.user.findUnique;
  const origRepo = {
    listForUser: conversationRepository.listForUser,
    getTotalUnreadCountForUser: conversationRepository.getTotalUnreadCountForUser,
    getCategoryCountsForUser: conversationRepository.getCategoryCountsForUser,
    resolveContextMap: conversationRepository.resolveContextMap,
    getUnreadCountsByConversation: conversationRepository.getUnreadCountsByConversation,
    resolveContext: conversationRepository.resolveContext,
    findByRelatedContext: conversationRepository.findByRelatedContext,
    createWithParticipants: conversationRepository.createWithParticipants,
    findById: conversationRepository.findById,
    listMessages: conversationRepository.listMessages,
    createMessageInTransaction: conversationRepository.createMessageInTransaction,
    markAsRead: conversationRepository.markAsRead,
    deleteConversationAndCollectAttachments:
      conversationRepository.deleteConversationAndCollectAttachments,
  };
  const origUploadStream = mediaService.uploadStream;
  const origDeleteResource = mediaService.deleteResource;

  let tokenA = '';
  let tokenOutsider = '';

  before(async () => {
    process.env.JWT_SECRET = 'test-conversations-secret-key-0123456789';
    tokenA = signAccessToken(USER_A);
    tokenOutsider = signAccessToken(OUTSIDER);

    server = http.createServer(app);
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = server.address() as { port: number };
    baseUrl = `http://127.0.0.1:${addr.port}`;
  });

  after(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((err) => (err ? reject(err) : resolve()));
    });
    process.env.JWT_SECRET = origJwtSecret;
  });

  beforeEach(() => {
    prisma.user.findUnique = (async (args: { where: { id: string } }) => ({
      id: args.where.id,
      role: args.where.id === USER_B ? 'LANDLORD' : 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: args.where.id === OUTSIDER ? 'Stranger' : 'User',
    })) as unknown as typeof prisma.user.findUnique;
  });

  afterEach(() => {
    prisma.user.findUnique = origFindUser;
    Object.assign(conversationRepository, origRepo);
    mediaService.uploadStream = origUploadStream;
    mediaService.deleteResource = origDeleteResource;
  });

  it('rejects unauthenticated requests with 401', async () => {
    const res = await fetch(`${baseUrl}/api/v1/conversations`);
    assert.equal(res.status, 401);
  });

  it('POST /api/v1/conversations rejects arbitrary participantIds with 400', async () => {
    const res = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: RELATED_ID,
        participantIds: [OUTSIDER],
      }),
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'VALIDATION_ERROR');
  });

  it('POST /api/v1/conversations returns 201 when creating and 200 when existing', async () => {
    conversationRepository.resolveContext = async () => makeContext();
    conversationRepository.findByRelatedContext = async () => null;
    conversationRepository.createWithParticipants = async () => ({
      conversation: makeConversation(),
      created: true,
    });

    const res1 = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: RELATED_ID,
      }),
    });
    assert.equal(res1.status, 201);

    conversationRepository.findByRelatedContext = async () => makeConversation();
    conversationRepository.getUnreadCountsByConversation = async () => new Map([[CONV_ID, 0]]);
    const res2 = await fetch(`${baseUrl}/api/v1/conversations`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        relatedType: 'VIEWING_APPOINTMENT',
        relatedId: RELATED_ID,
      }),
    });
    assert.equal(res2.status, 200);
  });

  it('GET /api/v1/conversations returns unreadCount, totalUnreadCount, categoryCounts', async () => {
    conversationRepository.listForUser = async () => ({ items: [makeConversation()], total: 1 });
    conversationRepository.getTotalUnreadCountForUser = async () => 3;
    conversationRepository.getCategoryCountsForUser = async () => ({
      ROOM_TOUR: 1,
      ROOM_RENTAL: 2,
      ROOMMATE: 0,
    });
    conversationRepository.resolveContextMap = async () =>
      new Map([[`VIEWING_APPOINTMENT:${RELATED_ID}`, makeContext()]]);
    conversationRepository.getUnreadCountsByConversation = async () => new Map([[CONV_ID, 3]]);

    const res = await fetch(`${baseUrl}/api/v1/conversations?category=ROOM_TOUR`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      data: {
        totalUnreadCount: number;
        categoryCounts: { ROOM_TOUR: number; ROOM_RENTAL: number; ROOMMATE: number };
        items: { unreadCount: number; isLocked: boolean; canSend: boolean; canDelete: boolean }[];
      };
    };
    assert.equal(body.data.totalUnreadCount, 3);
    assert.equal(body.data.categoryCounts.ROOM_RENTAL, 2);
    assert.equal(body.data.items[0].unreadCount, 3);
    assert.equal(body.data.items[0].isLocked, false);
    assert.equal(body.data.items[0].canSend, true);
    assert.equal(body.data.items[0].canDelete, false);
  });

  it('Anti-IDOR returns 404 when outsider accesses conversation', async () => {
    conversationRepository.findById = async () => makeConversation();
    const res = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(res.status, 404);
  });

  it('POST /messages supports JSON text and multipart image upload', async () => {
    conversationRepository.findById = async () => makeConversation();
    conversationRepository.resolveContext = async () => makeContext();
    conversationRepository.createMessageInTransaction = async (data) => ({
      message: makeMessage({
        content: data.content,
        attachmentUrl: data.attachment?.url ?? null,
        attachmentName: data.attachment?.name ?? null,
      }),
      lastMessageAt: new Date('2026-12-19T04:10:00.000Z'),
    });

    const jsonRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'Em muốn hẹn 18h ạ' }),
    });
    assert.equal(jsonRes.status, 201);

    // Multipart valid PNG
    mediaService.uploadStream = async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/rentmate/conversations/img.png',
      publicId: 'rentmate/conversations/img',
    });
    const form = new FormData();
    form.append('file', new Blob([VALID_PNG], { type: 'image/png' }), 'room.png');

    const imgRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: form,
    });
    assert.equal(imgRes.status, 201);
    const imgBody = (await imgRes.json()) as {
      data: { attachment: { url: string; name: string } | null };
    };
    assert.equal(imgBody.data.attachment?.name, 'room.png');

    // Invalid magic bytes -> 415
    const badForm = new FormData();
    badForm.append('file', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'bad.png');
    const badRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: badForm,
    });
    assert.equal(badRes.status, 415);
  });

  it('PATCH /read resets unreadCount to 0', async () => {
    conversationRepository.findById = async () => makeConversation();
    conversationRepository.markAsRead = async () => new Date('2026-12-19T04:15:00.000Z');

    const res = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { data: { unreadCount: number } };
    assert.equal(body.data.unreadCount, 0);
  });

  it('DELETE /conversations/:id blocks active (409) and deletes locked (200)', async () => {
    conversationRepository.findById = async () => makeConversation();
    conversationRepository.resolveContext = async () => makeContext({ isLocked: false });

    const activeRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(activeRes.status, 409);

    conversationRepository.resolveContext = async () =>
      makeContext({ isLocked: true, relatedStatus: 'CANCELLED' });
    conversationRepository.deleteConversationAndCollectAttachments = async () => ({
      attachmentPublicIds: [],
    });

    const lockedRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(lockedRes.status, 200);
    const body = (await lockedRes.json()) as { data: { deleted: boolean } };
    assert.equal(body.data.deleted, true);
  });
});
