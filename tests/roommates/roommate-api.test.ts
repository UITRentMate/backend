import assert from 'node:assert/strict';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';
import { Prisma } from '@prisma/client';
import express from 'express';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { roommateRouter } from '../../src/modules/roommates';

process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

const tenantUser = {
  id: '550e8400-e29b-41d4-a716-446655440001',
  fullName: 'Nguyễn Văn An',
  role: 'TENANT',
  accountStatus: 'ACTIVE',
};

const landlordUser = {
  id: '550e8400-e29b-41d4-a716-446655440002',
  fullName: 'Trần Chủ Trọ',
  role: 'LANDLORD',
  accountStatus: 'ACTIVE',
};

const lockedTenantUser = {
  id: '550e8400-e29b-41d4-a716-446655440003',
  fullName: 'Tài khoản Bị Khóa',
  role: 'TENANT',
  accountStatus: 'LOCKED',
};

const myProfileId = '550e8400-e29b-41d4-a716-446655440101';
const targetProfileId = '550e8400-e29b-41d4-a716-446655440102';
const targetUserId = '550e8400-e29b-41d4-a716-446655440012';

function makeProfileRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: myProfileId,
    userId: tenantUser.id,
    gender: 'MALE',
    preferredGender: 'ANY',
    districtKeyword: 'Thủ Đức, Quận 9',
    maxBudget: new Prisma.Decimal(4_000_000),
    sleepSchedule: 'EARLY',
    smoking: false,
    hasPets: false,
    cookingFrequency: 'OCCASIONALLY',
    noiseLevel: 'QUIET',
    university: 'Đại học CNTT - ĐHQG TP.HCM',
    major: 'Kỹ thuật Phần mềm',
    hometown: 'Đà Nẵng',
    bio: 'Gọn gàng',
    status: 'SEARCHING',
    createdAt: new Date('2026-12-14T00:00:00.000Z'),
    updatedAt: new Date('2026-12-14T01:00:00.000Z'),
    user: {
      id: tenantUser.id,
      fullName: tenantUser.fullName,
      phone: '0901111111',
      avatarUrl: null,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
    },
    ...overrides,
  };
}

