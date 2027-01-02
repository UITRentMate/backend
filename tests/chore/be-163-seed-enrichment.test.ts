import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { SEED_ROOMS } from '../../prisma/seed.catalog';
import {
  SEED_PORTRAIT_AVATARS,
  applySeedAvatarIfMissing,
} from '../../prisma/seed.helpers';

const PRISMA_DIR = path.resolve(__dirname, '../../prisma');

const EXPECTED_SEED_EMAILS = [
  'admin@rentmate.local',
  'landlord1@rentmate.local',
  'landlord2@rentmate.local',
  'tenant1@rentmate.local',
  'tenant2@rentmate.local',
  'tenant3@rentmate.local',
  'tenant4@rentmate.local',
  'tenant5@rentmate.local',
  'tenant6@rentmate.local',
  'locked1@rentmate.local',
  'kyc.pending@rentmate.local',
  'incomplete.ct01@rentmate.local',
] as const;

const PORTRAIT_URL_REGEX = /^https:\/\/randomuser\.me\/api\/portraits\/(men|women)\/\d+\.jpg$/;
const HTML_TAG_REGEX = /<\/?(p|ul|ol|li|strong|em|br|div|span|h[1-6])\b/i;

const KEY_CATALOG_ROOMS = ['A101', 'A102', 'A201', 'B201', 'B202', 'B301', 'C101', 'D301'] as const;

test('SEED_PORTRAIT_AVATARS maps exactly the 12 official seed emails to unique randomuser.me portrait URLs', () => {
  const keys = Object.keys(SEED_PORTRAIT_AVATARS).sort();
  assert.deepEqual(keys, [...EXPECTED_SEED_EMAILS].sort());

  const urls = Object.values(SEED_PORTRAIT_AVATARS);
  assert.equal(new Set(urls).size, 12, 'Portrait URLs must be unique across all 12 seeded accounts');

  for (const [email, url] of Object.entries(SEED_PORTRAIT_AVATARS)) {
    assert.match(url, PORTRAIT_URL_REGEX, `Invalid portrait URL for ${email}: ${url}`);
  }
});

test('applySeedAvatarIfMissing guards both missing Cloudinary public ID and non-DELETED accounts', async () => {
  const calls: unknown[] = [];
  const fakeDb = {
    user: {
      updateMany: async (args: unknown) => {
        calls.push(args);
        return { count: 1 };
      },
    },
  };

  const userId = '10000000-0000-4000-8000-000000000004';
  const avatarUrl = SEED_PORTRAIT_AVATARS['tenant1@rentmate.local'];

  await applySeedAvatarIfMissing(fakeDb as Parameters<typeof applySeedAvatarIfMissing>[0], userId, avatarUrl);

  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], {
    where: {
      id: userId,
      avatarCloudinaryPublicId: null,
      accountStatus: { not: 'DELETED' },
    },
    data: { avatarUrl },
  });
});

test('key demo rooms in seed.catalog.ts have multi-paragraph plain-text descriptions without HTML', () => {
  for (const room of SEED_ROOMS) {
    assert.equal(room.description.includes('<'), false, `Room ${room.roomCode} must not contain '<'`);
    assert.equal(HTML_TAG_REGEX.test(room.description), false, `Room ${room.roomCode} contains HTML tags`);
  }

  for (const roomCode of KEY_CATALOG_ROOMS) {
    const room = SEED_ROOMS.find((entry) => entry.roomCode === roomCode);
    assert.ok(room, `Missing room ${roomCode} in SEED_ROOMS`);
    assert.ok(
      room.description.includes('\n\n'),
      `Key demo room ${roomCode} should have multi-paragraph plain-text description`,
    );
  }
});

function advancePastTemplateChunk(
  source: string,
  startIndex: number,
  templateBraceDepths: number[],
): number {
  let i = startIndex;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === '$' && source[i + 1] === '{') {
      templateBraceDepths.push(1);
      return i + 2;
    }
    if (source[i] === '`') {
      return i + 1;
    }
    i += 1;
  }
  return i;
}

