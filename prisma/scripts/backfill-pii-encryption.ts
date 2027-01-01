import {
  assertPiiKeysConfigured,
  computeIdCardBlindIndex,
  decryptIdCardNumber,
  encryptIdCardNumber,
} from '../../src/common/utils/pii-crypto.util';

const CIPHER_PREFIX = 'v1:';
const LEGACY_ID_CARD_PATTERN = /^\d{9,12}$/;
const BATCH_SIZE = 200;

export interface BackfillCliOptions {
  apply: boolean;
  dryRun: boolean;
}

export interface UserPiiBackfillRow {
  id: string;
  idCardNumber: string | null;
  idCardNumberHash: string | null;
}

export interface UserPiiPlannedUpdate {
  id: string;
  action: 'encrypt_and_hash' | 'backfill_hash';
  expectedIdCardNumber: string;
  expectedIdCardNumberHash: string | null;
  idCardNumber?: string;
  idCardNumberHash: string;
}

export interface ApplyUserPiiResult {
  updatedUserIds: string[];
  concurrentlySkippedUserIds: string[];
}

export interface UserPiiCollision {
  userIds: string[];
}

export interface UserPiiBackfillError {
  id: string;
  reason: string;
}

export interface UserPiiBackfillPlan {
  scanned: number;
  updates: UserPiiPlannedUpdate[];
  safeUpdates: UserPiiPlannedUpdate[];
  skippedIds: string[];
  collisions: UserPiiCollision[];
  collidingUserIds: Set<string>;
  errors: UserPiiBackfillError[];
}

export function parseBackfillArgs(argv: readonly string[]): BackfillCliOptions {
  let hasApply = false;
  let hasDryRun = false;

  for (const arg of argv) {
    if (arg === '--apply') {
      hasApply = true;
    } else if (arg === '--dry-run') {
      hasDryRun = true;
    } else {
      throw new Error(`Tham số không được hỗ trợ: ${arg}. Chỉ hỗ trợ --dry-run hoặc --apply.`);
    }
  }

  if (hasApply && hasDryRun) {
    throw new Error('Không được truyền đồng thời --apply và --dry-run.');
  }

  if (hasApply) {
    return { apply: true, dryRun: false };
  }

  return { apply: false, dryRun: true };
}

export function planUserPiiBackfill(rows: readonly UserPiiBackfillRow[]): UserPiiBackfillPlan {
  const updates: UserPiiPlannedUpdate[] = [];
  const skippedIds: string[] = [];
  const errors: UserPiiBackfillError[] = [];
  const hashToUserIds = new Map<string, string[]>();

  const registerHash = (hash: string, userId: string): void => {
    const existing = hashToUserIds.get(hash);
    if (existing) {
      existing.push(userId);
    } else {
      hashToUserIds.set(hash, [userId]);
    }
  };

  for (const row of rows) {
    const raw = row.idCardNumber;
    if (raw === null) {
      skippedIds.push(row.id);
      continue;
    }

    const trimmed = raw.trim();
    if (!trimmed) {
      skippedIds.push(row.id);
      continue;
    }

    if (trimmed.startsWith(CIPHER_PREFIX)) {
      let plaintext: string | null;
      try {
        plaintext = decryptIdCardNumber(trimmed);
      } catch (error: unknown) {
        errors.push({
          id: row.id,
          reason: error instanceof Error ? error.message : 'Không thể giải mã số CCCD/CMND',
        });
        continue;
      }

      if (!plaintext || !plaintext.trim()) {
        errors.push({ id: row.id, reason: 'Không thể giải mã số CCCD/CMND' });
        continue;
      }

      const expectedHash = computeIdCardBlindIndex(plaintext);
      registerHash(expectedHash, row.id);

      if (row.idCardNumberHash === expectedHash) {
        skippedIds.push(row.id);
      } else {
        updates.push({
          id: row.id,
          action: 'backfill_hash',
          expectedIdCardNumber: raw,
          expectedIdCardNumberHash: row.idCardNumberHash,
          idCardNumberHash: expectedHash,
        });
      }
      continue;
    }

    if (!LEGACY_ID_CARD_PATTERN.test(trimmed)) {
      errors.push({
        id: row.id,
        reason: 'Định dạng số CCCD/CMND không hợp lệ',
      });
      continue;
    }

    const expectedHash = computeIdCardBlindIndex(trimmed);
    registerHash(expectedHash, row.id);

    updates.push({
      id: row.id,
      action: 'encrypt_and_hash',
      expectedIdCardNumber: raw,
      expectedIdCardNumberHash: row.idCardNumberHash,
      idCardNumber: encryptIdCardNumber(trimmed),
      idCardNumberHash: expectedHash,
    });
  }

  const collisions: UserPiiCollision[] = [];
  const collidingUserIds = new Set<string>();
  for (const userIds of hashToUserIds.values()) {
    if (userIds.length > 1) {
      collisions.push({ userIds: [...userIds] });
      for (const userId of userIds) {
        collidingUserIds.add(userId);
      }
    }
  }

  const safeUpdates = updates.filter((item) => !collidingUserIds.has(item.id));

  return {
    scanned: rows.length,
    updates,
    safeUpdates,
    skippedIds,
    collisions,
    collidingUserIds,
    errors,
  };
}

