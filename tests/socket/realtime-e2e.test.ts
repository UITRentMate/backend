import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';

import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import { app } from '../../src/app';
import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
  SOCKET_EVENTS,
} from '../../src/common/constants/chat.constants';
import { NOTIFICATION_CATEGORY } from '../../src/common/constants/phase3-status';
import {
  createNotification,
  type NotificationDbClient,
} from '../../src/common/utils/notification.util';
import { prisma } from '../../src/infrastructure/database/prisma';
import { wireConversationRealtimeHooks } from '../../src/infrastructure/socket/socket.bootstrap';
import {
  closeSocketServer,
  conversationRoom,
  getSocketServer,
  initSocketServer,
  type SocketAckResponse,
} from '../../src/infrastructure/socket/socket.server';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { conversationRepository } from '../../src/modules/conversations/conversation.repository';
import type {
  ConversationDeletedEvent,
  MessageCreatedEvent,
  MessagesReadEvent,
  RawConversation,
  RawMessage,
  ResolvedConversationContext,
} from '../../src/modules/conversations/conversation.types';

const TEST_JWT_SECRET = 'test-jwt-secret-for-realtime-e2e-32chars!!';
const CONV_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const APPOINTMENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const ROOM_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const LANDLORD_ID = '22222222-2222-4222-8222-222222222222';
const OUTSIDER_ID = '33333333-3333-4333-8333-333333333333';
const MSG_ID = '44444444-4444-4444-8444-444444444444';

function makeConversation(): RawConversation {
  const now = new Date('2026-12-19T04:00:00.000Z');
  return {
    id: CONV_ID,
    category: CONVERSATION_CATEGORY.ROOM_TOUR,
    relatedType: CONVERSATION_RELATED_TYPE.VIEWING_APPOINTMENT,
    relatedId: APPOINTMENT_ID,
    roomId: ROOM_ID,
    roommateGroupId: null,
    title: 'Xem phòng P101',
    lastMessagePreview: null,
    lastMessageAt: null,
    createdAt: now,
    updatedAt: now,
    participants: [
      {
        conversationId: CONV_ID,
        userId: TENANT_ID,
        lastReadAt: null,
        deletedAt: null,
        joinedAt: now,
        user: {
          id: TENANT_ID,
          fullName: 'Nguyễn Thuê',
          avatarUrl: null,
          role: 'TENANT',
        },
      },
      {
        conversationId: CONV_ID,
        userId: LANDLORD_ID,
        lastReadAt: null,
        deletedAt: null,
        joinedAt: now,
        user: {
          id: LANDLORD_ID,
          fullName: 'Trần Chủ Trọ',
          avatarUrl: null,
          role: 'LANDLORD',
        },
      },
    ],
  };
}

function makeContext(isLocked: boolean): ResolvedConversationContext {
  return {
    exists: true,
    category: CONVERSATION_CATEGORY.ROOM_TOUR,
    relatedType: CONVERSATION_RELATED_TYPE.VIEWING_APPOINTMENT,
    relatedId: APPOINTMENT_ID,
    relatedStatus: isLocked ? 'CANCELLED' : 'CONFIRMED',
    eligibleToOpen: !isLocked,
    isLocked,
    lockReason: isLocked ? 'Lịch hẹn đã bị hủy' : null,
    participantIds: [TENANT_ID, LANDLORD_ID],
    roomId: ROOM_ID,
    roomCode: 'P101',
    propertyName: 'Nhà trọ UIT',
    roommateGroupId: null,
    roommateGroupName: null,
    defaultTitle: 'Xem phòng P101',
  };
}

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 2000): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      reject(new Error(`Timed out waiting for event "${event}"`));
    }, timeoutMs);

    const onEvent = (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    };

    socket.once(event, onEvent);
  });
}

function expectNoEvent(socket: ClientSocket, event: string, waitMs = 150): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      socket.off(event, onEvent);
      resolve();
    }, waitMs);

    const onEvent = (payload: unknown) => {
      clearTimeout(timer);
      reject(new Error(`Unexpected event "${event}" received: ${JSON.stringify(payload)}`));
    };

    socket.once(event, onEvent);
  });
}

