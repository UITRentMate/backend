import { Prisma } from '@prisma/client';
import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { invoiceRouter } from '../../src/modules/invoices/invoice.routes';
import { mediaService } from '../../src/modules/media/media.service';

const testApp = express();
testApp.use(express.json());
testApp.use(invoiceRouter);
testApp.use(errorHandler);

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
  const server = createServer(testApp).listen(0, '127.0.0.1');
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
  };
}

const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);
const FAKE_BYTES = Buffer.from('not-an-image');

const landlordId = '550e8400-e29b-41d4-a716-446655440701';
const contractId = '550e8400-e29b-41d4-a716-446655440702';
const roomId = '550e8400-e29b-41d4-a716-446655440703';
const invoiceId = '550e8400-e29b-41d4-a716-446655440704';
const readingId = '550e8400-e29b-41d4-a716-446655440705';

function makeMockContract(status = 'ACTIVE') {
  return {
    id: contractId,
    roomId,
    tenantId: '550e8400-e29b-41d4-a716-446655440799',
    status,
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('18000.00'),
    rentSnapshot: new Prisma.Decimal('3000000.00'),
    activatedAt: new Date('2026-03-01T00:00:00.000Z'),
    room: {
      id: roomId,
      roomCode: 'P101',
      property: {
        id: '550e8400-e29b-41d4-a716-446655440788',
        landlordId,
      },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
  };
}

test('HTTP POST /contracts/:contractId/meter-readings: 401 khi thiếu token, 403 cho ADMIN, 404 Anti-IDOR', async () => {
  await withTestServer(async (base) => {
    const noAuth = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
    });
    assert.equal(noAuth.status, 401);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
      fullName: 'Admin',
    }));

    const adminRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(adminRes.status, 403);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Landlord',
    }));
    stub(prisma.contract, 'findFirst', async () => null);

    const notFoundRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(notFoundRes.status, 404);
  });
});

test('HTTP POST /contracts/:contractId/meter-readings: kiểm tra file bắt buộc, Magic Bytes, 422, 409, và 201', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    stub(prisma.contract, 'findFirst', async () => makeMockContract());

    // JSON không ảnh: thành công với photoUrl = null (PR 3b)
    stub(prisma.invoice, 'findFirst', async () => null);
    stub(prisma.meterReading, 'findFirst', async () => null);
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: {
          findFirst: async () => null,
          create: async () => ({ id: invoiceId, status: 'DRAFT' }),
        },
        meterReading: {
          findFirst: async () => null,
          upsert: async (args: { create: { photoUrl: string | null; meterType: string; currentValue: Prisma.Decimal } }) => ({
            id: readingId,
            invoiceId,
            recordedById: landlordId,
            meterType: args.create.meterType,
            previousValue: new Prisma.Decimal('100.000'),
            currentValue: args.create.currentValue,
            unitPrice: new Prisma.Decimal('3500.00'),
            photoUrl: args.create.photoUrl,
            recordedAt: new Date('2026-04-02T10:00:00.000Z'),
            invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
          }),
        },
        auditLog: { create: async () => ({}) },
        notification: { create: async () => ({}) },
      };
      return fn(tx);
    });

    const jsonNoPhoto = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: { ...authHeader(landlordId), 'Content-Type': 'application/json' },
      body: JSON.stringify({ billingMonth: '2026-04', meterType: 'ELECTRICITY', currentValue: 150 }),
    });
    assert.equal(jsonNoPhoto.status, 201);
    const jsonBody = (await jsonNoPhoto.json()) as { meterReading: { photoUrl: string | null } };
    assert.equal(jsonBody.meterReading.photoUrl, null);

    // Sai Magic Bytes
    const badMagicForm = new FormData();
    badMagicForm.set('billingMonth', '2026-04');
    badMagicForm.set('meterType', 'ELECTRICITY');
    badMagicForm.set('currentValue', '150');
    badMagicForm.set('photo', new Blob([FAKE_BYTES], { type: 'image/png' }), 'fake.png');

    const badMagicRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: badMagicForm,
    });
    assert.equal(badMagicRes.status, 400);

    // Chỉ số nhỏ hơn kỳ trước -> 422
    stub(prisma.invoice, 'findFirst', async () => null);
    stub(prisma.meterReading, 'findFirst', async () => null);

    const regressionForm = new FormData();
    regressionForm.set('billingMonth', '2026-04');
    regressionForm.set('meterType', 'ELECTRICITY');
    regressionForm.set('currentValue', '90');
    regressionForm.set('photo', new Blob([PNG_BYTES], { type: 'image/png' }), 'meter.png');

    const regressionRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: regressionForm,
    });
    assert.equal(regressionRes.status, 422);

    // Hóa đơn đã ISSUED -> 409
    stub(prisma.invoice, 'findFirst', async () => ({ id: invoiceId, status: 'ISSUED' }));
    const issuedForm = new FormData();
    issuedForm.set('billingMonth', '2026-04');
    issuedForm.set('meterType', 'ELECTRICITY');
    issuedForm.set('currentValue', '150');
    issuedForm.set('photo', new Blob([PNG_BYTES], { type: 'image/png' }), 'meter.png');

    const issuedRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: issuedForm,
    });
    assert.equal(issuedRes.status, 409);

    // Thành công -> 201
    stub(prisma.invoice, 'findFirst', async () => null);
    stub(mediaService, 'uploadStream', async () => ({
      secureUrl: 'https://res.cloudinary.com/demo/image/upload/v1/meter.png',
      publicId: 'rentmate/meter-readings/c1/meter',
    }));
    stub(prisma, '$transaction', async (fn: (tx: any) => Promise<any>) => {
      const tx = {
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeMockContract() },
        invoice: {
          findFirst: async () => null,
          create: async () => ({ id: invoiceId, status: 'DRAFT' }),
        },
        meterReading: {
          findFirst: async () => null,
          upsert: async () => ({
            id: readingId,
            invoiceId,
            recordedById: landlordId,
            meterType: 'ELECTRICITY',
            previousValue: new Prisma.Decimal('100.000'),
            currentValue: new Prisma.Decimal('150.000'),
            unitPrice: new Prisma.Decimal('3500.00'),
            photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/meter.png',
            recordedAt: new Date('2026-04-02T10:00:00.000Z'),
            invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
          }),
        },
        auditLog: { create: async () => ({}) },
        notification: { create: async () => ({}) },
      };
      return fn(tx);
    });

    const okForm = new FormData();
    okForm.set('billingMonth', '2026-04');
    okForm.set('meterType', 'ELECTRICITY');
    okForm.set('currentValue', '150');
    okForm.set('photo', new Blob([PNG_BYTES], { type: 'image/png' }), 'meter.png');

    const okRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
      method: 'POST',
      headers: authHeader(landlordId),
      body: okForm,
    });
    assert.equal(okRes.status, 201);
    const body = (await okRes.json()) as {
      invoiceId: string;
      usage: number;
      amount: number;
      meterReading: { id: string; meterType: string };
    };
    assert.equal(body.invoiceId, invoiceId);
    assert.equal(body.usage, 50);
    assert.equal(body.amount, 175000);
    assert.equal(body.meterReading.id, readingId);
  });
});

