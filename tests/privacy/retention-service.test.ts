import assert from 'node:assert/strict';
import test from 'node:test';

import {
  clearRegisteredPhase3Jobs,
  listRegisteredPhase3Jobs,
  registerDataRetentionJob,
  registerPhase3Job,
  startPhase3Timers,
  stopPhase3Timers,
} from '../../src/infrastructure/scheduler/phase3-timers';
import {
  purgeExpiredAiMessages,
  purgeExpiredPasswordResetTokens,
  purgeExpiredRefreshSessions,
  purgeExpiredRejectedKycDocuments,
  runDataRetentionCycle,
} from '../../src/modules/privacy/retention.service';

const DAY_MS = 86_400_000;

function makeRetentionConfig(overrides: Partial<{
  policyVersion: string;
  kycRejectedRetentionDays: number;
  authArtifactRetentionDays: number;
  aiMessageRetentionDays: number;
  retentionIntervalMs: number;
}> = {}) {
  return {
    policyVersion: '2026-12-v1',
    kycRejectedRetentionDays: 7,
    authArtifactRetentionDays: 7,
    aiMessageRetentionDays: 90,
    retentionIntervalMs: 86_400_000,
    ...overrides,
  };
}

test('purgeExpiredRejectedKycDocuments deletes all 3 docs, clears DB refs, sets documentsDeletedAt, and writes PII-free audit log', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const expectedCutoff = new Date(now.getTime() - 7 * DAY_MS);

  const refs = [
    'cloudinary-auth:v1:jpg:kyc/front-1',
    '  cloudinary-auth:v1:jpg:kyc/back-1  ',
    'cloudinary-auth:v1:png:kyc/owner-1',
  ];

  let findManyArgs: unknown = null;
  let updateManyArgs: unknown = null;
  const deletedRefs: string[] = [];
  const auditCalls: Array<{ tx: unknown; input: Record<string, unknown> }> = [];
  let txCount = 0;

  const fakeTx = {
    landlordApplication: {
      updateMany: async (args: unknown) => {
        updateManyArgs = args;
        return { count: 1 };
      },
    },
  };

  const fakeDb = {
    landlordApplication: {
      findMany: async (args: unknown) => {
        findManyArgs = args;
        return [
          {
            id: 'app-1',
            cccdFrontUrl: refs[0],
            cccdBackUrl: refs[1],
            ownershipProofUrl: refs[2],
          },
        ];
      },
    },
    $transaction: async <T>(fn: (tx: typeof fakeTx) => Promise<T>): Promise<T> => {
      txCount += 1;
      return fn(fakeTx);
    },
  };

  const result = await purgeExpiredRejectedKycDocuments(now, {
    db: fakeDb as never,
    deleteResource: async (ref) => {
      deletedRefs.push(ref);
      return true;
    },
    recordAuditLog: async (tx, input) => {
      auditCalls.push({ tx, input: input as unknown as Record<string, unknown> });
      return {} as never;
    },
    getConfig: () => makeRetentionConfig(),
  });

  assert.deepEqual(result, { scanned: 1, purged: 1, failed: 0 });
  assert.deepEqual(findManyArgs, {
    where: {
      status: 'REJECTED',
      documentsDeletedAt: null,
      reviewedAt: { lte: expectedCutoff },
    },
    orderBy: { reviewedAt: 'asc' },
    take: 50,
    select: {
      id: true,
      cccdFrontUrl: true,
      cccdBackUrl: true,
      ownershipProofUrl: true,
    },
  });
  assert.deepEqual(deletedRefs, [
    'cloudinary-auth:v1:jpg:kyc/front-1',
    'cloudinary-auth:v1:jpg:kyc/back-1',
    'cloudinary-auth:v1:png:kyc/owner-1',
  ]);
  assert.equal(txCount, 1);
  assert.deepEqual(updateManyArgs, {
    where: { id: 'app-1', status: 'REJECTED', documentsDeletedAt: null },
    data: {
      cccdFrontUrl: '',
      cccdBackUrl: '',
      ownershipProofUrl: '',
      documentsDeletedAt: now,
    },
  });
  assert.equal(auditCalls.length, 1);
  assert.equal(auditCalls[0].tx, fakeTx);
  assert.deepEqual(auditCalls[0].input, {
    actorId: null,
    entityType: 'LandlordApplication',
    entityId: 'app-1',
    action: 'LANDLORD_VERIFICATION_DOCUMENTS_PURGED',
    oldData: null,
    newData: {
      documentsDeletedAt: now.toISOString(),
      purgedCount: 3,
    },
  });

  const serializedAudit = JSON.stringify(auditCalls[0].input);
  assert.equal(serializedAudit.includes('cloudinary-auth:'), false);
  assert.equal(serializedAudit.includes('kyc/front-1'), false);
});

