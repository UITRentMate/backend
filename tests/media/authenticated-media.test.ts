import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
import { afterEach, describe, test } from 'node:test';

import { ApiError } from '../../src/common/errors/api-error';
import { extractCloudinaryPublicId } from '../../src/common/utils/cloudinary.util';
import { getCloudinaryClient } from '../../src/infrastructure/cloudinary/cloudinary.client';
import {
  MediaService,
  buildAuthenticatedAssetRef,
  canonicalizeUploadedEvidenceRef,
  parseAuthenticatedAssetRef,
  resolveAssetUrl,
} from '../../src/modules/media/media.service';

const undo: Array<() => void> = [];
const originalCloudName = process.env.CLOUDINARY_CLOUD_NAME;
const originalTtl = process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS;

afterEach(() => {
  while (undo.length) undo.pop()!();
  if (originalCloudName === undefined) {
    delete process.env.CLOUDINARY_CLOUD_NAME;
  } else {
    process.env.CLOUDINARY_CLOUD_NAME = originalCloudName;
  }
  if (originalTtl === undefined) {
    delete process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS;
  } else {
    process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS = originalTtl;
  }
});

function stub(delegate: any, name: string, implementation: (...args: any[]) => any) {
  const original = delegate[name];
  delegate[name] = implementation;
  undo.push(() => {
    delegate[name] = original;
  });
}

