import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';

import { toAuditAssetSummary } from '../../src/common/utils/audit-log.util';
import { buildAuthenticatedAssetRef } from '../../src/common/utils/cloudinary.util';

const BACKEND_ROOT = path.resolve(__dirname, '../..');

function extractCallBlocks(source: string, calleePattern: RegExp): string[] {
  const blocks: string[] = [];
  const regex = new RegExp(calleePattern.source, 'g');
  let match: RegExpExecArray | null;

  while ((match = regex.exec(source)) !== null) {
    const startIndex = match.index;
    const openParen = source.indexOf('(', startIndex);
    if (openParen === -1) continue;

    let depth = 0;
    let endIndex = -1;
    let i = openParen;
    while (i < source.length) {
      const ch = source[i];
      const next = source[i + 1];

      if (ch === '/' && next === '/') {
        i += 2;
        while (i < source.length && source[i] !== '\n') i++;
        continue;
      }

      if (ch === '/' && next === '*') {
        i += 2;
        while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) i++;
        i += 2;
        continue;
      }

      if (ch === "'" || ch === '"' || ch === '`') {
        const quote = ch;
        i++;
        while (i < source.length) {
          if (source[i] === '\\') {
            i += 2;
            continue;
          }
          if (source[i] === quote) {
            i++;
            break;
          }
          i++;
        }
        continue;
      }

      if (ch === '(') depth++;
      else if (ch === ')') {
        depth--;
        if (depth === 0) {
          endIndex = i + 1;
          break;
        }
      }
      i++;
    }

    if (endIndex !== -1) {
      blocks.push(source.slice(startIndex, endIndex));
    }
  }

  return blocks;
}

describe('toAuditAssetSummary', () => {
  test('returns { present: false, ref: null } for null, undefined, empty, and whitespace-only values', () => {
    assert.deepEqual(toAuditAssetSummary(null), { present: false, ref: null });
    assert.deepEqual(toAuditAssetSummary(undefined), { present: false, ref: null });
    assert.deepEqual(toAuditAssetSummary(''), { present: false, ref: null });
    assert.deepEqual(toAuditAssetSummary('   '), { present: false, ref: null });
  });

  test('returns { present: true, ref: publicId } for a valid cloudinary-auth: ref', () => {
    const publicId = 'rentmate/deposits/dep-1/proof_123';
    const assetRef = buildAuthenticatedAssetRef(publicId, 'png');
    assert.deepEqual(toAuditAssetSummary(assetRef), {
      present: true,
      ref: publicId,
    });

    assert.deepEqual(toAuditAssetSummary(`  ${assetRef}  `), {
      present: true,
      ref: publicId,
    });
  });

  test('fails closed with { present: true, ref: null } for invalid cloudinary-auth: refs', () => {
    assert.deepEqual(toAuditAssetSummary('cloudinary-auth:v1:invalid'), {
      present: true,
      ref: null,
    });
    assert.deepEqual(toAuditAssetSummary('cloudinary-auth:v1:PNG:rentmate/a/b'), {
      present: true,
      ref: null,
    });
    assert.deepEqual(toAuditAssetSummary('cloudinary-auth:v1:png:../escape'), {
      present: true,
      ref: null,
    });
    assert.deepEqual(toAuditAssetSummary('cloudinary-auth:v2:png:rentmate/a/b'), {
      present: true,
      ref: null,
    });
  });

  test('fails closed with { present: true, ref: null } for URLs, query strings, and legacy paths', () => {
    const validRef = buildAuthenticatedAssetRef('rentmate/deposits/dep-1/proof_123', 'png');

    assert.deepEqual(toAuditAssetSummary(`${validRef}?sig=x`), {
      present: true,
      ref: null,
    });
    assert.deepEqual(
      toAuditAssetSummary('https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1/img.jpg?sig=secret'),
      { present: true, ref: null },
    );
    assert.deepEqual(toAuditAssetSummary('http://example.com/a.png'), {
      present: true,
      ref: null,
    });
    assert.deepEqual(toAuditAssetSummary('proofs/receipt-1'), {
      present: true,
      ref: null,
    });
  });
});

describe('extractCallBlocks', () => {
  test('ignores unbalanced parens inside strings, template literals, and comments', () => {
    const sample = [
      'recordAuditLog({',
      "  note1: 'unbalanced ) and escaped \\') still in string',",
      '  note2: "double ) and escaped \\") still in string",',
      '  note3: `template ) and escaped \\`) still in template`,',
      '  // line comment with unbalanced )',
      '  /* block comment with unbalanced ) */',
      '  proofUrl: "https://example.com/after-paren",',
      '});',
    ].join('\n');

    const blocks = extractCallBlocks(sample, /recordAuditLog\s*\(/);
    assert.equal(blocks.length, 1);
    assert.ok(blocks[0].includes('proofUrl:'), 'Expected block to include fields after unbalanced )');
    assert.ok(blocks[0].endsWith('})'));
  });
});

describe('AuditLog callers static guard', () => {
  const forbiddenKeys = [
    'proofUrl',
    'refundProofUrl',
    'extraEvidenceUrl',
    'evidenceUrl',
    'photoUrl',
  ];

  const files: Array<{ relPath: string; calleePattern: RegExp }> = [
    {
      relPath: 'src/modules/deposits/deposit.service.ts',
      calleePattern: /recordAuditLog\s*\(/,
    },
    {
      relPath: 'src/modules/liquidations/liquidation.service.ts',
      calleePattern: /recordAuditLog\s*\(/,
    },
    {
      relPath: 'src/modules/complaints/complaint.service.ts',
      calleePattern: /recordComplaintAudit\s*\(/,
    },
    {
      relPath: 'src/modules/invoices/invoice.service.ts',
      calleePattern: /deps\.recordAuditLog\s*\(/,
    },
  ];

  for (const { relPath, calleePattern } of files) {
    test(`${relPath} does not write raw URL keys in AuditLog payloads`, () => {
      const fullPath = path.join(BACKEND_ROOT, relPath);
      const source = fs.readFileSync(fullPath, 'utf8');
      const blocks = extractCallBlocks(source, calleePattern);

      assert.ok(blocks.length > 0, `Expected at least one audit log call in ${relPath}`);

      for (const block of blocks) {
        for (const key of forbiddenKeys) {
          const keyPattern = new RegExp(`\\b${key}\\s*:`);
          assert.equal(
            keyPattern.test(block),
            false,
            `Found forbidden raw URL key "${key}:" in audit log call in ${relPath}:\n${block}`,
          );
        }
      }
    });
  }
});
