import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { after, before, describe, test } from 'node:test';

import { io as ioClient, type Socket as ClientSocket } from 'socket.io-client';

import {
  CONVERSATION_CATEGORY,
  CONVERSATION_RELATED_TYPE,
  SOCKET_EVENTS,
} from '../../src/common/constants/chat.constants';
import { NOTIFICATION_CATEGORY } from '../../src/common/constants/phase3-status';
import {
  createNotification,
  createNotificationsBatch,
} from '../../src/common/utils/notification.util';
import { prisma } from '../../src/infrastructure/database/prisma';
import {
  closeSocketServer,
  defaultFindUserById,
  defaultIsConversationParticipant,
  initSocketServer,
} from '../../src/infrastructure/socket/socket.server';
import { signAccessToken } from '../../src/modules/auth/auth.security';

const TEST_JWT_SECRET = 'test-jwt-secret-for-socket-live-db-32chars!';
const RUN_TAG = `sockdb_${crypto.randomBytes(4).toString('hex')}`;

export function shouldRunSocketDbIntegrationTests(env: NodeJS.ProcessEnv = process.env): boolean {
  const testDatabaseUrl = env.RENTMATE_SOCKET_TEST_DATABASE_URL?.trim();
  return (
    Boolean(testDatabaseUrl) &&
    env.DATABASE_URL === testDatabaseUrl &&
    !/rentmate_dev/i.test(testDatabaseUrl ?? '')
  );
}

const isIsolatedTestDb = shouldRunSocketDbIntegrationTests();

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

describe('Socket DB integration test guard', () => {
  test('only runs against an explicit isolated non-dev database URL matching DATABASE_URL', () => {
    assert.equal(shouldRunSocketDbIntegrationTests({}), false);
    assert.equal(
      shouldRunSocketDbIntegrationTests({
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5433/rentmate_test?schema=public',
        RENTMATE_SOCKET_TEST_DATABASE_URL:
          'postgresql://postgres:postgres@127.0.0.1:5433/other_db?schema=public',
      }),
      false,
    );
    assert.equal(
      shouldRunSocketDbIntegrationTests({
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/rentmate_dev?schema=public',
        RENTMATE_SOCKET_TEST_DATABASE_URL:
          'postgresql://postgres:postgres@127.0.0.1:5432/rentmate_dev?schema=public',
      }),
      false,
    );
    assert.equal(
      shouldRunSocketDbIntegrationTests({
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5432/RENTMATE_DEV?schema=public',
        RENTMATE_SOCKET_TEST_DATABASE_URL:
          'postgresql://postgres:postgres@127.0.0.1:5432/RENTMATE_DEV?schema=public',
      }),
      false,
    );
    assert.equal(
      shouldRunSocketDbIntegrationTests({
        DATABASE_URL: 'postgresql://postgres:postgres@127.0.0.1:5433/rentmate_test?schema=public',
        RENTMATE_SOCKET_TEST_DATABASE_URL:
          'postgresql://postgres:postgres@127.0.0.1:5433/rentmate_test?schema=public',
      }),
      true,
    );
  });
});

