import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  SEED_PROPERTIES,
  SEED_ROOMS,
  VERIFIED_ROOM_PHOTOS,
} from '../../prisma/seed.catalog';
import {
  SEED_IDS,
  assertSeedAllowed,
  assertSeedPassword,
  buildPlaceholderImageUrl,
  buildSeedDates,
  buildSeedIdCardUpdate,
} from '../../prisma/seed.helpers';
import {
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
} from '../../src/common/utils/pii-crypto.util';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function collectLeafStrings(obj: unknown, out: string[] = []): string[] {
  if (typeof obj === 'string') {
    out.push(obj);
    return out;
  }
  if (obj && typeof obj === 'object') {
    for (const value of Object.values(obj)) {
      collectLeafStrings(value, out);
    }
  }
  return out;
}

test('assertSeedAllowed blocks production without --allow-prod and allows dev/test', () => {
  assert.throws(
    () => assertSeedAllowed({ nodeEnv: 'production', argv: ['node', 'prisma/seed.ts'] }),
    /production/i,
  );
  assert.doesNotThrow(() =>
    assertSeedAllowed({ nodeEnv: 'production', argv: ['node', 'prisma/seed.ts', '--allow-prod'] }),
  );
  assert.doesNotThrow(() =>
    assertSeedAllowed({ nodeEnv: 'development', argv: ['node', 'prisma/seed.ts'] }),
  );
  assert.doesNotThrow(() => assertSeedAllowed({ nodeEnv: undefined, argv: ['node', 'prisma/seed.ts'] }));
});

test('assertSeedPassword requires non-empty string with at least 8 non-space characters', () => {
  assert.throws(() => assertSeedPassword(undefined), /SEED_DEFAULT_PASSWORD/);
  assert.throws(() => assertSeedPassword(''), /SEED_DEFAULT_PASSWORD/);
  assert.throws(() => assertSeedPassword('        '), /SEED_DEFAULT_PASSWORD/);
  assert.throws(() => assertSeedPassword('1234567'), /8/);
  assert.equal(assertSeedPassword('RentMate!2026'), 'RentMate!2026');
  assert.equal(assertSeedPassword('  pass1234  '), '  pass1234  ');
});

test('SEED_IDS contains unique valid UUIDv4 identifiers', () => {
  const values = collectLeafStrings(SEED_IDS);
  assert.ok(values.length >= 40, `Expected at least 40 seed IDs, got ${values.length}`);
  for (const id of values) {
    assert.match(id, UUID_REGEX, `Invalid UUIDv4: ${id}`);
  }
  assert.equal(new Set(values).size, values.length, 'Duplicate UUID found in SEED_IDS');
});

test('buildSeedDates uses Asia/Ho_Chi_Minh near UTC midnight and wraps year boundary', () => {
  // 2026-12-26T18:00:00Z == 2026-12-27 01:00:00+07:00
  const nearMidnight = buildSeedDates(new Date('2026-12-26T18:00:00.000Z'));
  assert.equal(nearMidnight.todayDate, '2026-12-27');
  assert.equal(nearMidnight.tomorrowDate, '2026-12-28');
  assert.equal(nearMidnight.billingMonth, '2026-12');
  assert.equal(nearMidnight.prevBillingMonth, '2026-11');
  assert.equal(
    nearMidnight.vietnamDateTime('2026-12-27', '10:00').toISOString(),
    '2026-12-27T03:00:00.000Z',
  );
  assert.equal(nearMidnight.calendarDateUtc('2026-12-27').toISOString(), '2026-12-27T00:00:00.000Z');

  const jan = buildSeedDates(new Date('2026-01-10T03:00:00.000Z'));
  assert.equal(jan.billingMonth, '2026-01');
  assert.equal(jan.prevBillingMonth, '2025-12');
});

