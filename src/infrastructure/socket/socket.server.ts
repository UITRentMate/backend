import type { Server as HttpServer } from 'node:http';

import { Server, type Socket } from 'socket.io';

import {
  CHAT_LIMITS,
  SOCKET_EVENTS,
  type SocketEventName,
} from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import { registerRealtimeUserEmitter } from '../../common/utils/realtime-emitter.util';
import { getAllowedCorsOrigins } from '../../config/env';
import { verifyAccessTokenClaims } from '../../modules/auth/auth.security';
import { prisma } from '../database/prisma';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const DEFAULT_MAX_HTTP_BUFFER_SIZE = 64 * 1024;

export interface RateLimitRule {
  maxRequests: number;
  windowMs: number;
}

export interface SocketRateLimits {
  join: RateLimitRule;
  typing: RateLimitRule;
  send: RateLimitRule;
}

export const DEFAULT_SOCKET_RATE_LIMITS: SocketRateLimits = {
  join: { maxRequests: 20, windowMs: 10_000 },
  typing: { maxRequests: 30, windowMs: 10_000 },
  send: { maxRequests: 20, windowMs: 10_000 },
};

export interface AuthenticatedSocketData {
  userId: string;
}

export interface SocketAckResponse<T = unknown> {
  ok: boolean;
  error?: string;
  statusCode?: number;
  message?: string;
  conversationId?: string;
  data?: T;
}

export interface SocketSendMessageInput {
  conversationId: string;
  senderId: string;
  content: string;
}

export interface SocketServerDependencies {
  verifyAccessToken?: (token: string) => string;
  findUserById?: (
    userId: string,
  ) => Promise<{ id: string; accountStatus: string; tokenVersion?: number } | null>;
  isConversationParticipant?: (conversationId: string, userId: string) => Promise<boolean>;
  canSendInConversation?: (conversationId: string, userId: string) => Promise<boolean>;
  sendMessage?: (input: SocketSendMessageInput) => Promise<unknown>;
  rateLimits?: Partial<SocketRateLimits>;
  maxHttpBufferSize?: number;
}

type SocketHandlers = Pick<
  SocketServerDependencies,
  'isConversationParticipant' | 'canSendInConversation' | 'sendMessage'
>;

type AuthenticatedSocket = Socket<
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  Record<string, (...args: unknown[]) => void>,
  AuthenticatedSocketData
>;

let io: Server | null = null;
let registeredHandlers: SocketHandlers = {};
const closeCleanups = new Set<() => void>();

export function normalizeUuid(value: unknown): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const normalized = value.trim().toLowerCase();
  return UUID_REGEX.test(normalized) ? normalized : null;
}

export function userRoom(userId: string): string {
  return `user:${userId.trim().toLowerCase()}`;
}

