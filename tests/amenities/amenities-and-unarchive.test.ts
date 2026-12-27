import assert from 'node:assert/strict';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, it } from 'node:test';
import { ApiError } from '../../src/common/errors/api-error';
import { prisma } from '../../src/infrastructure/database/prisma';
import { app } from '../../src/app';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { validateAmenityScopeQuery } from '../../src/modules/amenities/amenity.validation';
import { AmenityRepository } from '../../src/modules/amenities/amenity.repository';
import { PropertyRepository } from '../../src/modules/properties/property.repository';
import { PropertyService } from '../../src/modules/properties/property.service';

const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440201';
const OTHER_LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440202';
const PROPERTY_ID = '550e8400-e29b-41d4-a716-446655440210';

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

describe('GET /api/v1/amenities', () => {
  it('validateAmenityScopeQuery handles omitted, valid, and invalid scope values strictly', () => {
    assert.equal(validateAmenityScopeQuery({}), undefined);
    assert.equal(validateAmenityScopeQuery({ scope: '' }), undefined);
    assert.equal(validateAmenityScopeQuery({ scope: '   ' }), undefined);
    assert.equal(validateAmenityScopeQuery({ scope: ' PROPERTY ' }), 'PROPERTY');
    assert.equal(validateAmenityScopeQuery({ scope: 'ROOM' }), 'ROOM');
    assert.equal(validateAmenityScopeQuery({ scope: 'BOTH' }), 'BOTH');

    for (const bad of ['room', 'invalid', ['ROOM', 'PROPERTY'], 123]) {
      assert.throws(
        () => validateAmenityScopeQuery({ scope: bad }),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 400 &&
          err.code === 'VALIDATION_ERROR',
      );
    }
  });

  it('AmenityRepository.findManyByScope uses matching Prisma filters and deterministic ordering', async () => {
    const calls: Array<unknown> = [];
    stub(prisma.amenity, 'findMany', (async (args: unknown) => {
      calls.push(args);
      return [];
    }) as unknown as typeof prisma.amenity.findMany);

    await AmenityRepository.findManyByScope(undefined);
    await AmenityRepository.findManyByScope('PROPERTY');
    await AmenityRepository.findManyByScope('ROOM');
    await AmenityRepository.findManyByScope('BOTH');

    assert.deepEqual(calls, [
      {
        where: {},
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
      {
        where: { scope: { not: 'ROOM' } },
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
      {
        where: { scope: { not: 'PROPERTY' } },
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
      {
        where: { scope: 'BOTH' },
        select: { id: true, name: true, scope: true },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
      },
    ]);
  });

  it('serves GET /api/v1/amenities publicly with filtering and 400 on invalid scope', async () => {
    let seenScope: unknown = 'unset';
    stub(AmenityRepository, 'findManyByScope', async (scope) => {
      seenScope = scope;
      return [{ id: '550e8400-e29b-41d4-a716-446655440299', name: 'Wifi', scope: 'BOTH' }];
    });

    await withServer(async (baseUrl) => {
      const allRes = await fetch(`${baseUrl}/api/v1/amenities`);
      assert.equal(allRes.status, 200);
      assert.equal(seenScope, undefined);
      assert.deepEqual(await allRes.json(), {
        items: [{ id: '550e8400-e29b-41d4-a716-446655440299', name: 'Wifi', scope: 'BOTH' }],
      });

      const roomRes = await fetch(`${baseUrl}/api/v1/amenities?scope=ROOM`);
      assert.equal(roomRes.status, 200);
      assert.equal(seenScope, 'ROOM');

      const propertyRes = await fetch(`${baseUrl}/api/v1/amenities?scope=PROPERTY`);
      assert.equal(propertyRes.status, 200);
      assert.equal(seenScope, 'PROPERTY');

      const bothRes = await fetch(`${baseUrl}/api/v1/amenities?scope=BOTH`);
      assert.equal(bothRes.status, 200);
      assert.equal(seenScope, 'BOTH');

      const badRes = await fetch(`${baseUrl}/api/v1/amenities?scope=room`);
      assert.equal(badRes.status, 400);
      const badBody = (await badRes.json()) as { code?: string };
      assert.equal(badBody.code, 'VALIDATION_ERROR');

      const repeatedRes = await fetch(`${baseUrl}/api/v1/amenities?scope=ROOM&scope=PROPERTY`);
      assert.equal(repeatedRes.status, 400);
      const repeatedBody = (await repeatedRes.json()) as { code?: string };
      assert.equal(repeatedBody.code, 'VALIDATION_ERROR');
    });
  });
});

describe('PATCH /api/v1/landlord/properties/:propertyId/unarchive', () => {
  it('enforces anti-enumeration (404), ARCHIVED guard (409), and atomic updateMany race protection', async () => {
    stub(PropertyRepository, 'findPropertyStatusById', async () => null);
    await assert.rejects(
      () => PropertyService.unarchiveProperty(LANDLORD_ID, PROPERTY_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'PROPERTY_NOT_FOUND',
    );

    stub(PropertyRepository, 'findPropertyStatusById', async () => ({
      id: PROPERTY_ID,
      landlordId: OTHER_LANDLORD_ID,
      status: 'ARCHIVED',
    }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
    await assert.rejects(
      () => PropertyService.unarchiveProperty(LANDLORD_ID, PROPERTY_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 404 && err.code === 'PROPERTY_NOT_FOUND',
    );

    for (const nonArchivedStatus of ['ACTIVE', 'INACTIVE'] as const) {
      stub(PropertyRepository, 'findPropertyStatusById', async () => ({
        id: PROPERTY_ID,
        landlordId: LANDLORD_ID,
        status: nonArchivedStatus,
      }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
      await assert.rejects(
        () => PropertyService.unarchiveProperty(LANDLORD_ID, PROPERTY_ID),
        (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'CONFLICT',
      );
    }

    // Simulate concurrent transition winning between read and conditional updateMany
    stub(PropertyRepository, 'findPropertyStatusById', async () => ({
      id: PROPERTY_ID,
      landlordId: LANDLORD_ID,
      status: 'ARCHIVED',
    }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
    stub(PropertyRepository, 'unarchiveProperty', async () => ({ count: 0 }));
    await assert.rejects(
      () => PropertyService.unarchiveProperty(LANDLORD_ID, PROPERTY_ID),
      (err: unknown) => err instanceof ApiError && err.statusCode === 409 && err.code === 'CONFLICT',
    );
  });

  it('PropertyRepository.unarchiveProperty uses conditional updateMany scoped to landlordId and ARCHIVED', async () => {
    const calls: Array<unknown> = [];
    stub(prisma.property, 'updateMany', (async (args: unknown) => {
      calls.push(args);
      return { count: 1 };
    }) as unknown as typeof prisma.property.updateMany);

    const res = await PropertyRepository.unarchiveProperty(PROPERTY_ID, LANDLORD_ID);
    assert.deepEqual(res, { count: 1 });
    assert.deepEqual(calls, [
      {
        where: { id: PROPERTY_ID, landlordId: LANDLORD_ID, status: 'ARCHIVED' },
        data: { status: 'ACTIVE' },
      },
    ]);
  });

  it('enforces HTTP 401/403/400/404/409 and restores ACTIVE (200)', async () => {
    const prevSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'test-secret-for-amenities-and-unarchive-123456';
    undo.push(() => {
      if (prevSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prevSecret;
    });

    let authRole: 'LANDLORD' | 'TENANT' = 'TENANT';
    stub(prisma.user, 'findUnique', (async () => ({
      id: LANDLORD_ID,
      role: authRole,
      accountStatus: 'ACTIVE',
    })) as unknown as typeof prisma.user.findUnique);

    const token = signAccessToken(LANDLORD_ID);

    await withServer(async (baseUrl) => {
      const unauthRes = await fetch(`${baseUrl}/api/v1/landlord/properties/${PROPERTY_ID}/unarchive`, {
        method: 'PATCH',
      });
      assert.equal(unauthRes.status, 401);

      const forbiddenRes = await fetch(`${baseUrl}/api/v1/landlord/properties/${PROPERTY_ID}/unarchive`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(forbiddenRes.status, 403);

      authRole = 'LANDLORD';

      const badIdRes = await fetch(`${baseUrl}/api/v1/landlord/properties/not-a-uuid/unarchive`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(badIdRes.status, 400);
      const badIdBody = (await badIdRes.json()) as { code?: string };
      assert.equal(badIdBody.code, 'VALIDATION_ERROR');

      stub(PropertyRepository, 'findPropertyStatusById', async () => ({
        id: PROPERTY_ID,
        landlordId: OTHER_LANDLORD_ID,
        status: 'ARCHIVED',
      }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
      const notFoundRes = await fetch(`${baseUrl}/api/v1/landlord/properties/${PROPERTY_ID}/unarchive`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(notFoundRes.status, 404);

      stub(PropertyRepository, 'findPropertyStatusById', async () => ({
        id: PROPERTY_ID,
        landlordId: LANDLORD_ID,
        status: 'ACTIVE',
      }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
      const conflictRes = await fetch(`${baseUrl}/api/v1/landlord/properties/${PROPERTY_ID}/unarchive`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(conflictRes.status, 409);

      let restoredArgs: [string, string] | null = null;
      stub(PropertyRepository, 'findPropertyStatusById', async () => ({
        id: PROPERTY_ID,
        landlordId: LANDLORD_ID,
        status: 'ARCHIVED',
      }) as Awaited<ReturnType<typeof PropertyRepository.findPropertyStatusById>>);
      stub(PropertyRepository, 'unarchiveProperty', async (id: string, landlordId: string) => {
        restoredArgs = [id, landlordId];
        return { count: 1 };
      });

      const res = await fetch(`${baseUrl}/api/v1/landlord/properties/${PROPERTY_ID}/unarchive`, {
        method: 'PATCH',
        headers: { Authorization: `Bearer ${token}` },
      });
      assert.equal(res.status, 200);
      assert.deepEqual(restoredArgs, [PROPERTY_ID, LANDLORD_ID]);
      const body = (await res.json()) as { success?: boolean };
      assert.equal(body.success, true);
    });
  });
});
