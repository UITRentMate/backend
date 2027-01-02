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
import { invoicePaymentRouter } from '../../src/modules/invoice-payments/invoice-payment.routes';
import { submitPaymentProof, syncOverdueInvoicesAndPenalties } from '../../src/modules/invoice-payments/invoice-payment.service';
import { invoiceRouter } from '../../src/modules/invoices/invoice.routes';
import { createInvoiceService } from '../../src/modules/invoices/invoice.service';
import { mediaService } from '../../src/modules/media/media.service';

const testApp = express();
testApp.use(express.json());
testApp.use(invoiceRouter);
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

const landlordId = '550e8400-e29b-41d4-a716-446655440901';
const tenantId = '550e8400-e29b-41d4-a716-446655440902';
const adminId = '550e8400-e29b-41d4-a716-446655440903';
const contractId = '550e8400-e29b-41d4-a716-446655440904';
const roomId = '550e8400-e29b-41d4-a716-446655440905';
const invoiceId = '550e8400-e29b-41d4-a716-446655440906';
const proofId = '550e8400-e29b-41d4-a716-446655440907';

test('GET /invoices hỗ trợ ?search= theo roomCode, tenant.fullName, UUID và chặn DRAFT cho TENANT', async () => {
  await withTestServer(async (base) => {
    const capturedWheres: any[] = [];
    stub(prisma.invoice, 'findMany', async (args: any) => {
      capturedWheres.push(args.where);
      return [];
    });
    stub(prisma.invoice, 'count', async () => 0);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ',
    }));

    const roomSearchRes = await fetch(`${base}/invoices?search=P101`, {
      headers: authHeader(landlordId),
    });
    assert.equal(roomSearchRes.status, 200);
    const firstWhere = JSON.stringify(capturedWheres[0]);
    assert.match(firstWhere, /roomCode/);
    assert.match(firstWhere, /fullName/);
    assert.match(firstWhere, /P101/);

    const uuidSearchRes = await fetch(`${base}/invoices?search=${invoiceId}`, {
      headers: authHeader(landlordId),
    });
    assert.equal(uuidSearchRes.status, 200);
    const secondWhere = JSON.stringify(capturedWheres[1]);
    assert.match(secondWhere, new RegExp(`"id":"${invoiceId}"`));

    stub(prisma.user, 'findUnique', async () => ({
      id: tenantId,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Người thuê',
    }));

    const tenantDraftList = await fetch(`${base}/invoices?status=DRAFT`, {
      headers: authHeader(tenantId),
    });
    assert.equal(tenantDraftList.status, 200);
    assert.ok(Array.isArray(capturedWheres[2].AND));
    const noneClause = capturedWheres[2].AND.find(
      (clause: any) => clause !== null && typeof clause === 'object' && 'status' in clause,
    );
    assert.deepStrictEqual(noneClause, { status: '__NONE__' });

    const tenantSearchList = await fetch(`${base}/invoices?search=P101`, {
      headers: authHeader(tenantId),
    });
    assert.equal(tenantSearchList.status, 200);
    const tenantSearchWhere = capturedWheres[3];
    assert.ok(Array.isArray(tenantSearchWhere.contract?.OR));
    assert.ok(Array.isArray(tenantSearchWhere.AND));
    assert.ok(
      tenantSearchWhere.AND.some(
        (clause: any) => clause?.status?.not === 'DRAFT',
      ),
    );
    const tenantSearchOrClause = tenantSearchWhere.AND.find((clause: any) =>
      Array.isArray(clause?.OR),
    );
    assert.ok(tenantSearchOrClause);
    const tenantSearchOrJson = JSON.stringify(tenantSearchOrClause.OR);
    assert.match(tenantSearchOrJson, /roomCode/);
    assert.match(tenantSearchOrJson, /fullName/);
    assert.match(tenantSearchOrJson, /P101/);

    stub(prisma.invoice, 'findUnique', async () => ({
      id: invoiceId,
      contractId,
      adjustsInvoiceId: null,
      invoiceType: 'MONTHLY',
      billingMonth: new Date('2026-12-01T00:00:00.000Z'),
      status: 'DRAFT',
      baseAmount: new Prisma.Decimal('3000000.00'),
      oldDebt: new Prisma.Decimal('0.00'),
      totalAmount: new Prisma.Decimal('3000000.00'),
      paidAmount: new Prisma.Decimal('0.00'),
      lateFee: new Prisma.Decimal('0.00'),
      isWaterEstimated: false,
      cancelledReason: null,
      dueAt: null,
      issuedAt: null,
      paidAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      items: [],
      meterReadings: [],
      paymentProofs: [],
      adjustmentInvoices: [],
      contract: {
        id: contractId,
        tenantId,
        room: { id: roomId, roomCode: 'P101', property: { id: roomId, landlordId } },
        contractResidents: [],
      },
    }));

    const tenantDraftDetail = await fetch(`${base}/invoices/${invoiceId}`, {
      headers: authHeader(tenantId),
    });
    assert.equal(tenantDraftDetail.status, 404);

    stub(prisma.user, 'findUnique', async () => ({
      id: landlordId,
      role: 'LANDLORD',
      accountStatus: 'ACTIVE',
      fullName: 'Chủ trọ',
    }));
    const landlordDraftDetail = await fetch(`${base}/invoices/${invoiceId}`, {
      headers: authHeader(landlordId),
    });
    assert.equal(landlordDraftDetail.status, 200);
  });
});