describe('authenticated asset refs', () => {
  test('buildAuthenticatedAssetRef and parseAuthenticatedAssetRef round-trip valid refs', () => {
    const publicId = 'rentmate/verifications/user-1/cccd_front_12345';
    const ref = buildAuthenticatedAssetRef(publicId, 'jpg');
    assert.equal(ref, `cloudinary-auth:v1:jpg:${publicId}`);

    const parsed = parseAuthenticatedAssetRef(ref);
    assert.deepEqual(parsed, { format: 'jpg', publicId });
  });

  test('buildAuthenticatedAssetRef rejects invalid format and unsafe publicId', () => {
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/verifications/a', 'JPG'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/verifications/a', 'png;x'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/verifications/a', ''));
    assert.throws(() => buildAuthenticatedAssetRef('', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('../secret/id', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/../secret', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/has space/id', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/has\tid', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('/rentmate/leading', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate/trailing/', 'png'));
    assert.throws(() => buildAuthenticatedAssetRef('rentmate//double', 'png'));
  });

  test('parseAuthenticatedAssetRef returns null for malformed refs', () => {
    const invalidRefs = [
      '',
      'cloudinary-auth:v2:png:rentmate/a/b',
      'cloudinary-auth:v1:PNG:rentmate/a/b',
      'cloudinary-auth:v1:png-ext:rentmate/a/b',
      'cloudinary-auth:v1::rentmate/a/b',
      'cloudinary-auth:v1:png:',
      'cloudinary-auth:v1:png:../traversal',
      'cloudinary-auth:v1:png:rentmate/../traversal',
      'cloudinary-auth:v1:png:rentmate/a b',
      'cloudinary-auth:v1:png:/rentmate/a',
      'cloudinary-auth:v1:png:rentmate/a/',
      'cloudinary-auth:v1:png:rentmate//a',
      'cloudinary-auth:v1:png:rentmate/./a',
      'cloudinary-auth:garbage',
      'https://res.cloudinary.com/demo/image/upload/v1/rentmate/a.png',
    ];

    for (const ref of invalidRefs) {
      assert.equal(parseAuthenticatedAssetRef(ref), null, `expected null for ${ref}`);
    }
  });
});

describe('resolveAssetUrl', () => {
  test('generates signed private_download_url with expected options and default TTL 600', () => {
    const client = getCloudinaryClient();
    const calls: Array<{ publicId: string; format: string; options: any }> = [];
    stub(client.utils, 'private_download_url', (publicId: string, format: string, options: any) => {
      calls.push({ publicId, format, options });
      return `https://api.cloudinary.com/v1_1/test-cloud/image/download?public_id=${encodeURIComponent(publicId)}&format=${format}&expires_at=${options.expires_at}`;
    });

    delete process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS;
    const nowMs = 1_700_000_000_500;
    const url = resolveAssetUrl('cloudinary-auth:v1:webp:rentmate/deposits/dep-1/proof', { nowMs });

    assert.equal(calls.length, 1);
    assert.deepEqual(calls[0], {
      publicId: 'rentmate/deposits/dep-1/proof',
      format: 'webp',
      options: {
        type: 'authenticated',
        resource_type: 'image',
        attachment: false,
        expires_at: 1_700_000_000 + 600,
      },
    });
    assert.ok(url?.includes('expires_at=1700000600'));
  });

  test('falls back to 600 for invalid TTL and clamps values above 3600', () => {
    const client = getCloudinaryClient();
    const expiries: number[] = [];
    stub(client.utils, 'private_download_url', (_publicId: string, _format: string, options: any) => {
      expiries.push(options.expires_at);
      return 'https://api.cloudinary.com/v1_1/test-cloud/image/download?ok=1';
    });

    const ref = 'cloudinary-auth:v1:png:rentmate/deposits/d-1/p';
    const nowMs = 1_700_000_000_000;
    const base = 1_700_000_000;

    for (const bad of ['0', '-5', 'NaN', 'abc', '']) {
      process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS = bad;
      resolveAssetUrl(ref, { nowMs });
    }
    process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS = '99999';
    resolveAssetUrl(ref, { nowMs });
    process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS = '120';
    resolveAssetUrl(ref, { nowMs });
    resolveAssetUrl(ref, { nowMs, ttlSeconds: 99999 });
    resolveAssetUrl(ref, { nowMs, ttlSeconds: 0 });
    resolveAssetUrl(ref, { nowMs, ttlSeconds: -10 });

    assert.deepEqual(expiries, [
      base + 600,
      base + 600,
      base + 600,
      base + 600,
      base + 600,
      base + 3600,
      base + 120,
      base + 3600,
      base + 600,
      base + 600,
    ]);
  });

  test('fails closed returning null on malformed cloudinary-auth ref', () => {
    const client = getCloudinaryClient();
    let called = false;
    stub(client.utils, 'private_download_url', () => {
      called = true;
      return 'should-not-happen';
    });

    assert.equal(resolveAssetUrl('cloudinary-auth:v1:PNG:rentmate/secret'), null);
    assert.equal(resolveAssetUrl('cloudinary-auth:v1:png:../secret'), null);
    assert.equal(resolveAssetUrl('cloudinary-auth:corrupt'), null);
    assert.equal(called, false);
  });

  test('preserves null/undefined/empty and passes through placehold.co and legacy upload URLs', () => {
    assert.equal(resolveAssetUrl(null), null);
    assert.equal(resolveAssetUrl(undefined), null);
    assert.equal(resolveAssetUrl(''), '');

    const placeholder = 'https://placehold.co/600x400';
    const legacy = 'https://res.cloudinary.com/demo/image/upload/v1731835000/rentmate/rooms/r-1/img.webp';
    assert.equal(resolveAssetUrl(placeholder), placeholder);
    assert.equal(resolveAssetUrl(legacy), legacy);
  });
});

describe('MediaService uploadStream presets and deleteResource', () => {
  function mockUploadStream(response: { secure_url: string; public_id: string; format?: string }) {
    const client = getCloudinaryClient();
    let capturedOptions: any = null;
    stub(client.uploader, 'upload_stream', (options: any, callback: any) => {
      capturedOptions = options;
      return new Writable({
        write(_chunk, _encoding, next) {
          next();
        },
        final(next) {
          callback(null, response);
          next();
        },
      });
    });
    return () => capturedOptions;
  }

  test('kyc preset uploads as authenticated with width 2400, quality 90, flags strip_profile', async () => {
    const getOptions = mockUploadStream({
      secure_url: 'https://res.cloudinary.com/test/image/authenticated/s--sig--/v1/rentmate/verifications/u-1/cccd.jpg',
      public_id: 'rentmate/verifications/u-1/cccd',
      format: 'JPG',
    });

    const service = new MediaService();
    const res = await service.uploadStream(Buffer.from([0xff, 0xd8, 0xff]), {
      publicId: 'rentmate/verifications/u-1/cccd',
      preset: 'kyc',
    });

    const opts = getOptions();
    assert.equal(opts.type, 'authenticated');
    assert.equal(opts.resource_type, 'image');
    assert.equal(opts.overwrite, true);
    assert.deepEqual(opts.transformation, {
      crop: 'limit',
      width: 2400,
      quality: 90,
      flags: 'strip_profile',
    });
    assert.deepEqual(res, {
      secureUrl: 'https://res.cloudinary.com/test/image/authenticated/s--sig--/v1/rentmate/verifications/u-1/cccd.jpg',
      publicId: 'rentmate/verifications/u-1/cccd',
      format: 'jpg',
      deliveryType: 'authenticated',
      assetRef: 'cloudinary-auth:v1:jpg:rentmate/verifications/u-1/cccd',
    });
  });

  test('sensitive preset uploads as authenticated with width 1920, quality auto, flags strip_profile', async () => {
    const getOptions = mockUploadStream({
      secure_url: 'https://res.cloudinary.com/test/image/authenticated/s--sig--/v1/rentmate/deposits/d-1/proof.png',
      public_id: 'rentmate/deposits/d-1/proof',
      format: 'png',
    });

    const service = new MediaService();
    const res = await service.uploadStream(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
      publicId: 'rentmate/deposits/d-1/proof',
      preset: 'sensitive',
    });

    const opts = getOptions();
    assert.equal(opts.type, 'authenticated');
    assert.equal(opts.resource_type, 'image');
    assert.equal(opts.overwrite, true);
    assert.deepEqual(opts.transformation, {
      crop: 'limit',
      width: 1920,
      quality: 'auto',
      flags: 'strip_profile',
    });
    assert.equal(res.deliveryType, 'authenticated');
    assert.equal(res.format, 'png');
    assert.equal(res.assetRef, 'cloudinary-auth:v1:png:rentmate/deposits/d-1/proof');
  });

  test('authenticated presets cannot be downgraded to upload and keep strip_profile flag', async () => {
    const getOptions = mockUploadStream({
      secure_url: 'https://res.cloudinary.com/test/image/authenticated/s--sig--/v1/rentmate/verifications/u-2/cccd.png',
      public_id: 'rentmate/verifications/u-2/cccd',
      format: 'png',
    });

    const service = new MediaService();
    const res = await service.uploadStream(Buffer.from([0x89, 0x50, 0x4e, 0x47]), {
      publicId: 'rentmate/verifications/u-2/cccd',
      preset: 'kyc',
      deliveryType: 'upload',
      transformation: { width: 2000, flags: 'other' },
    });

    const opts = getOptions();
    assert.equal(opts.type, 'authenticated');
    assert.equal(opts.transformation.width, 2000);
    assert.equal(opts.transformation.flags, 'strip_profile');
    assert.equal(res.deliveryType, 'authenticated');
    assert.equal(res.assetRef, 'cloudinary-auth:v1:png:rentmate/verifications/u-2/cccd');
  });

  test('authenticated upload rejects cleanly when Cloudinary omits or returns invalid format', async () => {
    mockUploadStream({
      secure_url: 'https://res.cloudinary.com/test/image/authenticated/v1/rentmate/deposits/d-2/proof',
      public_id: 'rentmate/deposits/d-2/proof',
    });

    const service = new MediaService();
    await assert.rejects(() =>
      service.uploadStream(Buffer.from([0xff, 0xd8, 0xff]), {
        publicId: 'rentmate/deposits/d-2/proof',
        preset: 'sensitive',
      }),
    );
  });

  test('default preset keeps public upload behavior and honors caller transformation override', async () => {
    const getOptions = mockUploadStream({
      secure_url: 'https://res.cloudinary.com/test/image/upload/v1/rentmate/avatars/u-1/av.webp',
      public_id: 'rentmate/avatars/u-1/av',
      format: 'webp',
    });

    const service = new MediaService();
    const res = await service.uploadStream(Buffer.from([0xff, 0xd8, 0xff]), {
      publicId: 'rentmate/avatars/u-1/av',
      transformation: {
        width: 512,
        height: 512,
        crop: 'fill',
        gravity: 'face',
      },
    });

    const opts = getOptions();
    assert.equal(opts.type, 'upload');
    assert.equal(opts.fetch_format, 'auto');
    assert.equal(opts.quality, 'auto');
    assert.equal(opts.width, 512);
    assert.equal(opts.height, 512);
    assert.equal(opts.crop, 'fill');
    assert.equal(opts.gravity, 'face');
    assert.deepEqual(res, {
      secureUrl: 'https://res.cloudinary.com/test/image/upload/v1/rentmate/avatars/u-1/av.webp',
      publicId: 'rentmate/avatars/u-1/av',
      format: 'webp',
      deliveryType: 'upload',
      assetRef: 'https://res.cloudinary.com/test/image/upload/v1/rentmate/avatars/u-1/av.webp',
    });
  });

  test('deleteResource passes type authenticated for ref strings and explicit option', async () => {
    const client = getCloudinaryClient();
    const calls: Array<{ publicId: string; options: any }> = [];
    stub(client.uploader, 'destroy', async (publicId: string, options: any) => {
      calls.push({ publicId, options });
      return { result: 'ok' };
    });

    const service = new MediaService();
    assert.equal(
      await service.deleteResource('cloudinary-auth:v1:png:rentmate/deposits/d-1/proof'),
      true,
    );
    assert.equal(
      await service.deleteResource('rentmate/verifications/u-1/cccd', { type: 'authenticated' }),
      true,
    );
    assert.equal(await service.deleteResource('rentmate/rooms/r-1/img'), true);
    assert.equal(await service.deleteResource('cloudinary-auth:v1:png:../bad'), false);

    assert.deepEqual(calls, [
      {
        publicId: 'rentmate/deposits/d-1/proof',
        options: { invalidate: true, type: 'authenticated' },
      },
      {
        publicId: 'rentmate/verifications/u-1/cccd',
        options: { invalidate: true, type: 'authenticated' },
      },
      {
        publicId: 'rentmate/rooms/r-1/img',
        options: { invalidate: true },
      },
    ]);
  });
});