function findMatchingDelimiter(
  source: string,
  openIndex: number,
  openChar: '{' | '[',
  closeChar: '}' | ']',
): number {
  let depth = 0;
  const templateBraceDepths: number[] = [];
  let i = openIndex;

  while (i < source.length) {
    const ch = source[i];
    const next = source[i + 1];

    // Skip single-line comments
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }

    // Skip block comments
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }

    // Skip single- and double-quoted strings
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        if (source[i] === '\\') {
          i += 2;
          continue;
        }
        if (source[i] === quote) {
          i += 1;
          break;
        }
        i += 1;
      }
      continue;
    }

    // Skip template literals, tracking nested ${...} brace depths
    if (ch === '`') {
      i = advancePastTemplateChunk(source, i + 1, templateBraceDepths);
      continue;
    }

    if (templateBraceDepths.length > 0) {
      if (ch === '{') {
        templateBraceDepths[templateBraceDepths.length - 1] += 1;
        i += 1;
        continue;
      }
      if (ch === '}') {
        const remaining = templateBraceDepths[templateBraceDepths.length - 1] - 1;
        if (remaining > 0) {
          templateBraceDepths[templateBraceDepths.length - 1] = remaining;
          i += 1;
          continue;
        }
        templateBraceDepths.pop();
        i = advancePastTemplateChunk(source, i + 1, templateBraceDepths);
        continue;
      }
    }

    if (ch === openChar) {
      depth += 1;
    } else if (ch === closeChar) {
      depth -= 1;
      if (depth === 0) {
        return i;
      }
    }
    i += 1;
  }

  return -1;
}

function extractCallBlock(source: string, needle: string): string[] {
  const blocks: string[] = [];
  let searchFrom = 0;
  while (true) {
    const idx = source.indexOf(needle, searchFrom);
    if (idx < 0) break;
    const openBrace = source.indexOf('{', idx + needle.length - 1);
    if (openBrace < 0) break;
    const closeBrace = findMatchingDelimiter(source, openBrace, '{', '}');
    assert.ok(closeBrace >= 0, `Unclosed brace in call block for ${needle}`);
    blocks.push(source.slice(idx, closeBrace + 1));
    searchFrom = closeBrace + 1;
  }
  return blocks;
}