test('buildPlaceholderImageUrl returns valid https placehold.co URL', () => {
  const url = buildPlaceholderImageUrl('Room A101');
  const parsed = new URL(url);
  assert.equal(parsed.protocol, 'https:');
  assert.equal(parsed.hostname, 'placehold.co');
  assert.match(parsed.searchParams.get('text') ?? '', /Room A101/);
});

test('seed catalog covers 6 districts, >= 20 vacant rooms, real Unsplash photos, and descriptions', () => {
  assert.equal(SEED_PROPERTIES.length, 6);
  assert.ok(SEED_ROOMS.length >= 26, `Expected >= 26 rooms, got ${SEED_ROOMS.length}`);
  const publicVacantRooms = SEED_ROOMS.filter(
    (room) => room.occupancyStatus === 'VACANT' && room.visibilityStatus === 'VISIBLE' && !room.adminLocked,
  );
  assert.ok(
    publicVacantRooms.length >= 20,
    `Expected >= 20 public vacant rooms, got ${publicVacantRooms.length}`,
  );
  assert.equal(new Set(VERIFIED_ROOM_PHOTOS).size, VERIFIED_ROOM_PHOTOS.length);
  for (const room of SEED_ROOMS) {
    assert.ok(room.description.trim().length >= 30, `Room ${room.roomCode} description too short`);
    assert.equal(room.photoUrls.length, 3);
    assert.equal(new Set(room.photoUrls).size, 3, `Duplicate photos on ${room.roomCode}`);
    for (const url of room.photoUrls) {
      assert.match(url, /^https:\/\/images\.unsplash\.com\/photo-/);
    }
  }
  const allImageIds = SEED_ROOMS.flatMap((room) => [...room.imageIds]);
  assert.equal(new Set(allImageIds).size, allImageIds.length, 'Duplicate roomImage IDs');
});

test('buildSeedIdCardUpdate encrypts null/legacy plaintext, backfills missing hash, and stays idempotent', () => {
  const prevEnc = process.env.PII_ENCRYPTION_KEY;
  const prevHmac = process.env.PII_HMAC_KEY;
  process.env.PII_ENCRYPTION_KEY = Buffer.alloc(32, 0x11).toString('base64');
  process.env.PII_HMAC_KEY = Buffer.alloc(32, 0x22).toString('base64');
  try {
    const plain = '079204001234';
    const expectedHash = computeIdCardBlindIndex(plain);

    const fromNull = buildSeedIdCardUpdate({ idCardNumber: null, idCardNumberHash: null }, plain);
    assert.ok(fromNull.idCardNumber?.startsWith('v1:'));
    assert.equal(decryptIdCardNumber(fromNull.idCardNumber), plain);
    assert.equal(fromNull.idCardNumberHash, expectedHash);

    const fromLegacy = buildSeedIdCardUpdate({ idCardNumber: plain, idCardNumberHash: null }, '075204008812');
    assert.ok(fromLegacy.idCardNumber?.startsWith('v1:'));
    assert.equal(decryptIdCardNumber(fromLegacy.idCardNumber), plain);
    assert.equal(fromLegacy.idCardNumberHash, expectedHash);

    const existingCipher = encryptIdCardNumber(plain);
    const fromMissingHash = buildSeedIdCardUpdate({ idCardNumber: existingCipher, idCardNumberHash: null }, '075204008812');
    assert.equal(fromMissingHash.idCardNumber, undefined);
    assert.equal(fromMissingHash.idCardNumberHash, expectedHash);

    const fromComplete = buildSeedIdCardUpdate(
      { idCardNumber: existingCipher, idCardNumberHash: expectedHash },
      plain,
    );
    assert.deepEqual(fromComplete, {});
  } finally {
    if (prevEnc === undefined) delete process.env.PII_ENCRYPTION_KEY;
    else process.env.PII_ENCRYPTION_KEY = prevEnc;
    if (prevHmac === undefined) delete process.env.PII_HMAC_KEY;
    else process.env.PII_HMAC_KEY = prevHmac;
  }
});