describe('extractCloudinaryPublicId', () => {
  test('extracts publicId from authenticated refs, /authenticated/ URLs, and /upload/ URLs', () => {
    assert.equal(
      extractCloudinaryPublicId('cloudinary-auth:v1:jpg:rentmate/verifications/u-1/cccd_front'),
      'rentmate/verifications/u-1/cccd_front',
    );
    assert.equal(extractCloudinaryPublicId('cloudinary-auth:v1:png:../bad'), null);
    assert.equal(
      extractCloudinaryPublicId(
        'https://res.cloudinary.com/demo/image/authenticated/s--AbCd1234--/v1731835000/rentmate/deposits/d-1/proof.png',
      ),
      'rentmate/deposits/d-1/proof',
    );
    assert.equal(
      extractCloudinaryPublicId(
        'https://res.cloudinary.com/demo/image/authenticated/s--AbCd1234--/rentmate/deposits/d-1/proof.png?x=1',
      ),
      'rentmate/deposits/d-1/proof',
    );
    assert.equal(
      extractCloudinaryPublicId(
        'https://res.cloudinary.com/demo/image/upload/c_limit,w_1920/v1731835000/rentmate/rooms/r-1/img-1.webp',
      ),
      'rentmate/rooms/r-1/img-1',
    );
    assert.equal(
      extractCloudinaryPublicId('https://evil.example/?u=https://res.cloudinary.com/demo/image/upload/v1/a.png'),
      null,
    );
  });
});