test('HTTP GET /rooms/:roomId/meter-readings: trả 200 với items & pagination, 400 nếu UUID lỗi, 404 Anti-IDOR', async () => {
  stub(prisma.user, 'findUnique', async () => ({
    id: landlordId,
    role: 'LANDLORD',
    accountStatus: 'ACTIVE',
    fullName: 'Landlord',
  }));

  await withTestServer(async (base) => {
    const badUuidRes = await fetch(`${base}/rooms/not-a-uuid/meter-readings`, {
      headers: authHeader(landlordId),
    });
    assert.equal(badUuidRes.status, 400);

    stub(prisma.room, 'findFirst', async () => null);
    const notFoundRes = await fetch(`${base}/rooms/${roomId}/meter-readings`, {
      headers: authHeader(landlordId),
    });
    assert.equal(notFoundRes.status, 404);

    stub(prisma.room, 'findFirst', async () => ({ id: roomId }));
    stub(prisma.meterReading, 'findMany', async () => [
      {
        id: readingId,
        invoiceId,
        recordedById: landlordId,
        meterType: 'WATER',
        previousValue: new Prisma.Decimal('20.000'),
        currentValue: new Prisma.Decimal('25.000'),
        unitPrice: new Prisma.Decimal('18000.00'),
        photoUrl: 'https://res.cloudinary.com/demo/image/upload/v1/water.png',
        recordedAt: new Date('2026-04-02T10:00:00.000Z'),
        invoice: { contractId, billingMonth: new Date('2026-04-01T00:00:00.000Z') },
      },
    ]);
    stub(prisma.meterReading, 'count', async () => 1);

    const okRes = await fetch(`${base}/rooms/${roomId}/meter-readings?meterType=WATER&page=1&limit=10`, {
      headers: authHeader(landlordId),
    });
    assert.equal(okRes.status, 200);
    const body = (await okRes.json()) as {
      items: Array<{ id: string; usage: number }>;
      pagination: { page: number; limit: number; totalItems: number; totalPages: number };
    };
    assert.equal(body.items.length, 1);
    assert.equal(body.items[0].usage, 5);
    assert.deepEqual(body.pagination, {
      page: 1,
      limit: 10,
      totalItems: 1,
      totalPages: 1,
    });
  });
});
