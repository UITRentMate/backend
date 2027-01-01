import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, test } from 'node:test';

import {
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
} from '../../src/common/utils/pii-crypto.util';
import {
  applyPlannedUpdates,
  parseBackfillArgs,
  planUserPiiBackfill,
} from '../../prisma/scripts/backfill-pii-encryption';

const HEX_ENC_KEY = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const HEX_HMAC_KEY = 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210';
const ALT_HEX_ENC_KEY = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';

describe('backfill-pii-encryption', () => {
  let savedEncKey: string | undefined;
  let savedHmacKey: string | undefined;

  beforeEach(() => {
    savedEncKey = process.env.PII_ENCRYPTION_KEY;
    savedHmacKey = process.env.PII_HMAC_KEY;
    process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;
    process.env.PII_HMAC_KEY = HEX_HMAC_KEY;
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

  describe('parseBackfillArgs', () => {
    test('defaults to dry-run mode', () => {
      assert.deepEqual(parseBackfillArgs([]), { apply: false, dryRun: true });
    });

    test('accepts explicit --dry-run or --apply', () => {
      assert.deepEqual(parseBackfillArgs(['--dry-run']), { apply: false, dryRun: true });
      assert.deepEqual(parseBackfillArgs(['--apply']), { apply: true, dryRun: false });
    });

    test('rejects passing both --apply and --dry-run', () => {
      assert.throws(() => parseBackfillArgs(['--apply', '--dry-run']), /--apply.*--dry-run|--dry-run.*--apply/i);
    });

    test('rejects unknown flags', () => {
      assert.throws(() => parseBackfillArgs(['--force']), /--force/);
    });
  });

  describe('planUserPiiBackfill', () => {
    test('encrypts legacy plaintext rows and computes matching 64-char blind index', () => {
      const plan = planUserPiiBackfill([
        { id: 'user-1', idCardNumber: '079204001234', idCardNumberHash: null },
        { id: 'user-2', idCardNumber: ' 123456789 ', idCardNumberHash: null },
      ]);

      assert.equal(plan.scanned, 2);
      assert.equal(plan.collisions.length, 0);
      assert.equal(plan.errors.length, 0);
      assert.equal(plan.skippedIds.length, 0);
      assert.equal(plan.updates.length, 2);
      assert.equal(plan.safeUpdates.length, 2);

      const u1 = plan.updates[0];
      assert.equal(u1.id, 'user-1');
      assert.equal(u1.action, 'encrypt_and_hash');
      assert.equal(u1.expectedIdCardNumber, '079204001234');
      assert.equal(u1.expectedIdCardNumberHash, null);
      assert.ok(u1.idCardNumber?.startsWith('v1:'));
      assert.equal(decryptIdCardNumber(u1.idCardNumber), '079204001234');
      assert.match(u1.idCardNumberHash, /^[0-9a-f]{64}$/);
      assert.equal(u1.idCardNumberHash, computeIdCardBlindIndex('079204001234'));

      const u2 = plan.updates[1];
      assert.equal(u2.id, 'user-2');
      assert.equal(u2.action, 'encrypt_and_hash');
      assert.equal(u2.expectedIdCardNumber, ' 123456789 ');
      assert.equal(u2.expectedIdCardNumberHash, null);
      assert.ok(u2.idCardNumber?.startsWith('v1:'));
      assert.equal(decryptIdCardNumber(u2.idCardNumber), '123456789');
      assert.equal(u2.idCardNumberHash, computeIdCardBlindIndex('123456789'));
    });

    test('backfills missing or stale idCardNumberHash on already-v1 encrypted rows without re-encrypting', () => {
      const ciphertext = encryptIdCardNumber('079204001234');
      const otherCiphertext = encryptIdCardNumber('074204005591');
      const staleHash = '0'.repeat(64);

      const plan = planUserPiiBackfill([
        { id: 'user-missing-hash', idCardNumber: ciphertext, idCardNumberHash: null },
        { id: 'user-stale-hash', idCardNumber: otherCiphertext, idCardNumberHash: staleHash },
      ]);

      assert.equal(plan.scanned, 2);
      assert.equal(plan.collisions.length, 0);
      assert.equal(plan.errors.length, 0);
      assert.equal(plan.updates.length, 2);

      assert.equal(plan.updates[0].id, 'user-missing-hash');
      assert.equal(plan.updates[0].action, 'backfill_hash');
      assert.equal(plan.updates[0].idCardNumber, undefined);
      assert.equal(plan.updates[0].expectedIdCardNumber, ciphertext);
      assert.equal(plan.updates[0].expectedIdCardNumberHash, null);
      assert.equal(plan.updates[0].idCardNumberHash, computeIdCardBlindIndex('079204001234'));

      assert.equal(plan.updates[1].id, 'user-stale-hash');
      assert.equal(plan.updates[1].action, 'backfill_hash');
      assert.equal(plan.updates[1].idCardNumber, undefined);
      assert.equal(plan.updates[1].expectedIdCardNumber, otherCiphertext);
      assert.equal(plan.updates[1].expectedIdCardNumberHash, staleHash);
      assert.equal(plan.updates[1].idCardNumberHash, computeIdCardBlindIndex('074204005591'));
    });

    test('skips already-encrypted rows with matching blind index (idempotent)', () => {
      const plain = '079204001234';
      const plan = planUserPiiBackfill([
        {
          id: 'user-ready',
          idCardNumber: encryptIdCardNumber(plain),
          idCardNumberHash: computeIdCardBlindIndex(plain),
        },
        {
          id: 'user-null',
          idCardNumber: null,
          idCardNumberHash: null,
        },
        {
          id: 'user-blank',
          idCardNumber: '   ',
          idCardNumberHash: null,
        },
      ]);

      assert.equal(plan.scanned, 3);
      assert.deepEqual(plan.skippedIds, ['user-ready', 'user-null', 'user-blank']);
      assert.equal(plan.updates.length, 0);
      assert.equal(plan.safeUpdates.length, 0);
      assert.equal(plan.collisions.length, 0);
      assert.equal(plan.errors.length, 0);
    });

    test('detects duplicate CCCD across already-hashed and legacy rows without echoing plaintext', () => {
      const duplicatePlain = '079204009999';
      const uniquePlain = '075204008812';
      const plan = planUserPiiBackfill([
        {
          id: 'user-existing-enc',
          idCardNumber: encryptIdCardNumber(duplicatePlain),
          idCardNumberHash: computeIdCardBlindIndex(duplicatePlain),
        },
        {
          id: 'user-legacy-dup',
          idCardNumber: ` ${duplicatePlain} `,
          idCardNumberHash: null,
        },
        {
          id: 'user-unique',
          idCardNumber: uniquePlain,
          idCardNumberHash: null,
        },
      ]);

      assert.equal(plan.scanned, 3);
      assert.equal(plan.errors.length, 0);
      assert.equal(plan.collisions.length, 1);
      assert.deepEqual(plan.collisions[0].userIds, ['user-existing-enc', 'user-legacy-dup']);
      assert.equal(plan.collidingUserIds.has('user-existing-enc'), true);
      assert.equal(plan.collidingUserIds.has('user-legacy-dup'), true);
      assert.equal(plan.collidingUserIds.has('user-unique'), false);
      assert.deepEqual(
        plan.safeUpdates.map((item) => item.id),
        ['user-unique'],
      );

      const serialized = JSON.stringify({
        collisions: plan.collisions,
        errors: plan.errors,
        skippedIds: plan.skippedIds,
      });
      assert.equal(serialized.includes(duplicatePlain), false);
    });

    test('records invalid legacy values and undecryptable v1 values in errors without leaking raw input', () => {
      process.env.PII_ENCRYPTION_KEY = ALT_HEX_ENC_KEY;
      const wrongKeyCiphertext = encryptIdCardNumber('079204001111');
      process.env.PII_ENCRYPTION_KEY = HEX_ENC_KEY;

      const rawBad = 'BAD-CCCD-SECRET-123';
      const plan = planUserPiiBackfill([
        { id: 'user-bad-legacy', idCardNumber: rawBad, idCardNumberHash: null },
        { id: 'user-wrong-key', idCardNumber: wrongKeyCiphertext, idCardNumberHash: null },
      ]);

      assert.equal(plan.errors.length, 2);
      assert.deepEqual(
        plan.errors.map((e) => e.id),
        ['user-bad-legacy', 'user-wrong-key'],
      );
      const serialized = JSON.stringify(plan.errors);
      assert.equal(serialized.includes(rawBad), false);
      assert.equal(serialized.includes(wrongKeyCiphertext), false);
      assert.equal(serialized.includes('079204001111'), false);
      assert.equal(plan.updates.length, 0);
    });

    test('records whitespace-only decrypted v1 plaintext as a row error instead of throwing', () => {
      const iv = crypto.randomBytes(12);
      const cipher = crypto.createCipheriv('aes-256-gcm', Buffer.from(HEX_ENC_KEY, 'hex'), iv);
      const ct = Buffer.concat([cipher.update('   ', 'utf8'), cipher.final()]);
      const tag = cipher.getAuthTag();
      const whitespaceCiphertext = `v1:${iv.toString('base64')}:${tag.toString('base64')}:${ct.toString('base64')}`;

      const plan = planUserPiiBackfill([
        { id: 'user-whitespace-v1', idCardNumber: whitespaceCiphertext, idCardNumberHash: null },
      ]);

      assert.equal(plan.errors.length, 1);
      assert.equal(plan.errors[0].id, 'user-whitespace-v1');
      assert.equal(plan.updates.length, 0);
    });
  });

  describe('applyPlannedUpdates', () => {
    test('uses optimistic concurrency where clause and reports concurrently skipped user IDs', async () => {
      const plan = planUserPiiBackfill([
        { id: 'user-1', idCardNumber: '079204001234', idCardNumberHash: null },
        { id: 'user-2', idCardNumber: encryptIdCardNumber('074204005591'), idCardNumberHash: null },
      ]);

      const calls: Array<{
        where: { id: string; idCardNumber: string; idCardNumberHash: string | null };
        data: { idCardNumber?: string; idCardNumberHash: string };
      }> = [];

      const result = await applyPlannedUpdates(plan.safeUpdates, async (args) => {
        calls.push(args);
        return { count: args.where.id === 'user-1' ? 1 : 0 };
      });

      assert.equal(calls.length, 2);
      assert.deepEqual(calls[0].where, {
        id: 'user-1',
        idCardNumber: '079204001234',
        idCardNumberHash: null,
      });
      assert.equal('idCardNumber' in calls[0].data, true);
      assert.deepEqual(calls[1].where, {
        id: 'user-2',
        idCardNumber: plan.safeUpdates[1].expectedIdCardNumber,
        idCardNumberHash: null,
      });
      assert.equal('idCardNumber' in calls[1].data, false);
      assert.deepEqual(result.updatedUserIds, ['user-1']);
      assert.deepEqual(result.concurrentlySkippedUserIds, ['user-2']);
    });

    test('reports partial progress via callback when an error occurs mid-loop', async () => {
      const plan = planUserPiiBackfill([
        { id: 'user-1', idCardNumber: '079204001234', idCardNumberHash: null },
        { id: 'user-2', idCardNumber: '075204008812', idCardNumberHash: null },
      ]);

      let capturedPartial: { updatedUserIds: string[]; concurrentlySkippedUserIds: string[] } | null = null;

      await assert.rejects(
        () =>
          applyPlannedUpdates(
            plan.safeUpdates,
            async (args) => {
              if (args.where.id === 'user-2') {
                throw new Error('DB connection lost');
              }
              return { count: 1 };
            },
            (partial) => {
              capturedPartial = partial;
            },
          ),
        /DB connection lost/,
      );

      assert.deepEqual(capturedPartial, {
        updatedUserIds: ['user-1'],
        concurrentlySkippedUserIds: [],
      });
    });
  });
});
