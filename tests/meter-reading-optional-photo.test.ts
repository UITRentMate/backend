import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import { Prisma } from '@prisma/client';
import express from 'express';

import { ApiError } from '../src/common/errors/api-error';
import { errorHandler } from '../src/common/middleware/error-handler';
import { getCloudinaryClient } from '../src/infrastructure/cloudinary/cloudinary.client';
import { prisma } from '../src/infrastructure/database/prisma';
import { signAccessToken } from '../src/modules/auth/auth.security';
import { uploadOptionalMeterPhoto } from '../src/modules/invoices/invoice.middleware';
import { invoiceRouter } from '../src/modules/invoices/invoice.routes';
import { createInvoiceService } from '../src/modules/invoices/invoice.service';
import type { ContractForMeterReading, MeterReadingWithInvoiceRow } from '../src/modules/invoices/invoice.types';
import { mediaService } from '../src/modules/media/media.service';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440901';
const ROOM_ID = '550e8400-e29b-41d4-a716-446655440902';
const PROP_ID = '550e8400-e29b-41d4-a716-446655440903';
const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440904';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440905';
const INVOICE_ID = '550e8400-e29b-41d4-a716-446655440906';

function makeContract(): ContractForMeterReading {
  return {
    id: CONTRACT_ID,
    roomId: ROOM_ID,
    tenantId: TENANT_ID,
    status: 'ACTIVE',
    electricityRate: new Prisma.Decimal('3500.00'),
    waterRate: new Prisma.Decimal('20000.00'),
    rentSnapshot: new Prisma.Decimal('3500000.00'),
    activatedAt: new Date('2026-01-01T00:00:00.000Z'),
    room: {
      id: ROOM_ID,
      roomCode: 'P.101',
      property: {
        id: PROP_ID,
        landlordId: LANDLORD_ID,
      },
    },
    handoverRecord: {
      electricityE0: new Prisma.Decimal('100.000'),
      waterW0: new Prisma.Decimal('20.000'),
    },
  };
}

function makeHarness() {
  let uploadCalls = 0;
  let rollbackCalls = 0;
  let savedReading: MeterReadingWithInvoiceRow | null = null;

  const service = createInvoiceService({
    runInTransaction: async (fn) => fn({} as Prisma.TransactionClient),
    lockContractRow: async () => undefined,
    lockInvoiceRow: async () => undefined,
    findContractForMeterReading: async () => makeContract(),
    findActiveMonthlyInvoiceForMonth: async () => ({ id: INVOICE_ID, status: 'DRAFT' }),
    findExistingMeterReadingOnInvoice: async () =>
      savedReading
        ? {
            id: savedReading.id,
            previousValue: savedReading.previousValue,
            currentValue: savedReading.currentValue,
            unitPrice: savedReading.unitPrice,
            photoUrl: savedReading.photoUrl,
            recordedById: savedReading.recordedById,
          }
        : null,
    findPreviousMeterReading: async () => null,
    findNextMeterReading: async () => null,
    createDraftMonthlyInvoice: async () => ({ id: INVOICE_ID, status: 'DRAFT' }),
    upsertMeterReading: async (_tx, data) => {
      savedReading = {
        id: '550e8400-e29b-41d4-a716-446655440999',
        invoiceId: data.invoiceId,
        recordedById: data.recordedById,
        meterType: data.meterType,
        previousValue: data.previousValue,
        currentValue: data.currentValue,
        unitPrice: data.unitPrice,
        photoUrl: data.photoUrl,
        recordedAt: data.recordedAt,
        invoice: { contractId: CONTRACT_ID, billingMonth: new Date('2026-12-01T00:00:00.000Z') },
      };
      return savedReading;
    },
    findInvoiceItemsByInvoiceId: async () => [],
    replaceInvoiceItemsAndUpdateTotals: async () => undefined,
    recordAuditLog: async () => undefined,
    createNotification: async () => undefined,
    uploadPhoto: async () => {
      uploadCalls += 1;
      return {
        secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/meter.png',
        publicId: 'rentmate/meter-readings/m-1',
        format: 'png',
        deliveryType: 'authenticated',
        assetRef: 'cloudinary-auth:v1:png:rentmate/meter-readings/m-1',
      };
    },
    rollbackPhoto: async () => {
      rollbackCalls += 1;
    },
  } as Parameters<typeof createInvoiceService>[0]);

  return {
    service,
    getUploadCalls: () => uploadCalls,
    getRollbackCalls: () => rollbackCalls,
    getSavedPhotoUrl: () => savedReading?.photoUrl,
  };
}