test('GET /payment-proofs: 401, 403 ADMIN, 400 pageSize=100, 200 trả danh sách phẳng scoped đúng actor', async () => {
  await withTestServer(async (base) => {
    const unauth = await fetch(`${base}/payment-proofs`);
    assert.equal(unauth.status, 401);

    stub(prisma.user, 'findUnique', async () => ({
      id: adminId,
      role: 'ADMIN',
      accountStatus: 'ACTIVE',
      fullName: 'Admin',
    }));
    const adminRes = await fetch(`${base}/payment-proofs`, { headers: authHeader(adminId) });
    assert.equal(adminRes.status, 403);

    stub(prisma.user, 'findUnique', async () => ({
      id: tenantId,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Tenant',
    }));
    const badPage = await fetch(`${base}/payment-proofs?pageSize=100`, {
      headers: authHeader(tenantId),
    });
    assert.equal(badPage.status, 400);

    let capturedArgs: any = null;
    stub(prisma.invoicePaymentProof, 'findMany', async (args: any) => {
      capturedArgs = args;
      return [{
        id: proofId,
        invoiceId,
        submittedById: tenantId,
        amountReported: new Prisma.Decimal('1500000.00'),
        confirmedAmount: null,
        proofUrl: 'https://res.cloudinary.com/demo/proof.png',
        status: 'PENDING',
        confirmedById: null,
        submittedAt: new Date('2026-12-20T05:00:00.000Z'),
        reviewedAt: null,
        rejectionReason: null,
        invoice: {
          billingMonth: new Date('2026-12-01T00:00:00.000Z'),
          invoiceType: 'MONTHLY',
          status: 'ISSUED',
          contract: { room: { roomCode: 'P101' } },
        },
      }];
    });
    stub(prisma.invoicePaymentProof, 'count', async () => 1);

    const okRes = await fetch(`${base}/payment-proofs?status=PENDING&limit=10`, {
      headers: authHeader(tenantId),
    });
    assert.equal(okRes.status, 200);
    const body = await okRes.json();
    assert.equal(body.page, 1);
    assert.equal(body.pageSize, 10);
    assert.equal(body.totalItems, 1);
    assert.equal(body.totalPages, 1);
    assert.equal(body.items[0].roomCode, 'P101');
    assert.equal(body.items[0].billingMonth, '2026-12');
    assert.equal(body.items[0].invoiceType, 'MONTHLY');
    assert.equal(body.items[0].invoiceStatus, 'ISSUED');
    assert.match(JSON.stringify(capturedArgs.where), /contractResidents/);
    assert.equal(capturedArgs.where.status, 'PENDING');
  });
});

