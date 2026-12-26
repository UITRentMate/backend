import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { Prisma } from '@prisma/client';

import { ApiError } from '../../src/common/errors/api-error';
import { CONTRACT_STATUS, PHASE3_TIME_LIMITS_MS } from '../../src/common/constants/phase3-status';
import { prisma } from '../../src/infrastructure/database/prisma';
import { app } from '../../src/app';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { mapToContract } from '../../src/modules/contracts/contract.mapper';
import { validateListContractsQuery } from '../../src/modules/contracts/contract.validation';

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440401';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440402';
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440410';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440420';
const PROP_ID = '550e8400-e29b-41d4-a716-446655440430';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length > 0) {
    undo.pop()!();
  }
});

function stub<T extends object, K extends keyof T>(target: T, key: K, impl: T[K]) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

function stubJwtSecret() {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-for-deposit-reminder-123456789';
  undo.push(() => {
    if (prevSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = prevSecret;
  });
}

async function withServer(run: (baseUrl: string) => Promise<void>) {
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const addr = server.address() as AddressInfo;
    await run(`http://127.0.0.1:${addr.port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe('GET /api/v1/contracts search & additive enrichment', () => {
  it('validates optional search query param (trimmed, max 100 chars)', () => {
    assert.equal(validateListContractsQuery({ search: '  P.101  ' }).search, 'P.101');
    assert.equal(validateListContractsQuery({ search: '   ' }).search, undefined);
    assert.throws(
      () => validateListContractsQuery({ search: 'a'.repeat(101) }),
      (err: unknown) => err instanceof ApiError && err.statusCode === 400 && err.code === 'VALIDATION_ERROR',
    );
  });

  it('mapToContract includes room and tenant when present and handles bare rows safely', () => {
    const base = {
      id: CONTRACT_ID,
      roomId: ROOM_ID,
      tenantId: TENANT_ID,
      rentalRequestId: null,
      startDate: new Date('2026-12-01'),
      endDate: new Date('2027-06-01'),
      status: CONTRACT_STATUS.AWAITING_DEPOSIT,
      rentSnapshot: new Prisma.Decimal('3500000'),
      depositSnapshot: new Prisma.Decimal('3500000'),
      electricityRate: new Prisma.Decimal('3500'),
      waterRate: new Prisma.Decimal('20000'),
      holdExpiresAt: null,
      depositDeadlineAt: new Date('2026-12-28T00:00:00.000Z'),
      cancellationReason: null,
      contractServiceFees: [],
    };
    const bare = mapToContract(base as Parameters<typeof mapToContract>[0]);
    assert.equal(bare.id, CONTRACT_ID);
    assert.equal('room' in bare, false);

    const enriched = mapToContract({
      ...base,
      room: { id: ROOM_ID, roomCode: 'P.101', property: { id: PROP_ID, name: 'Khu Xanh' } },
      tenant: { id: TENANT_ID, fullName: 'Nguyễn Văn A', avatarUrl: null },
    } as Parameters<typeof mapToContract>[0]);
    assert.deepEqual((enriched as { room?: unknown }).room, {
      id: ROOM_ID,
      roomCode: 'P.101',
      property: { id: PROP_ID, name: 'Khu Xanh' },
    });
    assert.deepEqual((enriched as { tenant?: unknown }).tenant, {
      id: TENANT_ID,
      fullName: 'Nguyễn Văn A',
      avatarUrl: null,
    });
  });

  it('passes case-insensitive OR search filter in AND without overwriting TENANT scope', async () => {
    stubJwtSecret();
    let role: 'LANDLORD' | 'TENANT' = 'LANDLORD';
    stub(prisma.user, 'findUnique', (async () => ({
      id: role === 'LANDLORD' ? LANDLORD_ID : TENANT_ID,
      role,
      accountStatus: 'ACTIVE',
    })) as unknown as typeof prisma.user.findUnique);

    let capturedWhere: Record<string, unknown> | undefined;
    stub(prisma.contract, 'findMany', (async (args: { where: Record<string, unknown> }) => {
      capturedWhere = args.where;
      return [];
    }) as unknown as typeof prisma.contract.findMany);
    stub(prisma.contract, 'count', (async () => 0) as unknown as typeof prisma.contract.count);

    const landlordToken = signAccessToken(LANDLORD_ID);
    const tenantToken = signAccessToken(TENANT_ID);
    await withServer(async (baseUrl) => {
      const landlordRes = await fetch(`${baseUrl}/api/v1/contracts?search=P.101`, {
        headers: { Authorization: `Bearer ${landlordToken}` },
      });
      assert.equal(landlordRes.status, 200);
      const lAnd = capturedWhere!.AND as Array<Record<string, unknown>>;
      assert.ok(lAnd.some((item) => Array.isArray(item.OR) && (item.OR as unknown[]).length === 3));

      role = 'TENANT';
      const tenantRes = await fetch(`${baseUrl}/api/v1/contracts?search=P.101`, {
        headers: { Authorization: `Bearer ${tenantToken}` },
      });
      assert.equal(tenantRes.status, 200);
      const tAnd = capturedWhere!.AND as Array<Record<string, unknown>>;
      // Tenant scope OR (2 branches) and search OR (3 branches) stay isolated in AND
      assert.ok(tAnd.some((item) => Array.isArray(item.OR) && (item.OR as unknown[]).length === 2));
      assert.ok(tAnd.some((item) => Array.isArray(item.OR) && (item.OR as unknown[]).length === 3));
    });
  });
});

describe('POST /api/v1/contracts/:contractId/deposit-reminder', () => {
  it('enforces auth, role, status guard, overdue expiry, cooldown (429 + Retry-After), and sends reminder (200)', async () => {
    stubJwtSecret();
    let role: 'TENANT' | 'LANDLORD' = 'TENANT';
    stub(prisma.user, 'findUnique', (async () => ({
      id: role === 'LANDLORD' ? LANDLORD_ID : TENANT_ID,
      role,
      accountStatus: 'ACTIVE',
    })) as unknown as typeof prisma.user.findUnique);

    let mockContract: Record<string, unknown> | null = null;
    let mockRoomRow: { roomId: string } | null = { roomId: ROOM_ID };
    let mockLatestReminder: { createdAt: Date } | null = null;
    let createdNotif: { data?: { eventType?: string; recipientId?: string } } | null = null;
    let closedHoldStatus = '';

    stub(prisma, '$transaction', (async (fn: (tx: unknown) => Promise<unknown>) => fn({
      $queryRaw: async () => [{ id: 'locked' }],
      contract: {
        findFirst: async () => mockRoomRow,
        findUnique: async () => mockContract,
        update: async (args: { data: { status: string } }) => {
          closedHoldStatus = args.data.status;
          return {
            ...(mockContract ?? {}),
            status: args.data.status,
            rentSnapshot: new Prisma.Decimal('3500000'),
            depositSnapshot: new Prisma.Decimal('3500000'),
            electricityRate: new Prisma.Decimal('3500'),
            waterRate: new Prisma.Decimal('20000'),
            contractServiceFees: [],
          };
        },
      },
      room: { updateMany: async () => ({ count: 1 }) },
      rentalRequest: { findUnique: async () => null },
      auditLog: { create: async () => ({}) },
      notification: {
        findFirst: async () => mockLatestReminder,
        create: async (args: { data?: { eventType?: string; recipientId?: string } }) => {
          createdNotif = args;
          return { id: 'notif-1', ...args.data, createdAt: new Date(), isRead: false };
        },
        createMany: async () => ({ count: 1 }),
      },
    })) as unknown as typeof prisma.$transaction);

    const token = signAccessToken(LANDLORD_ID);

    await withServer(async (baseUrl) => {
      const unauth = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, { method: 'POST' });
      assert.equal(unauth.status, 401);

      const forbidden = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(forbidden.status, 403);

      role = 'LANDLORD';

      const badUuid = await fetch(`${baseUrl}/api/v1/contracts/bad/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(badUuid.status, 400);

      mockRoomRow = null;
      const notFound = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(notFound.status, 404);

      mockRoomRow = { roomId: ROOM_ID };
      mockContract = {
        id: CONTRACT_ID,
        roomId: ROOM_ID,
        tenantId: TENANT_ID,
        rentalRequestId: null,
        status: CONTRACT_STATUS.DRAFT,
        holdExpiresAt: new Date(Date.now() + 24 * 3600_000),
        depositDeadlineAt: null,
        contractServiceFees: [],
        handoverRecord: null,
        depositReceipts: [],
        tenant: { accountStatus: 'ACTIVE' },
        room: {
          roomCode: 'P.101',
          occupancyStatus: 'HELD',
          isArchived: false,
          adminLocked: false,
          property: { landlordId: LANDLORD_ID, name: 'Khu Xanh', status: 'ACTIVE' },
        },
      };
      const wrongStatus = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(wrongStatus.status, 409);

      // Overdue AWAITING_DEPOSIT closes hold as EXPIRED and returns 409 instead of sending stale reminder
      mockContract = {
        ...mockContract,
        status: CONTRACT_STATUS.AWAITING_DEPOSIT,
        depositDeadlineAt: new Date(Date.now() - 60_000),
      };
      const expiredRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(expiredRes.status, 409);
      assert.equal(closedHoldStatus, CONTRACT_STATUS.EXPIRED);

      // Active AWAITING_DEPOSIT with recent reminder -> 429 + Retry-After
      mockContract = {
        ...mockContract,
        status: CONTRACT_STATUS.AWAITING_DEPOSIT,
        depositDeadlineAt: new Date(Date.now() + 24 * 3600_000),
      };
      mockLatestReminder = { createdAt: new Date(Date.now() - 10 * 60_000) };

      const rateLimited = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(rateLimited.status, 429);
      const retryAfter = Number(rateLimited.headers.get('retry-after'));
      assert.ok(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= PHASE3_TIME_LIMITS_MS.DEPOSIT_REMINDER_COOLDOWN_MS / 1000);
      const rlBody = (await rateLimited.json()) as { code?: string };
      assert.equal(rlBody.code, 'RATE_LIMITED');

      // Cooldown expired / never sent -> 200
      mockLatestReminder = null;
      const okRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/deposit-reminder`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(okRes.status, 200);
      const okBody = (await okRes.json()) as { contractId: string; sentAt: string; nextAllowedAt: string };
      assert.equal(okBody.contractId, CONTRACT_ID);
      assert.ok(okBody.sentAt && okBody.nextAllowedAt);
      assert.equal(createdNotif?.data?.eventType, 'DEPOSIT_REMINDER');
      assert.equal(createdNotif?.data?.recipientId, TENANT_ID);
    });
  });
});