test('purgeExpiredRejectedKycDocuments skips DB update and audit log on partial deleteResource failure or rejection', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  let txCount = 0;
  let auditCount = 0;

  const fakeDb = {
    landlordApplication: {
      findMany: async () => [
        {
          id: 'app-false',
          cccdFrontUrl: 'ref-a',
          cccdBackUrl: 'ref-b',
          ownershipProofUrl: 'ref-c',
        },
        {
          id: 'app-throw',
          cccdFrontUrl: 'ref-d',
          cccdBackUrl: 'ref-e',
          ownershipProofUrl: 'ref-f',
        },
      ],
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => {
      txCount += 1;
      return fn({});
    },
  };

  const result = await purgeExpiredRejectedKycDocuments(now, {
    db: fakeDb as never,
    deleteResource: async (ref) => {
      if (ref === 'ref-b') return false;
      if (ref === 'ref-f') throw new Error('Cloudinary 503');
      return true;
    },
    recordAuditLog: async () => {
      auditCount += 1;
      return {} as never;
    },
    getConfig: () => makeRetentionConfig(),
  });

  assert.deepEqual(result, { scanned: 2, purged: 0, failed: 2 });
  assert.equal(txCount, 0);
  assert.equal(auditCount, 0);
});

test('purgeExpiredRefreshSessions uses authArtifactRetentionDays cutoff', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const expectedCutoff = new Date(now.getTime() - 10 * DAY_MS);
  let capturedArgs: unknown = null;

  const fakeDb = {
    refreshSession: {
      deleteMany: async (args: unknown) => {
        capturedArgs = args;
        return { count: 4 };
      },
    },
  };

  const count = await purgeExpiredRefreshSessions(
    now,
    fakeDb as never,
    () => makeRetentionConfig({ authArtifactRetentionDays: 10 }),
  );

  assert.equal(count, 4);
  assert.deepEqual(capturedArgs, {
    where: {
      OR: [{ expiresAt: { lte: expectedCutoff } }, { revokedAt: { lte: expectedCutoff } }],
    },
  });
});

test('purgeExpiredPasswordResetTokens uses authArtifactRetentionDays cutoff', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const expectedCutoff = new Date(now.getTime() - 14 * DAY_MS);
  let capturedArgs: unknown = null;

  const fakeDb = {
    passwordResetToken: {
      deleteMany: async (args: unknown) => {
        capturedArgs = args;
        return { count: 2 };
      },
    },
  };

  const count = await purgeExpiredPasswordResetTokens(
    now,
    fakeDb as never,
    () => makeRetentionConfig({ authArtifactRetentionDays: 14 }),
  );

  assert.equal(count, 2);
  assert.deepEqual(capturedArgs, {
    where: {
      OR: [{ expiresAt: { lte: expectedCutoff } }, { usedAt: { lte: expectedCutoff } }],
    },
  });
});

test('purgeExpiredAiMessages uses aiMessageRetentionDays cutoff', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const expectedCutoff = new Date(now.getTime() - 90 * DAY_MS);
  let capturedArgs: unknown = null;

  const fakeDb = {
    aiMessage: {
      deleteMany: async (args: unknown) => {
        capturedArgs = args;
        return { count: 15 };
      },
    },
  };

  const count = await purgeExpiredAiMessages(
    now,
    fakeDb as never,
    () => makeRetentionConfig({ aiMessageRetentionDays: 90 }),
  );

  assert.equal(count, 15);
  assert.deepEqual(capturedArgs, {
    where: {
      createdAt: { lte: expectedCutoff },
    },
  });
});