test('recordMeterReading blocks TENANT from ELECTRICITY and allows optional photo', async () => {
  const harness = makeHarness();

  // TENANT + ELECTRICITY -> 403 before upload
  await assert.rejects(
    () =>
      harness.service.recordMeterReading(
        { id: TENANT_ID, role: 'TENANT' },
        CONTRACT_ID,
        { billingMonth: '2026-12', meterType: 'ELECTRICITY', currentValue: 120 },
        VALID_PNG,
      ),
    (err: unknown) => err instanceof ApiError && err.statusCode === 403 && err.code === 'FORBIDDEN',
  );
  assert.equal(harness.getUploadCalls(), 0);

  // TENANT + WATER without photo -> 201, photoUrl null
  const tenantWater = await harness.service.recordMeterReading(
    { id: TENANT_ID, role: 'TENANT' },
    CONTRACT_ID,
    { billingMonth: '2026-12', meterType: 'WATER', currentValue: 25 },
  );
  assert.equal(tenantWater.meterReading.photoUrl, null);
  assert.equal(harness.getUploadCalls(), 0);

  // LANDLORD + ELECTRICITY without photo -> 201, photoUrl null
  const landlordElec = await harness.service.recordMeterReading(
    { id: LANDLORD_ID, role: 'LANDLORD' },
    CONTRACT_ID,
    { billingMonth: '2026-12', meterType: 'ELECTRICITY', currentValue: 130 },
  );
  assert.equal(landlordElec.meterReading.photoUrl, null);
  assert.equal(harness.getUploadCalls(), 0);

  // LANDLORD + WATER with photo -> uploads to Cloudinary
  const client = getCloudinaryClient();
  const origPrivateDownloadUrl = client.utils.private_download_url;
  client.utils.private_download_url = (publicId: string, format: string, options: any) => {
    const params = new URLSearchParams({
      public_id: publicId,
      format,
      type: String(options?.type),
      attachment: String(options?.attachment),
      expires_at: String(options?.expires_at),
    });
    return `https://api.cloudinary.com/v1_1/test-cloud/image/download?${params.toString()}`;
  };
  let withPhoto;
  try {
    withPhoto = await harness.service.recordMeterReading(
      { id: LANDLORD_ID, role: 'LANDLORD' },
      CONTRACT_ID,
      { billingMonth: '2026-12', meterType: 'WATER', currentValue: 28 },
      VALID_PNG,
    );
  } finally {
    client.utils.private_download_url = origPrivateDownloadUrl;
  }
  assert.equal(
    harness.getSavedPhotoUrl(),
    'cloudinary-auth:v1:png:rentmate/meter-readings/m-1',
  );
  assert.ok(
    withPhoto.meterReading.photoUrl?.startsWith(
      'https://api.cloudinary.com/v1_1/test-cloud/image/download?',
    ),
  );
  assert.ok(!withPhoto.meterReading.photoUrl?.includes('cloudinary-auth:'));
  assert.equal(
    new URL(withPhoto.meterReading.photoUrl!).searchParams.get('public_id'),
    'rentmate/meter-readings/m-1',
  );
  assert.equal(
    new URL(withPhoto.meterReading.photoUrl!).searchParams.get('type'),
    'authenticated',
  );
  assert.equal(harness.getUploadCalls(), 1);

  // Updating WATER without photo clears previous photoUrl to null (never leaves stale image)
  const overwrittenNoPhoto = await harness.service.recordMeterReading(
    { id: TENANT_ID, role: 'TENANT' },
    CONTRACT_ID,
    { billingMonth: '2026-12', meterType: 'WATER', currentValue: 30 },
  );
  assert.equal(overwrittenNoPhoto.meterReading.photoUrl, null);
  assert.equal(harness.getSavedPhotoUrl(), null);
  assert.equal(harness.getRollbackCalls(), 0);
});

