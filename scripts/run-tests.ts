import { spawnSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import path from 'node:path';

export type TestMode = 'unit' | 'integration';

const TEST_FILE_SUFFIX = '.test.ts';
const DB_INTEGRATION_SUFFIX = '-db.integration.test.ts';

function walkDir(dir: string, collected: string[]): void {
  const entries = readdirSync(dir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walkDir(fullPath, collected);
    } else if (entry.isFile() && entry.name.endsWith(TEST_FILE_SUFFIX)) {
      collected.push(fullPath);
    }
  }
}

export function collectTestFiles(testsDir: string, mode: TestMode): string[] {
  const allTestFiles: string[] = [];
  walkDir(testsDir, allTestFiles);

  const filtered = allTestFiles.filter((filePath) => {
    const isDbIntegration = filePath.endsWith(DB_INTEGRATION_SUFFIX);
    return mode === 'integration' ? isDbIntegration : !isDbIntegration;
  });

  return filtered.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function main(): void {
  const mode = process.argv[2];
  if (mode !== 'unit' && mode !== 'integration') {
    console.error('Usage: tsx scripts/run-tests.ts <unit|integration>');
    process.exit(1);
  }

  const testsDir = path.resolve(__dirname, '..', 'tests');
  const files = collectTestFiles(testsDir, mode);
  if (files.length === 0) {
    console.log(`No ${mode} test files found in ${testsDir}`);
    process.exit(0);
  }

  const tsxCli = require.resolve('tsx/cli');
  const result = spawnSync(process.execPath, [tsxCli, '--test', ...files], {
    stdio: 'inherit',
    shell: false,
  });

  if (result.error) {
    console.error(result.error);
    process.exit(1);
  }

  process.exit(result.status ?? 1);
}

if (require.main === module) {
  main();
}
