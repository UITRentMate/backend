import assert from 'node:assert/strict';
import http from 'node:http';
import { test } from 'node:test';
import express from 'express';

import { errorHandler } from '../src/common/middleware/error-handler';
import {
  authorizeLiquidationEvidencePreUpload,
  uploadLiquidationImage,
} from '../src/modules/liquidations/liquidation.validation';
import { uploadLiquidationEvidence } from '../src/modules/liquidations/liquidation.service';
import { ApiError } from '../src/common/errors/api-error';
import { prisma } from '../src/infrastructure/database/prisma';
import { signAccessToken } from '../src/modules/auth/auth.security';
import { liquidationRouter } from '../src/modules/liquidations/liquidation.routes';
import { getCloudinaryClient } from '../src/infrastructure/cloudinary/cloudinary.client';
import { mediaService } from '../src/modules/media/media.service';

const VALID_PNG = Buffer.from([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
  0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const FAKE_JPG_PDF = Buffer.from('%PDF-1.4\nfake pdf body');
const CONTRACT_ID = '550e8400-e29b-41d4-a716-446655440801';
const LANDLORD_ID = '550e8400-e29b-41d4-a716-446655440802';
const TENANT_ID = '550e8400-e29b-41d4-a716-446655440803';
const OTHER_USER_ID = '550e8400-e29b-41d4-a716-446655440804';

function buildMultipart(fieldName: string, filename: string, contentType: string, content: Buffer) {
  const boundary = '----RentMateBoundary7MA4YWxkTrZu0gW';
  const head = Buffer.from(
    `--${boundary}\r\n` +
      `Content-Disposition: form-data; name="${fieldName}"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`);
  return {
    body: Buffer.concat([head, content, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function runWithServer(
  app: express.Express,
  fn: (baseUrl: string) => Promise<void>,
): Promise<void> {
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  assert.ok(address && typeof address === 'object');
  const baseUrl = `http://127.0.0.1:${address.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
}

test('uploadLiquidationEvidence uploads buffer and maps Cloudinary failures to 502', async () => {
  const client = getCloudinaryClient();
  const origSign = client.utils.private_download_url;
  (client.utils as unknown as { private_download_url: unknown }).private_download_url = (
    publicId: string,
    format: string,
    options: { type: string; expires_at: number },
  ) =>
    `https://api.cloudinary.com/v1_1/demo/image/download?public_id=${encodeURIComponent(publicId)}&format=${format}&type=${options.type}&expires_at=${options.expires_at}`;

  try {
    const publicId = `rentmate/liquidations/${CONTRACT_ID}/ev-1`;
    const assetRef = `cloudinary-auth:v1:png:${publicId}`;
    const ok = await uploadLiquidationEvidence(CONTRACT_ID, VALID_PNG, async (buffer, options) => {
      assert.equal(buffer, VALID_PNG);
      assert.equal(options.folder, `rentmate/liquidations/${CONTRACT_ID}`);
      assert.equal(options.preset, 'sensitive');
      return {
        secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/evidence.png',
        publicId,
        format: 'png',
        deliveryType: 'authenticated',
        assetRef,
      };
    });
    assert.equal(ok.ref, assetRef);
    assert.equal(ok.publicId, publicId);
    assert.ok(ok.url.startsWith('https://api.cloudinary.com/v1_1/demo/image/download?'));
    assert.ok(ok.url.includes('type=authenticated'));

    await assert.rejects(
      () =>
        uploadLiquidationEvidence(CONTRACT_ID, VALID_PNG, async () => {
          throw new Error('cloudinary down');
        }),
      (err: unknown) =>
        err instanceof ApiError && err.statusCode === 502 && err.code === 'CLOUDINARY_UPLOAD_FAILED',
    );
  } finally {
    (client.utils as unknown as { private_download_url: unknown }).private_download_url = origSign;
  }
});

test('liquidation-evidence route enforces actor scope, contract status, magic bytes, and 5 MiB limit', async () => {
  let currentContract: { id: string; status: string; tenantId: string; landlordId: string } | null = {
    id: CONTRACT_ID,
    status: 'ACTIVE',
    tenantId: TENANT_ID,
    landlordId: LANDLORD_ID,
  };
  let uploadCalls = 0;

  const app = express();
  app.use((req, res, next) => {
    const role = String(req.headers['x-test-role'] ?? 'LANDLORD');
    const id = String(req.headers['x-test-user'] ?? LANDLORD_ID);
    res.locals.currentUser = { id, role };
    next();
  });

  const preAuth = authorizeLiquidationEvidencePreUpload(async (contractId, actor) => {
    if (!currentContract || currentContract.id !== contractId) return null;
    if (actor.role === 'LANDLORD' && currentContract.landlordId !== actor.id) return null;
    if (actor.role === 'TENANT' && currentContract.tenantId !== actor.id) return null;
    return { id: currentContract.id, status: currentContract.status };
  });

  app.post(
    '/api/v1/contracts/:contractId/liquidation-evidence',
    preAuth,
    uploadLiquidationImage('file'),
    async (req, res) => {
      uploadCalls += 1;
      const result = await uploadLiquidationEvidence(
        String(req.params.contractId),
        req.file!.buffer,
        async () => ({
          secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/ok.png',
          publicId: 'rentmate/liquidations/test-1',
          format: 'png',
          deliveryType: 'authenticated',
          assetRef: 'cloudinary-auth:v1:png:rentmate/liquidations/test-1',
        }),
      );
      res.status(201).json(result);
    },
  );
  app.use(errorHandler);

  await runWithServer(app, async (baseUrl) => {
    // 1. Landlord owner on ACTIVE -> 201
    const pngForm = buildMultipart('file', 'meter.png', 'image/png', VALID_PNG);
    const res1 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': pngForm.contentType, 'x-test-role': 'LANDLORD', 'x-test-user': LANDLORD_ID },
      body: pngForm.body,
    });
    assert.equal(res1.status, 201);
    const body1 = (await res1.json()) as { ref: string; url: string; publicId: string };
    assert.equal(body1.ref, 'cloudinary-auth:v1:png:rentmate/liquidations/test-1');
    assert.ok(body1.url.includes('/image/download?'));
    assert.equal(uploadCalls, 1);

    // 2. Primary tenant on LIQUIDATING -> 201
    currentContract!.status = 'LIQUIDATING';
    const res2 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': pngForm.contentType, 'x-test-role': 'TENANT', 'x-test-user': TENANT_ID },
      body: pngForm.body,
    });
    assert.equal(res2.status, 201);
    assert.equal(uploadCalls, 2);

    // 3. Unauthorized tenant -> 404 without upload
    const res3 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': pngForm.contentType, 'x-test-role': 'TENANT', 'x-test-user': OTHER_USER_ID },
      body: pngForm.body,
    });
    assert.equal(res3.status, 404);
    assert.equal(uploadCalls, 2);

    // 4. Draft/Terminated contract -> 409 without upload
    currentContract!.status = 'DRAFT';
    const res4 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': pngForm.contentType, 'x-test-role': 'LANDLORD', 'x-test-user': LANDLORD_ID },
      body: pngForm.body,
    });
    assert.equal(res4.status, 409);
    assert.equal(uploadCalls, 2);

    // 5. Invalid magic bytes (PDF disguised as JPG) -> 400
    currentContract!.status = 'ACTIVE';
    const fakeForm = buildMultipart('file', 'fake.jpg', 'image/jpeg', FAKE_JPG_PDF);
    const res5 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': fakeForm.contentType, 'x-test-role': 'LANDLORD', 'x-test-user': LANDLORD_ID },
      body: fakeForm.body,
    });
    assert.equal(res5.status, 400);
    assert.equal(((await res5.json()) as { code: string }).code, 'INVALID_FILE_UPLOAD');

    // 6. Oversize > 5 MiB -> 413
    const huge = Buffer.alloc(5 * 1024 * 1024 + 10);
    VALID_PNG.copy(huge);
    const hugeForm = buildMultipart('file', 'huge.png', 'image/png', huge);
    const res6 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': hugeForm.contentType, 'x-test-role': 'LANDLORD', 'x-test-user': LANDLORD_ID },
      body: hugeForm.body,
    });
    assert.equal(res6.status, 413);
    assert.equal(((await res6.json()) as { code: string }).code, 'FILE_TOO_LARGE');

    // 7. Missing file field -> 400 FILE_REQUIRED
    const res7 = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-test-role': 'LANDLORD', 'x-test-user': LANDLORD_ID },
      body: '{}',
    });
    assert.equal(res7.status, 400);
    assert.equal(((await res7.json()) as { code: string }).code, 'FILE_REQUIRED');

    currentContract = null;
  });
});

