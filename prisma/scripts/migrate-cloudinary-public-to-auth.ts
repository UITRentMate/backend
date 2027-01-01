/**
 * Optional one-shot migration script: convert legacy public Cloudinary URLs
 * (`/image/upload/...`) under sensitive RentMate folders to `authenticated`
 * delivery type and persist canonical `cloudinary-auth:v1:<format>:<publicId>` refs.
 *
 * Usage:
 *   npx tsx prisma/scripts/migrate-cloudinary-public-to-auth.ts             # dry-run (default)
 *   npx tsx prisma/scripts/migrate-cloudinary-public-to-auth.ts --dry-run   # dry-run (explicit)
 *   npx tsx prisma/scripts/migrate-cloudinary-public-to-auth.ts --apply     # mutate Cloudinary + DB
 *
 * Safety:
 * - Default mode is dry-run; `--apply` is required to mutate anything.
 * - Ignores `https://placehold.co/...`, `cloudinary-auth:v1:...`, and non-sensitive folders.
 * - Never prints CCCD values, full URLs, or credentials (logs counts and model/row IDs only).
 */

import {
  buildAuthenticatedAssetRef,
  extractCloudinaryPublicId,
} from '../../src/common/utils/cloudinary.util';
import { getCloudinaryClient } from '../../src/infrastructure/cloudinary/cloudinary.client';
import { prisma } from '../../src/infrastructure/database/prisma';

const BATCH_SIZE = 200;

const SENSITIVE_FOLDER_REGEX =
  /^rentmate\/(verifications|deposits|payment-proofs|liquidations|unilateral-liquidations|handovers|meter-readings|complaints|conversations|repairs)\//;

const FORMAT_REGEX = /^[a-z0-9]+$/;

interface MigrationTarget {
  modelName: string;
  columns: readonly string[];
  delegate: {
    findMany: (args: any) => Promise<Array<Record<string, unknown>>>;
    update: (args: any) => Promise<unknown>;
  };
}

export const MIGRATION_TARGETS: readonly MigrationTarget[] = [
  {
    modelName: 'LandlordApplication',
    columns: ['cccdFrontUrl', 'cccdBackUrl', 'ownershipProofUrl'],
    delegate: prisma.landlordApplication as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'DepositReceipt',
    columns: ['proofUrl'],
    delegate: prisma.depositReceipt as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'InvoicePaymentProof',
    columns: ['proofUrl'],
    delegate: prisma.invoicePaymentProof as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'Liquidation',
    columns: ['inspectionUrl', 'refundProofUrl', 'disputeEvidenceUrl'],
    delegate: prisma.liquidation as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'HandoverRecord',
    columns: ['electricPhotoUrl', 'waterPhotoUrl'],
    delegate: prisma.handoverRecord as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'MeterReading',
    columns: ['photoUrl'],
    delegate: prisma.meterReading as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'Complaint',
    columns: ['evidenceUrl', 'extraEvidenceUrl'],
    delegate: prisma.complaint as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'Message',
    columns: ['attachmentUrl'],
    delegate: prisma.message as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'RepairAttachment',
    columns: ['fileUrl'],
    delegate: prisma.repairAttachment as unknown as MigrationTarget['delegate'],
  },
  {
    modelName: 'InvoiceItem',
    columns: ['evidenceUrl'],
    delegate: prisma.invoiceItem as unknown as MigrationTarget['delegate'],
  },
];

export interface LegacyAssetMatch {
  publicId: string;
  format: string | null;
}

export function parseLegacySensitiveCloudinaryUrl(
  rawValue: unknown,
  expectedCloudName?: string,
): LegacyAssetMatch | null {
  if (typeof rawValue !== 'string' || !rawValue) {
    return null;
  }
  if (rawValue.startsWith('cloudinary-auth:') || rawValue.startsWith('https://placehold.co/')) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(rawValue);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'https:' || parsed.hostname !== 'res.cloudinary.com') {
    return null;
  }

  const segments = parsed.pathname.split('/');
  if (segments.length < 5 || segments[0] !== '' || segments[2] !== 'image' || segments[3] !== 'upload') {
    return null;
  }

  if (expectedCloudName) {
    let urlCloudName: string;
    try {
      urlCloudName = decodeURIComponent(segments[1]);
    } catch {
      return null;
    }
    if (urlCloudName !== expectedCloudName) {
      return null;
    }
  }

  const publicId = extractCloudinaryPublicId(rawValue);
  if (!publicId || !SENSITIVE_FOLDER_REGEX.test(publicId)) {
    return null;
  }

  const lastSegment = segments[segments.length - 1] ?? '';
  const dotIndex = lastSegment.lastIndexOf('.');
  const rawExt = dotIndex > 0 ? lastSegment.slice(dotIndex + 1).toLowerCase() : '';
  const format = FORMAT_REGEX.test(rawExt) ? rawExt : null;

  return { publicId, format };
}

function parseMode(argv: readonly string[]): 'dry-run' | 'apply' {
  const hasApply = argv.includes('--apply');
  const hasDryRun = argv.includes('--dry-run');
  if (hasApply && hasDryRun) {
    throw new Error('Cannot combine --apply and --dry-run');
  }
  return hasApply ? 'apply' : 'dry-run';
}

function extractErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    if ('http_code' in error && typeof (error as { http_code?: unknown }).http_code === 'number') {
      return `HTTP_${(error as { http_code: number }).http_code}`;
    }
    if ('error' in error && typeof (error as { error?: { http_code?: unknown } }).error?.http_code === 'number') {
      return `HTTP_${(error as { error: { http_code: number } }).error.http_code}`;
    }
    if ('code' in error && typeof (error as { code?: unknown }).code === 'string') {
      return (error as { code: string }).code;
    }
  }
  return 'UNKNOWN_ERROR';
}

