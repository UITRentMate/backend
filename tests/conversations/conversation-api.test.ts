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
const LOCKED_USER = '77777777-7777-4777-8777-777777777777';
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
    getAllUnreadCountsForUser: conversationRepository.getAllUnreadCountsForUser,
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
  let tokenLocked = '';

  before(async () => {
    process.env.JWT_SECRET = 'test-conversations-secret-key-0123456789';
    tokenA = signAccessToken(USER_A);
    tokenOutsider = signAccessToken(OUTSIDER);
    tokenLocked = signAccessToken(LOCKED_USER);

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
      accountStatus: args.where.id === LOCKED_USER ? 'LOCKED' : 'ACTIVE',
      fullName: args.where.id === OUTSIDER ? 'Stranger' : 'User',
    })) as unknown as typeof prisma.user.findUnique;
  });

  afterEach(() => {
    prisma.user.findUnique = origFindUser;
    Object.assign(conversationRepository, origRepo);
    mediaService.uploadStream = origUploadStream;
    mediaService.deleteResource = origDeleteResource;
  });

  it('rejects unauthenticated requests with 401 and locked account with 403', async () => {
    const res401 = await fetch(`${baseUrl}/api/v1/conversations`);
    assert.equal(res401.status, 401);

    const res403 = await fetch(`${baseUrl}/api/v1/conversations`, {
      headers: { Authorization: `Bearer ${tokenLocked}` },
    });
    assert.equal(res403.status, 403);
    const body = (await res403.json()) as { code: string };
    assert.equal(body.code, 'ACCOUNT_LOCKED');
  });

  it('rejects non-UUID conversationId with 400 VALIDATION_ERROR', async () => {
    const res = await fetch(`${baseUrl}/api/v1/conversations/not-a-uuid`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 400);
    const body = (await res.json()) as { code: string };
    assert.equal(body.code, 'VALIDATION_ERROR');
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

  it('POST /api/v1/conversations returns flat JSON DTO (201 new, 200 existing)', async () => {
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
    const body1 = (await res1.json()) as { id: string; data?: unknown };
    assert.equal(body1.id, CONV_ID);
    assert.equal(body1.data, undefined);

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
    const body2 = (await res2.json()) as { id: string };
    assert.equal(body2.id, CONV_ID);
  });

  it('GET /api/v1/conversations returns flat JSON DTO and validates page max 10000', async () => {
    conversationRepository.listForUser = async () => ({ items: [makeConversation()], total: 1 });
    conversationRepository.getAllUnreadCountsForUser = async () => new Map([[CONV_ID, 3]]);
    conversationRepository.getCategoryCountsForUser = async () => ({
      ROOM_TOUR: 1,
      ROOM_RENTAL: 2,
      ROOMMATE: 0,
    });
    conversationRepository.resolveContextMap = async () =>
      new Map([[`VIEWING_APPOINTMENT:${RELATED_ID}`, makeContext()]]);

    const res = await fetch(`${baseUrl}/api/v1/conversations?category=ROOM_TOUR`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as {
      totalUnreadCount: number;
      categoryCounts: { ROOM_TOUR: number; ROOM_RENTAL: number; ROOMMATE: number };
      items: { unreadCount: number; isLocked: boolean; canSend: boolean; canDelete: boolean }[];
    };
    assert.equal(body.totalUnreadCount, 3);
    assert.equal(body.categoryCounts.ROOM_RENTAL, 2);
    assert.equal(body.items[0].unreadCount, 3);
    assert.equal(body.items[0].isLocked, false);
    assert.equal(body.items[0].canSend, true);
    assert.equal(body.items[0].canDelete, false);

    const tooHighPageRes = await fetch(`${baseUrl}/api/v1/conversations?page=10001`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(tooHighPageRes.status, 400);
  });

  it('GET /:id/messages supports before, direction, attachment and rejects malformed cursor', async () => {
    conversationRepository.findById = async () => makeConversation();
    let capturedQuery: unknown = null;
    conversationRepository.listMessages = async (_id, _uid, q) => {
      capturedQuery = q;
      return {
        items: [makeMessage()],
        nextBefore: MSG_ID,
        hasMore: true,
      };
    };

    const res = await fetch(
      `${baseUrl}/api/v1/conversations/${CONV_ID}/messages?before=${MSG_ID}&direction=outgoing&attachment=true&limit=10`,
      { headers: { Authorization: `Bearer ${tokenA}` } },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as { items: unknown[]; nextBefore: string; hasMore: boolean };
    assert.equal(body.items.length, 1);
    assert.equal(body.nextBefore, MSG_ID);
    assert.equal(body.hasMore, true);
    assert.deepEqual(capturedQuery, {
      before: MSG_ID,
      direction: 'outgoing',
      attachment: true,
      limit: 10,
    });

    const badCursorRes = await fetch(
      `${baseUrl}/api/v1/conversations/${CONV_ID}/messages?before=not-a-valid-cursor`,
      { headers: { Authorization: `Bearer ${tokenA}` } },
    );
    assert.equal(badCursorRes.status, 400);
    const badBody = (await badCursorRes.json()) as { code: string };
    assert.equal(badBody.code, 'VALIDATION_ERROR');
  });

  it('Anti-IDOR returns 404 on GET detail, PATCH /read, and DELETE', async () => {
    conversationRepository.findById = async () => makeConversation();

    const getRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(getRes.status, 404);

    const readRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(readRes.status, 404);

    const delRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenOutsider}` },
    });
    assert.equal(delRes.status, 404);
  });

  it('POST /messages enforces pre-check (409 locked), JSON/multipart upload, 413, 400 invalid field, 415, and 502', async () => {
    conversationRepository.findById = async () => makeConversation();
    conversationRepository.resolveContext = async () =>
      makeContext({ isLocked: true, relatedStatus: 'CANCELLED' });

    const lockedRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'Locked test' }),
    });
    assert.equal(lockedRes.status, 409);
    const lockedBody = (await lockedRes.json()) as { code: string };
    assert.equal(lockedBody.code, 'CONVERSATION_LOCKED');

    // Now unlock
    conversationRepository.resolveContext = async () => makeContext();
    conversationRepository.createMessageInTransaction = async (data) => ({
      message: makeMessage({
        content: data.content,
        attachmentUrl: data.attachment?.url ?? null,
        attachmentName: data.attachment?.name ?? null,
      }),
      lastMessageAt: new Date('2026-12-19T04:10:00.000Z'),
    });

    // Empty content fallback to text
    const jsonRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tokenA}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: '', text: 'Em muốn hẹn 18h ạ' }),
    });
    assert.equal(jsonRes.status, 201);
    const jsonBody = (await jsonRes.json()) as { content: string };
    assert.equal(jsonBody.content, 'Em muốn hẹn 18h ạ');

    // Multipart valid PNG
    mediaService.uploadStream = async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/rentmate/conversations/img.png',
      publicId: 'rentmate/conversations/img',
      format: 'png',
      deliveryType: 'authenticated',
      assetRef: 'cloudinary-auth:v1:png:rentmate/conversations/img',
    });
    const form = new FormData();
    form.append('file', new Blob([VALID_PNG], { type: 'image/png' }), 'room.png');

    const imgRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: form,
    });
    assert.equal(imgRes.status, 201);
    const imgBody = (await imgRes.json()) as { attachment: { url: string; name: string } | null };
    assert.equal(imgBody.attachment?.name, 'room.png');

    // Invalid magic bytes -> 415
    const badForm = new FormData();
    badForm.append('file', new Blob([Buffer.from('not-an-image')], { type: 'image/png' }), 'bad.png');
    const badRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: badForm,
    });
    assert.equal(badRes.status, 415);

    // Oversized file (>5MB) -> 413 FILE_TOO_LARGE
    const largeForm = new FormData();
    largeForm.append(
      'file',
      new Blob([Buffer.alloc(5 * 1024 * 1024 + 1)], { type: 'image/png' }),
      'big.png',
    );
    const largeRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: largeForm,
    });
    assert.equal(largeRes.status, 413);
    const largeBody = (await largeRes.json()) as { code: string };
    assert.equal(largeBody.code, 'FILE_TOO_LARGE');

    // Wrong field name -> 400 INVALID_FILE_UPLOAD
    const wrongFieldForm = new FormData();
    wrongFieldForm.append('image', new Blob([VALID_PNG], { type: 'image/png' }), 'room.png');
    const wrongFieldRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: wrongFieldForm,
    });
    assert.equal(wrongFieldRes.status, 400);
    const wrongFieldBody = (await wrongFieldRes.json()) as { code: string };
    assert.equal(wrongFieldBody.code, 'INVALID_FILE_UPLOAD');

    // Cloudinary upload failure -> 502 CLOUDINARY_UPLOAD_FAILED
    mediaService.uploadStream = async () => {
      throw new Error('cloudinary down');
    };
    const failForm = new FormData();
    failForm.append('file', new Blob([VALID_PNG], { type: 'image/png' }), 'room.png');
    const failRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${tokenA}` },
      body: failForm,
    });
    assert.equal(failRes.status, 502);
    const failBody = (await failRes.json()) as { code: string };
    assert.equal(failBody.code, 'CLOUDINARY_UPLOAD_FAILED');
  });

  it('PATCH /read resets unreadCount to 0 (flat JSON DTO)', async () => {
    conversationRepository.findById = async () => makeConversation();
    conversationRepository.markAsRead = async () => new Date('2026-12-19T04:15:00.000Z');

    const res = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as { unreadCount: number };
    assert.equal(body.unreadCount, 0);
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
      hardDeleted: true,
      attachmentPublicIds: [],
      participantIds: [USER_A, USER_B],
    });

    const lockedRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    assert.equal(lockedRes.status, 200);
    const body = (await lockedRes.json()) as { deleted: boolean };
    assert.equal(body.deleted, true);
  });
});