function connectClient(url: string, token: string): Promise<ClientSocket> {
  return new Promise<ClientSocket>((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 2000,
      auth: { token },
    });

    const onConnect = () => {
      client.off('connect_error', onError);
      resolve(client);
    };
    const onError = (err: Error) => {
      client.off('connect', onConnect);
      client.close();
      reject(err);
    };

    client.once('connect', onConnect);
    client.once('connect_error', onError);
  });
}

function emitWithAck(
  socket: ClientSocket,
  event: string,
  payload: unknown,
): Promise<SocketAckResponse> {
  return new Promise<SocketAckResponse>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for "${event}"`)), 2000);
    socket.emit(event, payload, (response: SocketAckResponse) => {
      clearTimeout(timer);
      resolve(response);
    });
  });
}

describe('REST -> Socket.IO Realtime E2E (BE-P5-05 Stage 2)', () => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const previousCorsOrigins = process.env.CORS_ORIGINS;
  const undo: Array<() => void> = [];
  const clients: ClientSocket[] = [];
  let httpServer: HttpServer | null = null;
  let baseUrl = '';
  let isLocked = false;

  const stub = <T extends object, K extends keyof T>(obj: T, key: K, fn: T[K]) => {
    const original = obj[key];
    obj[key] = fn;
    undo.push(() => {
      obj[key] = original;
    });
  };

  beforeEach(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    process.env.CORS_ORIGINS = 'http://localhost:5173';
    isLocked = false;

    const users = new Map([
      [TENANT_ID, { id: TENANT_ID, role: 'TENANT', accountStatus: 'ACTIVE' }],
      [LANDLORD_ID, { id: LANDLORD_ID, role: 'LANDLORD', accountStatus: 'ACTIVE' }],
      [OUTSIDER_ID, { id: OUTSIDER_ID, role: 'TENANT', accountStatus: 'ACTIVE' }],
    ]);

    stub(prisma.user, 'findUnique', (async (args: { where: { id: string } }) => {
      return users.get(args.where.id) ?? null;
    }) as unknown as typeof prisma.user.findUnique);

    stub(conversationRepository, 'findById', async (id: string) =>
      id === CONV_ID ? makeConversation() : null,
    );
    stub(conversationRepository, 'resolveContext', async () => makeContext(isLocked));
    stub(conversationRepository, 'getUnreadCountsByConversation', async () => new Map([[CONV_ID, 0]]));
    stub(conversationRepository, 'listMessages', async () => ({
      items: [],
      nextBefore: null,
      hasMore: false,
    }));
    stub(conversationRepository, 'createMessageInTransaction', async (input) => {
      const now = new Date('2026-12-19T04:30:00.000Z');
      const message: RawMessage = {
        id: MSG_ID,
        conversationId: input.conversationId,
        senderId: input.senderId,
        content: input.content,
        attachmentUrl: null,
        attachmentName: null,
        attachmentPublicId: null,
        createdAt: now,
        sender: {
          id: input.senderId,
          fullName: 'Nguyễn Thuê',
          avatarUrl: null,
        },
      };
      return { message, lastMessageAt: now };
    });
    stub(conversationRepository, 'markAsRead', async () => new Date('2026-12-19T04:31:00.000Z'));
    stub(conversationRepository, 'deleteConversationAndCollectAttachments', async () => ({
      hardDeleted: true,
      attachmentPublicIds: [],
      participantIds: [TENANT_ID],
    }));

    httpServer = createServer(app);
    initSocketServer(httpServer, {
      findUserById: async (userId) => users.get(userId) ?? null,
      isConversationParticipant: async (conversationId, userId) =>
        conversationId === CONV_ID && (userId === TENANT_ID || userId === LANDLORD_ID),
    });
    wireConversationRealtimeHooks();

    await new Promise<void>((resolve) => {
      httpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${address.port}`;
  });

  afterEach(async () => {
    while (clients.length > 0) {
      const client = clients.pop()!;
      if (client.connected) {
        client.disconnect();
      }
      client.close();
    }

    await closeSocketServer();
    if (httpServer) {
      const serverToClose = httpServer;
      httpServer = null;
      await new Promise<void>((resolve) => serverToClose.close(() => resolve()));
    }

    while (undo.length > 0) {
      undo.pop()!();
    }

    if (previousJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwtSecret;
    }
    if (previousCorsOrigins === undefined) {
      delete process.env.CORS_ORIGINS;
    } else {
      process.env.CORS_ORIGINS = previousCorsOrigins;
    }
  });

  test('POST /messages -> message:new & conversation:updated; PATCH /read -> messages:read; DELETE -> conversation:deleted', async () => {
    const tenantToken = signAccessToken(TENANT_ID);
    const landlordToken = signAccessToken(LANDLORD_ID);
    const outsiderToken = signAccessToken(OUTSIDER_ID);

    const tenantSocket = await connectClient(baseUrl, tenantToken);
    const landlordSocket = await connectClient(baseUrl, landlordToken);
    const outsiderSocket = await connectClient(baseUrl, outsiderToken);
    clients.push(tenantSocket, landlordSocket, outsiderSocket);

    // Tenant joins conversation room; landlord stays only in personal user:{id} room
    const joinAck = await emitWithAck(tenantSocket, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    assert.equal(joinAck.ok, true);

    // 1. POST /messages emits message:new (EXACTLY 1 copy via deduplicated rooms, no direction)
    //    + conversation:updated to participants, NOT outsider
    const tenantMsgEvents: MessageCreatedEvent[] = [];
    const landlordMsgEvents: MessageCreatedEvent[] = [];
    const onTenantMsg = (evt: MessageCreatedEvent) => {
      tenantMsgEvents.push(evt);
    };
    const onLandlordMsg = (evt: MessageCreatedEvent) => {
      landlordMsgEvents.push(evt);
    };
    tenantSocket.on(SOCKET_EVENTS.MESSAGE_NEW, onTenantMsg);
    landlordSocket.on(SOCKET_EVENTS.MESSAGE_NEW, onLandlordMsg);

    const landlordUpdatedPromise = waitForEvent<{ conversationId: string; lastMessagePreview: string }>(
      landlordSocket,
      SOCKET_EVENTS.CONVERSATION_UPDATED,
    );
    const outsiderNoMsg = expectNoEvent(outsiderSocket, SOCKET_EVENTS.MESSAGE_NEW);

    const sendRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/messages`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tenantToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ content: 'Chiều nay mình qua xem phòng nhé!' }),
    });
    assert.equal(sendRes.status, 201);
    const sendBody = (await sendRes.json()) as { id: string; content: string; data?: unknown };
    assert.equal(sendBody.id, MSG_ID);
    assert.equal(sendBody.content, 'Chiều nay mình qua xem phòng nhé!');
    assert.equal(sendBody.data, undefined);

    const landlordUpdated = await landlordUpdatedPromise;
    await new Promise((resolve) => setTimeout(resolve, 120));
    tenantSocket.off(SOCKET_EVENTS.MESSAGE_NEW, onTenantMsg);
    landlordSocket.off(SOCKET_EVENTS.MESSAGE_NEW, onLandlordMsg);

    assert.equal(tenantMsgEvents.length, 1);
    assert.equal(landlordMsgEvents.length, 1);
    const tenantMsg = tenantMsgEvents[0]!;
    const landlordMsg = landlordMsgEvents[0]!;
    assert.equal(tenantMsg.conversationId, CONV_ID);
    assert.equal(tenantMsg.message.id, MSG_ID);
    assert.equal('direction' in tenantMsg.message, false);
    assert.equal(landlordMsg.message.content, 'Chiều nay mình qua xem phòng nhé!');
    assert.equal('direction' in landlordMsg.message, false);
    assert.equal(landlordUpdated.conversationId, CONV_ID);
    assert.equal(landlordUpdated.lastMessagePreview, 'Chiều nay mình qua xem phòng nhé!');
    await outsiderNoMsg;

    // 2. PATCH /read emits messages:read (EXACTLY 1 copy even when landlord is in both rooms)
    await emitWithAck(landlordSocket, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    const landlordReadEvents: MessagesReadEvent[] = [];
    const onLandlordRead = (evt: MessagesReadEvent) => {
      landlordReadEvents.push(evt);
    };
    landlordSocket.on(SOCKET_EVENTS.MESSAGES_READ, onLandlordRead);

    const tenantReadPromise = waitForEvent<MessagesReadEvent>(
      tenantSocket,
      SOCKET_EVENTS.MESSAGES_READ,
    );
    const readRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/read`, {
      method: 'PATCH',
      headers: { Authorization: `Bearer ${landlordToken}` },
    });
    assert.equal(readRes.status, 200);
    const readBody = (await readRes.json()) as { conversationId: string; unreadCount: number };
    assert.equal(readBody.conversationId, CONV_ID);
    assert.equal(readBody.unreadCount, 0);
    const readEvent = await tenantReadPromise;
    await new Promise((resolve) => setTimeout(resolve, 120));
    landlordSocket.off(SOCKET_EVENTS.MESSAGES_READ, onLandlordRead);

    assert.equal(landlordReadEvents.length, 1);
    assert.equal(readEvent.conversationId, CONV_ID);
    assert.equal(readEvent.userId, LANDLORD_ID);
    assert.equal(readEvent.unreadCount, 0);

    // 3. DELETE by last active participant hard-deletes conversation, emits to caller only,
    //    NOT outsider (partner already deleted earlier), and force-leaves sockets from conversation:{id}
    isLocked = true;
    const tenantDeletedPromise = waitForEvent<ConversationDeletedEvent>(
      tenantSocket,
      SOCKET_EVENTS.CONVERSATION_DELETED,
    );
    const landlordNoDelete = expectNoEvent(landlordSocket, SOCKET_EVENTS.CONVERSATION_DELETED);
    const outsiderNoDelete = expectNoEvent(outsiderSocket, SOCKET_EVENTS.CONVERSATION_DELETED);

    const deleteRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(deleteRes.status, 200);
    const deleteBody = (await deleteRes.json()) as { conversationId: string; deleted: boolean };
    assert.equal(deleteBody.conversationId, CONV_ID);
    assert.equal(deleteBody.deleted, true);

    const tenantDeleted = await tenantDeletedPromise;
    assert.equal(tenantDeleted.conversationId, CONV_ID);
    assert.equal(tenantDeleted.hardDeleted, true);
    await Promise.all([landlordNoDelete, outsiderNoDelete]);

    const remainingInRoom = getSocketServer()?.sockets.adapter.rooms.get(conversationRoom(CONV_ID));
    assert.equal(remainingInRoom ? remainingInRoom.size : 0, 0);
  });

  test('1-sided DELETE evicts only caller and messages:read reaches inbox-only participant; CORS exposes Retry-After', async () => {
    const tenantToken = signAccessToken(TENANT_ID);
    const landlordToken = signAccessToken(LANDLORD_ID);

    const tenantSocket = await connectClient(baseUrl, tenantToken);
    const landlordSocket = await connectClient(baseUrl, landlordToken);
    clients.push(tenantSocket, landlordSocket);

    // Tenant joins conversation room; landlord stays inbox-only (only user:{landlordId})
    const joinAck = await emitWithAck(tenantSocket, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    assert.equal(joinAck.ok, true);

    // 1. messages:read emitted by tenant reaches inbox-only landlord via user:{landlordId}
    const landlordReadPromise = waitForEvent<MessagesReadEvent>(
      landlordSocket,
      SOCKET_EVENTS.MESSAGES_READ,
    );
    const readRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}/read`, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${tenantToken}`,
        Origin: 'http://localhost:5173',
      },
    });
    assert.equal(readRes.status, 200);
    assert.equal(readRes.headers.get('access-control-expose-headers'), 'Retry-After');
    const landlordReadEvent = await landlordReadPromise;
    assert.equal(landlordReadEvent.conversationId, CONV_ID);
    assert.equal(landlordReadEvent.userId, TENANT_ID);

    // 2. 1-sided DELETE by tenant evicts tenant only, leaving landlord in conversation room
    await emitWithAck(landlordSocket, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    stub(conversationRepository, 'deleteConversationAndCollectAttachments', async () => ({
      hardDeleted: false,
      attachmentPublicIds: [],
      participantIds: [TENANT_ID],
    }));

    const tenantDeletedPromise = waitForEvent<ConversationDeletedEvent>(
      tenantSocket,
      SOCKET_EVENTS.CONVERSATION_DELETED,
    );
    const landlordNoDelete = expectNoEvent(landlordSocket, SOCKET_EVENTS.CONVERSATION_DELETED);

    isLocked = true;
    const deleteRes = await fetch(`${baseUrl}/api/v1/conversations/${CONV_ID}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${tenantToken}` },
    });
    assert.equal(deleteRes.status, 200);

    const tenantDeleted = await tenantDeletedPromise;
    assert.equal(tenantDeleted.conversationId, CONV_ID);
    assert.equal(tenantDeleted.removedUserId, TENANT_ID);
    assert.equal(tenantDeleted.hardDeleted, false);
    await landlordNoDelete;

    const remainingInRoom = getSocketServer()?.sockets.adapter.rooms.get(conversationRoom(CONV_ID));
    assert.equal(remainingInRoom ? remainingInRoom.size : 0, 1);
  });

  test('conversation:typing kiểm tra canSend qua ConversationService thật và chặn khi hội thoại bị khóa', async () => {
    const tenantSocket = await connectClient(baseUrl, signAccessToken(TENANT_ID));
    const landlordSocket = await connectClient(baseUrl, signAccessToken(LANDLORD_ID));
    clients.push(tenantSocket, landlordSocket);

    await emitWithAck(tenantSocket, SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID });
    await emitWithAck(landlordSocket, SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID });

    const typingReceived = waitForEvent<{ conversationId: string; userId: string; isTyping: boolean }>(
      landlordSocket,
      SOCKET_EVENTS.CONVERSATION_TYPING,
    );
    const openAck = await emitWithAck(tenantSocket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(openAck.ok, true);
    assert.deepEqual(await typingReceived, {
      conversationId: CONV_ID,
      userId: TENANT_ID,
      isTyping: true,
    });

    // Lock conversation -> typing blocked via real ConversationService.assertCanSendMessagePreCheck
    isLocked = true;
    const lockedAck = await emitWithAck(tenantSocket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: false,
    });
    assert.equal(lockedAck.ok, false);
    assert.equal(lockedAck.error, 'CONVERSATION_LOCKED');
  });

  test('createNotification đẩy notification:new và REST API vẫn hoạt động bình thường sau closeSocketServer (io === null)', async () => {
    const tenantToken = signAccessToken(TENANT_ID);
    const tenantSocket = await connectClient(baseUrl, tenantToken);
    clients.push(tenantSocket);

    const mockRootClient = {
      $transaction: async (fn: unknown) => fn,
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'notif-e2e-1',
          ...data,
          isRead: false,
          createdAt: new Date('2026-12-19T04:32:00.000Z'),
        }),
      },
    } as unknown as NotificationDbClient;

    const notifPromise = waitForEvent<Record<string, unknown>>(
      tenantSocket,
      SOCKET_EVENTS.NOTIFICATION_NEW,
    );
    await createNotification(mockRootClient, {
      recipientId: TENANT_ID,
      title: 'Có tin nhắn mới từ chủ trọ',
      eventType: 'ROOMMATE_GROUP_INVITED',
    });
    const notif = await notifPromise;
    assert.equal(notif.id, 'notif-e2e-1');
    assert.equal(notif.category, NOTIFICATION_CATEGORY.ROOMMATE);

    // Close Socket.IO server -> io === null -> standalone HTTP server still succeeds (safe no-op)
    await closeSocketServer();
    assert.equal(getSocketServer(), null);

    const standaloneHttpServer = createServer(app);
    await new Promise<void>((resolve) => {
      standaloneHttpServer.listen(0, '127.0.0.1', () => resolve());
    });
    try {
      const standaloneAddress = standaloneHttpServer.address() as AddressInfo;
      const resAfterClose = await fetch(
        `http://127.0.0.1:${standaloneAddress.port}/api/v1/conversations/${CONV_ID}/messages`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${tenantToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ content: 'Gửi khi socket đã tắt' }),
        },
      );
      assert.equal(resAfterClose.status, 201);
    } finally {
      await new Promise<void>((resolve) => standaloneHttpServer.close(() => resolve()));
    }
  });
});