export async function applyPlannedUpdates(
  updates: readonly UserPiiPlannedUpdate[],
  updateMany: (args: {
    where: {
      id: string;
      idCardNumber: string;
      idCardNumberHash: string | null;
    };
    data: { idCardNumber?: string; idCardNumberHash: string };
  }) => Promise<{ count: number }>,
  onPartialFailure?: (partial: ApplyUserPiiResult) => void,
): Promise<ApplyUserPiiResult> {
  const updatedUserIds: string[] = [];
  const concurrentlySkippedUserIds: string[] = [];
  let applyFailed = false;

  try {
    for (const update of updates) {
      const data =
        update.action === 'encrypt_and_hash'
          ? {
              idCardNumber: update.idCardNumber,
              idCardNumberHash: update.idCardNumberHash,
            }
          : {
              idCardNumberHash: update.idCardNumberHash,
            };

      const result = await updateMany({
        where: {
          id: update.id,
          idCardNumber: update.expectedIdCardNumber,
          idCardNumberHash: update.expectedIdCardNumberHash,
        },
        data,
      });

      if (result.count === 0) {
        concurrentlySkippedUserIds.push(update.id);
      } else {
        updatedUserIds.push(update.id);
      }
    }
  } catch (error: unknown) {
    applyFailed = true;
    throw error;
  } finally {
    if (applyFailed && onPartialFailure) {
      onPartialFailure({
        updatedUserIds: [...updatedUserIds],
        concurrentlySkippedUserIds: [...concurrentlySkippedUserIds],
      });
    }
  }

  return { updatedUserIds, concurrentlySkippedUserIds };
}

async function runBackfill(): Promise<void> {
  const options = parseBackfillArgs(process.argv.slice(2));
  await import('../../src/config/env');
  assertPiiKeysConfigured();

  const { prisma } = await import('../../src/infrastructure/database/prisma');

  try {
    const allRows: UserPiiBackfillRow[] = [];
    let cursorId: string | undefined;

    while (true) {
      const batch = await prisma.user.findMany({
        where: {
          idCardNumber: { not: null },
          ...(cursorId ? { id: { gt: cursorId } } : {}),
        },
        select: {
          id: true,
          idCardNumber: true,
          idCardNumberHash: true,
        },
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });

      if (batch.length === 0) {
        break;
      }

      allRows.push(...batch);
      cursorId = batch[batch.length - 1].id;

      if (batch.length < BATCH_SIZE) {
        break;
      }
    }

    const plan = planUserPiiBackfill(allRows);
    const encryptCount = plan.updates.filter((item) => item.action === 'encrypt_and_hash').length;
    const backfillHashCount = plan.updates.filter((item) => item.action === 'backfill_hash').length;

    console.log(
      JSON.stringify(
        {
          mode: options.apply ? 'apply' : 'dry-run',
          scanned: plan.scanned,
          plannedEncryptAndHash: encryptCount,
          plannedBackfillHash: backfillHashCount,
          skipped: plan.skippedIds.length,
          collisionCount: plan.collisions.length,
          collisions: plan.collisions,
          errorCount: plan.errors.length,
          errors: plan.errors,
        },
        null,
        2,
      ),
    );

    if (plan.collisions.length > 0 || plan.errors.length > 0) {
      console.error(
        `[PII_BACKFILL_ABORTED] Phát hiện ${plan.collisions.length} nhóm trùng blind index và ${plan.errors.length} bản ghi lỗi. Không thực hiện ghi dữ liệu.`,
      );
      process.exitCode = 1;
      return;
    }

    if (!options.apply) {
      console.log(
        JSON.stringify(
          {
            status: 'DRY_RUN_COMPLETE',
            pendingUpdateCount: plan.safeUpdates.length,
            pendingUserIds: plan.safeUpdates.map((item) => item.id),
          },
          null,
          2,
        ),
      );
      return;
    }

    const result = await applyPlannedUpdates(
      plan.safeUpdates,
      (args) => prisma.user.updateMany(args),
      (partial) => {
        console.error(
          JSON.stringify(
            {
              status: 'APPLY_PARTIAL_FAILURE',
              updatedCount: partial.updatedUserIds.length,
              updatedUserIds: partial.updatedUserIds,
              concurrentlySkippedCount: partial.concurrentlySkippedUserIds.length,
              concurrentlySkippedUserIds: partial.concurrentlySkippedUserIds,
            },
            null,
            2,
          ),
        );
      },
    );

    if (result.concurrentlySkippedUserIds.length > 0) {
      process.exitCode = 1;
    }

    console.log(
      JSON.stringify(
        {
          status:
            result.concurrentlySkippedUserIds.length > 0
              ? 'APPLY_COMPLETED_WITH_SKIPS'
              : 'APPLY_COMPLETE',
          updatedCount: result.updatedUserIds.length,
          updatedUserIds: result.updatedUserIds,
          concurrentlySkippedCount: result.concurrentlySkippedUserIds.length,
          concurrentlySkippedUserIds: result.concurrentlySkippedUserIds,
        },
        null,
        2,
      ),
    );
  } finally {
    await prisma.$disconnect();
  }
}

if (require.main === module) {
  runBackfill().catch((error: unknown) => {
    console.error('[PII_BACKFILL_ERROR]', error instanceof Error ? error.message : 'Unknown error');
    process.exitCode = 1;
  });
}
