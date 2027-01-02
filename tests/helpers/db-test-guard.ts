export type IsolatedTestDbCheck =
  | { ok: true; url: string }
  | { ok: false; reason: string };

export function checkIsolatedTestDatabase(
  env: NodeJS.ProcessEnv = process.env,
): IsolatedTestDbCheck {
  const testUrl = env.RENTMATE_TEST_DATABASE_URL?.trim();
  if (!testUrl) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: chưa cấu hình RENTMATE_TEST_DATABASE_URL.',
    };
  }

  const dbUrl = env.DATABASE_URL?.trim();
  if (!dbUrl) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: chưa cấu hình DATABASE_URL.',
    };
  }

  let parsed: URL;
  try {
    parsed = new URL(testUrl);
  } catch {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: RENTMATE_TEST_DATABASE_URL không hợp lệ.',
    };
  }

  const dbName = decodeURIComponent(parsed.pathname).replace(/^\/+/, '').toLowerCase();
  if (!dbName) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: không xác định được tên database test.',
    };
  }

  if (dbName === 'rentmate_dev' || /(_dev|_prod|_staging)$/.test(dbName)) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: RENTMATE_TEST_DATABASE_URL đang trỏ tới DB dev/prod/staging.',
    };
  }

  if (!dbName.includes('test')) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: tên database trong RENTMATE_TEST_DATABASE_URL phải chứa "test".',
    };
  }

  if (testUrl !== dbUrl) {
    return {
      ok: false,
      reason: 'Bỏ qua test DB: DATABASE_URL phải khớp chính xác RENTMATE_TEST_DATABASE_URL.',
    };
  }

  return { ok: true, url: testUrl };
}

export function hasIsolatedTestDb(env: NodeJS.ProcessEnv = process.env): boolean {
  return checkIsolatedTestDatabase(env).ok;
}

export function skipUnlessIsolatedTestDb(
  t: { skip: (message?: string) => void },
  env: NodeJS.ProcessEnv = process.env,
): boolean {
  const result = checkIsolatedTestDatabase(env);
  if (!result.ok) {
    t.skip(result.reason);
    return true;
  }
  return false;
}