async function run(): Promise<void> {
  const mode = parseMode(process.argv.slice(2));
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim() || undefined;

  if (mode === 'apply') {
    if (
      !cloudName ||
      !process.env.CLOUDINARY_API_KEY?.trim() ||
      !process.env.CLOUDINARY_API_SECRET?.trim()
    ) {
      throw new Error(
        'Missing Cloudinary configuration (CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET) for --apply mode',
      );
    }
  } else if (!cloudName) {
    console.warn(
      '[migrate-cloudinary-public-to-auth] CLOUDINARY_CLOUD_NAME is unset; dry-run will match any res.cloudinary.com cloud segment',
    );
  }

  console.log(`[migrate-cloudinary-public-to-auth] Starting in ${mode} mode`);

  const client = mode === 'apply' ? getCloudinaryClient() : null;
  const migratedByPublicId = new Map<string, string>();

  let totalMatchedRows = 0;
  let totalMatchedColumns = 0;
  let totalMigratedColumns = 0;
  let totalFailedColumns = 0;

  for (const target of MIGRATION_TARGETS) {
    let modelMatchedRows = 0;
    let modelMatchedColumns = 0;
    let modelMigratedColumns = 0;
    let modelFailedColumns = 0;
    let cursorId: string | undefined;

    const select: Record<string, true> = { id: true };
    for (const column of target.columns) {
      select[column] = true;
    }

    const orFilter = target.columns.map((column) => ({
      [column]: { startsWith: 'https://res.cloudinary.com/' },
    }));

    while (true) {
      const rows = await target.delegate.findMany({
        where: {
          OR: orFilter,
          ...(cursorId ? { id: { gt: cursorId } } : {}),
        },
        select,
        orderBy: { id: 'asc' },
        take: BATCH_SIZE,
      });

      if (rows.length === 0) {
        break;
      }

      for (const row of rows) {
        const rowId = String(row.id);
        const updates: Record<string, string> = {};
        let rowHasMatch = false;

        for (const column of target.columns) {
          const match = parseLegacySensitiveCloudinaryUrl(row[column], cloudName);
          if (!match) {
            continue;
          }

          rowHasMatch = true;
          modelMatchedColumns += 1;

          if (mode === 'dry-run') {
            console.log(
              `[dry-run] candidate model=${target.modelName} rowId=${rowId} column=${column}`,
            );
            continue;
          }

          const cachedRef = migratedByPublicId.get(match.publicId);
          if (cachedRef) {
            updates[column] = cachedRef;
            modelMigratedColumns += 1;
            continue;
          }

          try {
            const renameResult = await client!.uploader.rename(match.publicId, match.publicId, {
              type: 'upload',
              to_type: 'authenticated',
              overwrite: true,
              invalidate: true,
            });
            const renamedFormat =
              typeof renameResult?.format === 'string'
                ? renameResult.format.trim().toLowerCase()
                : '';
            const finalFormat = FORMAT_REGEX.test(renamedFormat) ? renamedFormat : match.format;
            if (!finalFormat) {
              throw Object.assign(new Error('Missing asset format'), { code: 'MISSING_FORMAT' });
            }

            const assetRef = buildAuthenticatedAssetRef(match.publicId, finalFormat);
            migratedByPublicId.set(match.publicId, assetRef);
            updates[column] = assetRef;
            modelMigratedColumns += 1;
          } catch (error) {
            modelFailedColumns += 1;
            console.error(
              `[apply] failed model=${target.modelName} rowId=${rowId} column=${column} code=${extractErrorCode(error)}`,
            );
          }
        }

        if (rowHasMatch) {
          modelMatchedRows += 1;
        }

        if (mode === 'apply' && Object.keys(updates).length > 0) {
          try {
            await target.delegate.update({
              where: { id: rowId },
              data: updates,
            });
            console.log(
              `[apply] updated model=${target.modelName} rowId=${rowId} columns=${Object.keys(updates).length}`,
            );
          } catch (error) {
            const columnCount = Object.keys(updates).length;
            modelMigratedColumns -= columnCount;
            modelFailedColumns += columnCount;
            console.error(
              `[apply] db-update-failed model=${target.modelName} rowId=${rowId} code=${extractErrorCode(error)}`,
            );
          }
        }
      }

      if (rows.length < BATCH_SIZE) {
        break;
      }
      cursorId = String(rows[rows.length - 1].id);
    }

    totalMatchedRows += modelMatchedRows;
    totalMatchedColumns += modelMatchedColumns;
    totalMigratedColumns += modelMigratedColumns;
    totalFailedColumns += modelFailedColumns;

    console.log(
      `[summary] model=${target.modelName} matchedRows=${modelMatchedRows} matchedColumns=${modelMatchedColumns} migratedColumns=${modelMigratedColumns} failedColumns=${modelFailedColumns}`,
    );
  }

  console.log(
    `[total] mode=${mode} matchedRows=${totalMatchedRows} matchedColumns=${totalMatchedColumns} migratedColumns=${totalMigratedColumns} failedColumns=${totalFailedColumns}`,
  );

  if (totalFailedColumns > 0) {
    process.exitCode = 1;
  }
}

if (require.main === module) {
  run()
    .catch((error) => {
      const message = error instanceof Error ? error.message : 'Migration failed';
      console.error(`[migrate-cloudinary-public-to-auth] Error: ${message}`);
      process.exitCode = 1;
    })
    .finally(async () => {
      await prisma.$disconnect();
    });
}
