import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test } from 'node:test';

import { app } from '../../src/app';
import { prisma } from '../../src/infrastructure/database/prisma';
import { signAccessToken } from '../../src/modules/auth/auth.security';
import { mediaService } from '../../src/modules/media/media.service';

function isIsolatedTestDb(): boolean {
  const dbUrl = process.env.DATABASE_URL;
  const testUrl =
    process.env.RENTMATE_INVOICE_TEST_DATABASE_URL ?? process.env.RENTMATE_PAYMENT_TEST_DATABASE_URL;
  if (!dbUrl || !testUrl || dbUrl !== testUrl) return false;
  try {
    const dbName = new URL(dbUrl).pathname.replace(/^\//, '');
    return /(_test|-test|^test)/i.test(dbName);
  } catch {
    return false;
  }
}

const isolatedDb = isIsolatedTestDb();
const PNG_BYTES = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d,
]);

test(
  'PostgreSQL: meter readings, uq_invoices_active_monthly_contract, ADJUSTMENT, RepairTicket attach/release & Anti-IDOR',
  {
    skip: isolatedDb
      ? false
      : 'Cần DATABASE_URL trỏ đến DB test riêng đã migrate và khớp RENTMATE_INVOICE_TEST_DATABASE_URL',
  },
  async (t) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
    } catch {
      t.skip('PostgreSQL not available');
      return;
    }

    process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';
    const originalUpload = mediaService.uploadStream;
    const originalDelete = mediaService.deleteResource;
    let seq = 0;
    mediaService.uploadStream = async (_buf, opts) => {
      seq += 1;
      return {
        publicId: `${opts.folder}/${opts.publicId}`,
        secureUrl: `https://res.cloudinary.com/demo/image/upload/${opts.folder}/${seq}.png`,
      };
    };
    mediaService.deleteResource = async () => true;

    let landlordId = '';
    let tenantId = '';
    let coResidentId = '';
    let strangerId = '';
    let propertyId = '';
    let roomId = '';
    let contractId = '';
    let repairTicketId = '';

    const server = createServer(app).listen(0, '127.0.0.1');
    await once(server, 'listening');
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/v1`;

    try {
      const [landlord, tenant, coResident, stranger] = await Promise.all(
        ['LANDLORD', 'TENANT', 'TENANT', 'TENANT'].map((role) =>
          prisma.user.create({
            data: {
              fullName: `Test ${role}`,
              email: `${randomUUID()}@rentmate.test`,
              phone: `09${Math.floor(10000000 + Math.random() * 89999999)}`,
              passwordHash: 'test-only',
              role,
              accountStatus: 'ACTIVE',
            },
          }),
        ),
      );
      landlordId = landlord.id;
      tenantId = tenant.id;
      coResidentId = coResident.id;
      strangerId = stranger.id;

      const property = await prisma.property.create({
        data: {
          landlordId,
          name: 'Test Property',
          address: '123 Test St, Thu Duc, HCM',
          status: 'ACTIVE',
        },
      });
      propertyId = property.id;

      const room = await prisma.room.create({
        data: {
          propertyId,
          roomCode: `R-${randomUUID().slice(0, 6)}`,
          areaM2: 20,
          maxOccupants: 2,
          monthlyRent: 3000000,
          depositRequired: 3000000,
          electricityRate: 3500,
          waterRate: 18000,
          occupancyStatus: 'RENTED',
          visibilityStatus: 'VISIBLE',
        },
      });
      roomId = room.id;

      const contract = await prisma.contract.create({
        data: {
          roomId,
          tenantId,
          startDate: new Date('2026-03-01T00:00:00.000Z'),
          endDate: new Date('2027-03-01T00:00:00.000Z'),
          status: 'ACTIVE',
          rentSnapshot: 3000000,
          depositSnapshot: 3000000,
          electricityRate: 3500,
          waterRate: 18000,
          activatedAt: new Date('2026-03-01T03:00:00.000Z'),
        },
      });
      contractId = contract.id;

      await prisma.handoverRecord.create({
        data: {
          contractId,
          electricityE0: 100,
          waterW0: 20,
          electricPhotoUrl: 'https://res.cloudinary.com/demo/e0.png',
          waterPhotoUrl: 'https://res.cloudinary.com/demo/w0.png',
        },
      });

      await prisma.contractResident.create({
        data: {
          contractId,
          userId: coResidentId,
          leftAt: null,
        },
      });

      const ticket = await prisma.repairTicket.create({
        data: {
          propertyId,
          roomId,
          createdById: tenantId,
          title: 'Sửa ổ khóa',
          description: 'Thay ổ khóa phòng',
          status: 'CLOSED',
          costBearer: 'TENANT',
          repairCost: 150000,
          closedAt: new Date('2026-04-01T05:00:00.000Z'),
        },
      });
      repairTicketId = ticket.id;

      const landlordHeaders = {
        Authorization: `Bearer ${signAccessToken(landlordId)}`,
        'Content-Type': 'application/json',
      };
      const coResidentAuth = {
        Authorization: `Bearer ${signAccessToken(coResidentId)}`,
      };
      const strangerAuth = {
        Authorization: `Bearer ${signAccessToken(strangerId)}`,
      };

      // 1. Active co-resident records electricity reading for 2026-04
      const meterForm = new FormData();
      meterForm.set('billingMonth', '2026-04');
      meterForm.set('meterType', 'ELECTRICITY');
      meterForm.set('currentValue', '150');
      meterForm.set('photo', new Blob([PNG_BYTES], { type: 'image/png' }), 'e.png');

      const meterRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
        method: 'POST',
        headers: coResidentAuth,
        body: meterForm,
      });
      assert.equal(meterRes.status, 201);

      // 2. Landlord creates MONTHLY DRAFT invoice -> attaches RepairTicket + WATER_ESTIMATED (5m3)
      const createMonthlyRes = await fetch(`${base}/contracts/${contractId}/invoices`, {
        method: 'POST',
        headers: landlordHeaders,
        body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
      });
      assert.equal(createMonthlyRes.status, 201);
      const monthlyInvoice = (await createMonthlyRes.json()) as {
        id: string;
        isWaterEstimated: boolean;
        totalAmount: number;
      };
      assert.equal(monthlyInvoice.isWaterEstimated, true);
      assert.equal(monthlyInvoice.totalAmount, 3000000 + 175000 + 90000 + 150000);

      // Verify RepairTicket is linked & ZERO fake WATER row in meter_readings
      const linkedTicket = await prisma.repairTicket.findUnique({ where: { id: repairTicketId } });
      assert.equal(linkedTicket?.billedInvoiceId, monthlyInvoice.id);
      const readingsAfterEstimate = await prisma.meterReading.findMany({
        where: { invoiceId: monthlyInvoice.id },
      });
      assert.equal(readingsAfterEstimate.filter((r) => r.meterType === 'WATER').length, 0);

      // Bonus P1: record real WATER reading on the 5m3 DRAFT -> flips isWaterEstimated to false & replaces WATER_ESTIMATED
      const waterForm = new FormData();
      waterForm.set('billingMonth', '2026-04');
      waterForm.set('meterType', 'WATER');
      waterForm.set('currentValue', '25');
      waterForm.set('photo', new Blob([PNG_BYTES], { type: 'image/png' }), 'w.png');
      const waterRes = await fetch(`${base}/contracts/${contractId}/meter-readings`, {
        method: 'POST',
        headers: coResidentAuth,
        body: waterForm,
      });
      assert.equal(waterRes.status, 201);
      const syncedDraft = await prisma.invoice.findUnique({
        where: { id: monthlyInvoice.id },
        include: { items: true },
      });
      assert.equal(syncedDraft?.isWaterEstimated, false);
      assert.ok(syncedDraft?.items.some((i) => i.itemType === 'WATER'));
      assert.ok(!syncedDraft?.items.some((i) => i.itemType === 'WATER_ESTIMATED'));

      // 3. Anti-IDOR: stranger & tenant cannot see DRAFT invoice
      const strangerGet = await fetch(`${base}/invoices/${monthlyInvoice.id}`, {
        headers: strangerAuth,
      });
      assert.equal(strangerGet.status, 404);
      const coResDraftGet = await fetch(`${base}/invoices/${monthlyInvoice.id}`, {
        headers: coResidentAuth,
      });
      assert.equal(coResDraftGet.status, 404);

      // 4. Issue invoice -> duplicate MONTHLY throws 409 -> CANCEL invoice -> releases RepairTicket, then create new MONTHLY invoice
      const issueRes = await fetch(`${base}/invoices/${monthlyInvoice.id}/issue`, {
        method: 'PATCH',
        headers: landlordHeaders,
        body: JSON.stringify({}),
      });
      assert.equal(issueRes.status, 200);

      const dupMonthlyRes = await fetch(`${base}/contracts/${contractId}/invoices`, {
        method: 'POST',
        headers: landlordHeaders,
        body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
      });
      assert.equal(dupMonthlyRes.status, 409);

      const cancelRes = await fetch(`${base}/invoices/${monthlyInvoice.id}/cancel`, {
        method: 'PATCH',
        headers: landlordHeaders,
        body: JSON.stringify({ cancelledReason: 'Hủy để lập lại hóa đơn tháng 04' }),
      });
      assert.equal(cancelRes.status, 200);

      const releasedTicket = await prisma.repairTicket.findUnique({ where: { id: repairTicketId } });
      assert.equal(releasedTicket?.billedInvoiceId, null);

      const recreateRes = await fetch(`${base}/contracts/${contractId}/invoices`, {
        method: 'POST',
        headers: landlordHeaders,
        body: JSON.stringify({ invoiceType: 'MONTHLY', billingMonth: '2026-04' }),
      });
      assert.equal(recreateRes.status, 201);
      const recreated = (await recreateRes.json()) as { id: string; totalAmount: number };
      assert.notEqual(recreated.id, monthlyInvoice.id);

      // 5. ADJUSTMENT targeting a PAID invoice
      await prisma.invoice.update({
        where: { id: recreated.id },
        data: {
          status: 'PAID',
          issuedAt: new Date(),
          paidAt: new Date(),
          paidAmount: recreated.totalAmount,
        },
      });
      const adjRes = await fetch(`${base}/contracts/${contractId}/invoices`, {
        method: 'POST',
        headers: landlordHeaders,
        body: JSON.stringify({
          invoiceType: 'ADJUSTMENT',
          adjustsInvoiceId: recreated.id,
          reason: 'Truy thu tiền điện thiếu',
          evidenceUrl: 'https://example.com/evidence.png',
          items: [{ description: '10 kWh bổ sung', quantity: 10, unitPrice: 3500 }],
        }),
      });
      assert.equal(adjRes.status, 201);
    } finally {
      mediaService.uploadStream = originalUpload;
      mediaService.deleteResource = originalDelete;
      await new Promise<void>((resolve) => server.close(() => resolve()));

      if (contractId) {
        await prisma.notification.deleteMany({
          where: { recipientId: { in: [landlordId, tenantId, coResidentId, strangerId].filter(Boolean) } },
        });
        await prisma.auditLog.deleteMany({
          where: { actorId: { in: [landlordId, tenantId, coResidentId].filter(Boolean) } },
        });
        await prisma.meterReading.deleteMany({ where: { invoice: { contractId } } });
        await prisma.invoiceItem.deleteMany({ where: { invoice: { contractId } } });
        if (repairTicketId) {
          await prisma.repairTicket.deleteMany({ where: { id: repairTicketId } });
        }
        await prisma.invoice.deleteMany({ where: { contractId } });
        await prisma.contractResident.deleteMany({ where: { contractId } });
        await prisma.handoverRecord.deleteMany({ where: { contractId } });
        await prisma.contract.deleteMany({ where: { id: contractId } });
      }
      if (roomId) {
        await prisma.room.deleteMany({ where: { id: roomId } });
      }
      if (propertyId) {
        await prisma.property.deleteMany({ where: { id: propertyId } });
      }
      const userIds = [landlordId, tenantId, coResidentId, strangerId].filter(Boolean);
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
      await prisma.$disconnect();
    }
  },
);