test('uploadOptionalMeterPhoto accepts JSON, multipart without file, rejects bad magic bytes and >5 MiB', async () => {
  const app = express();
  app.use(express.json());
  app.post('/meter', uploadOptionalMeterPhoto, (req, res) => {
    res.status(200).json({ hasFile: Boolean(req.file), body: req.body });
  });
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/meter`;

  try {
    // 1. JSON body without file
    const r1 = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ billingMonth: '2026-12', meterType: 'WATER', currentValue: 25 }),
    });
    assert.equal(r1.status, 200);
    assert.equal(((await r1.json()) as { hasFile: boolean }).hasFile, false);

    // 2. Multipart without file
    const boundary = '----MeterOptBoundary';
    const noFileBody = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="meterType"\r\n\r\nWATER\r\n--${boundary}--\r\n`,
    );
    const r2 = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: noFileBody,
    });
    assert.equal(r2.status, 200);
    assert.equal(((await r2.json()) as { hasFile: boolean }).hasFile, false);

    // 3. Invalid magic bytes
    const badBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="bad.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      Buffer.from('%PDF-1.5 fake'),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const r3 = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: badBody,
    });
    assert.equal(r3.status, 400);

    // 4. Oversize > 5 MiB
    const huge = Buffer.alloc(5 * 1024 * 1024 + 5);
    VALID_PNG.copy(huge);
    const hugeBody = Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="photo"; filename="huge.png"\r\nContent-Type: image/png\r\n\r\n`,
      ),
      huge,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const r4 = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
      body: hugeBody,
    });
    assert.equal(r4.status, 413);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});

test('real invoiceRouter handles TENANT ELECTRICITY 403, TENANT WATER JSON 201, and malformed multipart 400', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

  const origUserFind = prisma.user.findUnique;
  const origContractFind = prisma.contract.findFirst;
  const origInvoiceFind = prisma.invoice.findFirst;
  const origMeterFind = prisma.meterReading.findFirst;
  const origTransaction = prisma.$transaction;
  const origUpload = mediaService.uploadStream;
  let uploadCalls = 0;

  const app = express();
  app.use(express.json());
  app.use(invoiceRouter);
  app.use(errorHandler);

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const url = `http://127.0.0.1:${address.port}/api/v1/contracts/${CONTRACT_ID}/meter-readings`;

  try {
    (prisma.user as unknown as { findUnique: unknown }).findUnique = async () => ({
      id: TENANT_ID,
      role: 'TENANT',
      accountStatus: 'ACTIVE',
      fullName: 'Tenant',
    });
    (prisma.contract as unknown as { findFirst: unknown }).findFirst = async () => makeContract();
    (prisma.invoice as unknown as { findFirst: unknown }).findFirst = async () => null;
    (prisma.meterReading as unknown as { findFirst: unknown }).findFirst = async () => null;
    (mediaService as unknown as { uploadStream: unknown }).uploadStream = async () => {
      uploadCalls += 1;
      return {
        secureUrl: 'https://x/y.png',
        publicId: 'y',
        format: 'png',
        deliveryType: 'authenticated',
        assetRef: 'cloudinary-auth:v1:png:y',
      };
    };
    (prisma as unknown as { $transaction: unknown }).$transaction = async (
      fn: (tx: unknown) => Promise<unknown>,
    ) => {
      const tx = {
        $queryRaw: async () => [],
        contract: { findFirst: async () => makeContract() },
        invoice: {
          findFirst: async () => null,
          create: async () => ({ id: INVOICE_ID, status: 'DRAFT' }),
        },
        meterReading: {
          findFirst: async () => null,
          upsert: async (args: {
            create: { photoUrl: string | null; meterType: string; currentValue: Prisma.Decimal };
          }) => ({
            id: '550e8400-e29b-41d4-a716-446655440999',
            invoiceId: INVOICE_ID,
            recordedById: TENANT_ID,
            meterType: args.create.meterType,
            previousValue: new Prisma.Decimal('20.000'),
            currentValue: args.create.currentValue,
            unitPrice: new Prisma.Decimal('20000.00'),
            photoUrl: args.create.photoUrl,
            recordedAt: new Date('2026-12-02T10:00:00.000Z'),
            invoice: { contractId: CONTRACT_ID, billingMonth: new Date('2026-12-01T00:00:00.000Z') },
          }),
        },
        auditLog: { create: async () => ({}) },
        notification: { create: async () => ({}) },
      };
      return fn(tx);
    };

    // TENANT + ELECTRICITY via JSON -> 403 before upload
    const elecRes = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_ID)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ billingMonth: '2026-12', meterType: 'ELECTRICITY', currentValue: 120 }),
    });
    assert.equal(elecRes.status, 403);
    assert.equal(uploadCalls, 0);

    // TENANT + WATER via JSON without photo -> 201 with photoUrl: null
    const waterRes = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_ID)}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({ billingMonth: '2026-12', meterType: 'WATER', currentValue: 25 }),
    });
    assert.equal(waterRes.status, 201);
    const waterBody = (await waterRes.json()) as { meterReading: { photoUrl: string | null } };
    assert.equal(waterBody.meterReading.photoUrl, null);
    assert.equal(uploadCalls, 0);

    // Malformed multipart (missing boundary) -> 400 INVALID_FILE_UPLOAD
    const badRes = await fetch(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${signAccessToken(TENANT_ID)}`,
        'content-type': 'multipart/form-data',
      },
      body: Buffer.from('garbage'),
    });
    assert.equal(badRes.status, 400);
    assert.equal(((await badRes.json()) as { code: string }).code, 'INVALID_FILE_UPLOAD');
  } finally {
    process.env.JWT_SECRET = prevSecret;
    (prisma.user as unknown as { findUnique: unknown }).findUnique = origUserFind;
    (prisma.contract as unknown as { findFirst: unknown }).findFirst = origContractFind;
    (prisma.invoice as unknown as { findFirst: unknown }).findFirst = origInvoiceFind;
    (prisma.meterReading as unknown as { findFirst: unknown }).findFirst = origMeterFind;
    (prisma as unknown as { $transaction: unknown }).$transaction = origTransaction;
    (mediaService as unknown as { uploadStream: unknown }).uploadStream = origUpload;
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
});
