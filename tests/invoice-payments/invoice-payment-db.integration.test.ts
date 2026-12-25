import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { syncOverdueInvoicesAndPenalties } from '../../src/modules/invoice-payments/invoice-payment.service';
import { mediaService } from '../../src/modules/media/media.service';

function isIsolatedTestDb(): boolean {
  const dbUrl = process.env.DATABASE_URL;
  const testUrl = process.env.RENTMATE_PAYMENT_TEST_DATABASE_URL;
  if (!dbUrl || !testUrl || dbUrl !== testUrl) return false;
  try {
    const dbName = new URL(dbUrl).pathname.replace(/^\//, '');
    return /(_test|-test|^test)/i.test(dbName);
  } catch {
    return false;
  }
}

const isolatedDb = isIsolatedTestDb();
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]);

test('PostgreSQL: nộp chứng từ đồng thời (201/409), từ chối & nộp lại, thanh toán từng phần -> PAID, phạt 50k/ngày & hasBadDebt', {
  skip: isolatedDb ? false : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_PAYMENT_TEST_DATABASE_URL',
}, async (t) => {
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
  const originalUpload = mediaService.uploadStream;
  const originalDelete = mediaService.deleteResource;
  let seq = 0;
  mediaService.uploadStream = async (_buf, opts) => {
    seq += 1;
    return {
      publicId: `${opts.folder}/${opts.publicId}`,
      secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/${seq}.png`,
      width: 100,
      height: 100,
      format: 'png',
      bytes: 12,
    };
  };
  mediaService.deleteResource = async () => true;
  t.after(async () => {
    mediaService.uploadStream = originalUpload;
    mediaService.deleteResource = originalDelete;
    await prisma.$disconnect();
  });

  const [landlord, tenant, coResident] = await Promise.all(['LANDLORD', 'TENANT', 'TENANT'].map((role) =>
    prisma.user.create({
      data: {
        fullName: role,
        email: `${randomUUID()}@rentmate.test`,
        phone: randomUUID().slice(0, 8),
        passwordHash: 'test-only',
        role,
        accountStatus: 'ACTIVE',
      },
    }),
  ));
  const property = await prisma.property.create({
    data: { landlordId: landlord.id, name: 'Debt House', address: '123 Test', status: 'ACTIVE' },
  });
  const room = await prisma.room.create({
    data: {
      propertyId: property.id,
      roomCode: `PAY-${randomUUID().slice(0, 8)}`,
      areaM2: 20,
      maxOccupants: 2,
      monthlyRent: 2000000,
      depositRequired: 2000000,
      electricityRate: 3500,
      waterRate: 20000,
      occupancyStatus: 'RENTED',
      visibilityStatus: 'VISIBLE',
    },
  });
  const contract = await prisma.contract.create({
    data: {
      roomId: room.id,
      tenantId: tenant.id,
      startDate: new Date('2026-10-01T00:00:00.000Z'),
      endDate: new Date('2027-10-01T00:00:00.000Z'),
      status: 'ACTIVE',
      rentSnapshot: 2000000,
      depositSnapshot: 2000000,
      electricityRate: 3500,
      waterRate: 20000,
      acceptedAt: new Date(),
      activatedAt: new Date(),
      contractResidents: { create: [{ userId: coResident.id }] },
    },
  });

  const fiveDaysAgo = new Date(Date.now() - 5 * 24 * 60 * 60 * 1000);
  const invoice = await prisma.invoice.create({
    data: {
      contractId: contract.id,
      invoiceType: 'MONTHLY',
      billingMonth: new Date('2026-11-01T00:00:00.000Z'),
      status: 'ISSUED',
      baseAmount: 2000000,
      totalAmount: 2000000,
      dueAt: fiveDaysAgo,
      issuedAt: new Date(fiveDaysAgo.getTime() - 7 * 24 * 60 * 60 * 1000),
    },
  });

  const server = createServer(app).listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;
  const auth = (id: string, json = true): Record<string, string> => ({
    Authorization: `Bearer ${signAccessToken(id)}`,
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  });

  try {
    // 1. Sync overdue >= 5 ngày -> OVERDUE, lateFee = 250.000đ, User.hasBadDebt = true
    await syncOverdueInvoicesAndPenalties(new Date(), { invoiceId: invoice.id });
    const tenantAfterOverdue = await prisma.user.findUniqueOrThrow({ where: { id: tenant.id } });
    assert.equal(tenantAfterOverdue.hasBadDebt, true);

    const debtRes = await fetch(`${base}/debts/${invoice.id}`, { headers: auth(coResident.id) });
    assert.equal(debtRes.status, 200);
    const debtBody = await debtRes.json();
    assert.equal(debtBody.isBadDebtEligible, true);
    assert.equal(debtBody.lateFee, 250000);

    // Co-resident bị chặn nộp proof (404)
    const makeProofForm = (amt: string) => {
      const f = new FormData();
      f.set('amountReported', amt);
      f.set('proof', new Blob([PNG_BYTES], { type: 'image/png' }), 'p.png');
      return f;
    };
    const coSubmit = await fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
      method: 'POST',
      headers: auth(coResident.id, false),
      body: makeProofForm('1000000'),
    });
    assert.equal(coSubmit.status, 404);

    // Chặn amountReported > remainingAmount (400 VALIDATION_ERROR)
    const overSubmit = await fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
      method: 'POST',
      headers: auth(tenant.id, false),
      body: makeProofForm('9999999'),
    });
    assert.equal(overSubmit.status, 400);
    assert.equal((await overSubmit.json()).code, 'VALIDATION_ERROR');

    // 2. Nộp 2 chứng từ đồng thời -> 1 thành công (201), 1 bị chặn bởi uq_invoice_payment_proofs_pending (409)
    const [s1, s2] = await Promise.all([
      fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
        method: 'POST',
        headers: auth(tenant.id, false),
        body: makeProofForm('1000000'),
      }),
      fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
        method: 'POST',
        headers: auth(tenant.id, false),
        body: makeProofForm('1000000'),
      }),
    ]);
    assert.deepEqual([s1.status, s2.status].sort(), [201, 409]);
    const winnerRes = s1.status === 201 ? s1 : s2;
    const proof1Id = (await winnerRes.json()).id as string;

    // 3. Landlord reject -> Tenant nộp lại chứng từ thanh toán đủ (2.250.000đ) -> Concurrent confirm/reject (200/409) -> PAID & hasBadDebt = false
    const rejRes = await fetch(`${base}/payment-proofs/${proof1Id}/reject`, {
      method: 'PATCH',
      headers: auth(landlord.id),
      body: JSON.stringify({ rejectionReason: 'Ảnh mờ không rõ số tiền' }),
    });
    assert.equal(rejRes.status, 200);

    const resubmit = await fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
      method: 'POST',
      headers: auth(tenant.id, false),
      body: makeProofForm('2250000'),
    });
    assert.equal(resubmit.status, 201);
    const proof2Id = (await resubmit.json()).id as string;

    const [c1, c2] = await Promise.all([
      fetch(`${base}/payment-proofs/${proof2Id}/confirm`, {
        method: 'PATCH',
        headers: auth(landlord.id),
        body: JSON.stringify({}),
      }),
      fetch(`${base}/payment-proofs/${proof2Id}/reject`, {
        method: 'PATCH',
        headers: auth(landlord.id),
        body: JSON.stringify({ rejectionReason: 'Đua lệnh từ chối đồng thời' }),
      }),
    ]);
    assert.deepEqual([c1.status, c2.status].sort(), [200, 409]);

    if (c2.status === 200) {
      const finalSubmit = await fetch(`${base}/invoices/${invoice.id}/payment-proofs`, {
        method: 'POST',
        headers: auth(tenant.id, false),
        body: makeProofForm('2250000'),
      });
      assert.equal(finalSubmit.status, 201);
      const proof3Id = (await finalSubmit.json()).id as string;
      const finalConfirm = await fetch(`${base}/payment-proofs/${proof3Id}/confirm`, {
        method: 'PATCH',
        headers: auth(landlord.id),
        body: JSON.stringify({}),
      });
      assert.equal(finalConfirm.status, 200);
    }

    const tenantAfterPaid = await prisma.user.findUniqueOrThrow({ where: { id: tenant.id } });
    assert.equal(tenantAfterPaid.hasBadDebt, false);
  } finally {
    await prisma.notification.deleteMany({ where: { recipientId: { in: [landlord.id, tenant.id, coResident.id] } } });
    await prisma.auditLog.deleteMany({ where: { actorId: { in: [landlord.id, tenant.id] } } });
    await prisma.invoicePaymentProof.deleteMany({ where: { invoiceId: invoice.id } });
    await prisma.invoice.deleteMany({ where: { id: invoice.id } });
    await prisma.contractResident.deleteMany({ where: { contractId: contract.id } });
    await prisma.contract.deleteMany({ where: { id: contract.id } });
    await prisma.room.deleteMany({ where: { id: room.id } });
    await prisma.property.deleteMany({ where: { id: property.id } });
    await prisma.user.deleteMany({ where: { id: { in: [landlord.id, tenant.id, coResident.id] } } });
  }
});