test('runDataRetentionCycle continues remaining jobs when one throws and logs structured JSON without URLs/PII', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const infoLogs: string[] = [];
  const errorLogs: string[] = [];

  const origLog = console.log;
  const origError = console.error;
  console.log = (...args: unknown[]) => {
    infoLogs.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    errorLogs.push(args.map(String).join(' '));
  };

  try {
    const fakeDb = {
      landlordApplication: {
        findMany: async () => [
          {
            id: 'app-ok',
            cccdFrontUrl: 'https://secret.example.com/private-cccd.jpg',
            cccdBackUrl: '',
            ownershipProofUrl: '',
          },
        ],
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> =>
        fn({
          landlordApplication: {
            updateMany: async () => ({ count: 1 }),
          },
        }),
      refreshSession: {
        deleteMany: async () => {
          throw new TypeError('db blip https://secret.example.com/token');
        },
      },
      passwordResetToken: {
        deleteMany: async () => ({ count: 3 }),
      },
      aiMessage: {
        deleteMany: async () => ({ count: 7 }),
      },
    };

    await runDataRetentionCycle(now, {
      db: fakeDb as never,
      deleteResource: async () => true,
      recordAuditLog: async () => ({}) as never,
      getConfig: () => makeRetentionConfig(),
    });
  } finally {
    console.log = origLog;
    console.error = origError;
  }

  assert.equal(infoLogs.length, 3);
  assert.equal(errorLogs.length, 1);

  const parsedInfo = infoLogs.map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.deepEqual(parsedInfo, [
    {
      scope: 'retention',
      job: 'kyc-rejected-documents',
      deletedCount: 1,
      failedCount: 0,
      errorName: null,
    },
    {
      scope: 'retention',
      job: 'password-reset-tokens',
      deletedCount: 3,
      failedCount: 0,
      errorName: null,
    },
    {
      scope: 'retention',
      job: 'ai-messages',
      deletedCount: 7,
      failedCount: 0,
      errorName: null,
    },
  ]);

  const parsedErr = JSON.parse(errorLogs[0]) as Record<string, unknown>;
  assert.deepEqual(parsedErr, {
    scope: 'retention',
    job: 'refresh-sessions',
    deletedCount: 0,
    failedCount: 1,
    errorName: 'TypeError',
  });

  const allLogs = [...infoLogs, ...errorLogs].join('\n');
  assert.equal(allLogs.includes('secret.example.com'), false);
  assert.equal(allLogs.includes('private-cccd'), false);
  assert.equal(allLogs.includes('http'), false);
});

test('runDataRetentionCycle logs via console.warn on partial Cloudinary failure (failedCount > 0 without thrown error)', async () => {
  const now = new Date('2027-01-10T12:00:00.000Z');
  const infoLogs: string[] = [];
  const warnLogs: string[] = [];
  const errorLogs: string[] = [];

  const origLog = console.log;
  const origWarn = console.warn;
  const origError = console.error;
  console.log = (...args: unknown[]) => {
    infoLogs.push(args.map(String).join(' '));
  };
  console.warn = (...args: unknown[]) => {
    warnLogs.push(args.map(String).join(' '));
  };
  console.error = (...args: unknown[]) => {
    errorLogs.push(args.map(String).join(' '));
  };

  try {
    const fakeDb = {
      landlordApplication: {
        findMany: async () => [
          {
            id: 'app-partial-fail',
            cccdFrontUrl: 'ref-ok',
            cccdBackUrl: 'ref-fail',
            ownershipProofUrl: '',
          },
        ],
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>): Promise<T> => fn({}),
      refreshSession: { deleteMany: async () => ({ count: 0 }) },
      passwordResetToken: { deleteMany: async () => ({ count: 0 }) },
      aiMessage: { deleteMany: async () => ({ count: 0 }) },
    };

    await runDataRetentionCycle(now, {
      db: fakeDb as never,
      deleteResource: async (ref) => ref !== 'ref-fail',
      recordAuditLog: async () => ({}) as never,
      getConfig: () => makeRetentionConfig(),
    });
  } finally {
    console.log = origLog;
    console.warn = origWarn;
    console.error = origError;
  }

  assert.equal(errorLogs.length, 0);
  assert.equal(warnLogs.length, 1);
  assert.equal(infoLogs.length, 3);
  assert.deepEqual(JSON.parse(warnLogs[0]), {
    scope: 'retention',
    job: 'kyc-rejected-documents',
    deletedCount: 0,
    failedCount: 1,
    errorName: null,
  });
});