test('seed scripts contain zero HTML tags, seed missing roomAmenities, update descriptions idempotently, and guard avatar updates', () => {
  const seedFiles = [
    'seed.catalog.ts',
    'seed.landlord-admin-demo.ts',
    'seed.tenant-demo.ts',
    'seed.ts',
  ] as const;

  const sources = new Map<string, string>();
  for (const file of seedFiles) {
    const content = fs.readFileSync(path.join(PRISMA_DIR, file), 'utf8');
    sources.set(file, content);
    assert.equal(HTML_TAG_REGEX.test(content), false, `${file} must not contain HTML tags`);
  }

  const seedTs = sources.get('seed.ts')!;
  const llAdminTs = sources.get('seed.landlord-admin-demo.ts')!;
  const tenantTs = sources.get('seed.tenant-demo.ts')!;

  // Avatar updates must go through applySeedAvatarIfMissing, never unconditional avatarUrl in upsert/create/update
  assert.match(seedTs, /applySeedAvatarIfMissing\(/);
  assert.match(llAdminTs, /applySeedAvatarIfMissing\(/);
  for (const [name, src] of [
    ['seed.ts', seedTs],
    ['seed.landlord-admin-demo.ts', llAdminTs],
    ['seed.tenant-demo.ts', tenantTs],
  ] as const) {
    for (const method of ['upsert', 'create', 'update'] as const) {
      for (const block of extractCallBlock(src, `prisma.user.${method}({`)) {
        assert.equal(
          /avatarUrl/.test(block),
          false,
          `${name} must not pass avatarUrl in prisma.user.${method}`,
        );
      }
    }
  }

  // Missing roomAmenities for A303, D302, D303 must be seeded via createMany with skipDuplicates: true
  const createManyMatch = llAdminTs.match(/prisma\.roomAmenity\.createMany\(\{([\s\S]*?)\}\);/);
  assert.ok(createManyMatch, 'Expected prisma.roomAmenity.createMany(...) call in seed.landlord-admin-demo.ts');
  const createManyBody = createManyMatch[1];
  assert.match(createManyBody, /skipDuplicates:\s*true/);
  for (const key of ['a303HeldDepositConfirmed', 'd302AdminLocked', 'd303Liquidating'] as const) {
    const matches = createManyBody.match(new RegExp(`DEMO_LL_ADMIN_IDS\\.rooms\\.${key}`, 'g')) ?? [];
    assert.ok(
      matches.length >= 3,
      `Expected >= 3 roomAmenities entries for ${key} inside createMany, found ${matches.length}`,
    );
  }

  // Extra room descriptions and all 7 complaint descriptions must update idempotently on re-seed
  assert.match(llAdminTs, /prisma\.room\.upsert\(\{[\s\S]*?update:\s*\{\s*description:\s*room\.description\s*\}/m);
  for (const [name, src] of [
    ['seed.ts', seedTs],
    ['seed.tenant-demo.ts', tenantTs],
    ['seed.landlord-admin-demo.ts', llAdminTs],
  ] as const) {
    assert.match(
      src,
      /prisma\.complaint\.upsert\(\{[\s\S]*?update:\s*\{\s*description:\s*cmp\.description\s*\}/m,
      `${name} must update complaint description idempotently`,
    );
  }
});

test('all 7 seeded complaints and 3 extra demo rooms use multi-paragraph plain text without angle brackets', () => {
  const llAdminTs = fs.readFileSync(path.join(PRISMA_DIR, 'seed.landlord-admin-demo.ts'), 'utf8');
  const tenantTs = fs.readFileSync(path.join(PRISMA_DIR, 'seed.tenant-demo.ts'), 'utf8');
  const seedTs = fs.readFileSync(path.join(PRISMA_DIR, 'seed.ts'), 'utf8');

  const checkDescriptionStrings = (src: string, anchor: string, label: string, expectedCount: number) => {
    const anchorIdx = src.indexOf(anchor);
    assert.ok(anchorIdx >= 0, `Missing block ${label}`);
    const openBracket = anchor.includes('[')
      ? anchorIdx + anchor.indexOf('[')
      : src.lastIndexOf('[', anchorIdx);
    assert.ok(openBracket >= 0, `Missing opening '[' for ${label}`);
    const closeBracket = findMatchingDelimiter(src, openBracket, '[', ']');
    assert.ok(closeBracket > openBracket, `Missing closing ']' for ${label}`);
    const section = src.slice(openBracket, closeBracket + 1);
    const matches = [...section.matchAll(/description:\s*'((?:\\.|[^'\\])*)'/g)];
    assert.ok(
      matches.length >= expectedCount,
      `Expected at least ${expectedCount} descriptions in ${label}, found ${matches.length}`,
    );
    for (let i = 0; i < matches.length; i += 1) {
      const value = matches[i][1];
      assert.equal(value.includes('<'), false, `${label} #${i + 1} must not contain '<'`);
      assert.ok(
        value.includes('\\n\\n'),
        `${label} #${i + 1} should use multi-paragraph plain text (\\n\\n)`,
      );
    }
  };

  checkDescriptionStrings(llAdminTs, 'const extraRooms = [', 'extraRooms (A303/D302/D303)', 3);
  checkDescriptionStrings(seedTs, 'id: SEED_IDS.complaints.cmp1Submitted', 'seed.ts complaints', 2);
  checkDescriptionStrings(tenantTs, 'id: DEMO_IDS.complaints.needMoreInfo', 'seed.tenant-demo.ts complaints', 2);
  checkDescriptionStrings(llAdminTs, 'id: DEMO_LL_ADMIN_IDS.complaints.rejectedFraud', 'seed.landlord-admin-demo.ts complaints', 3);
});
