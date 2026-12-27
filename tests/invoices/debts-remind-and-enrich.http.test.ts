import { Prisma } from '@prisma/client';
import express from 'express';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, test } from 'node:test';

import { BILLING_NOTIFICATION_EVENT_TYPE } from '../../src/common/constants/billing.constants';
import { NOTIFICATION_CATEGORY, getNotificationCategory } from '../../src/common/constants/phase3-status';
import { errorHandler } from '../../src/common/middleware/error-handler';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { invoicePaymentRouter } from '../../src/modules/invoice-payments/invoice-payment.routes';

const testApp = express();
testApp.use(express.json());
testApp.use(invoicePaymentRouter);
testApp.use(errorHandler);

const undo: Array<() => void> = [];
afterEach(() => {
  while (undo.length) undo.pop()!();
});

function stub(target: Record<string, any>, key: string, impl: (...args: any[]) => any) {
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
  return { Authorization: `Bearer ${signAccessToken(userId)}` };
}

const landlordId = '550e8400-e29b-41d4-a716-446655440801';
const primaryTenantId = '550e8400-e29b-41d4-a716-446655440802';
const coResidentId = '550e8400-e29b-41d4-a716-446655440803';
const contractId = '550e8400-e29b-41d4-a716-446655440804';
const invoiceId = '550e8400-e29b-41d4-a716-446655440805';

function makeDebtRow(status = 'OVERDUE') {
  return {
    id: invoiceId,
    contractId,
    invoiceType: 'MONTHLY',
    billingMonth: new Date('2026-12-01T00:00:00.000Z'),
    status,
    totalAmount: new Prisma.Decimal('3500000.00'),
    paidAmount: new Prisma.Decimal('500000.00'),
    lateFee: new Prisma.Decimal('100000.00'),
    dueAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    issuedAt: new Date('2026-12-01T00:00:00.000Z'),
    paidAt: null,
    contract: {
      id: contractId,
      tenantId: primaryTenantId,
      room: { id: '550e8400-e29b-41d4-a716-446655440806', roomCode: 'P203' },
      tenant: { id: primaryTenantId, fullName: 'Nguyễn Văn A', phone: '0901234567' },
    },
  };
}

test('GET /debts và /debts/:invoiceId trả billingMonth YYYY-MM và che tenantPhone cho CO_RESIDENT', async () => {
  await withTestServer(async (base) => {
    stub(prisma.invoice, 'findMany', async () => [makeDebtRow('OVERDUE')]);
    stub(prisma.invoice, 'count', async () => 1);
    stub(prisma.invoice, 'findFirst', async () => makeDebtRow('OVERDUE'));
    // Ngăn lazy overdue sync đụng DB thật
    stub(prisma, '$transaction', async () => {
      throw new Error('skip lazy sync in test');
    });

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ',
    }));

    const landlordList = await fetch(`${base}/debts`, { headers: authHeader(landlordId) });
    assert.equal(landlordList.status, 200);
    const landlordBody = await landlordList.json();
    assert.equal(landlordBody.items[0].billingMonth, '2026-12');
    assert.equal(landlordBody.items[0].roomCode, 'P203');
    assert.equal(landlordBody.items[0].tenantName, 'Nguyễn Văn A');
    assert.equal(landlordBody.items[0].tenantPhone, '0901234567');

    const landlordDetail = await fetch(`${base}/debts/${invoiceId}`, { headers: authHeader(landlordId) });
    assert.equal(landlordDetail.status, 200);
    const detailBody = await landlordDetail.json();
    assert.equal(detailBody.billingMonth, '2026-12');
    assert.equal(detailBody.tenantPhone, '0901234567');

    stub(prisma.user, 'findUnique', async () => ({
      id: coResidentId,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Người ở ghép',
    }));

    const coResidentList = await fetch(`${base}/debts`, { headers: authHeader(coResidentId) });
    assert.equal(coResidentList.status, 200);
    const coResidentBody = await coResidentList.json();
    assert.equal(coResidentBody.items[0].roomCode, 'P203');
    assert.equal(coResidentBody.items[0].tenantName, 'Nguyễn Văn A');
    assert.equal(coResidentBody.items[0].tenantPhone, null);

    stub(prisma.user, 'findUnique', async () => ({
      id: primaryTenantId,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Nguyễn Văn A',
    }));

    const tenantDetail = await fetch(`${base}/debts/${invoiceId}`, { headers: authHeader(primaryTenantId) });
    assert.equal(tenantDetail.status, 200);
    const tenantDetailBody = await tenantDetail.json();
    assert.equal(tenantDetailBody.tenantPhone, '0901234567');
  });
});