describe(
  'Socket.IO & Transaction Outbox Live PostgreSQL Integration (BE-P5-05)',
  { skip: !isIsolatedTestDb },
  () => {
  const previousJwtSecret = process.env.JWT_SECRET;
  const createdUserIds: string[] = [];
  const createdConversationIds: string[] = [];

  let httpServer: HttpServer | null = null;
  let serverUrl = '';
  let activeUserId = '';
  let softDeletedUserId = '';
  let lockedUserId = '';
  let conversationId = '';
  let client: ClientSocket | null = null;

  before(async () => {
    process.env.JWT_SECRET = TEST_JWT_SECRET;

    const passwordHash = '$2b$10$testHashPlaceholderForSocketDbIntegrationOnly';

    const activeUser = await prisma.user.create({
      data: {
        email: `${RUN_TAG}_active@rentmate.test`,
        passwordHash,
        fullName: 'Active Socket User',
        phone: '0901000111',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    activeUserId = activeUser.id;
    createdUserIds.push(activeUser.id);

    const deletedUser = await prisma.user.create({
      data: {
        email: `${RUN_TAG}_deleted@rentmate.test`,
        passwordHash,
        fullName: 'Soft Deleted Participant',
        phone: '0901000222',
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    softDeletedUserId = deletedUser.id;
    createdUserIds.push(deletedUser.id);

    const lockedUser = await prisma.user.create({
      data: {
        email: `${RUN_TAG}_locked@rentmate.test`,
        passwordHash,
        fullName: 'Locked Socket User',
        phone: '0901000333',
        role: 'TENANT',
        accountStatus: 'LOCKED',
      },
    });
    lockedUserId = lockedUser.id;
    createdUserIds.push(lockedUser.id);

    const conv = await prisma.conversation.create({
      data: {
        category: CONVERSATION_CATEGORY.ROOMMATE,
        relatedType: CONVERSATION_RELATED_TYPE.ROOMMATE_CONNECTION,
        relatedId: crypto.randomUUID(),
        title: `Socket DB Test ${RUN_TAG}`,
        participants: {
          create: [
            { userId: activeUserId, deletedAt: null },
            { userId: softDeletedUserId, deletedAt: new Date() },
          ],
        },
      },
    });
    conversationId = conv.id;
    createdConversationIds.push(conv.id);

    httpServer = createServer();
    initSocketServer(httpServer);
    await new Promise<void>((resolve) => {
      httpServer!.listen(0, '127.0.0.1', () => resolve());
    });
    const addr = httpServer.address() as AddressInfo;
    serverUrl = `http://127.0.0.1:${addr.port}`;

    client = await connectClient(serverUrl, signAccessToken(activeUserId));
  });

  after(async () => {
    if (client) {
      client.disconnect();
      client.close();
      client = null;
    }

    await closeSocketServer();
    httpServer = null;

    if (createdUserIds.length > 0) {
      await prisma.notification.deleteMany({
        where: { recipientId: { in: createdUserIds } },
      });
    }
    if (createdConversationIds.length > 0) {
      await prisma.conversation.deleteMany({
        where: { id: { in: createdConversationIds } },
      });
    }
    if (createdUserIds.length > 0) {
      await prisma.user.deleteMany({
        where: { id: { in: createdUserIds } },
      });
    }

    await prisma.$disconnect();

    if (previousJwtSecret === undefined) {
      delete process.env.JWT_SECRET;
    } else {
      process.env.JWT_SECRET = previousJwtSecret;
    }
  });

  test('defaultFindUserById trả đúng ACTIVE, LOCKED và null', async () => {
    const active = await defaultFindUserById(activeUserId);
    assert.deepEqual(active, { id: activeUserId, accountStatus: 'ACTIVE' });

    const locked = await defaultFindUserById(lockedUserId);
    assert.deepEqual(locked, { id: lockedUserId, accountStatus: 'LOCKED' });

    const missing = await defaultFindUserById(crypto.randomUUID());
    assert.equal(missing, null);
  });

  test('defaultIsConversationParticipant từ chối thành viên đã soft-delete (deletedAt !== null)', async () => {
    assert.equal(await defaultIsConversationParticipant(conversationId, activeUserId), true);
    assert.equal(await defaultIsConversationParticipant(conversationId, softDeletedUserId), false);
    assert.equal(await defaultIsConversationParticipant(conversationId, lockedUserId), false);
  });

  test('prisma.$transaction commit phát notification:new và rollback phát 0 notification:new', async () => {
    assert.ok(client);
    const received: Array<Record<string, unknown>> = [];
    const onNotif = (payload: Record<string, unknown>) => {
      received.push(payload);
    };
    client.on(SOCKET_EVENTS.NOTIFICATION_NEW, onNotif);

    try {
      // 1. Rolled-back transaction MUST emit ZERO notification:new
      await assert.rejects(
        () =>
          prisma.$transaction(async (tx) => {
            await createNotification(tx, {
              recipientId: activeUserId,
              title: 'Should rollback',
              eventType: 'ROOMMATE_GROUP_INVITED',
            });
            throw new Error('FORCE_ROLLBACK');
          }),
        /FORCE_ROLLBACK/,
      );

      await new Promise((resolve) => setTimeout(resolve, 150));
      assert.equal(received.length, 0);

      // 2. Committed transaction MUST emit notification:new
      const commitNotifPromise = waitForEvent<Record<string, unknown>>(
        client,
        SOCKET_EVENTS.NOTIFICATION_NEW,
      );
      const created = await prisma.$transaction(async (tx) => {
        return createNotification(tx, {
          recipientId: activeUserId,
          title: 'Committed notification',
          eventType: 'ROOMMATE_GROUP_INVITED',
          payload: { relatedEntityId: conversationId },
        });
      });

      const commitNotif = await commitNotifPromise;
      assert.equal(commitNotif.id, created.id);
      assert.equal(commitNotif.title, 'Committed notification');
      assert.equal(commitNotif.category, NOTIFICATION_CATEGORY.ROOMMATE);
      assert.deepEqual(commitNotif.payload, { relatedEntityId: conversationId });

      // 3. Committed batch with payload: null MUST emit real id, createdAt and payload: null
      const batchNotifPromise = waitForEvent<Record<string, unknown>>(
        client,
        SOCKET_EVENTS.NOTIFICATION_NEW,
      );
      const batchResult = await prisma.$transaction(async (tx) => {
        return createNotificationsBatch(tx, [
          {
            recipientId: activeUserId,
            title: 'Committed batch null payload',
            eventType: 'ROOMMATE_GROUP_JOINED',
            payload: null,
          },
        ]);
      });

      assert.deepEqual(batchResult, { count: 1 });
      const batchNotif = await batchNotifPromise;
      assert.equal(typeof batchNotif.id, 'string');
      assert.ok((batchNotif.id as string).length > 0);
      assert.equal(typeof batchNotif.createdAt, 'string');
      assert.equal(batchNotif.title, 'Committed batch null payload');
      assert.equal(batchNotif.payload, null);
    } finally {
      client.off(SOCKET_EVENTS.NOTIFICATION_NEW, onNotif);
    }
  });
});
