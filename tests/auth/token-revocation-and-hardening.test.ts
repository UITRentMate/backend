import assert from 'node:assert/strict';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import bcrypt from 'bcrypt';
import express from 'express';
import jwt from 'jsonwebtoken';
import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import { SOCKET_EVENTS } from '../../src/common/constants/chat.constants';
import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { requireRole } from '../../src/common/middleware/require-role';
import { requireAuth } from '../../src/common/require-auth';
import { prisma } from '../../src/infrastructure/database/prisma';
import type { EmailSender } from '../../src/infrastructure/mail/email.service';
import * as socketServer from '../../src/infrastructure/socket/socket.server';
import { AdminRepository } from '../../src/modules/admin/admin.repository';
import { AdminService } from '../../src/modules/admin/admin.service';
import {
  ACCESS_TTL_SECONDS,
  sha256Hex,
  signAccessToken,
  verifyAccessToken,
  verifyAccessTokenClaims,
} from '../../src/modules/auth/auth.security';
import {
  DUMMY_BCRYPT_HASH,
  forgotPassword,
  FORGOT_PASSWORD_NEUTRAL_RESPONSE,
  login,
  logout,
  resetPassword,
} from '../../src/modules/auth/auth.service';
import { changeMyPassword } from '../../src/modules/users/users.service';

const TEST_SECRET = 'test-secret-for-token-revocation-32bytes!';
const USER_ID = '550e8400-e29b-41d4-a716-446655440010';
const ADMIN_ID = '550e8400-e29b-41d4-a716-446655440099';
const CONV_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const undo: Array<() => void> = [];

