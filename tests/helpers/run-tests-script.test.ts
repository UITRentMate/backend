import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { collectTestFiles } from '../../scripts/run-tests';

const tempDirs: string[] = [];

function createFixtureDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), 'rentmate-run-tests-'));
  tempDirs.push(dir);
  return dir;
}

function touch(baseDir: string, relativePath: string): string {
  const fullPath = path.join(baseDir, relativePath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, '// fixture\n', 'utf8');
  return fullPath;
}

after(() => {
  for (const dir of tempDirs) {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('collectTestFiles(unit) includes root and nested .test.ts, excludes -db.integration.test.ts and non-test files, sorted deterministically', () => {
  const dir = createFixtureDir();
  const rootTest = touch(dir, 'root.test.ts');
  const nestedServiceTest = touch(dir, 'nested/service.test.ts');
  const nestedAlphaTest = touch(dir, 'nested/a-first.test.ts');
  touch(dir, 'nested/foo-db.integration.test.ts');
  touch(dir, 'bar-db.integration.test.ts');
  touch(dir, 'helper.ts');
  touch(dir, 'nested/notes.txt');

  const files = collectTestFiles(dir, 'unit');
  const expected = [nestedAlphaTest, nestedServiceTest, rootTest].sort((a, b) =>
    a < b ? -1 : a > b ? 1 : 0,
  );

  assert.deepEqual(files, expected);
});

test('collectTestFiles(integration) returns only -db.integration.test.ts files sorted deterministically', () => {
  const dir = createFixtureDir();
  touch(dir, 'root.test.ts');
  touch(dir, 'nested/service.test.ts');
  const nestedDbTest = touch(dir, 'nested/foo-db.integration.test.ts');
  const rootDbTest = touch(dir, 'bar-db.integration.test.ts');
  touch(dir, 'helper.ts');

  const files = collectTestFiles(dir, 'integration');
  const expected = [rootDbTest, nestedDbTest].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

  assert.deepEqual(files, expected);
});
