import type { PrismaClient } from '@prisma/client';

import {
  recordAuditLog as defaultRecordAuditLog,
  type PrismaDbClient,
  type RecordAuditLogInput,
} from '../../common/utils/audit-log.util';
import { getRetentionConfig, type RetentionConfig } from '../../config/env';
import { prisma } from '../../infrastructure/database/prisma';
import { mediaService } from '../media/media.service';

const DAY_MS = 86_400_000;
const REJECTED_KYC_PURGE_BATCH_SIZE = 50;

export interface RetentionServiceDeps {
  db?: PrismaClient;
  deleteResource?: (ref: string) => Promise<boolean>;
  recordAuditLog?: (db: PrismaDbClient, input: RecordAuditLogInput) => Promise<unknown>;
  getConfig?: () => RetentionConfig;
}

export interface RejectedKycPurgeResult {
  scanned: number;
  purged: number;
  failed: number;
}

export interface RetentionCycleJobLog {
  scope: 'retention';
  job: string;
  deletedCount: number;
  failedCount: number;
  errorName: string | null;
}

function logRetentionResult(entry: RetentionCycleJobLog): void {
  const payload = JSON.stringify(entry);
  if (entry.errorName !== null) {
    console.error(payload);
    return;
  }
  if (entry.failedCount > 0) {
    console.warn(payload);
    return;
  }
  console.log(payload);
}

function resolveErrorName(error: unknown): string {
  if (error instanceof Error && error.name) {
    return error.name;
  }
  return 'UnknownError';
}

/**
 * Xóa an toàn tài liệu KYC của các hồ sơ REJECTED quá hạn lưu trữ (NĐ 13/2023).
 * Chỉ xóa tham chiếu trong DB và ghi audit log khi toàn bộ ảnh trên Cloudinary xóa thành công.
 */
export async function purgeExpiredRejectedKycDocuments(
  now: Date = new Date(),
  deps: RetentionServiceDeps = {},
): Promise<RejectedKycPurgeResult> {
  const db = deps.db ?? prisma;
  const deleteResource =
    deps.deleteResource ?? ((ref: string) => mediaService.deleteResource(ref));
  const audit = deps.recordAuditLog ?? defaultRecordAuditLog;
  const config = (deps.getConfig ?? getRetentionConfig)();

  const cutoff = new Date(now.getTime() - config.kycRejectedRetentionDays * DAY_MS);

  const rows = await db.landlordApplication.findMany({
    where: {
      status: 'REJECTED',
      documentsDeletedAt: null,
      reviewedAt: { lte: cutoff },
    },
    orderBy: { reviewedAt: 'asc' },
    take: REJECTED_KYC_PURGE_BATCH_SIZE,
    select: {
      id: true,
      cccdFrontUrl: true,
      cccdBackUrl: true,
      ownershipProofUrl: true,
    },
  });

  let purged = 0;
  let failed = 0;

  for (const row of rows) {
    const refs = [row.cccdFrontUrl, row.cccdBackUrl, row.ownershipProofUrl]
      .map((value) => (typeof value === 'string' ? value.trim() : ''))
      .filter((value) => value.length > 0);

    let allDeleted = true;
    for (const ref of refs) {
      let deleted = false;
      try {
        deleted = await deleteResource(ref);
      } catch {
        deleted = false;
      }
      if (!deleted) {
        allDeleted = false;
      }
    }

    if (!allDeleted) {
      failed += 1;
      continue;
    }

    const updatedCount = await db.$transaction(async (tx) => {
      const updated = await tx.landlordApplication.updateMany({
        where: { id: row.id, status: 'REJECTED', documentsDeletedAt: null },
        data: {
          cccdFrontUrl: '',
          cccdBackUrl: '',
          ownershipProofUrl: '',
          documentsDeletedAt: now,
        },
      });

      if (updated.count > 0) {
        await audit(tx, {
          actorId: null,
          entityType: 'LandlordApplication',
          entityId: row.id,
          action: 'LANDLORD_VERIFICATION_DOCUMENTS_PURGED',
          oldData: null,
          newData: {
            documentsDeletedAt: now.toISOString(),
            purgedCount: refs.length,
          },
        });
      }

      return updated.count;
    });

    if (updatedCount > 0) {
      purged += 1;
    }
  }

  return {
    scanned: rows.length,
    purged,
    failed,
  };
}