async function withApi<T>(run: (baseUrl: string) => Promise<T>): Promise<T> {
  const app = express();
  app.use(express.json());
  app.use(roommateRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address() as AddressInfo;
  try {
    return await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  }
}

function auth(userId: string): HeadersInit {
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

test('All 6 roommate endpoints return 401 UNAUTHORIZED when token is missing', async () => {
  await withApi(async (baseUrl) => {
    const endpoints: Array<{ method: string; path: string }> = [
      { method: 'PUT', path: '/api/v1/roommate-profiles/me' },
      { method: 'GET', path: '/api/v1/roommate-profiles/me' },
      { method: 'PATCH', path: '/api/v1/roommate-profiles/me/visibility' },
      { method: 'GET', path: '/api/v1/roommate-matches/candidates' },
      { method: 'GET', path: `/api/v1/roommate-matches/${targetProfileId}` },
      { method: 'GET', path: `/api/v1/roommate-matches/${targetProfileId}/compatibility` },
    ];

    for (const ep of endpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      const body = (await res.json()) as Record<string, unknown>;
      assert.equal(res.status, 401, `${ep.method} ${ep.path}`);
      assert.equal(body.code, 'UNAUTHORIZED');
    }
  });
});

test('Non-TENANT receives 403 FORBIDDEN and LOCKED TENANT receives 403 ACCOUNT_LOCKED', async () => {
  await withApi(async (baseUrl) => {
    stub(prisma.user, 'findUnique', async ({ where }: any) => {
      if (where.id === landlordUser.id) return landlordUser;
      if (where.id === lockedTenantUser.id) return lockedTenantUser;
      return null;
    });

    const forbiddenRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
      headers: auth(landlordUser.id),
    });
    const forbiddenBody = (await forbiddenRes.json()) as Record<string, unknown>;
    assert.equal(forbiddenRes.status, 403);
    assert.equal(forbiddenBody.code, 'FORBIDDEN');

    const lockedRes = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates`, {
      headers: auth(lockedTenantUser.id),
    });
    const lockedBody = (await lockedRes.json()) as Record<string, unknown>;
    assert.equal(lockedRes.status, 403);
    assert.equal(lockedBody.code, 'ACCOUNT_LOCKED');
  });
});

test('GET /me returns 404 ROOMMATE_PROFILE_NOT_FOUND and dependent endpoints return 422 ROOMMATE_PROFILE_REQUIRED when profile missing', async () => {
  await withApi(async (baseUrl) => {
    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async () => null);

    const meRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
      headers: auth(tenantUser.id),
    });
    const meBody = (await meRes.json()) as Record<string, unknown>;
    assert.equal(meRes.status, 404);
    assert.equal(meBody.code, 'ROOMMATE_PROFILE_NOT_FOUND');

    const visRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me/visibility`, {
      method: 'PATCH',
      headers: { ...auth(tenantUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'PAUSED' }),
    });
    assert.equal(visRes.status, 422);
    assert.equal(((await visRes.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_REQUIRED');

    const candRes = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(candRes.status, 422);
    assert.equal(((await candRes.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_REQUIRED');

    const detailRes = await fetch(`${baseUrl}/api/v1/roommate-matches/${targetProfileId}`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(detailRes.status, 422);
    assert.equal(((await detailRes.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_REQUIRED');

    const compatRes = await fetch(
      `${baseUrl}/api/v1/roommate-matches/${targetProfileId}/compatibility`,
      { headers: auth(tenantUser.id) },
    );
    assert.equal(compatRes.status, 422);
    assert.equal(((await compatRes.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_REQUIRED');
  });
});

test('Validation rejects invalid UUID param and strict unknown fields with 400 VALIDATION_ERROR', async () => {
  await withApi(async (baseUrl) => {
    stub(prisma.user, 'findUnique', async () => tenantUser);

    const badUuidRes = await fetch(`${baseUrl}/api/v1/roommate-matches/not-a-uuid`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(badUuidRes.status, 400);
    assert.equal(((await badUuidRes.json()) as Record<string, unknown>).code, 'VALIDATION_ERROR');

    const strictPutRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
      method: 'PUT',
      headers: { ...auth(tenantUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({
        gender: 'MALE',
        preferredGender: 'ANY',
        districtKeyword: 'Thủ Đức',
        maxBudget: 3_000_000,
        sleepSchedule: 'EARLY',
        smoking: false,
        hasPets: false,
        cookingFrequency: 'OCCASIONALLY',
        noiseLevel: 'QUIET',
        userId: 'injected',
      }),
    });
    assert.equal(strictPutRes.status, 400);
    assert.equal(((await strictPutRes.json()) as Record<string, unknown>).code, 'VALIDATION_ERROR');
  });
});

test('Caller with PAUSED profile can list candidates and view detail/compatibility; Anti-IDOR returns 404 when blocked', async () => {
  await withApi(async (baseUrl) => {
    const myPausedProfile = makeProfileRecord({ status: 'PAUSED' });
    const targetSearching = makeProfileRecord({
      id: targetProfileId,
      userId: targetUserId,
      status: 'SEARCHING',
      user: {
        id: targetUserId,
        fullName: 'Trần Minh Quân',
        phone: '0902222222',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const targetPaused = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440103',
      userId: '550e8400-e29b-41d4-a716-446655440013',
      status: 'PAUSED',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440013',
        fullName: 'Người Đang Tạm Ẩn',
        phone: '0903333333',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async ({ where }: any) => {
      if (where.userId === tenantUser.id) return myPausedProfile;
      if (where.id === targetProfileId) return targetSearching;
      if (where.id === targetPaused.id) return targetPaused;
      if (where.id === myProfileId) return myPausedProfile;
      return null;
    });
    stub(prisma.roommateProfile, 'findMany', async () => [targetSearching]);
    stub(prisma.roommateConnection, 'findFirst', async () => null);
    stub(prisma.roommateGroupMember, 'findFirst', async () => null);

    // Caller PAUSED can list candidates
    const listRes = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(listRes.status, 200);
    const listBody = (await listRes.json()) as any;
    assert.equal(listBody.items.length, 1);
    assert.equal(listBody.items[0].displayName, 'Trần Minh Quân');
    assert.equal(listBody.items[0].phone, null);
    assert.equal(listBody.items[0].email, null);
    assert.equal(listBody.items[0].isPhoneUnlocked, false);

    // Caller PAUSED can view target detail (phone masked)
    const detailRes = await fetch(`${baseUrl}/api/v1/roommate-matches/${targetProfileId}`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(detailRes.status, 200);
    const detailBody = (await detailRes.json()) as any;
    assert.equal(detailBody.phone, null);
    assert.equal(detailBody.email, null);
    assert.equal(detailBody.isPhoneUnlocked, false);
    assert.equal(detailBody.factors.length, 7);

    // Anti-IDOR: self -> 404
    const selfRes = await fetch(`${baseUrl}/api/v1/roommate-matches/${myProfileId}`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(selfRes.status, 404);
    assert.equal(((await selfRes.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');

    // Anti-IDOR: paused target without connection -> 404
    const pausedRes = await fetch(`${baseUrl}/api/v1/roommate-matches/${targetPaused.id}`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(pausedRes.status, 404);
    assert.equal(((await pausedRes.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');
  });
});

test('ADMIN receives 403 FORBIDDEN and INACTIVE TENANT receives 403 ACCOUNT_LOCKED', async () => {
  const adminUser = {
    id: '550e8400-e29b-41d4-a716-446655440004',
    fullName: 'Quản Trị Viên',
    role: 'ADMIN',
    accountStatus: 'ACTIVE',
  };
  const inactiveTenantUser = {
    id: '550e8400-e29b-41d4-a716-446655440005',
    fullName: 'Người Thuê Chưa Kích Hoạt',
    role: 'TENANT',
    accountStatus: 'INACTIVE',
  };

  await withApi(async (baseUrl) => {
    stub(prisma.user, 'findUnique', async ({ where }: any) => {
      if (where.id === adminUser.id) return adminUser;
      if (where.id === inactiveTenantUser.id) return inactiveTenantUser;
      return null;
    });

    const adminRes = await fetch(`${baseUrl}/api/v1/roommate-profiles/me`, {
      headers: auth(adminUser.id),
    });
    const adminBody = (await adminRes.json()) as Record<string, unknown>;
    assert.equal(adminRes.status, 403);
    assert.equal(adminBody.code, 'FORBIDDEN');

    const inactiveRes = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates`, {
      headers: auth(inactiveTenantUser.id),
    });
    const inactiveBody = (await inactiveRes.json()) as Record<string, unknown>;
    assert.equal(inactiveRes.status, 403);
    assert.equal(inactiveBody.code, 'ACCOUNT_LOCKED');
  });
});

test('GET /candidates supports page > 1 pagination and tie-breaks by updatedAt DESC then id ASC', async () => {
  await withApi(async (baseUrl) => {
    const myProfile = makeProfileRecord();
    const candNewer = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440203',
      userId: '550e8400-e29b-41d4-a716-446655440023',
      updatedAt: new Date('2026-12-14T03:00:00.000Z'),
      user: {
        id: '550e8400-e29b-41d4-a716-446655440023',
        fullName: 'Ứng Viên Mới Nhất',
        phone: '0904444441',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const candTieLowId = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440201',
      userId: '550e8400-e29b-41d4-a716-446655440021',
      updatedAt: new Date('2026-12-14T02:00:00.000Z'),
      user: {
        id: '550e8400-e29b-41d4-a716-446655440021',
        fullName: 'Ứng Viên Tie ID Nhỏ',
        phone: '0904444442',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const candTieHighId = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440202',
      userId: '550e8400-e29b-41d4-a716-446655440022',
      updatedAt: new Date('2026-12-14T02:00:00.000Z'),
      user: {
        id: '550e8400-e29b-41d4-a716-446655440022',
        fullName: 'Ứng Viên Tie ID Lớn',
        phone: '0904444443',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async () => myProfile);
    stub(prisma.roommateProfile, 'findMany', async () => [candTieHighId, candTieLowId, candNewer]);

    const page1Res = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates?page=1&pageSize=2`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(page1Res.status, 200);
    const page1Body = (await page1Res.json()) as any;
    assert.equal(page1Body.page, 1);
    assert.equal(page1Body.pageSize, 2);
    assert.equal(page1Body.totalItems, 3);
    assert.equal(page1Body.totalPages, 2);
    assert.deepEqual(
      page1Body.items.map((item: any) => item.id),
      [candNewer.id, candTieLowId.id],
    );

    const page2Res = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates?page=2&pageSize=2`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(page2Res.status, 200);
    const page2Body = (await page2Res.json()) as any;
    assert.equal(page2Body.page, 2);
    assert.equal(page2Body.pageSize, 2);
    assert.equal(page2Body.totalItems, 3);
    assert.equal(page2Body.totalPages, 2);
    assert.deepEqual(
      page2Body.items.map((item: any) => item.id),
      [candTieHighId.id],
    );
  });
});

test('GET /{profileId}/compatibility returns 404 ROOMMATE_CANDIDATE_NOT_FOUND for missing, self, and paused unconnected targets', async () => {
  await withApi(async (baseUrl) => {
    const myProfile = makeProfileRecord();
    const missingProfileId = '550e8400-e29b-41d4-a716-446655440999';
    const pausedTarget = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440104',
      userId: '550e8400-e29b-41d4-a716-446655440014',
      status: 'PAUSED',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440014',
        fullName: 'Ứng Viên Tạm Ẩn',
        phone: '0905555555',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async ({ where }: any) => {
      if (where.userId === tenantUser.id) return myProfile;
      if (where.id === myProfileId) return myProfile;
      if (where.id === pausedTarget.id) return pausedTarget;
      return null;
    });
    stub(prisma.roommateConnection, 'findFirst', async () => null);
    stub(prisma.roommateGroupMember, 'findFirst', async () => null);

    for (const id of [missingProfileId, myProfileId, pausedTarget.id]) {
      const res = await fetch(`${baseUrl}/api/v1/roommate-matches/${id}/compatibility`, {
        headers: auth(tenantUser.id),
      });
      assert.equal(res.status, 404, `Expected 404 for ${id}`);
      assert.equal(((await res.json()) as any).code, 'ROOMMATE_CANDIDATE_NOT_FOUND');
    }
  });
});

test('GET /candidates?university= with only Unicode combining marks matches no candidates', async () => {
  await withApi(async (baseUrl) => {
    const myProfile = makeProfileRecord();
    const candidateWithUniversity = makeProfileRecord({
      id: targetProfileId,
      userId: targetUserId,
      university: 'Đại học Bách Khoa TP.HCM',
      user: {
        id: targetUserId,
        fullName: 'Trần Minh Quân',
        phone: '0902222222',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async () => myProfile);
    stub(prisma.roommateProfile, 'findMany', async () => [candidateWithUniversity]);

    const res = await fetch(
      `${baseUrl}/api/v1/roommate-matches/candidates?university=${encodeURIComponent('\u0301')}`,
      { headers: auth(tenantUser.id) },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.deepEqual(body.items, []);
    assert.equal(body.totalItems, 0);
    assert.equal(body.totalPages, 0);
  });
});

test('GET /candidates?district=Quận 1 excludes Quận 10/11/12 and Q10 while matching Quận 1, TP.HCM', async () => {
  await withApi(async (baseUrl) => {
    const myProfile = makeProfileRecord({ districtKeyword: 'Quận 1' });
    const candQ1 = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440301',
      userId: '550e8400-e29b-41d4-a716-446655440031',
      districtKeyword: 'Quận 1, TP.HCM',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440031',
        fullName: 'Ứng Viên Q1',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });
    const candQ10 = makeProfileRecord({
      id: '550e8400-e29b-41d4-a716-446655440302',
      userId: '550e8400-e29b-41d4-a716-446655440032',
      districtKeyword: 'Quận 10, Quận 11, Quận 12',
      user: {
        id: '550e8400-e29b-41d4-a716-446655440032',
        fullName: 'Ứng Viên Q10',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async () => myProfile);
    stub(prisma.roommateProfile, 'findMany', async () => [candQ1, candQ10]);

    const res = await fetch(
      `${baseUrl}/api/v1/roommate-matches/candidates?district=${encodeURIComponent('Quận 1')}`,
      { headers: auth(tenantUser.id) },
    );
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.deepEqual(
      body.items.map((item: any) => item.id),
      [candQ1.id],
    );
  });
});

test('findCandidatePool select excludes user.phone while detail select includes user.phone', async () => {
  await withApi(async (baseUrl) => {
    const myProfile = makeProfileRecord();
    const targetSearching = makeProfileRecord({
      id: targetProfileId,
      userId: targetUserId,
      status: 'SEARCHING',
      user: {
        id: targetUserId,
        fullName: 'Trần Minh Quân',
        phone: '0902222222',
        avatarUrl: null,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
      },
    });

    let findManySelect: any;
    let findUniqueDetailSelect: any;

    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async ({ where, select }: any) => {
      if (where.userId === tenantUser.id) return myProfile;
      if (where.id === targetProfileId) {
        findUniqueDetailSelect = select;
        return targetSearching;
      }
      return null;
    });
    stub(prisma.roommateProfile, 'findMany', async ({ select }: any) => {
      findManySelect = select;
      return [targetSearching];
    });
    stub(prisma.roommateConnection, 'findFirst', async () => null);
    stub(prisma.roommateGroupMember, 'findFirst', async () => null);

    const listRes = await fetch(`${baseUrl}/api/v1/roommate-matches/candidates`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(listRes.status, 200);
    assert.equal('phone' in findManySelect.user.select, false);

    const detailRes = await fetch(`${baseUrl}/api/v1/roommate-matches/${targetProfileId}`, {
      headers: auth(tenantUser.id),
    });
    assert.equal(detailRes.status, 200);
    assert.equal(findUniqueDetailSelect.user.select.phone, true);
  });
});

test('PATCH /me/visibility to SEARCHING returns 422 ROOMMATE_PROFILE_INCOMPLETE when profile has invalid budget or district', async () => {
  await withApi(async (baseUrl) => {
    const incompleteBudgetProfile = makeProfileRecord({
      status: 'PAUSED',
      maxBudget: new Prisma.Decimal(0),
    });
    const incompleteDistrictProfile = makeProfileRecord({
      status: 'PAUSED',
      districtKeyword: '   ',
    });

    let currentProfile = incompleteBudgetProfile;
    stub(prisma.user, 'findUnique', async () => tenantUser);
    stub(prisma.roommateProfile, 'findUnique', async () => currentProfile);

    const res1 = await fetch(`${baseUrl}/api/v1/roommate-profiles/me/visibility`, {
      method: 'PATCH',
      headers: { ...auth(tenantUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'SEARCHING' }),
    });
    assert.equal(res1.status, 422);
    assert.equal(((await res1.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_INCOMPLETE');

    currentProfile = incompleteDistrictProfile;
    const res2 = await fetch(`${baseUrl}/api/v1/roommate-profiles/me/visibility`, {
      method: 'PATCH',
      headers: { ...auth(tenantUser.id), 'Content-Type': 'application/json' },
      body: JSON.stringify({ status: 'SEARCHING' }),
    });
    assert.equal(res2.status, 422);
    assert.equal(((await res2.json()) as Record<string, unknown>).code, 'ROOMMATE_PROFILE_INCOMPLETE');
  });
});