describe('canonicalizeUploadedEvidenceRef', () => {
  test('accepts valid cloudinary-auth ref and matching-cloud private_download_url', () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'rentmate-prod';

    const ref = 'cloudinary-auth:v1:png:rentmate/liquidations/abc/ev-1';
    assert.equal(canonicalizeUploadedEvidenceRef(`  ${ref}  `, 'rentmate/liquidations/abc'), ref);
    assert.equal(canonicalizeUploadedEvidenceRef(ref, 'rentmate/liquidations/abc/'), ref);

    const signedUrl =
      'https://api.cloudinary.com/v1_1/rentmate-prod/image/download?public_id=rentmate%2Fliquidations%2Fabc%2Fev-2&format=webp&type=authenticated&expires_at=1700000600';
    assert.equal(
      canonicalizeUploadedEvidenceRef(signedUrl, 'rentmate/liquidations/abc'),
      'cloudinary-auth:v1:webp:rentmate/liquidations/abc/ev-2',
    );
  });

  test('rejects prefix mismatch (abc/ vs abc2/), foreign cloud, wrong type, and malformed refs with 422', () => {
    process.env.CLOUDINARY_CLOUD_NAME = 'rentmate-prod';

    const cases: Array<[string, string | undefined]> = [
      ['cloudinary-auth:v1:png:rentmate/liquidations/abc2/ev-1', 'rentmate/liquidations/abc'],
      ['cloudinary-auth:v1:png:rentmate/liquidations/abc2/ev-1', 'rentmate/liquidations/abc/'],
      [
        'https://api.cloudinary.com/v1_1/foreign-cloud/image/download?public_id=rentmate%2Fliquidations%2Fabc%2Fev-1&format=png&type=authenticated',
        'rentmate/liquidations/abc',
      ],
      [
        'https://api.cloudinary.com/v1_1/rentmate-prod/image/download?public_id=rentmate%2Fliquidations%2Fabc%2Fev-1&format=png&type=upload',
        'rentmate/liquidations/abc',
      ],
      [
        'https://api.cloudinary.com/v1_1/rentmate-prod/image/download?public_id=rentmate%2Fliquidations%2Fabc%2F..%2Fother%2Fev-1&format=png&type=authenticated',
        'rentmate/liquidations/abc',
      ],
      [
        'https://api.cloudinary.com/v1_1/rentmate-prod/image/download?public_id=rentmate%2Fliquidations%2Fabc%2Fev-1&format=PNG&type=authenticated',
        'rentmate/liquidations/abc',
      ],
      [
        'https://res.cloudinary.com/rentmate-prod/image/upload/v1/rentmate/liquidations/abc/ev-1.png',
        'rentmate/liquidations/abc',
      ],
      ['https://placehold.co/600x400', 'rentmate/liquidations/abc'],
      ['cloudinary-auth:v1:png:../evil', undefined],
      ['   ', undefined],
    ];

    for (const [value, prefix] of cases) {
      assert.throws(
        () => canonicalizeUploadedEvidenceRef(value, prefix),
        (err: unknown) =>
          err instanceof ApiError &&
          err.statusCode === 422 &&
          err.code === 'INVALID_EVIDENCE_REF',
        `expected 422 INVALID_EVIDENCE_REF for ${value}`,
      );
    }
  });

  test('fails closed with 422 for private_download_url when CLOUDINARY_CLOUD_NAME is unset', () => {
    delete process.env.CLOUDINARY_CLOUD_NAME;
    const url =
      'https://api.cloudinary.com/v1_1/rentmate-prod/image/download?public_id=rentmate%2Fliquidations%2Fabc%2Fev-1&format=png&type=authenticated';

    assert.throws(
      () => canonicalizeUploadedEvidenceRef(url, 'rentmate/liquidations/abc'),
      (err: unknown) =>
        err instanceof ApiError &&
        err.statusCode === 422 &&
        err.code === 'INVALID_EVIDENCE_REF',
    );
  });
});