/**
 * Xóa RefreshSession đã hết hạn hoặc bị thu hồi quá thời hạn lưu trữ cấu hình.
 */
export async function purgeExpiredRefreshSessions(
  now: Date = new Date(),
  db: PrismaClient = prisma,
  getConfig: () => RetentionConfig = getRetentionConfig,
): Promise<number> {
  const config = getConfig();
  const cutoff = new Date(now.getTime() - config.authArtifactRetentionDays * DAY_MS);

  const result = await db.refreshSession.deleteMany({
    where: {
      OR: [{ expiresAt: { lte: cutoff } }, { revokedAt: { lte: cutoff } }],
    },
  });

  return result.count;
}

/**
 * Xóa PasswordResetToken đã hết hạn hoặc đã sử dụng quá thời hạn lưu trữ cấu hình.
 */
export async function purgeExpiredPasswordResetTokens(
  now: Date = new Date(),
  db: PrismaClient = prisma,
  getConfig: () => RetentionConfig = getRetentionConfig,
): Promise<number> {
  const config = getConfig();
  const cutoff = new Date(now.getTime() - config.authArtifactRetentionDays * DAY_MS);

  const result = await db.passwordResetToken.deleteMany({
    where: {
      OR: [{ expiresAt: { lte: cutoff } }, { usedAt: { lte: cutoff } }],
    },
  });

  return result.count;
}

/**
 * Xóa tin nhắn trợ lý AI quá thời hạn lưu trữ cấu hình.
 */
export async function purgeExpiredAiMessages(
  now: Date = new Date(),
  db: PrismaClient = prisma,
  getConfig: () => RetentionConfig = getRetentionConfig,
): Promise<number> {
  const config = getConfig();
  const cutoff = new Date(now.getTime() - config.aiMessageRetentionDays * DAY_MS);

  const result = await db.aiMessage.deleteMany({
    where: {
      createdAt: { lte: cutoff },
    },
  });

  return result.count;
}

/**
 * Chạy tuần tự 4 tác vụ dọn dẹp dữ liệu theo NĐ 13/2023.
 * Mỗi tác vụ được cô lập lỗi riêng để không làm gián đoạn các tác vụ còn lại.
 */
export async function runDataRetentionCycle(
  now: Date = new Date(),
  deps: RetentionServiceDeps = {},
): Promise<void> {
  const db = deps.db ?? prisma;
  const getConfig = deps.getConfig ?? getRetentionConfig;

  try {
    const result = await purgeExpiredRejectedKycDocuments(now, deps);
    logRetentionResult({
      scope: 'retention',
      job: 'kyc-rejected-documents',
      deletedCount: result.purged,
      failedCount: result.failed,
      errorName: null,
    });
  } catch (error) {
    logRetentionResult({
      scope: 'retention',
      job: 'kyc-rejected-documents',
      deletedCount: 0,
      failedCount: 1,
      errorName: resolveErrorName(error),
    });
  }

  try {
    const deletedCount = await purgeExpiredRefreshSessions(now, db, getConfig);
    logRetentionResult({
      scope: 'retention',
      job: 'refresh-sessions',
      deletedCount,
      failedCount: 0,
      errorName: null,
    });
  } catch (error) {
    logRetentionResult({
      scope: 'retention',
      job: 'refresh-sessions',
      deletedCount: 0,
      failedCount: 1,
      errorName: resolveErrorName(error),
    });
  }

  try {
    const deletedCount = await purgeExpiredPasswordResetTokens(now, db, getConfig);
    logRetentionResult({
      scope: 'retention',
      job: 'password-reset-tokens',
      deletedCount,
      failedCount: 0,
      errorName: null,
    });
  } catch (error) {
    logRetentionResult({
      scope: 'retention',
      job: 'password-reset-tokens',
      deletedCount: 0,
      failedCount: 1,
      errorName: resolveErrorName(error),
    });
  }

  try {
    const deletedCount = await purgeExpiredAiMessages(now, db, getConfig);
    logRetentionResult({
      scope: 'retention',
      job: 'ai-messages',
      deletedCount,
      failedCount: 0,
      errorName: null,
    });
  } catch (error) {
    logRetentionResult({
      scope: 'retention',
      job: 'ai-messages',
      deletedCount: 0,
      failedCount: 1,
      errorName: resolveErrorName(error),
    });
  }
}