test('actionUrl thông báo không còn route chết (/landlord/invoices/, /contracts/.../invoices/)', async () => {
  const sentUrls: string[] = [];

  // 1) submitPaymentProof notification -> /landlord/utilities-invoices
  stub(mediaService, 'uploadStream', async () => ({
    secureUrl: 'https://res.cloudinary.com/demo/proof.png',
    publicId: 'demo/proof',
    width: 100,
    height: 100,
    bytes: 123,
    format: 'png',
  }));
  const invForProof = {
    id: invoiceId,
    contractId,
    status: 'ISSUED',
    totalAmount: new Prisma.Decimal('1000000.00'),
    paidAmount: new Prisma.Decimal('0.00'),
    lateFee: new Prisma.Decimal('0.00'),
    dueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    paymentProofs: [],
    contract: {
      id: contractId,
      tenantId,
      room: { property: { landlordId } },
    },
  };
  const proofTx = {
    $queryRaw: async () => [{ id: invoiceId }],
    invoice: { findFirst: async () => invForProof },
    invoicePaymentProof: {
      create: async ({ data }: any) => ({
        id: proofId,
        ...data,
        confirmedAmount: null,
        confirmedById: null,
        submittedAt: new Date(),
        reviewedAt: null,
        rejectionReason: null,
      }),
    },
    notification: {
      createMany: async ({ data }: any) => {
        sentUrls.push(...data.map((d: any) => d.payload.actionUrl));
        return { count: data.length };
      },
      create: async ({ data }: any) => {
        sentUrls.push(data.payload.actionUrl);
        return data;
      },
    },
  };
  stub(prisma.invoice, 'findFirst', async () => invForProof);
  stub(prisma, '$transaction', async (fn: any) => fn(proofTx));

  await submitPaymentProof(tenantId, invoiceId, new Prisma.Decimal('500000.00'), Buffer.from('img'));

  // 2) syncOverdueInvoicesAndPenalties notification -> landlord /landlord/utilities-invoices, tenant /invoices/:id
  const overdueInv = {
    id: invoiceId,
    status: 'ISSUED',
    dueAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
    lateFee: new Prisma.Decimal('0.00'),
    contract: {
      id: contractId,
      tenantId,
      room: { property: { landlordId } },
    },
  };
  stub(prisma.invoice, 'findMany', async () => [overdueInv]);
  const overdueTx = {
    $queryRaw: async () => [{ id: invoiceId }],
    invoice: {
      findUnique: async () => overdueInv,
      update: async () => overdueInv,
    },
    user: { update: async () => ({}) },
    notification: proofTx.notification,
  };
  stub(prisma, '$transaction', async (fn: any) => fn(overdueTx));
  await syncOverdueInvoicesAndPenalties(new Date(), { invoiceId });

  // 3) recordMeterReading notification via DI service
  const draftInvoice = {
    id: invoiceId,
    contractId,
    adjustsInvoiceId: null,
    invoiceType: 'MONTHLY',
    billingMonth: new Date('2026-12-01T00:00:00.000Z'),
    status: 'DRAFT',
    baseAmount: new Prisma.Decimal('0'),
    oldDebt: new Prisma.Decimal('0'),
    totalAmount: new Prisma.Decimal('0'),
    paidAmount: new Prisma.Decimal('0'),
    lateFee: new Prisma.Decimal('0'),
    isWaterEstimated: false,
    cancelledReason: null,
    dueAt: null,
    issuedAt: null,
    paidAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    items: [],
    meterReadings: [],
  };
  const service = createInvoiceService({
    runInTransaction: async (fn: any) => fn({}),
    lockContractRow: async () => {},
    lockInvoiceRow: async () => {},
    findContractForMeterReading: async () => ({
      id: contractId,
      roomId,
      tenantId,
      status: 'ACTIVE',
      electricityRate: new Prisma.Decimal('3500'),
      waterRate: new Prisma.Decimal('18000'),
      rentSnapshot: new Prisma.Decimal('3000000'),
      activatedAt: new Date('2026-01-01T00:00:00.000Z'),
      room: { id: roomId, roomCode: 'P101', property: { id: roomId, landlordId } },
      handoverRecord: { electricityE0: new Prisma.Decimal('100'), waterW0: new Prisma.Decimal('10') },
    }),
    findActiveMonthlyInvoiceForMonth: async () => draftInvoice,
    findExistingMeterReadingOnInvoice: async () => null,
    findPreviousMeterReading: async () => null,
    findNextMeterReading: async () => null,
    createDraftMonthlyInvoice: async () => draftInvoice,
    upsertMeterReading: async () => ({
      id: '550e8400-e29b-41d4-a716-446655440999',
      invoiceId,
      recordedById: tenantId,
      meterType: 'WATER',
      previousValue: new Prisma.Decimal('10'),
      currentValue: new Prisma.Decimal('15'),
      unitPrice: new Prisma.Decimal('18000'),
      photoUrl: null,
      recordedAt: new Date(),
      invoice: { contractId, billingMonth: new Date('2026-12-01T00:00:00.000Z') },
    }),
    findInvoiceItemsByInvoiceId: async () => [],
    recordAuditLog: async () => {},
    createNotification: async (_tx: any, notif: any) => {
      sentUrls.push(notif.payload.actionUrl);
    },
  } as any);

  await service.recordMeterReading(
    { id: tenantId, role: 'TENANT' },
    contractId,
    { billingMonth: '2026-12', meterType: 'WATER', currentValue: 15 },
    undefined,
  );
  await service.recordMeterReading(
    { id: landlordId, role: 'LANDLORD' },
    contractId,
    { billingMonth: '2026-12', meterType: 'WATER', currentValue: 16 },
    undefined,
  );

  for (const url of sentUrls) {
    assert.doesNotMatch(url, /\/landlord\/invoices\//);
    assert.doesNotMatch(url, /\/contracts\/[^/]+\/invoices\//);
    assert.ok(
      url === `/invoices/${invoiceId}` || url === '/invoices' || url === '/landlord/utilities-invoices',
      `Unexpected actionUrl: ${url}`,
    );
  }
  assert.ok(sentUrls.includes('/landlord/utilities-invoices'));
  assert.ok(sentUrls.includes('/invoices'));
  assert.ok(sentUrls.includes(`/invoices/${invoiceId}`));
});
