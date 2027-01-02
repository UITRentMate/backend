import assert from 'node:assert/strict';
import test from 'node:test';

import {
  checkIsolatedTestDatabase,
  hasIsolatedTestDb,
  skipUnlessIsolatedTestDb,
} from './db-test-guard.js';

const VALID_TEST_URL = 'postgresql://user:pass@localhost:5432/rentmate_test';

test('checkIsolatedTestDatabase returns ok: false when RENTMATE_TEST_DATABASE_URL is missing', () => {
  const result = checkIsolatedTestDatabase({
    DATABASE_URL: VALID_TEST_URL,
  });
  assert.equal(result.ok, false);
  assert.equal(hasIsolatedTestDb({ DATABASE_URL: VALID_TEST_URL }), false);
});

test('checkIsolatedTestDatabase returns ok: false when DATABASE_URL is missing', () => {
  const result = checkIsolatedTestDatabase({
    RENTMATE_TEST_DATABASE_URL: VALID_TEST_URL,
  });
  assert.equal(result.ok, false);
  assert.equal(hasIsolatedTestDb({ RENTMATE_TEST_DATABASE_URL: VALID_TEST_URL }), false);
});

for (const forbiddenDb of ['rentmate_dev', 'app_dev', 'app_prod', 'app_staging']) {
  test(`checkIsolatedTestDatabase rejects forbidden database ${forbiddenDb} even when URLs match`, () => {
    const url = `postgresql://user:pass@localhost:5432/${forbiddenDb}`;
    const env = {
      RENTMATE_TEST_DATABASE_URL: url,
      DATABASE_URL: url,
    };
    const result = checkIsolatedTestDatabase(env);
    assert.equal(result.ok, false);
    assert.equal(hasIsolatedTestDb(env), false);
  });
}

test('checkIsolatedTestDatabase rejects database name without "test"', () => {
  const url = 'postgresql://user:pass@localhost:5432/rentmate_other';
  const env = {
    RENTMATE_TEST_DATABASE_URL: url,
    DATABASE_URL: url,
  };
  const result = checkIsolatedTestDatabase(env);
  assert.equal(result.ok, false);
  assert.equal(hasIsolatedTestDb(env), false);
});

test('checkIsolatedTestDatabase rejects malformed URL', () => {
  const env = {
    RENTMATE_TEST_DATABASE_URL: 'not-a-valid-url',
    DATABASE_URL: 'not-a-valid-url',
  };
  const result = checkIsolatedTestDatabase(env);
  assert.equal(result.ok, false);
  assert.equal(hasIsolatedTestDb(env), false);
});

test('checkIsolatedTestDatabase rejects mismatch between DATABASE_URL and RENTMATE_TEST_DATABASE_URL', () => {
  const env = {
    RENTMATE_TEST_DATABASE_URL: VALID_TEST_URL,
    DATABASE_URL: 'postgresql://user:pass@localhost:5432/rentmate_dev',
  };
  const result = checkIsolatedTestDatabase(env);
  assert.equal(result.ok, false);
  assert.equal(hasIsolatedTestDb(env), false);
});

test('checkIsolatedTestDatabase returns ok: true when both URLs match a valid test DB', () => {
  const env = {
    RENTMATE_TEST_DATABASE_URL: VALID_TEST_URL,
    DATABASE_URL: VALID_TEST_URL,
  };
  const result = checkIsolatedTestDatabase(env);
  assert.deepEqual(result, { ok: true, url: VALID_TEST_URL });
  assert.equal(hasIsolatedTestDb(env), true);
});

test('skipUnlessIsolatedTestDb calls t.skip and returns true for invalid env', () => {
  let skipReason: string | undefined;
  const fakeT = {
    skip(message?: string) {
      skipReason = message;
    },
  };
  const skipped = skipUnlessIsolatedTestDb(fakeT, {
    DATABASE_URL: VALID_TEST_URL,
  });
  assert.equal(skipped, true);
  assert.ok(skipReason && skipReason.length > 0);
});

test('skipUnlessIsolatedTestDb does not call t.skip and returns false for valid env', () => {
  let called = false;
  const fakeT = {
    skip() {
      called = true;
    },
  };
  const skipped = skipUnlessIsolatedTestDb(fakeT, {
    RENTMATE_TEST_DATABASE_URL: VALID_TEST_URL,
    DATABASE_URL: VALID_TEST_URL,
  });
  assert.equal(skipped, false);
  assert.equal(called, false);
});