afterEach(async () => {
  while (undo.length > 0) {
    undo.pop()!();
  }
  await socketServer.closeSocketServer();
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function setJwtSecret() {
  const prev = process.env.JWT_SECRET;
  process.env.JWT_SECRET = TEST_SECRET;
  undo.push(() => {
    if (prev === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prev;
  });
}

function connectClient(url: string, token: string): Promise<ClientSocket> {
  return new Promise<ClientSocket>((resolve, reject) => {
    const client = ioClient(url, {
      transports: ['websocket'],
      reconnection: false,
      timeout: 1500,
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
): Promise<socketServer.SocketAckResponse> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Ack timeout for "${event}"`)), 1500);
    socket.emit(event, payload, (res: socketServer.SocketAckResponse) => {
      clearTimeout(timer);
      resolve(res);
    });
  });
}

async function createHttpServer(): Promise<{ server: HttpServer; url: string }> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return { server, url: `http://127.0.0.1:${port}` };
}

describe('BE-175 Task 3: token_version, TTL, revocation & enumeration hardening', () => {
  test('ACCESS_TTL_SECONDS is 900 and verifyAccessTokenClaims validates tv claim', () => {
    setJwtSecret();

    assert.equal(ACCESS_TTL_SECONDS, 900);

    const tokenV2 = signAccessToken(USER_ID, 'TENANT', 2);
    const decoded = jwt.verify(tokenV2, TEST_SECRET) as jwt.JwtPayload;
    assert.equal(decoded.tv, 2);
    assert.equal(decoded.exp! - decoded.iat!, 900);

    const claims = verifyAccessTokenClaims(tokenV2);
    assert.deepEqual(claims, { userId: USER_ID, tokenVersion: 2 });
    assert.equal(verifyAccessToken(tokenV2), USER_ID);

    // Legacy token without tv defaults to 0
    const legacyToken = jwt.sign({ role: 'TENANT' }, TEST_SECRET, {
      algorithm: 'HS256',
      subject: USER_ID,
      issuer: 'rentmate',
      audience: 'rentmate-api',
      expiresIn: 900,
    });
    assert.deepEqual(verifyAccessTokenClaims(legacyToken), {
      userId: USER_ID,
      tokenVersion: 0,
    });

    // Invalid tv claims throw 401 UNAUTHORIZED
    for (const badTv of ['bad', -1, 1.5, null]) {
      const badToken = jwt.sign({ role: 'TENANT', tv: badTv }, TEST_SECRET, {
        algorithm: 'HS256',
        subject: USER_ID,
        issuer: 'rentmate',
        audience: 'rentmate-api',
        expiresIn: 900,
      });
      assert.throws(
        () => verifyAccessTokenClaims(badToken),
        (err: unknown) =>
          err instanceof ApiError && err.statusCode === 401 && err.code === 'UNAUTHORIZED',
      );
    }
  });

  test('requireAuth + requireRole enforce tokenVersion mismatch while keeping legacy mocks green', async () => {
    setJwtSecret();

    const testApp = express();
    testApp.get('/protected', requireAuth, requireRole('TENANT'), (_req, res) => {
      res.status(200).json({ ok: true, userId: res.locals.userId, tv: res.locals.tokenVersion });
    });
    testApp.use(errorHandler);

    const server = createServer(testApp);
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const port = (server.address() as AddressInfo).port;
    try {
      // Mismatched: dbUser.tokenVersion = 1, token tv = 0 -> 401
      stub(prisma.user, 'findUnique', async () => ({
        id: USER_ID,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
        fullName: 'Test User',
        tokenVersion: 1,
      }) as any);

      const resStale = await fetch(`http://127.0.0.1:${port}/protected`, {
        headers: { Authorization: `Bearer ${signAccessToken(USER_ID, 'TENANT', 0)}` },
      });
      assert.equal(resStale.status, 401);
      const staleBody = (await resStale.json()) as any;
      assert.equal(staleBody.code, 'UNAUTHORIZED');

      // Matched: dbUser.tokenVersion = 1, token tv = 1 -> 200
      const resValid = await fetch(`http://127.0.0.1:${port}/protected`, {
        headers: { Authorization: `Bearer ${signAccessToken(USER_ID, 'TENANT', 1)}` },
      });
      assert.equal(resValid.status, 200);
      const validBody = (await resValid.json()) as any;
      assert.equal(validBody.ok, true);
      assert.equal(validBody.tv, 1);

      // Legacy mock omitting tokenVersion -> stays green (200)
      stub(prisma.user, 'findUnique', async () => ({
        id: USER_ID,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
        fullName: 'Legacy Mock',
      }) as any);

      const resLegacy = await fetch(`http://127.0.0.1:${port}/protected`, {
        headers: { Authorization: `Bearer ${signAccessToken(USER_ID, 'TENANT', 0)}` },
      });
      assert.equal(resLegacy.status, 200);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  test('resetPassword increments tokenVersion in tx and calls disconnectUserSockets after commit', async () => {
    const rawToken = 'a'.repeat(64);
    const tokenHash = sha256Hex(rawToken);
    let userUpdateData: any;
    const events: string[] = [];

    stub((prisma as any).passwordResetToken, 'findUnique', async () => ({
      id: 'prt-1',
      userId: USER_ID,
      tokenHash,
      expiresAt: new Date(Date.now() + 60_000),
      usedAt: null,
      user: { id: USER_ID, accountStatus: 'ACTIVE' },
    }));
    stub((prisma as any).passwordResetToken, 'updateMany', async () => ({ count: 1 }));
    stub(prisma, '$transaction', async (run: any) => {
      const res = await run(prisma);
      events.push('tx-committed');
      return res;
    });
    stub(prisma.user, 'update', async (args: any) => {
      userUpdateData = args.data;
      return { id: USER_ID } as any;
    });
    stub((prisma as any).refreshSession, 'updateMany', async () => ({ count: 1 }));
    stub((prisma as any).auditLog, 'create', async () => ({ id: 'audit-1' }));

    const { server } = await createHttpServer();
    undo.push(() => {
      server.close();
    });
    const io = socketServer.initSocketServer(server, {
      findUserById: async (userId) => ({ id: userId, accountStatus: 'ACTIVE', tokenVersion: 0 }),
    });
    const originalIn = io.in.bind(io);
    const disconnectedRooms: Array<{ room: string; close: boolean | undefined }> = [];
    stub(io, 'in', ((room: string) => {
      const target = originalIn(room);
      const originalDisconnect = target.disconnectSockets.bind(target);
      target.disconnectSockets = (close?: boolean) => {
        events.push('sockets-disconnected');
        disconnectedRooms.push({ room, close });
        return originalDisconnect(close);
      };
      return target;
    }) as any);

    const result = await resetPassword({ token: rawToken, newPassword: 'NewPassword@123' });
    assert.equal(result.success, true);
    assert.deepEqual(userUpdateData.tokenVersion, { increment: 1 });
    assert.deepEqual(events, ['tx-committed', 'sockets-disconnected']);
    assert.deepEqual(disconnectedRooms, [{ room: socketServer.userRoom(USER_ID), close: true }]);
  });

  test('changeMyPassword increments tokenVersion in tx and logout does NOT increment tokenVersion', async () => {
    const currentHash = await bcrypt.hash('OldPassword@123', 4);
    let userUpdateData: any;
    let logoutTouchedUser = false;
    const events: string[] = [];
    const disconnectedRooms: Array<{ room: string; close: boolean | undefined }> = [];

    const { server } = await createHttpServer();
    undo.push(() => {
      server.close();
    });
    const io = socketServer.initSocketServer(server, {
      findUserById: async (userId) => ({ id: userId, accountStatus: 'ACTIVE', tokenVersion: 0 }),
    });
    const originalIn = io.in.bind(io);
    stub(io, 'in', ((room: string) => {
      const target = originalIn(room);
      const originalDisconnect = target.disconnectSockets.bind(target);
      target.disconnectSockets = (close?: boolean) => {
        events.push('sockets-disconnected');
        disconnectedRooms.push({ room, close });
        return originalDisconnect(close);
      };
      return target;
    }) as any);

    stub(prisma.user, 'findUnique', async () => ({
      id: USER_ID,
      accountStatus: 'ACTIVE',
      passwordHash: currentHash,
    }) as any);
    stub(prisma, '$transaction', async (run: any) => {
      const res = await run(prisma);
      events.push('tx-committed');
      return res;
    });
    stub(prisma, '$queryRaw', async () => [{
      id: USER_ID,
      account_status: 'ACTIVE',
      password_hash: currentHash,
    }]);
    stub(prisma.user, 'update', async (args: any) => {
      userUpdateData = args.data;
      return { id: USER_ID } as any;
    });
    stub((prisma as any).refreshSession, 'updateMany', async () => ({ count: 1 }));
    stub((prisma as any).auditLog, 'create', async () => ({ id: 'audit-2' }));

    const changed = await changeMyPassword(USER_ID, {
      currentPassword: 'OldPassword@123',
      newPassword: 'BrandNewPassword@123',
      confirmNewPassword: 'BrandNewPassword@123',
    });
    assert.ok(changed.message);
    assert.deepEqual(userUpdateData.tokenVersion, { increment: 1 });
    assert.deepEqual(events, ['tx-committed', 'sockets-disconnected']);
    assert.deepEqual(disconnectedRooms, [{ room: socketServer.userRoom(USER_ID), close: true }]);

    // Logout must NOT update user or increment tokenVersion
    stub(prisma.user, 'update', async () => {
      logoutTouchedUser = true;
      return { id: USER_ID } as any;
    });
    stub((prisma as any).refreshSession, 'findUnique', async () => ({
      id: 'sess-1',
      familyId: 'fam-1',
    }));

    await logout('c'.repeat(43));
    assert.equal(logoutTouchedUser, false);
  });

  test('lockUser increments tokenVersion in tx and disconnects sockets after commit', async () => {
    const order: string[] = [];
    let updateData: any;

    stub(AdminRepository, 'runInTransaction', async (fn: any) => {
      const res = await fn(prisma);
      order.push('tx-committed');
      return res;
    });
    stub(AdminRepository, 'lockUserRowForUpdate', async () => {});
    stub(AdminRepository, 'findUserById', async () => ({
      id: USER_ID,
      fullName: 'Target User',
      email: 'target@example.com',
      phone: '0901234567',
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      avatarUrl: null,
      dateOfBirth: null,
      address: null,
      idCardNumber: null,
      idCardIssuedDate: null,
      idCardIssuedPlace: null,
      hasBadDebt: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    }));
    stub(prisma.user, 'update', async (args: any) => {
      updateData = args.data;
      order.push('user-updated');
      return {
        id: USER_ID,
        fullName: 'Target User',
        email: 'target@example.com',
        phone: '0901234567',
        role: 'TENANT',
        accountStatus: 'LOCKED',
        avatarUrl: null,
        dateOfBirth: null,
        address: null,
        idCardNumber: null,
        idCardIssuedDate: null,
        idCardIssuedPlace: null,
        hasBadDebt: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      } as any;
    });
    stub(AdminRepository, 'revokeActiveRefreshSessions', async () => 2);
    stub(AdminRepository, 'createAuditLog', async () => ({}) as any);
    stub(AdminRepository, 'createNotification', async () => ({}) as any);

    const disconnectedIds: string[] = [];
    const result = await AdminService.lockUser(
      USER_ID,
      { reason: 'Policy violation' },
      { id: ADMIN_ID, role: 'ADMIN', accountStatus: 'ACTIVE', fullName: 'Admin' },
      new Date(),
      (id) => {
        order.push('sockets-disconnected');
        disconnectedIds.push(id);
      },
    );

    assert.equal(result.user.accountStatus, 'LOCKED');
    assert.deepEqual(updateData.tokenVersion, { increment: 1 });
    assert.deepEqual(disconnectedIds, [USER_ID]);
    assert.deepEqual(order, ['user-updated', 'tx-committed', 'sockets-disconnected']);
  });

  test('login executes bcrypt.compare even when user does not exist', async () => {
    setJwtSecret();
    assert.equal(bcrypt.getRounds(DUMMY_BCRYPT_HASH), 12);
    let compareCalls = 0;
    stub(bcrypt, 'compare', async () => {
      compareCalls += 1;
      return false;
    });
    stub(prisma.user, 'findFirst', async () => null);

    await assert.rejects(
      () => login({ username: 'nobody@example.com', password: 'Password@123' }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 401 && err.code === 'INVALID_CREDENTIALS',
    );
    assert.equal(compareCalls, 1);
  });

  test('forgotPassword returns neutral 200 when emailSender rejects without leaking email or token', async () => {
    const errorLogs: string[] = [];
    let capturedResetUrl = '';
    const failingSender: EmailSender = {
      async sendPasswordResetEmail(params) {
        capturedResetUrl = params.resetUrl;
        throw new Error(`SMTP fail to=${params.to} url=${params.resetUrl}`);
      },
    };

    stub(console, 'error', (...args: unknown[]) => {
      errorLogs.push(args.map((a) => (typeof a === 'string' ? a : JSON.stringify(a))).join(' '));
    });
    stub(prisma.user, 'findUnique', async () => ({
      id: USER_ID,
      email: 'victim@example.com',
      fullName: 'Victim User',
      accountStatus: 'ACTIVE',
    }) as any);
    stub(prisma, '$transaction', async (run: any) => run(prisma));
    stub(prisma, '$queryRaw', async () => [{ id: USER_ID }]);
    stub((prisma as any).passwordResetToken, 'findFirst', async () => null);
    stub((prisma as any).passwordResetToken, 'updateMany', async () => ({ count: 0 }));
    stub((prisma as any).passwordResetToken, 'create', async (args: any) => ({
      id: 'tok-1',
      expiresAt: args.data.expiresAt,
    }));
    stub((prisma as any).passwordResetToken, 'deleteMany', async () => ({ count: 1 }));

    const result = await forgotPassword({ email: 'victim@example.com' }, failingSender);
    assert.deepEqual(result, FORGOT_PASSWORD_NEUTRAL_RESPONSE);

    const rawToken = new URL(capturedResetUrl).searchParams.get('token')!;
    const combined = errorLogs.join('\n');
    assert.ok(combined.includes('FORGOT_PASSWORD_EMAIL_FAILED'));
    assert.equal(combined.includes('victim@example.com'), false);
    assert.equal(combined.includes(rawToken), false);
  });

  test('Socket.IO rejects mismatched tokenVersion at handshake and shares rate-limit bucket per userId', async () => {
    setJwtSecret();
    const { server, url } = await createHttpServer();
    socketServer.initSocketServer(server, {
      findUserById: async (userId) => ({
        id: userId,
        accountStatus: 'ACTIVE',
        tokenVersion: 1,
      }),
      isConversationParticipant: async () => true,
      rateLimits: {
        join: { maxRequests: 2, windowMs: 10_000 },
        typing: { maxRequests: 2, windowMs: 10_000 },
        send: { maxRequests: 2, windowMs: 10_000 },
      },
    });

    // Stale token (tv=0 vs db tokenVersion=1) rejected at handshake
    const staleToken = signAccessToken(USER_ID, 'TENANT', 0);
    await assert.rejects(() => connectClient(url, staleToken), /UNAUTHORIZED/);

    // Two valid sockets (tv=1) for same userId share one join rate-limit bucket (max 2)
    const validToken = signAccessToken(USER_ID, 'TENANT', 1);
    const socket1 = await connectClient(url, validToken);
    const socket2 = await connectClient(url, validToken);
    try {
      const ack1 = await emitWithAck(socket1, SOCKET_EVENTS.CONVERSATION_JOIN, {
        conversationId: CONV_ID,
      });
      const ack2 = await emitWithAck(socket1, SOCKET_EVENTS.CONVERSATION_JOIN, {
        conversationId: CONV_ID,
      });
      const ack3 = await emitWithAck(socket2, SOCKET_EVENTS.CONVERSATION_JOIN, {
        conversationId: CONV_ID,
      });

      assert.equal(ack1.ok, true);
      assert.equal(ack2.ok, true);
      assert.equal(ack3.ok, false);
      assert.equal(ack3.error, 'RATE_LIMITED');
      assert.equal(ack3.statusCode, 429);
    } finally {
      socket1.close();
      socket2.close();
    }
  });
});