test('POST /debts/:invoiceId/remind: kiểm tra 401, 403, 404 Anti-IDOR, 409, 200 và 429 cooldown Retry-After', async () => {
  await withTestServer(async (base) => {
    const unauth = await fetch(`${base}/debts/${invoiceId}/remind`, { method: 'POST' });
    assert.equal(unauth.status, 401);

    stub(prisma.user, 'findUnique', async () => ({
      id: primaryTenantId,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Tenant',
    }));
    const forbidden = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(primaryTenantId),
    });
    assert.equal(forbidden.status, 403);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Landlord',
    }));

    let currentRow: any = null;
    let latestReminder: { createdAt: Date } | null = null;
    const createdNotifications: any[] = [];
    let lockedCount = 0;
    const capturedInvoiceWheres: any[] = [];
    const capturedNotifWheres: any[] = [];

    stub(prisma.invoice, 'findFirst', async (args: any) => {
      capturedInvoiceWheres.push(args?.where);
      return currentRow;
    });

    const tx = {
      $queryRaw: async () => {
        lockedCount += 1;
        return [{ id: invoiceId }];
      },
      invoice: {
        findFirst: async (args: any) => {
          capturedInvoiceWheres.push(args?.where);
          return currentRow;
        },
      },
      notification: {
        findFirst: async (args: any) => {
          capturedNotifWheres.push(args?.where);
          return latestReminder;
        },
        createMany: async ({ data }: { data: any[] }) => {
          createdNotifications.push(...data);
          return { count: data.length };
        },
        create: async ({ data }: { data: any }) => {
          createdNotifications.push(data);
          return data;
        },
      },
    };
    stub(prisma, '$transaction', async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx));

    const notFound = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(notFound.status, 404);
    assert.equal(lockedCount, 0);
    assert.equal(capturedInvoiceWheres[0]?.contract?.room?.property?.landlordId, landlordId);

    currentRow = makeDebtRow('DRAFT');
    const draftRes = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(draftRes.status, 409);
    assert.equal((await draftRes.json()).code, 'INVALID_INVOICE_STATUS');

    currentRow = makeDebtRow('PAID');
    const paidRes = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(paidRes.status, 409);
    assert.equal((await paidRes.json()).code, 'INVALID_INVOICE_STATUS');

    currentRow = makeDebtRow('OVERDUE');
    const okRes = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(okRes.status, 200);
    assert.ok(lockedCount > 0);
    const notifWhere = capturedNotifWheres[capturedNotifWheres.length - 1];
    assert.equal(notifWhere?.recipientId, primaryTenantId);
    assert.equal(notifWhere?.eventType, 'INVOICE_REMINDER');
    assert.ok(notifWhere?.createdAt?.gte instanceof Date);
    assert.deepEqual(notifWhere?.payload?.path, ['relatedEntityId']);
    assert.equal(notifWhere?.payload?.equals, invoiceId);
    const okBody = await okRes.json();
    assert.equal(okBody.sent, true);
    assert.equal(okBody.invoiceId, invoiceId);
    assert.equal(okBody.recipientId, primaryTenantId);
    assert.ok(typeof okBody.nextAllowedAt === 'string');

    assert.equal(createdNotifications.length, 1);
    assert.equal(createdNotifications[0].recipientId, primaryTenantId);
    assert.equal(
      createdNotifications[0].eventType,
      (BILLING_NOTIFICATION_EVENT_TYPE as Record<string, string>).INVOICE_REMINDER,
    );
    assert.equal(
      getNotificationCategory(createdNotifications[0].eventType),
      NOTIFICATION_CATEGORY.FINANCE,
    );
    assert.equal(createdNotifications[0].payload.actionUrl, `/invoices/${invoiceId}`);
    assert.equal(createdNotifications[0].payload.relatedEntityId, invoiceId);

    // Gọi lại sau 10 phút -> 429 RATE_LIMITED kèm header Retry-After
    latestReminder = { createdAt: new Date(Date.now() - 10 * 60 * 1000) };
    const limitedRes = await fetch(`${base}/debts/${invoiceId}/remind`, {
      method: 'POST',
      headers: authHeader(landlordId),
    });
    assert.equal(limitedRes.status, 429);
    const retryAfterHeader = limitedRes.headers.get('retry-after');
    assert.ok(retryAfterHeader && /^\d+$/.test(retryAfterHeader));
    const limitedBody = await limitedRes.json();
    assert.equal(limitedBody.code, 'RATE_LIMITED');
    assert.equal(limitedBody.retryAfterSeconds, Number(retryAfterHeader));
    assert.ok(limitedBody.retryAfterSeconds > 2900 && limitedBody.retryAfterSeconds <= 3600);
    assert.ok(typeof limitedBody.nextAllowedAt === 'string');
  });
});