export function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId.trim().toLowerCase()}`;
}

/**
 * Đăng ký các handler nghiệp vụ (ví dụ từ ConversationService ở BE-P5-04)
 * mà không tạo phụ thuộc chéo từ infrastructure/socket.server -> modules/conversations.
 */
export function registerSocketHandlers(handlers: Partial<SocketHandlers>): void {
  registeredHandlers = {
    ...registeredHandlers,
    ...handlers,
  };
}

export function resetSocketHandlers(): void {
  registeredHandlers = {};
}

export function onSocketServerClose(cleanup: () => void): () => void {
  closeCleanups.add(cleanup);
  return () => {
    closeCleanups.delete(cleanup);
  };
}

const MAX_RATE_LIMIT_USERS = 10_000;

export function createUserScopedSlidingWindowLimiter(
  rules: SocketRateLimits,
  maxUsers: number = MAX_RATE_LIMIT_USERS,
) {
  const userBuckets = new Map<string, Map<keyof SocketRateLimits, number[]>>();

  const pruneUserBuckets = (now: number): void => {
    for (const [uid, eventMap] of userBuckets.entries()) {
      for (const [eventKey, timestamps] of eventMap.entries()) {
        const cutoff = now - rules[eventKey].windowMs;
        const active = timestamps.filter((ts) => ts > cutoff);
        if (active.length === 0) {
          eventMap.delete(eventKey);
        } else {
          eventMap.set(eventKey, active);
        }
      }
      if (eventMap.size === 0) {
        userBuckets.delete(uid);
      }
    }
  };

  return (userId: string, eventKey: keyof SocketRateLimits): boolean => {
    const rule = rules[eventKey];
    const now = Date.now();
    const cutoff = now - rule.windowMs;

    let eventMap = userBuckets.get(userId);
    if (!eventMap) {
      if (userBuckets.size >= maxUsers) {
        pruneUserBuckets(now);
      }
      if (userBuckets.size >= maxUsers) {
        const oldestKey = userBuckets.keys().next().value;
        if (oldestKey !== undefined) {
          userBuckets.delete(oldestKey);
        }
      }
      eventMap = new Map<keyof SocketRateLimits, number[]>();
      userBuckets.set(userId, eventMap);
    } else {
      userBuckets.delete(userId);
      userBuckets.set(userId, eventMap);
    }

    const history = (eventMap.get(eventKey) ?? []).filter((ts) => ts > cutoff);

    if (history.length >= rule.maxRequests) {
      eventMap.set(eventKey, history);
      return false;
    }

    history.push(now);
    eventMap.set(eventKey, history);
    return true;
  };
}

function extractHandshakeToken(socket: Socket): string | null {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string') {
    const trimmed = authToken.trim();
    if (trimmed.length > 0) {
      return /^Bearer\s+/i.test(trimmed)
        ? trimmed.replace(/^Bearer\s+/i, '').trim() || null
        : trimmed;
    }
  }

  const header = socket.handshake.headers.authorization;
  if (typeof header === 'string') {
    const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
    if (match?.[1]) {
      return match[1];
    }
  }

  return null;
}

function safeAck<T>(ack: unknown, response: SocketAckResponse<T>): void {
  if (typeof ack === 'function') {
    (ack as (res: SocketAckResponse<T>) => void)(response);
  }
}

export async function defaultFindUserById(
  userId: string,
): Promise<{ id: string; accountStatus: string; tokenVersion: number } | null> {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      accountStatus: true,
      tokenVersion: true,
    },
  });
}

export async function defaultIsConversationParticipant(
  conversationId: string,
  userId: string,
): Promise<boolean> {
  const participant = await prisma.conversationParticipant.findUnique({
    where: {
      conversationId_userId: {
        conversationId,
        userId,
      },
    },
    select: {
      deletedAt: true,
    },
  });

  return participant !== null && participant.deletedAt === null;
}

async function ensureUserStillActive(
  socket: AuthenticatedSocket,
  findUserById: NonNullable<SocketServerDependencies['findUserById']>,
  userId: string,
  ack: unknown,
): Promise<boolean> {
  try {
    const user = await findUserById(userId);
    if (!user || user.accountStatus !== 'ACTIVE') {
      safeAck(ack, {
        ok: false,
        error: 'UNAUTHORIZED',
        statusCode: 401,
        message: 'Tài khoản không còn hoạt động',
      });
      socket.disconnect(true);
      return false;
    }
    return true;
  } catch {
    safeAck(ack, {
      ok: false,
      error: 'INTERNAL_ERROR',
      statusCode: 500,
      message: 'Không thể xác minh trạng thái tài khoản',
    });
    return false;
  }
}

/**
 * Khởi tạo Socket.IO Server singleton gắn vào http.Server.
 * An toàn khi gọi ở src/server.ts; toàn bộ HTTP test không bật server vẫn chạy bình thường.
 */
export function initSocketServer(
  httpServer: HttpServer,
  deps: SocketServerDependencies = {},
): Server {
  if (io !== null) {
    return io;
  }

  const findUserById = deps.findUserById ?? defaultFindUserById;
  const rateLimits: SocketRateLimits = {
    join: deps.rateLimits?.join ?? DEFAULT_SOCKET_RATE_LIMITS.join,
    typing: deps.rateLimits?.typing ?? DEFAULT_SOCKET_RATE_LIMITS.typing,
    send: deps.rateLimits?.send ?? DEFAULT_SOCKET_RATE_LIMITS.send,
  };
  const allowUserRateLimit = createUserScopedSlidingWindowLimiter(rateLimits);

  const allowedOrigins = getAllowedCorsOrigins();

  const server = new Server(httpServer, {
    maxHttpBufferSize: deps.maxHttpBufferSize ?? DEFAULT_MAX_HTTP_BUFFER_SIZE,
    cors: {
      origin(origin, callback) {
        if (!origin) {
          callback(null, true);
          return;
        }
        callback(null, allowedOrigins.has(origin));
      },
      credentials: true,
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    },
  });

  server.use(async (socket, next) => {
    const token = extractHandshakeToken(socket);
    if (!token) {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    let userId: string;
    let tokenVersion: number | undefined;
    try {
      if (deps.verifyAccessToken) {
        userId = deps.verifyAccessToken(token);
      } else {
        const claims = verifyAccessTokenClaims(token);
        userId = claims.userId;
        tokenVersion = claims.tokenVersion;
      }
    } catch {
      next(new Error('UNAUTHORIZED'));
      return;
    }

    try {
      const user = await findUserById(userId);
      if (!user || user.accountStatus !== 'ACTIVE') {
        next(new Error('UNAUTHORIZED'));
        return;
      }
      if (
        typeof user.tokenVersion === 'number' &&
        tokenVersion !== undefined &&
        tokenVersion !== user.tokenVersion
      ) {
        next(new Error('UNAUTHORIZED'));
        return;
      }
      socket.data.userId = user.id;
      next();
    } catch {
      next(new Error('UNAUTHORIZED'));
    }
  });

  server.on('connection', (socket: AuthenticatedSocket) => {
    const userId = socket.data.userId;
    if (!userId) {
      socket.disconnect(true);
      return;
    }

    const allowRateLimit = (eventKey: keyof SocketRateLimits): boolean =>
      allowUserRateLimit(userId, eventKey);
    void socket.join(userRoom(userId));

    socket.on(SOCKET_EVENTS.CONVERSATION_JOIN, async (payload: unknown, ack?: unknown) => {
      if (!allowRateLimit('join')) {
        safeAck(ack, {
          ok: false,
          error: 'RATE_LIMITED',
          statusCode: 429,
          message: 'Bạn thao tác quá nhanh, vui lòng thử lại sau',
        });
        return;
      }

      const conversationId = normalizeUuid(
        (payload as { conversationId?: unknown } | null)?.conversationId,
      );
      if (!conversationId) {
        safeAck(ack, {
          ok: false,
          error: 'INVALID_CONVERSATION_ID',
          message: 'conversationId không hợp lệ',
        });
        return;
      }

      if (!(await ensureUserStillActive(socket, findUserById, userId, ack))) {
        return;
      }

      const checkParticipant =
        deps.isConversationParticipant ??
        registeredHandlers.isConversationParticipant ??
        defaultIsConversationParticipant;

      let isMember = false;
      try {
        isMember = await checkParticipant(conversationId, userId);
      } catch {
        isMember = false;
      }

      if (!isMember) {
        safeAck(ack, {
          ok: false,
          error: 'NOT_FOUND',
          statusCode: 404,
          message: 'Không tìm thấy cuộc trò chuyện',
        });
        return;
      }

      await socket.join(conversationRoom(conversationId));
      safeAck(ack, {
        ok: true,
        conversationId,
      });
    });

    socket.on(SOCKET_EVENTS.CONVERSATION_LEAVE, async (payload: unknown, ack?: unknown) => {
      const conversationId = normalizeUuid(
        (payload as { conversationId?: unknown } | null)?.conversationId,
      );
      if (!conversationId) {
        safeAck(ack, {
          ok: false,
          error: 'INVALID_CONVERSATION_ID',
          message: 'conversationId không hợp lệ',
        });
        return;
      }

      await socket.leave(conversationRoom(conversationId));
      safeAck(ack, {
        ok: true,
        conversationId,
      });
    });

    socket.on(SOCKET_EVENTS.CONVERSATION_TYPING, async (payload: unknown, ack?: unknown) => {
      if (!allowRateLimit('typing')) {
        safeAck(ack, {
          ok: false,
          error: 'RATE_LIMITED',
          statusCode: 429,
          message: 'Bạn thao tác quá nhanh, vui lòng thử lại sau',
        });
        return;
      }

      const body = payload as { conversationId?: unknown; isTyping?: unknown } | null;
      const conversationId = normalizeUuid(body?.conversationId);
      const isTyping = body?.isTyping;

      if (!conversationId || typeof isTyping !== 'boolean') {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          statusCode: 400,
          message: 'Dữ liệu conversation:typing không hợp lệ',
        });
        return;
      }

      const roomName = conversationRoom(conversationId);
      if (!socket.rooms.has(roomName)) {
        safeAck(ack, {
          ok: false,
          error: 'NOT_IN_ROOM',
          statusCode: 403,
          message: 'Bạn chưa tham gia phòng trò chuyện này',
        });
        return;
      }

      if (!(await ensureUserStillActive(socket, findUserById, userId, ack))) {
        return;
      }

      const canSendChecker =
        deps.canSendInConversation ?? registeredHandlers.canSendInConversation;

      if (canSendChecker) {
        let allowed = false;
        try {
          allowed = await canSendChecker(conversationId, userId);
        } catch (error) {
          if (error instanceof ApiError) {
            safeAck(ack, {
              ok: false,
              error: error.code,
              statusCode: error.statusCode,
              message: error.message,
            });
            return;
          }
          safeAck(ack, {
            ok: false,
            error: 'INTERNAL_ERROR',
            statusCode: 500,
            message: 'Không thể kiểm tra trạng thái cuộc trò chuyện',
          });
          return;
        }

        if (!allowed) {
          safeAck(ack, {
            ok: false,
            error: 'CONVERSATION_LOCKED',
            statusCode: 409,
            message: 'Cuộc trò chuyện đã bị khóa vì ngữ cảnh liên quan đã kết thúc',
          });
          return;
        }
      }

      socket.to(roomName).emit(SOCKET_EVENTS.CONVERSATION_TYPING, {
        conversationId,
        userId,
        isTyping,
      });
      safeAck(ack, { ok: true, conversationId });
    });

    socket.on('message:send', async (payload: unknown, ack?: unknown) => {
      if (!allowRateLimit('send')) {
        safeAck(ack, {
          ok: false,
          error: 'RATE_LIMITED',
          statusCode: 429,
          message: 'Bạn thao tác quá nhanh, vui lòng thử lại sau',
        });
        return;
      }

      const sendMessageHandler = deps.sendMessage ?? registeredHandlers.sendMessage;
      if (!sendMessageHandler) {
        safeAck(ack, {
          ok: false,
          error: 'NOT_IMPLEMENTED',
          statusCode: 501,
          message: 'Tính năng gửi tin nhắn qua socket chưa được kích hoạt',
        });
        return;
      }

      const body = payload as {
        conversationId?: unknown;
        content?: unknown;
        text?: unknown;
      } | null;
      const conversationId = normalizeUuid(body?.conversationId);
      const rawContent = typeof body?.content === 'string' ? body.content : body?.text;
      const trimmedContent = typeof rawContent === 'string' ? rawContent.trim() : '';

      if (!conversationId || trimmedContent.length === 0) {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          statusCode: 400,
          message: 'Dữ liệu message:send không hợp lệ',
        });
        return;
      }

      if (trimmedContent.length > CHAT_LIMITS.MAX_MESSAGE_LENGTH) {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          statusCode: 400,
          message: `Nội dung tin nhắn không được vượt quá ${CHAT_LIMITS.MAX_MESSAGE_LENGTH} ký tự`,
        });
        return;
      }

      if (!(await ensureUserStillActive(socket, findUserById, userId, ack))) {
        return;
      }

      try {
        const result = await sendMessageHandler({
          conversationId,
          senderId: userId,
          content: trimmedContent,
        });
        safeAck(ack, { ok: true, conversationId, data: result });
      } catch (error) {
        if (error instanceof ApiError) {
          safeAck(ack, {
            ok: false,
            error: error.code,
            statusCode: error.statusCode,
            message: error.message,
          });
          return;
        }
        safeAck(ack, {
          ok: false,
          error: 'INTERNAL_SERVER_ERROR',
          statusCode: 500,
          message: 'Không thể gửi tin nhắn',
        });
      }
    });
  });

  io = server;
  registerRealtimeUserEmitter({ emitToUser });
  return server;
}

export function getSocketServer(): Server | null {
  return io;
}

export async function closeSocketServer(): Promise<void> {
  registerRealtimeUserEmitter(null);

  for (const cleanup of Array.from(closeCleanups)) {
    try {
      cleanup();
    } catch (error) {
      console.warn('[socket] close cleanup failed:', error);
    }
  }
  closeCleanups.clear();
  resetSocketHandlers();

  if (io === null) {
    return;
  }

  const serverToClose = io;
  io = null;

  await new Promise<void>((resolve) => {
    serverToClose.close(() => resolve());
  });
}

/**
 * Phát sự kiện realtime tới room cá nhân user:{userId}.
 * No-op an toàn khi io === null hoặc phát sinh lỗi socket.
 */
export function emitToUser(
  userId: string,
  event: SocketEventName | string,
  payload: unknown,
): boolean {
  if (io === null || !userId) {
    return false;
  }

  try {
    io.to(userRoom(userId)).emit(event, payload);
    return true;
  } catch (error) {
    console.warn(`[socket] emitToUser(${event}) failed:`, error);
    return false;
  }
}

/**
 * Phát sự kiện realtime tới room hội thoại conversation:{conversationId}.
 * No-op an toàn khi io === null hoặc phát sinh lỗi socket.
 */
export function emitToConversation(
  conversationId: string,
  event: SocketEventName | string,
  payload: unknown,
): boolean {
  if (io === null || !conversationId) {
    return false;
  }

  try {
    io.to(conversationRoom(conversationId)).emit(event, payload);
    return true;
  } catch (error) {
    console.warn(`[socket] emitToConversation(${event}) failed:`, error);
    return false;
  }
}

/**
 * Phát sự kiện tới nhiều rooms với deduplication tự động của Socket.IO v4
 * (client nằm ở nhiều room chỉ nhận đúng 1 bản sao duy nhất).
 */
export function emitToRooms(
  rooms: readonly string[],
  event: SocketEventName | string,
  payload: unknown,
): boolean {
  if (io === null) {
    return false;
  }

  const uniqueRooms = Array.from(new Set(rooms.filter(Boolean)));
  if (uniqueRooms.length === 0) {
    return false;
  }

  try {
    io.to(uniqueRooms).emit(event, payload);
    return true;
  } catch (error) {
    console.warn(`[socket] emitToRooms(${event}) failed:`, error);
    return false;
  }
}

/**
 * Đẩy toàn bộ socket đang tham gia phòng hội thoại ra khỏi room (ví dụ khi hội thoại bị xóa).
 */
export function forceLeaveConversationRoom(conversationId: string): void {
  if (io === null || !conversationId) {
    return;
  }

  try {
    const room = conversationRoom(conversationId);
    io.in(room).socketsLeave(room);
  } catch (error) {
    console.warn('[socket] forceLeaveConversationRoom failed:', error);
  }
}

/**
 * Đẩy socket của một user cụ thể ra khỏi phòng hội thoại (khi xóa 1 chiều hoặc rời/bị gỡ khỏi nhóm).
 */
export function forceUserLeaveConversationRoom(conversationId: string, userId: string): void {
  if (io === null || !conversationId || !userId) {
    return;
  }

  try {
    io.in(userRoom(userId)).socketsLeave(conversationRoom(conversationId));
  } catch (error) {
    console.warn('[socket] forceUserLeaveConversationRoom failed:', error);
  }
}

/**
 * Ngắt toàn bộ kết nối socket của một người dùng (ví dụ khi tài khoản bị LOCKED).
 */
export function disconnectUserSockets(userId: string): void {
  if (io === null || !userId) {
    return;
  }

  try {
    io.in(userRoom(userId)).disconnectSockets(true);
  } catch (error) {
    console.warn('[socket] disconnectUserSockets failed:', error);
  }
}