test('registerDataRetentionJob registers data-retention-cleanup with initialDelayMs 60_000, unrefs startup timeout, shares isRunning guard with interval, and stopPhase3Timers cancels startup timeout', async () => {
  clearRegisteredPhase3Jobs();
  try {
    registerDataRetentionJob();
    const jobs = listRegisteredPhase3Jobs();
    const retentionJob = jobs.find((j) => j.name === 'data-retention-cleanup');
    assert.ok(retentionJob, 'expected data-retention-cleanup job to be registered');
    assert.equal(retentionJob.initialDelayMs, 60_000);
    assert.equal(retentionJob.intervalMs, 86_400_000);

    const origSetTimeout = globalThis.setTimeout;
    const origClearTimeout = globalThis.clearTimeout;
    const origSetInterval = globalThis.setInterval;
    const origClearInterval = globalThis.clearInterval;
    const scheduledDelays: number[] = [];
    const clearedHandles: unknown[] = [];
    let timeoutUnrefCalls = 0;
    let intervalUnrefCalls = 0;
    let capturedTimeoutFn: (() => void) | null = null;
    let capturedIntervalFn: (() => void) | null = null;

    const fakeTimeout = {
      unref: () => {
        timeoutUnrefCalls += 1;
      },
    } as unknown as ReturnType<typeof setTimeout>;
    const fakeInterval = {
      unref: () => {
        intervalUnrefCalls += 1;
      },
    } as unknown as ReturnType<typeof setInterval>;

    globalThis.setTimeout = ((fn: () => void, ms?: number) => {
      capturedTimeoutFn = fn;
      scheduledDelays.push(Number(ms ?? 0));
      return fakeTimeout;
    }) as typeof setTimeout;
    globalThis.clearTimeout = ((handle?: ReturnType<typeof setTimeout>) => {
      clearedHandles.push(handle);
    }) as typeof clearTimeout;
    globalThis.setInterval = ((fn: () => void) => {
      capturedIntervalFn = fn;
      return fakeInterval;
    }) as typeof setInterval;
    globalThis.clearInterval = (() => {}) as typeof clearInterval;

    try {
      startPhase3Timers({ NODE_ENV: 'development' });
      assert.deepEqual(scheduledDelays, [60_000]);
      assert.equal(timeoutUnrefCalls, 1);
      assert.equal(intervalUnrefCalls, 1);
      stopPhase3Timers();
      assert.equal(clearedHandles.includes(fakeTimeout), true);

      // Verify startup timeout and interval share the same isRunning guard (no overlap)
      clearRegisteredPhase3Jobs();
      let resolveFirstRun!: () => void;
      let runCount = 0;
      registerPhase3Job({
        name: 'shared-guard-check',
        initialDelayMs: 60_000,
        intervalMs: 86_400_000,
        handler: async () => {
          runCount += 1;
          await new Promise<void>((resolve) => {
            resolveFirstRun = resolve;
          });
        },
      });

      capturedTimeoutFn = null;
      capturedIntervalFn = null;
      startPhase3Timers({ NODE_ENV: 'development' });
      assert.ok(capturedTimeoutFn, 'startup timeout callback should be scheduled');
      assert.ok(capturedIntervalFn, 'interval callback should be scheduled');

      // Trigger timeout first; while in flight, interval must not overlap
      capturedTimeoutFn();
      assert.equal(runCount, 1);
      capturedIntervalFn();
      assert.equal(runCount, 1);

      resolveFirstRun();
      await new Promise((resolve) => origSetTimeout(resolve, 0));

      // Now trigger interval first; while in flight, timeout must not overlap
      capturedIntervalFn();
      assert.equal(runCount, 2);
      capturedTimeoutFn();
      assert.equal(runCount, 2);

      resolveFirstRun();
      await new Promise((resolve) => origSetTimeout(resolve, 0));
      stopPhase3Timers();
    } finally {
      globalThis.setTimeout = origSetTimeout;
      globalThis.clearTimeout = origClearTimeout;
      globalThis.setInterval = origSetInterval;
      globalThis.clearInterval = origClearInterval;
    }
  } finally {
    clearRegisteredPhase3Jobs();
  }
});