test('real liquidationRouter enforces 401/403, excludes CO_RESIDENT, handles malformed multipart, and returns 201', async () => {
  const prevSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-must-have-at-least-thirty-two-bytes';

  const origUserFind = prisma.user.findUnique;
  const origContractFind = prisma.contract.findFirst;
  const origUpload = mediaService.uploadStream;
  let capturedTenantWhere: unknown = null;
  let uploadCalls = 0;

  const app = express();
  app.use(express.json());
  app.use(liquidationRouter);
  app.use(errorHandler);

  try {
    await runWithServer(app, async (baseUrl) => {
      // Unauthenticated -> 401
      const noAuth = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
        method: 'POST',
      });
      assert.equal(noAuth.status, 401);

      // ADMIN -> 403
      (prisma.user as unknown as { findUnique: unknown }).findUnique = async () => ({
        id: OTHER_USER_ID,
        role: 'ADMIN',
        accountStatus: 'ACTIVE',
        fullName: 'Admin',
      });
      const adminRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${signAccessToken(OTHER_USER_ID)}` },
      });
      assert.equal(adminRes.status, 403);

      // CO_RESIDENT -> 404 CONTRACT_NOT_FOUND (where clause checks primary tenantId only, no contractResidents OR)
      (prisma.user as unknown as { findUnique: unknown }).findUnique = async () => ({
        id: OTHER_USER_ID,
        role: 'TENANT',
        accountStatus: 'ACTIVE',
        fullName: 'Co-resident',
      });
      (prisma.contract as unknown as { findFirst: unknown }).findFirst = async (args: { where: unknown }) => {
        capturedTenantWhere = args.where;
        return null;
      };
      (mediaService as unknown as { uploadStream: unknown }).uploadStream = async () => {
        uploadCalls += 1;
        return {
          secureUrl: 'https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/real-router.png',
          publicId: 'rentmate/liquidations/real-router',
          format: 'png',
          deliveryType: 'authenticated',
          assetRef: 'cloudinary-auth:v1:png:rentmate/liquidations/real-router',
        };
      };
      const pngForm = buildMultipart('file', 'meter.png', 'image/png', VALID_PNG);
      const coRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${signAccessToken(OTHER_USER_ID)}`,
          'content-type': pngForm.contentType,
        },
        body: pngForm.body,
      });
      assert.equal(coRes.status, 404);
      assert.deepEqual(capturedTenantWhere, { id: CONTRACT_ID, tenantId: OTHER_USER_ID });
      assert.equal(uploadCalls, 0);

      // Malformed multipart (missing boundary) -> 400 INVALID_FILE_UPLOAD
      (prisma.user as unknown as { findUnique: unknown }).findUnique = async () => ({
        id: LANDLORD_ID,
        role: 'LANDLORD',
        accountStatus: 'ACTIVE',
        fullName: 'Landlord',
      });
      (prisma.contract as unknown as { findFirst: unknown }).findFirst = async () => ({
        id: CONTRACT_ID,
        status: 'ACTIVE',
      });
      const malformedRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${signAccessToken(LANDLORD_ID)}`,
          'content-type': 'multipart/form-data',
        },
        body: Buffer.from('garbage'),
      });
      assert.equal(malformedRes.status, 400);
      assert.equal(((await malformedRes.json()) as { code: string }).code, 'INVALID_FILE_UPLOAD');
      assert.equal(uploadCalls, 0);

      // Valid owner landlord upload -> 201 { ref, url, publicId }
      const okRes = await fetch(`${baseUrl}/api/v1/contracts/${CONTRACT_ID}/liquidation-evidence`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${signAccessToken(LANDLORD_ID)}`,
          'content-type': pngForm.contentType,
        },
        body: pngForm.body,
      });
      assert.equal(okRes.status, 201);
      const okBody = (await okRes.json()) as { ref: string; url: string; publicId: string };
      assert.equal(okBody.ref, 'cloudinary-auth:v1:png:rentmate/liquidations/real-router');
      assert.equal(okBody.publicId, 'rentmate/liquidations/real-router');
      assert.ok(okBody.url.includes('/image/download?'));
      assert.ok(okBody.url.includes('type=authenticated'));
      assert.equal(uploadCalls, 1);
    });
  } finally {
    process.env.JWT_SECRET = prevSecret;
    (prisma.user as unknown as { findUnique: unknown }).findUnique = origUserFind;
    (prisma.contract as unknown as { findFirst: unknown }).findFirst = origContractFind;
    (mediaService as unknown as { uploadStream: unknown }).uploadStream = origUpload;
  }
});
