import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(target: any, key: string, impl: (...args: any[]) => any) {
  const original = target[key];
  target[key] = impl;
  undo.push(() => {
    target[key] = original;
  });
}

async function withTestServer(work: (base: string) => Promise<void>) {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await work(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

function authHeader(userId: string): Record<string, string> {
  return {
    Authorization: `Bearer ${signAccessToken(userId)}`,
    'Content-Type': 'application/json',
  };
}

const landlordId = '550e8400-e29b-41d4-a716-446655440401';
const contractId = '550e8400-e29b-41d4-a716-446655440402';

test('POST /liquidations chặn khoản khấu trừ thiếu ảnh bằng chứng hoặc lý do (400 BR-14)', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    const res = await fetch(`${base}/contracts/${contractId}/liquidations`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: JSON.stringify({
        actualMoveout: '2026-12-15',
        finalElectricity: 200,
        finalWater: 50,
        finalElectricPhotoUrl: 'https://res.cloudinary.com/demo/fe.png',
        finalWaterPhotoUrl: 'https://res.cloudinary.com/demo/fw.png',
        deductions: [{ description: 'Vỡ kính', amount: 300000 }],
      }),
    });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).code, 'VALIDATION_ERROR');

    // GET /admin/bad-debts: LANDLORD bị chặn 403, ADMIN được 200
    const forbiddenAdmin = await fetch(`${base}/admin/bad-debts`, { headers: authHeader(landlordId) });
    assert.equal(forbiddenAdmin.status, 403);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
      fullName: 'Admin',
    }));
    stub(prisma.user, 'count', async () => 0);
    stub(prisma.user, 'findMany', async () => []);
    const okAdmin = await fetch(`${base}/admin/bad-debts?page=1&pageSize=10`, { headers: authHeader(landlordId) });
    assert.equal(okAdmin.status, 200);
    const adminBody = await okAdmin.json();
    assert.deepEqual(adminBody.items, []);
    assert.equal(adminBody.page, 1);
    assert.equal(adminBody.pageSize, 10);
    assert.equal(adminBody.totalItems, 0);
    assert.equal(adminBody.totalPages, 0);
  });
});
