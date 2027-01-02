import { Prisma, type PrismaClient } from '@prisma/client';

import { parseAuthenticatedAssetRef } from './cloudinary.util';

export interface AuditAssetSummary {
  present: boolean;
  ref: string | null;
}

/**
 * Chuyển đổi tham chiếu tài nguyên nhạy cảm sang dạng tóm tắt an toàn cho AuditLog.
 * Chỉ chấp nhận chuỗi cloudinary-auth: hợp lệ không chứa query string; các trường hợp khác fail closed.
 */
export function toAuditAssetSummary(raw: string | null | undefined): AuditAssetSummary {
  if (raw == null) {
    return { present: false, ref: null };
  }
  const trimmed = raw.trim();
  if (!trimmed) {
    return { present: false, ref: null };
  }
  if (trimmed.startsWith('cloudinary-auth:') && !trimmed.includes('?')) {
    const parsed = parseAuthenticatedAssetRef(trimmed);
    if (parsed) {
      return { present: true, ref: parsed.publicId };
    }
  }
  return { present: true, ref: null };
}

export type PrismaDbClient = PrismaClient | Prisma.TransactionClient;

export type AuditLogDbClient = PrismaDbClient | Pick<PrismaClient, 'auditLog'>;

export interface RecordAuditLogInput {
  actorId?: string | null;
  entityType: string;
  entityId: string;
  action: string;
  oldData?: Prisma.InputJsonValue | null;
  newData?: Prisma.InputJsonValue | null;
}

/**
 * Ghi nhận Audit Log bất biến (BR-23).
 * Nhận được cả PrismaClient lẫn Prisma.TransactionClient để đảm bảo ghi nguyên tử cùng giao dịch nghiệp vụ.
 */
export async function recordAuditLog(db: AuditLogDbClient, input: RecordAuditLogInput) {
  return db.auditLog.create({
    data: {
      actorId: input.actorId ?? null,
      entityType: input.entityType,
      entityId: input.entityId,
      action: input.action,
      oldData:
        input.oldData === undefined
          ? undefined
          : input.oldData === null
            ? Prisma.JsonNull
            : input.oldData,
      newData:
        input.newData === undefined
          ? undefined
          : input.newData === null
            ? Prisma.JsonNull
            : input.newData,
    },
  });
}
