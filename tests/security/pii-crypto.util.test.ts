import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'node:test';

import {
  assertPiiKeysConfigured,
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
  maskIdCardNumber,
} from '../../src/common/utils/pii-crypto.util';

const HEX_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const HEX_HMAC_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const ALT_HEX_ENC_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const ALT_HEX_HMAC_KEY = 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb';

const BASE64_ENC_KEY = crypto.randomBytes(32).toString('base64');
const BASE64_HMAC_KEY = crypto.randomBytes(32).toString('base64');

function flipOneByteInBase64(b64: string): string {
  const buf = Buffer.from(b64, 'base64');
  buf[0] ^= 0x01;
  return buf.toString('base64');
}

describe('pii-crypto.util', () => {
  let savedEncKey: string | undefined;
  let savedHmacKey: string | undefined;

  beforeEach(() => {
    savedEncKey = process.env.PII_ENCRYPTION_KEY;
    savedHmacKey = process.env.PII_HMAC_KEY;
    delete process.env.PII_ENCRYPTION_KEY;
    delete process.env.PII_HMAC_KEY;
  });

  afterEach(() => {
    if (savedEncKey === undefined) {
      delete process.env.PII_ENCRYPTION_KEY;
    } else {
      process.env.PII_ENCRYPTION_KEY = savedEncKey;
    }
    if (savedHmacKey === undefined) {
      delete process.env.PII_HMAC_KEY;
    } else {
      process.env.PII_HMAC_KEY = savedHmacKey;
    }
  });

  describe('assertPiiKeysConfigured', () => {
    test('accepts 64-char hex keys (lowercase and uppercase)', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      process.env.PII_HMAC_KEY = HEX_HMAC_KEY.toUpperCase();
      assert.doesNotThrow(() => assertPiiKeysConfigured());
    });

    test('accepts 32-byte base64 keys', () => {
      process.env.PII_ENCRYPTION_KEY = BASE64_ENC_KEY;
      process.env.PII_HMAC_KEY = BASE64_HMAC_KEY;
      assert.doesNotThrow(() => assertPiiKeysConfigured());
    });

    test('throws mentioning PII_ENCRYPTION_KEY and npm run pii:keygen when missing', () => {
      process.env.PII_HMAC_KEY = HEX_HMAC_KEY;
      assert.throws(
        () => assertPiiKeysConfigured(),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('PII_ENCRYPTION_KEY') &&
          err.message.includes('npm run pii:keygen'),
      );
    });

    test('throws mentioning PII_HMAC_KEY and npm run pii:keygen when missing', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      assert.throws(
        () => assertPiiKeysConfigured(),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('PII_HMAC_KEY') &&
          err.message.includes('npm run pii:keygen'),
      );
    });

    test('throws on short or malformed keys without leaking the key value', () => {
      const badValues = [
        'short-secret-never-leak-this',
        '0'.repeat(63),
        '0'.repeat(65),
        'z'.repeat(64),
        crypto.randomBytes(16).toString('base64'),
        // Non-canonical base64 padding bits set (last char before '=' changed)
        `${BASE64_ENC_KEY.slice(0, 42)}B=`,
        `${HEX_ENC_KEY.slice(0, 62)}!!`,
      ];

      for (const bad of badValues) {
        process.env.PII_ENCRYPTION_KEY = bad;
        process.env.PII_HMAC_KEY = HEX_HMAC_KEY;
        assert.throws(
          () => assertPiiKeysConfigured(),
          (err: unknown) =>
            err instanceof Error &&
            err.message.includes('PII_ENCRYPTION_KEY') &&
            err.message.includes('npm run pii:keygen') &&
            !err.message.includes(bad),
        );

        process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
        process.env.PII_HMAC_KEY = bad;
        assert.throws(
          () => assertPiiKeysConfigured(),
          (err: unknown) =>
            err instanceof Error &&
            err.message.includes('PII_HMAC_KEY') &&
            err.message.includes('npm run pii:keygen') &&
            !err.message.includes(bad),
        );
      }
    });
  });

  describe('encryptIdCardNumber & decryptIdCardNumber', () => {
    test('encrypts to v1 format with distinct ciphertexts per call and round-trips cleanly', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;

      const c1 = encryptIdCardNumber('079204001234');
      const c2 = encryptIdCardNumber(' 079204001234 ');

      assert.ok(c1.startsWith('v1:'));
      assert.ok(c2.startsWith('v1:'));
      assert.equal(c1.split(':').length, 4);
      assert.notEqual(c1, c2);

      assert.equal(decryptIdCardNumber(c1), '079204001234');
      assert.equal(decryptIdCardNumber(c2), '079204001234');
    });

    test('round-trips cleanly with base64 encryption key', () => {
      process.env.PII_ENCRYPTION_KEY = BASE64_ENC_KEY;

      const encrypted = encryptIdCardNumber('079204001234');
      assert.equal(decryptIdCardNumber(encrypted), '079204001234');
    });

    test('throws on empty or whitespace plaintext when encrypting', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;

      assert.throws(() => encryptIdCardNumber(''));
      assert.throws(() => encryptIdCardNumber('   '));
    });

    test('throws config error when encrypting or decrypting v1 without key', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      const encrypted = encryptIdCardNumber('079204001234');

      delete process.env.PII_ENCRYPTION_KEY;
      assert.throws(
        () => encryptIdCardNumber('079204001234'),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('PII_ENCRYPTION_KEY') &&
          err.message.includes('npm run pii:keygen'),
      );
      assert.throws(
        () => decryptIdCardNumber(encrypted),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('PII_ENCRYPTION_KEY') &&
          err.message.includes('npm run pii:keygen'),
      );
    });

    test('throws when decrypting with the wrong key', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      const encrypted = encryptIdCardNumber('079204001234');

      process.env.PII_ENCRYPTION_KEY = ALT_HEX_ENC_KEY;
      assert.throws(() => decryptIdCardNumber(encrypted));
    });

    test('throws when one byte of ciphertext, authTag, or IV is tampered', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      const encrypted = encryptIdCardNumber('079204001234');
      const [ver, iv, tag, ct] = encrypted.split(':');

      const tamperedIv = `${ver}:${flipOneByteInBase64(iv)}:${tag}:${ct}`;
      const tamperedTag = `${ver}:${iv}:${flipOneByteInBase64(tag)}:${ct}`;
      const tamperedCt = `${ver}:${iv}:${tag}:${flipOneByteInBase64(ct)}`;

      assert.throws(() => decryptIdCardNumber(tamperedIv));
      assert.throws(() => decryptIdCardNumber(tamperedTag));
      assert.throws(() => decryptIdCardNumber(tamperedCt));
    });

    test('throws on malformed v1 payloads and never returns ciphertext', () => {
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
      const validIv = crypto.randomBytes(12).toString('base64');
      const validTag = crypto.randomBytes(16).toString('base64');
      const shortIv = crypto.randomBytes(11).toString('base64');
      const shortTag = crypto.randomBytes(15).toString('base64');

      const malformed = [
        'v1:bad',
        `v1:${validIv}:${validTag}:AAAA:extra`,
        `v1:${validIv}:${validTag}:`,
        `v1:${shortIv}:${validTag}:AAAA`,
        `v1:${validIv}:${shortTag}:AAAA`,
        `v1:!!!:${validTag}:AAAA`,
      ];

      for (const value of malformed) {
        assert.throws(() => decryptIdCardNumber(value));
      }
    });

    test('returns null for null, undefined, empty, or whitespace-only input', () => {
      assert.equal(decryptIdCardNumber(null), null);
      assert.equal(decryptIdCardNumber(undefined), null);
      assert.equal(decryptIdCardNumber(''), null);
      assert.equal(decryptIdCardNumber('   '), null);
    });

    test('returns legacy plaintext CCCD/CMND without requiring keys', () => {
      assert.equal(decryptIdCardNumber('079204001234'), '079204001234');
      assert.equal(decryptIdCardNumber('123456789'), '123456789');
      assert.equal(decryptIdCardNumber(' 079204001234 '), '079204001234');
    });

    test('throws on invalid non-v1 string without echoing raw sensitive input', () => {
      assert.throws(
        () => decryptIdCardNumber('not-a-cccd'),
        (err: unknown) =>
          err instanceof Error &&
          err.message === 'Dữ liệu số CCCD/CMND không hợp lệ' &&
          !err.message.includes('not-a-cccd'),
      );
    });
  });

  describe('computeIdCardBlindIndex', () => {
    test('trims input and returns deterministic 64-char lowercase hex HMAC-SHA256', () => {
      process.env.PII_HMAC_KEY = HEX_HMAC_KEY;

      const idx1 = computeIdCardBlindIndex(' 079204001234 ');
      const idx2 = computeIdCardBlindIndex('079204001234');

      assert.equal(idx1, idx2);
      assert.equal(idx1.length, 64);
      assert.match(idx1, /^[0-9a-f]{64}$/);
    });

    test('changes digest when PII_HMAC_KEY changes', () => {
      process.env.PII_HMAC_KEY = HEX_HMAC_KEY;
      const idx1 = computeIdCardBlindIndex('079204001234');

      process.env.PII_HMAC_KEY = ALT_HEX_HMAC_KEY;
      const idx2 = computeIdCardBlindIndex('079204001234');

      assert.notEqual(idx1, idx2);
    });

    test('throws on empty input or missing PII_HMAC_KEY', () => {
      process.env.PII_HMAC_KEY = HEX_HMAC_KEY;
      assert.throws(() => computeIdCardBlindIndex(''));
      assert.throws(() => computeIdCardBlindIndex('   '));

      delete process.env.PII_HMAC_KEY;
      assert.throws(
        () => computeIdCardBlindIndex('079204001234'),
        (err: unknown) =>
          err instanceof Error &&
          err.message.includes('PII_HMAC_KEY') &&
          err.message.includes('npm run pii:keygen'),
      );
    });
  });

  describe('maskIdCardNumber', () => {
    test('masks all but last 4 characters and handles short/blank/null inputs', () => {
      assert.equal(maskIdCardNumber('079204001234'), '********1234');
      assert.equal(maskIdCardNumber(' 079204001234 '), '********1234');
      assert.equal(maskIdCardNumber('1234'), '****');
      assert.equal(maskIdCardNumber('12'), '**');
      assert.equal(maskIdCardNumber(null), null);
      assert.equal(maskIdCardNumber(undefined), null);
      assert.equal(maskIdCardNumber('   '), null);
    });
  });
});
