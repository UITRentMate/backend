import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, test } from 'node:test';

import jwt from 'jsonwebtoken';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import { CHAT_LIMITS, SOCKET_EVENTS } from '../../src/common/constants/chat.constants';
import { NOTIFICATION_CATEGORY } from '../../src/common/constants/phase3-status';
import { ApiError } from '../../src/common/errors/api-error';
import {
  createNotification,
  createNotificationsBatch,
  type NotificationDbClient,
} from '../../src/common/utils/notification.util';
import {
  closeSocketServer,
  createUserScopedSlidingWindowLimiter,
  emitToConversation,
  emitToUser,
  getSocketServer,
  initSocketServer,
  registerSocketHandlers,
  resetSocketHandlers,
  type SocketAckResponse,
  type SocketServerDependencies,
} from '../../src/infrastructure/socket/socket.server';
import { signAccessToken } from '../../src/modules/auth/auth.security';

const TEST_JWT_SECRET = 'test-jwt-secret-for-socket-gateway-32chars!';
const USER_ACTIVE_1 = '11111111-1111-4111-8111-111111111111';
const USER_ACTIVE_2 = '22222222-2222-4222-8222-222222222222';
const USER_OUTSIDER = '33333333-3333-4333-8333-333333333333';
const USER_LOCKED = '44444444-4444-4444-8444-444444444444';
const CONV_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function waitForEvent<T>(socket: ClientSocket, event: string, timeoutMs = 1500): Promise<T> {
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

function connectClient(
  url: string,
  options: Parameters<typeof ioClient>[1] = {},
): Promise<ClientSocket> {
  return new Promise<ClientSocket>((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 1500,
      ...options,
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

function emitWithAck<T = unknown>(
  socket: ClientSocket,
  event: string,
  payload: unknown,
): Promise<SocketAckResponse<T>> {
  return new Promise<SocketAckResponse<T>>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for "${event}"`)), 1500);
    socket.emit(event, payload, (response: SocketAckResponse<T>) => {
      clearTimeout(timer);
      resolve(response);
    });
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

describe('Socket.IO Realtime Gateway (BE-P5-05)', () => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const clients: ClientSocket[] = [];
  let httpServer: HttpServer | null = null;
  let serverUrl = '';

  const startTestServer = async (deps: SocketServerDependencies = {}) => {
    httpServer = createServer();
    initSocketServer(httpServer, deps);
    await new Promise<void>((resolve) => {
      httpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const address = httpServer.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${address.port}`;
  };

  beforeEach(() => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;
    resetSocketHandlers();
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

    resetSocketHandlers();
    if (previousJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwtSecret;
    }
  });

  test('emitToUser và emitToConversation là no-op an toàn khi io === null', () => {
    assert.equal(getSocketServer(), null);
    assert.equal(emitToUser(USER_ACTIVE_1, SOCKET_EVENTS.NOTIFICATION_NEW, { ok: true }), false);
    assert.equal(
      emitToConversation(CONV_ID, SOCKET_EVENTS.MESSAGE_NEW, { text: 'hello' }),
      false,
    );
  });

  test('từ chối handshake khi thiếu token, token sai, hết hạn, user không tồn tại hoặc LOCKED', async () => {
    const users = new Map([
      [USER_ACTIVE_1, { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' }],
      [USER_LOCKED, { id: USER_LOCKED, accountStatus: 'LOCKED' }],
    ]);

    await startTestServer({
      findUserById: async (userId) => users.get(userId) ?? null,
    });

    // Missing token
    await assert.rejects(
      () => connectClient(serverUrl),
      (err: Error) => err.message === 'UNAUTHORIZED',
    );

    // Invalid token
    await assert.rejects(
      () => connectClient(serverUrl, { auth: { token: 'not-a-valid-jwt' } }),
      (err: Error) => err.message === 'UNAUTHORIZED',
    );

    // Expired token
    const expiredToken = jwt.sign({}, TEST_JWT_SECRET, {
      algorithm: 'HS256',
      subject: USER_ACTIVE_1,
      issuer: 'rentmate',
      audience: 'rentmate-api',
      expiresIn: -10,
    });
    await assert.rejects(
      () => connectClient(serverUrl, { auth: { token: expiredToken } }),
      (err: Error) => err.message === 'UNAUTHORIZED',
    );

    // Non-existent user
    const unknownToken = signAccessToken('99999999-9999-4999-8999-999999999999');
    await assert.rejects(
      () => connectClient(serverUrl, { auth: { token: unknownToken } }),
      (err: Error) => err.message === 'UNAUTHORIZED',
    );

    // LOCKED user
    const lockedToken = signAccessToken(USER_LOCKED);
    await assert.rejects(
      () => connectClient(serverUrl, { auth: { token: lockedToken } }),
      (err: Error) => err.message === 'UNAUTHORIZED',
    );
  });

  test('chấp nhận auth.token & Authorization Bearer header và tự join room user:{userId}', async () => {
    const users = new Map([
      [USER_ACTIVE_1, { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' }],
      [USER_ACTIVE_2, { id: USER_ACTIVE_2, accountStatus: 'ACTIVE' }],
    ]);

    await startTestServer({
      findUserById: async (userId) => users.get(userId) ?? null,
    });

    const client1 = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    clients.push(client1);

    const client2 = await connectClient(serverUrl, {
      extraHeaders: {
        Authorization: `Bearer ${signAccessToken(USER_ACTIVE_2)}`,
      },
    });
    clients.push(client2);

    const client1Notif = waitForEvent<{ title: string }>(client1, SOCKET_EVENTS.NOTIFICATION_NEW);
    const client2NoNotif = expectNoEvent(client2, SOCKET_EVENTS.NOTIFICATION_NEW);

    assert.equal(
      emitToUser(USER_ACTIVE_1, SOCKET_EVENTS.NOTIFICATION_NEW, { title: 'Hello User 1' }),
      true,
    );

    const received = await client1Notif;
    assert.deepEqual(received, { title: 'Hello User 1' });
    await client2NoNotif;
  });

  test('conversation:join chỉ cho thành viên hợp lệ, từ chối người lạ & UUID sai; leave ngừng nhận event', async () => {
    const users = new Map([
      [USER_ACTIVE_1, { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' }],
      [USER_OUTSIDER, { id: USER_OUTSIDER, accountStatus: 'ACTIVE' }],
    ]);
    const members = new Set([USER_ACTIVE_1]);

    await startTestServer({
      findUserById: async (userId) => users.get(userId) ?? null,
      isConversationParticipant: async (conversationId, userId) =>
        conversationId === CONV_ID && members.has(userId),
    });

    const member = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    const outsider = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_OUTSIDER) },
    });
    clients.push(member, outsider);

    // Invalid UUID
    const invalidAck = await emitWithAck(member, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: 'bad-id',
    });
    assert.equal(invalidAck.ok, false);
    assert.equal(invalidAck.error, 'INVALID_CONVERSATION_ID');

    // Outsider denied (Anti-IDOR)
    const outsiderAck = await emitWithAck(outsider, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    assert.equal(outsiderAck.ok, false);
    assert.equal(outsiderAck.error, 'NOT_FOUND');

    // Member joins
    const joinAck = await emitWithAck(member, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    assert.equal(joinAck.ok, true);
    assert.equal(joinAck.conversationId, CONV_ID);

    const memberMsgPromise = waitForEvent<{ text: string }>(member, SOCKET_EVENTS.MESSAGE_NEW);
    const outsiderNoMsgPromise = expectNoEvent(outsider, SOCKET_EVENTS.MESSAGE_NEW);

    assert.equal(
      emitToConversation(CONV_ID, SOCKET_EVENTS.MESSAGE_NEW, { text: 'Secret message' }),
      true,
    );
    assert.deepEqual(await memberMsgPromise, { text: 'Secret message' });
    await outsiderNoMsgPromise;

    // Member leaves and stops receiving events
    const leaveAck = await emitWithAck(member, SOCKET_EVENTS.CONVERSATION_LEAVE, {
      conversationId: CONV_ID,
    });
    assert.equal(leaveAck.ok, true);

    const memberNoMsgAfterLeave = expectNoEvent(member, SOCKET_EVENTS.MESSAGE_NEW);
    emitToConversation(CONV_ID, SOCKET_EVENTS.MESSAGE_NEW, { text: 'After leave' });
    await memberNoMsgAfterLeave;
  });

  test('conversation:typing phát tới thành viên khác khi canSend=true và chặn khi chưa join hoặc bị khóa', async () => {
    const users = new Map([
      [USER_ACTIVE_1, { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' }],
      [USER_ACTIVE_2, { id: USER_ACTIVE_2, accountStatus: 'ACTIVE' }],
    ]);
    let isLocked = false;

    await startTestServer({
      findUserById: async (userId) => users.get(userId) ?? null,
      isConversationParticipant: async (conversationId) => conversationId === CONV_ID,
    });

    registerSocketHandlers({
      canSendInConversation: async () => !isLocked,
    });

    const client1 = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    const client2 = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_2) },
    });
    clients.push(client1, client2);

    // Not joined yet
    const notInRoomAck = await emitWithAck(client1, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(notInRoomAck.ok, false);
    assert.equal(notInRoomAck.error, 'NOT_IN_ROOM');

    // Both join
    await emitWithAck(client1, SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID });
    await emitWithAck(client2, SOCKET_EVENTS.CONVERSATION_JOIN, { conversationId: CONV_ID });

    const typingReceived = waitForEvent<{
      conversationId: string;
      userId: string;
      isTyping: boolean;
    }>(client2, SOCKET_EVENTS.CONVERSATION_TYPING);
    const noEcho = expectNoEvent(client1, SOCKET_EVENTS.CONVERSATION_TYPING);

    const typingAck = await emitWithAck(client1, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(typingAck.ok, true);
    assert.deepEqual(await typingReceived, {
      conversationId: CONV_ID,
      userId: USER_ACTIVE_1,
      isTyping: true,
    });
    await noEcho;

    // Locked conversation rejects typing
    isLocked = true;
    const lockedAck = await emitWithAck(client1, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: false,
    });
    assert.equal(lockedAck.ok, false);
    assert.equal(lockedAck.error, 'CONVERSATION_LOCKED');
  });

  test('message:send trả NOT_IMPLEMENTED khi chưa gắn handler và ánh xạ ApiError khi đã gắn', async () => {
    await startTestServer({
      findUserById: async (userId) =>
        userId === USER_ACTIVE_1 ? { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' } : null,
    });
    resetSocketHandlers();

    const client = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    clients.push(client);

    const unconfiguredAck = await emitWithAck(client, 'message:send', {
      conversationId: CONV_ID,
      content: 'Hi',
    });
    assert.equal(unconfiguredAck.ok, false);
    assert.equal(unconfiguredAck.error, 'NOT_IMPLEMENTED');

    registerSocketHandlers({
      sendMessage: async (input) => {
        if (input.content === 'LOCKED') {
          throw new ApiError(409, 'CONVERSATION_LOCKED', 'Cuộc trò chuyện đã bị khóa');
        }
        return { id: 'msg-1', content: input.content, senderId: input.senderId };
      },
    });

    const okAck = await emitWithAck<{ id: string; content: string; senderId: string }>(
      client,
      'message:send',
      {
        conversationId: CONV_ID,
        content: '  Xin chào  ',
      },
    );
    assert.equal(okAck.ok, true);
    assert.deepEqual(okAck.data, {
      id: 'msg-1',
      content: 'Xin chào',
      senderId: USER_ACTIVE_1,
    });

    const lockedAck = await emitWithAck(client, 'message:send', {
      conversationId: CONV_ID,
      content: 'LOCKED',
    });
    assert.equal(lockedAck.ok, false);
    assert.equal(lockedAck.error, 'CONVERSATION_LOCKED');
    assert.equal(lockedAck.statusCode, 409);
  });

  test('notification.util phát notification:new với PrismaClient gốc và KHÔNG phát khi ở trong TransactionClient', async () => {
    await startTestServer({
      findUserById: async (userId) =>
        userId === USER_ACTIVE_1 ? { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' } : null,
    });
    resetSocketHandlers();

    const client = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    clients.push(client);

    const createdAt = new Date('2026-12-19T04:25:00.000Z');
    const mockRootClient = {
      $transaction: async (fn: unknown) => fn,
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'notif-1',
          ...data,
          isRead: false,
          createdAt,
        }),
        createMany: async ({ data }: { data: unknown[] }) => ({ count: data.length }),
      },
    } as unknown as NotificationDbClient;

    const mockTxClient = {
      notification: {
        create: async ({ data }: { data: Record<string, unknown> }) => ({
          id: 'notif-tx',
          ...data,
          isRead: false,
          createdAt,
        }),
        createMany: async ({ data }: { data: unknown[] }) => ({ count: data.length }),
      },
    } as unknown as NotificationDbClient;

    // Root client emits notification:new
    const singleEventPromise = waitForEvent<Record<string, unknown>>(
      client,
      SOCKET_EVENTS.NOTIFICATION_NEW,
    );
    await createNotification(mockRootClient, {
      recipientId: USER_ACTIVE_1,
      title: 'Thông báo mới',
      eventType: 'ROOMMATE_GROUP_INVITED',
      payload: { relatedEntityId: CONV_ID },
    });
    const singleEvent = await singleEventPromise;
    assert.equal(singleEvent.id, 'notif-1');
    assert.equal(singleEvent.recipientId, USER_ACTIVE_1);
    assert.equal(singleEvent.category, NOTIFICATION_CATEGORY.ROOMMATE);
    assert.equal(singleEvent.isRead, false);

    // Batch on root client with null payload & createManyAndReturn preserves id, createdAt, payload: null
    const batchRootWithReturn = {
      $transaction: async (fn: unknown) => fn,
      notification: {
        createManyAndReturn: async ({ data }: { data: Array<Record<string, unknown>> }) =>
          data.map((row, idx) => ({
            id: `notif-batch-${idx + 1}`,
            ...row,
            isRead: false,
            createdAt,
          })),
      },
    } as unknown as NotificationDbClient;

    const batchEventPromise = waitForEvent<Record<string, unknown>>(
      client,
      SOCKET_EVENTS.NOTIFICATION_NEW,
    );
    const batchResult = await createNotificationsBatch(batchRootWithReturn, [
      {
        recipientId: USER_ACTIVE_1,
        title: 'Thông báo batch',
        eventType: 'ROOMMATE_GROUP_JOINED',
        payload: null,
      },
    ]);
    assert.deepEqual(batchResult, { count: 1 });
    const batchEvent = await batchEventPromise;
    assert.equal(batchEvent.id, 'notif-batch-1');
    assert.equal(batchEvent.title, 'Thông báo batch');
    assert.equal(batchEvent.category, NOTIFICATION_CATEGORY.ROOMMATE);
    assert.equal(batchEvent.payload, null);
    assert.equal(batchEvent.createdAt, createdAt.toISOString());

    // Transaction client MUST NOT emit prematurely
    const noTxEmit = expectNoEvent(client, SOCKET_EVENTS.NOTIFICATION_NEW);
    await createNotification(mockTxClient, {
      recipientId: USER_ACTIVE_1,
      title: 'Trong transaction',
      eventType: 'ROOMMATE_GROUP_INVITED',
    });
    await createNotificationsBatch(mockTxClient, [
      {
        recipientId: USER_ACTIVE_1,
        title: 'Batch trong transaction',
        eventType: 'ROOMMATE_GROUP_JOINED',
      },
    ]);
    await noTxEmit;
  });

  test('chuẩn hóa UUID hoa/có khoảng trắng, chặn message:send > 2000 ký tự, rate limit và LOCKED sau kết nối', async () => {
    const previousCors = process.env.CORS_ORIGINS;
    process.env.CORS_ORIGINS = 'https://app.rentmate.test';

    let user1Status = 'ACTIVE';
    const seenIds: string[] = [];

    try {
      await startTestServer({
        findUserById: async (userId) =>
          userId === USER_ACTIVE_1 ? { id: USER_ACTIVE_1, accountStatus: user1Status } : null,
        isConversationParticipant: async (conversationId, userId) => {
          seenIds.push(conversationId);
          return conversationId === CONV_ID && userId === USER_ACTIVE_1;
        },
        sendMessage: async (input) => ({
          id: 'msg-norm',
          conversationId: input.conversationId,
          content: input.content,
        }),
        rateLimits: {
          typing: { maxRequests: 2, windowMs: 10_000 },
        },
      });

      const client = await connectClient(serverUrl, {
        auth: { token: signAccessToken(USER_ACTIVE_1) },
      });
      clients.push(client);

      // Uppercase + whitespace UUID normalization
      const paddedUpper = `  ${CONV_ID.toUpperCase()}  `;
      const joinAck = await emitWithAck(client, SOCKET_EVENTS.CONVERSATION_JOIN, {
        conversationId: paddedUpper,
      });
      assert.equal(joinAck.ok, true);
      assert.equal(joinAck.conversationId, CONV_ID);
      assert.deepEqual(seenIds, [CONV_ID]);

      // Rate limit on typing (max 2 in window)
      const t1 = await emitWithAck(client, SOCKET_EVENTS.CONVERSATION_TYPING, {
        conversationId: paddedUpper,
        isTyping: true,
      });
      const t2 = await emitWithAck(client, SOCKET_EVENTS.CONVERSATION_TYPING, {
        conversationId: paddedUpper,
        isTyping: false,
      });
      const t3 = await emitWithAck(client, SOCKET_EVENTS.CONVERSATION_TYPING, {
        conversationId: paddedUpper,
        isTyping: true,
      });
      assert.equal(t1.ok, true);
      assert.equal(t2.ok, true);
      assert.equal(t3.ok, false);
      assert.equal(t3.error, 'RATE_LIMITED');
      assert.equal(t3.statusCode, 429);

      // message:send > MAX_MESSAGE_LENGTH (2000) rejected
      const tooLongAck = await emitWithAck(client, 'message:send', {
        conversationId: CONV_ID,
        content: 'a'.repeat(CHAT_LIMITS.MAX_MESSAGE_LENGTH + 1),
      });
      assert.equal(tooLongAck.ok, false);
      assert.equal(tooLongAck.error, 'VALIDATION_ERROR');
      assert.equal(tooLongAck.statusCode, 400);

      // User becomes LOCKED after connecting -> rejected and disconnected on message:send
      user1Status = 'LOCKED';
      const lockedAck = await emitWithAck(client, 'message:send', {
        conversationId: CONV_ID,
        content: 'hello',
      });
      assert.equal(lockedAck.ok, false);
      assert.equal(lockedAck.error, 'UNAUTHORIZED');
      assert.equal(lockedAck.statusCode, 401);
    } finally {
      if (previousCors === undefined) {
        delete process.env.CORS_ORIGINS;
      } else {
        process.env.CORS_ORIGINS = previousCors;
      }
    }
  });

  test('CORS_ORIGINS cho phép origin hợp lệ và chặn origin lạ', async () => {
    const previousCors = process.env.CORS_ORIGINS;
    process.env.CORS_ORIGINS = 'https://allowed.rentmate.test';

    try {
      await startTestServer({
        findUserById: async (userId) =>
          userId === USER_ACTIVE_1 ? { id: USER_ACTIVE_1, accountStatus: 'ACTIVE' } : null,
      });

      const allowedRes = await fetch(
        `${serverUrl}/socket.io/?EIO=4&transport=polling`,
        {
          headers: { Origin: 'https://allowed.rentmate.test' },
        },
      );
      assert.equal(
        allowedRes.headers.get('access-control-allow-origin'),
        'https://allowed.rentmate.test',
      );

      const blockedRes = await fetch(
        `${serverUrl}/socket.io/?EIO=4&transport=polling`,
        {
          headers: { Origin: 'https://evil.example.com' },
        },
      );
      assert.equal(blockedRes.headers.get('access-control-allow-origin'), null);
    } finally {
      if (previousCors === undefined) {
        delete process.env.CORS_ORIGINS;
      } else {
        process.env.CORS_ORIGINS = previousCors;
      }
    }
  });

  test('conversation:typing kiểm tra active user, giữ nguyên ApiError và không disconnect khi DB lỗi tạm thời', async () => {
    let mode: 'active' | 'db_error' | 'locked' = 'active';
    let canSendMode: 'allow' | 'not_found' | 'db_error' = 'allow';

    await startTestServer({
      findUserById: async (userId) => {
        if (userId !== USER_ACTIVE_1) return null;
        if (mode === 'db_error') {
          throw new Error('DB_TEMP_FAILURE');
        }
        return {
          id: USER_ACTIVE_1,
          accountStatus: mode === 'locked' ? 'LOCKED' : 'ACTIVE',
        };
      },
      isConversationParticipant: async () => true,
      canSendInConversation: async () => {
        if (canSendMode === 'not_found') {
          throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy cuộc trò chuyện');
        }
        if (canSendMode === 'db_error') {
          throw new Error('CAN_SEND_DB_FAILURE');
        }
        return true;
      },
    });

    const socket = await connectClient(serverUrl, {
      auth: { token: signAccessToken(USER_ACTIVE_1) },
    });
    clients.push(socket);

    const joinAck = await emitWithAck(socket, SOCKET_EVENTS.CONVERSATION_JOIN, {
      conversationId: CONV_ID,
    });
    assert.equal(joinAck.ok, true);

    canSendMode = 'not_found';
    const notFoundAck = await emitWithAck(socket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(notFoundAck.ok, false);
    assert.equal(notFoundAck.error, 'NOT_FOUND');
    assert.equal(notFoundAck.statusCode, 404);

    canSendMode = 'db_error';
    const canSendErrAck = await emitWithAck(socket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(canSendErrAck.ok, false);
    assert.equal(canSendErrAck.error, 'INTERNAL_ERROR');
    assert.equal(canSendErrAck.statusCode, 500);

    canSendMode = 'allow';
    mode = 'db_error';
    const dbErrAck = await emitWithAck(socket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(dbErrAck.ok, false);
    assert.equal(dbErrAck.error, 'INTERNAL_ERROR');
    assert.equal(dbErrAck.statusCode, 500);
    assert.equal(socket.connected, true);

    mode = 'locked';
    const lockedAck = await emitWithAck(socket, SOCKET_EVENTS.CONVERSATION_TYPING, {
      conversationId: CONV_ID,
      isTyping: true,
    });
    assert.equal(lockedAck.ok, false);
    assert.equal(lockedAck.error, 'UNAUTHORIZED');
    assert.equal(lockedAck.statusCode, 401);
  });

  test('createUserScopedSlidingWindowLimiter evicts least-recently-used user when maxUsers is reached', () => {
    const limiter = createUserScopedSlidingWindowLimiter(
      {
        join: { maxRequests: 1, windowMs: 10_000 },
        typing: { maxRequests: 1, windowMs: 10_000 },
        send: { maxRequests: 1, windowMs: 10_000 },
      },
      2,
    );

    // Fill capacity with user-a (oldest) and user-b
    assert.equal(limiter('user-a', 'join'), true);
    assert.equal(limiter('user-b', 'join'), true);

    // Touch user-a so user-b becomes the least-recently-used entry
    assert.equal(limiter('user-a', 'join'), false);

    // Inserting user-c must evict user-b, keeping user-a rate-limited
    assert.equal(limiter('user-c', 'join'), true);
    assert.equal(limiter('user-a', 'join'), false);
    assert.equal(limiter('user-b', 'join'), true);
  });
});
