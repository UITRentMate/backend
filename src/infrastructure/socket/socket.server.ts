import type { Server as HttpServer } from 'node:http';

import { Server, type Socket } from 'socket.io';

import {
  SOCKET_EVENTS,
  type SocketEventName,
} from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import { verifyAccessToken } from '../../modules/auth/auth.security';
import {
  registerConversationEventHooks,
  resetConversationEventHooks,
} from '../../modules/conversations/conversation.events';
import {
  conversationService as defaultConversationService,
  type ConversationService,
} from '../../modules/conversations/conversation.service';
import { prisma } from '../database/prisma';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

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
  findUserById?: (userId: string) => Promise<{ id: string; accountStatus: string } | null>;
  isConversationParticipant?: (conversationId: string, userId: string) => Promise<boolean>;
  canSendInConversation?: (conversationId: string, userId: string) => Promise<boolean>;
  sendMessage?: (input: SocketSendMessageInput) => Promise<unknown>;
  conversationService?: ConversationService;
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

export function userRoom(userId: string): string {
  return `user:${userId}`;
}

export function conversationRoom(conversationId: string): string {
  return `conversation:${conversationId}`;
}

export function getAllowedCorsOrigins(): string[] {
  return (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Đăng ký các handler nghiệp vụ (ví dụ từ ConversationService ở BE-P5-04)
 * mà không tạo vòng lặp import giữa infrastructure và modules.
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

/**
 * Đấu nối các event hooks của BE-P5-04 (ConversationService / conversation.events.ts)
 * sang Socket.IO rooms. An toàn khi io === null (các hàm emit* là no-op).
 */
export function wireConversationRealtimeHooks(
  service: ConversationService = defaultConversationService,
): void {
  registerConversationEventHooks({
    onMessageCreated: (payload) => {
      emitToConversation(payload.conversationId, SOCKET_EVENTS.MESSAGE_NEW, payload);
      for (const participantId of new Set(payload.participantIds)) {
        emitToUser(participantId, SOCKET_EVENTS.MESSAGE_NEW, payload);
      }
    },
    onMessagesRead: (payload) => {
      emitToConversation(payload.conversationId, SOCKET_EVENTS.MESSAGES_READ, payload);
      emitToUser(payload.userId, SOCKET_EVENTS.MESSAGES_READ, payload);
    },
    onConversationUpdated: (payload) => {
      for (const participantId of new Set(payload.participantIds)) {
        emitToUser(participantId, SOCKET_EVENTS.CONVERSATION_UPDATED, payload);
      }
    },
    onConversationDeleted: (payload) => {
      for (const participantId of new Set(payload.participantIds)) {
        emitToUser(participantId, SOCKET_EVENTS.CONVERSATION_DELETED, payload);
      }
    },
  });

  registerSocketHandlers({
    canSendInConversation: async (conversationId, userId) => {
      try {
        const detail = await service.getConversationDetail(userId, conversationId, { limit: 1 });
        return detail.canSend;
      } catch {
        return false;
      }
    },
    sendMessage: async (input) => {
      return service.sendMessage(input.senderId, input.conversationId, input.content);
    },
  });
}

function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_REGEX.test(value.trim());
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

async function defaultFindUserById(
  userId: string,
): Promise<{ id: string; accountStatus: string } | null> {
  return prisma.user.findUnique({
    where: { id: userId },
    select: {
      id: true,
      accountStatus: true,
    },
  });
}

async function defaultIsConversationParticipant(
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
      conversationId: true,
    },
  });

  return participant !== null;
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

  const verifyToken = deps.verifyAccessToken ?? verifyAccessToken;
  const findUserById = deps.findUserById ?? defaultFindUserById;

  const allowedOrigins = new Set(getAllowedCorsOrigins());

  const server = new Server(httpServer, {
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
    try {
      userId = verifyToken(token);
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

    void socket.join(userRoom(userId));

    socket.on(SOCKET_EVENTS.CONVERSATION_JOIN, async (payload: unknown, ack?: unknown) => {
      const conversationId = (payload as { conversationId?: unknown } | null)?.conversationId;
      if (!isValidUuid(conversationId)) {
        safeAck(ack, {
          ok: false,
          error: 'INVALID_CONVERSATION_ID',
          message: 'conversationId không hợp lệ',
        });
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
      const conversationId = (payload as { conversationId?: unknown } | null)?.conversationId;
      if (!isValidUuid(conversationId)) {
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
      const body = payload as { conversationId?: unknown; isTyping?: unknown } | null;
      const conversationId = body?.conversationId;
      const isTyping = body?.isTyping;

      if (!isValidUuid(conversationId) || typeof isTyping !== 'boolean') {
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

      const canSendChecker =
        deps.canSendInConversation ?? registeredHandlers.canSendInConversation;

      if (canSendChecker) {
        let allowed = false;
        try {
          allowed = await canSendChecker(conversationId, userId);
        } catch {
          allowed = false;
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
      const conversationId = body?.conversationId;
      const rawContent = typeof body?.content === 'string' ? body.content : body?.text;

      if (!isValidUuid(conversationId) || typeof rawContent !== 'string' || !rawContent.trim()) {
        safeAck(ack, {
          ok: false,
          error: 'VALIDATION_ERROR',
          statusCode: 400,
          message: 'Dữ liệu message:send không hợp lệ',
        });
        return;
      }

      try {
        const result = await sendMessageHandler({
          conversationId,
          senderId: userId,
          content: rawContent.trim(),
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
  wireConversationRealtimeHooks(deps.conversationService ?? defaultConversationService);
  return server;
}

export function getSocketServer(): Server | null {
  return io;
}

export async function closeSocketServer(): Promise<void> {
  resetConversationEventHooks();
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
