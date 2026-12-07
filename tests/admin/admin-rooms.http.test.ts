import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, test } from 'node:test';
import express from 'express';
import { ApiError } from '../../src/common/errors/api-error';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { adminRouter } from '../../src/modules/admin/admin.routes';
import { AdminService } from '../../src/modules/admin/admin.service';
import type { AdminRoomDTO } from '../../src/modules/admin/admin.types';
import { signAccessToken } from '../../src/modules/auth/auth.security';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const ADMIN_ACTIVE = {
  id: '11111111-1111-4111-8111-111111111111',
  role: 'ADMIN',
  accountStatus: 'ACTIVE',
  fullName: 'Admin Active',
};

const TENANT_ACTIVE = {
  id: '33333333-3333-4333-8333-333333333333',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
  fullName: 'Tenant Active',
};

const ROOM_ID = '22222222-2222-4222-8222-222222222222';
const ALREADY_LOCKED_ROOM_ID = '44444444-4444-4444-8444-444444444444';
const NOT_FOUND_ROOM_ID = '55555555-5555-4555-8555-555555555555';

const SAMPLE_ROOM_DTO: AdminRoomDTO = {
  id: ROOM_ID,
  propertyId: '66666666-6666-4666-8666-666666666666',
  roomCode: 'P.101',
  occupancyStatus: 'VACANT',
  visibilityStatus: 'VISIBLE',
  isArchived: false,
  adminLocked: true,
  adminLockReason: 'Vi phạm quy định an toàn',
  adminLockedAt: '2026-02-10T09:00:00.000Z',
  createdAt: '2026-01-01T10:00:00.000Z',
};

const undoList: Array<() => void> = [];

afterEach(() => {
  while (undoList.length > 0) {
    undoList.pop()!();
  }
});

function stub<T extends Record<string, unknown>, K extends keyof T>(
  target: T,
  key: K,
  impl: T[K],
): void {
  const original = target[key];
  target[key] = impl;
  undoList.push(() => {
    target[key] = original;
  });
}

function stubAuthUsers(): void {
  const usersById = new Map([
    [ADMIN_ACTIVE.id, ADMIN_ACTIVE],
    [TENANT_ACTIVE.id, TENANT_ACTIVE],
  ]);

  stub(
    prisma.user as unknown as Record<string, unknown>,
    'findUnique',
    (async ({ where }: { where?: { id?: string } }) => {
      return (where?.id ? usersById.get(where.id) : undefined) ?? null;
    }) as unknown,
  );
}

function createTestApp() {
  const app = express();
  app.use(express.json());
  app.use(adminRouter);
  app.use(errorHandler);
  return app;
}

async function withServer<T>(work: (baseUrl: string) => Promise<T>): Promise<T> {
  const server = http.createServer(createTestApp());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address() as AddressInfo;
  try {
    return await work(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((err) => (err ? reject(err) : resolve())),
    );
  }
}

function bearer(userId: string): HeadersInit {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

describe('Admin Rooms HTTP API Tests', () => {
  test('PATCH /api/v1/admin/rooms/:roomId/lock returns 200, 400, 403, 404, 409', async () => {
    stubAuthUsers();
    stub(AdminService, 'lockRoom', async (roomId) => {
      if (roomId === NOT_FOUND_ROOM_ID) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng');
      }
      if (roomId === ALREADY_LOCKED_ROOM_ID) {
        throw new ApiError(409, 'ROOM_ALREADY_LOCKED', 'Phòng đã bị khóa');
      }
      return { room: SAMPLE_ROOM_DTO };
    });

    await withServer(async (baseUrl) => {
      const forbiddenRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(TENANT_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Valid reason length' }),
      });
      assert.equal(forbiddenRes.status, 403);

      const badRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'abc' }),
      });
      assert.equal(badRes.status, 400);

      const missingRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(missingRes.status, 400);

      const notFoundRes = await fetch(
        `${baseUrl}/api/v1/admin/rooms/${NOT_FOUND_ROOM_ID}/lock`,
        {
          method: 'PATCH',
          headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Valid reason length' }),
        },
      );
      assert.equal(notFoundRes.status, 404);

      const conflictRes = await fetch(
        `${baseUrl}/api/v1/admin/rooms/${ALREADY_LOCKED_ROOM_ID}/lock`,
        {
          method: 'PATCH',
          headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason: 'Valid reason length' }),
        },
      );
      assert.equal(conflictRes.status, 409);

      const okRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/lock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Vi phạm quy định an toàn' }),
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { room: AdminRoomDTO };
      assert.equal(okBody.room.adminLocked, true);
      assert.equal(okBody.room.visibilityStatus, 'VISIBLE');
    });
  });

  test('PATCH /api/v1/admin/rooms/:roomId/unlock returns 200, 403, 404, 409', async () => {
    stubAuthUsers();
    stub(AdminService, 'unlockRoom', async (roomId) => {
      if (roomId === NOT_FOUND_ROOM_ID) {
        throw new ApiError(404, 'NOT_FOUND', 'Không tìm thấy phòng');
      }
      if (roomId === ALREADY_LOCKED_ROOM_ID) {
        throw new ApiError(409, 'ROOM_NOT_LOCKED', 'Phòng chưa bị khóa');
      }
      return {
        room: {
          ...SAMPLE_ROOM_DTO,
          adminLocked: false,
          adminLockReason: null,
          adminLockedAt: null,
        },
      };
    });

    await withServer(async (baseUrl) => {
      const forbiddenRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/unlock`, {
        method: 'PATCH',
        headers: { ...bearer(TENANT_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(forbiddenRes.status, 403);

      const notFoundRes = await fetch(
        `${baseUrl}/api/v1/admin/rooms/${NOT_FOUND_ROOM_ID}/unlock`,
        {
          method: 'PATCH',
          headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      assert.equal(notFoundRes.status, 404);

      const conflictRes = await fetch(
        `${baseUrl}/api/v1/admin/rooms/${ALREADY_LOCKED_ROOM_ID}/unlock`,
        {
          method: 'PATCH',
          headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
          body: JSON.stringify({}),
        },
      );
      assert.equal(conflictRes.status, 409);

      const okRes = await fetch(`${baseUrl}/api/v1/admin/rooms/${ROOM_ID}/unlock`, {
        method: 'PATCH',
        headers: { ...bearer(ADMIN_ACTIVE.id), 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: 'Đã xử lý xong' }),
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { room: AdminRoomDTO };
      assert.equal(okBody.room.adminLocked, false);
      assert.equal(okBody.room.adminLockReason, null);
    });
  });
});
