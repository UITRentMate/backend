import type { RequestHandler } from 'express';
import { Prisma } from '@prisma/client';
import multer from 'multer';
import { z } from 'zod';

import { LIQUIDATION_TARGET_ROOM_STATUS } from '../../common/constants/contract-lifecycle.constants';
import { CONTRACT_STATUS } from '../../common/constants/phase3-status';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import type { HoldActor } from '../contracts/contract.repository';
import { findContractForLiquidationEvidence } from './liquidation.repository';

const uuidSchema = z.uuid();
const dateStringSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Ngày phải có định dạng YYYY-MM-DD');

function parseCalendarDate(value: string, field: string): Date {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Ngày không hợp lệ', { [field]: ['Ngày không hợp lệ theo lịch'] });
  }
  return date;
}

function toFieldErrors(error: z.ZodError): Record<string, string[]> {
  const errors: Record<string, string[]> = {};
  for (const issue of error.issues) {
    const field = issue.path.join('.') || '_';
    (errors[field] ??= []).push(issue.message);
  }
  return errors;
}

export function validateLiquidationId(value: unknown, field: 'contractId' | 'liquidationId'): string {
  const parsed = uuidSchema.safeParse(value);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Mã định danh không hợp lệ', {
      [field]: ['Cần UUID hợp lệ'],
    });
  }
  return parsed.data;
}

const terminationNoticeSchema = z.strictObject({
  plannedMoveout: dateStringSchema,
  reason: z.string().trim().min(1).max(1000).optional(),
});

export function validateCreateTerminationNotice(contractId: unknown, body: unknown) {
  const validId = validateLiquidationId(contractId, 'contractId');
  const parsed = terminationNoticeSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu thông báo trả phòng không hợp lệ', toFieldErrors(parsed.error));
  }
  return {
    contractId: validId,
    plannedMoveout: parseCalendarDate(parsed.data.plannedMoveout, 'plannedMoveout'),
    reason: parsed.data.reason ?? null,
  };
}

const deductionItemSchema = z.strictObject({
  itemType: z.enum(['DAMAGE', 'PENALTY']).default('DAMAGE'),
  description: z.string().trim().min(3).max(500),
  amount: z.number().finite().positive().max(999999999999.99),
  evidenceUrl: z.string().url(),
});

const liquidationBodySchema = z.strictObject({
  actualMoveout: dateStringSchema,
  finalElectricity: z.number().finite().min(0).max(999999999),
  finalWater: z.number().finite().min(0).max(999999999),
  finalElectricPhotoUrl: z.string().url(),
  finalWaterPhotoUrl: z.string().url(),
  targetRoomStatus: z.enum([
    LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    LIQUIDATION_TARGET_ROOM_STATUS.MAINTENANCE,
  ]).default(LIQUIDATION_TARGET_ROOM_STATUS.VACANT),
  deductions: z.array(deductionItemSchema).max(50).default([]),
});

export function validateLiquidationInput(idValue: unknown, field: 'contractId' | 'liquidationId', body: unknown) {
  const id = validateLiquidationId(idValue, field);
  const parsed = liquidationBodySchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu bảng thanh lý không hợp lệ (mọi khoản khấu trừ cần lý do và ảnh bằng chứng)', toFieldErrors(parsed.error));
  }
  return {
    id,
    actualMoveout: parseCalendarDate(parsed.data.actualMoveout, 'actualMoveout'),
    finalElectricity: new Prisma.Decimal(parsed.data.finalElectricity.toFixed(3)),
    finalWater: new Prisma.Decimal(parsed.data.finalWater.toFixed(3)),
    finalElectricPhotoUrl: parsed.data.finalElectricPhotoUrl,
    finalWaterPhotoUrl: parsed.data.finalWaterPhotoUrl,
    targetRoomStatus: parsed.data.targetRoomStatus,
    deductions: parsed.data.deductions.map((d) => ({
      itemType: d.itemType,
      description: d.description,
      amount: new Prisma.Decimal(d.amount.toFixed(2)),
      evidenceUrl: d.evidenceUrl,
    })),
  };
}

const disputeSchema = z.strictObject({
  disputeReason: z.string().trim().min(10).max(1000),
  disputeEvidenceUrl: z.string().url().optional(),
});

export function validateDisputeLiquidation(liquidationId: unknown, body: unknown) {
  const validId = validateLiquidationId(liquidationId, 'liquidationId');
  const parsed = disputeSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Cần lý do tranh chấp từ 10 đến 1000 ký tự', toFieldErrors(parsed.error));
  }
  return {
    liquidationId: validId,
    disputeReason: parsed.data.disputeReason,
    disputeEvidenceUrl: parsed.data.disputeEvidenceUrl ?? null,
  };
}

const receiveSingleImage = (fieldName: string) =>
  multer({
    storage: multer.memoryStorage(),
    limits: { files: 1, fields: 4, fieldSize: 2048, fileSize: 5 * 1024 * 1024 },
  }).single(fieldName);

const LIQUIDATION_EVIDENCE_ALLOWED_STATUSES = new Set<string>([
  CONTRACT_STATUS.ACTIVE,
  CONTRACT_STATUS.EXPIRED,
  CONTRACT_STATUS.LIQUIDATING,
]);

export function authorizeLiquidationEvidencePreUpload(
  lookup: (
    contractId: string,
    actor: HoldActor,
  ) => Promise<{ id: string; status: string } | null> = findContractForLiquidationEvidence,
): RequestHandler {
  return async (req, res, next) => {
    try {
      const actor = res.locals.currentUser;
      if (!actor) {
        return next(new ApiError(401, 'UNAUTHORIZED', 'Cần access token'));
      }
      const contractId = validateLiquidationId(req.params.contractId, 'contractId');
      const contract = await lookup(contractId, actor);
      if (!contract) {
        return next(new ApiError(404, 'CONTRACT_NOT_FOUND', 'Không tìm thấy hợp đồng'));
      }
      if (!LIQUIDATION_EVIDENCE_ALLOWED_STATUSES.has(contract.status)) {
        return next(
          new ApiError(
            409,
            'INVALID_CONTRACT_STATUS',
            'Chỉ có thể tải ảnh bằng chứng thanh lý khi hợp đồng đang hiệu lực, đã hết hạn hoặc đang thanh lý',
          ),
        );
      }
      next();
    } catch (error) {
      next(error);
    }
  };
}

export function uploadLiquidationImage(fieldName: 'file' | 'refundProof' | 'inspectionPhoto'): RequestHandler {
  const middleware = receiveSingleImage(fieldName);
  return (req, res, next) => {
    if (!req.is('multipart/form-data')) {
      return next(new ApiError(400, 'FILE_REQUIRED', `Cần gửi ảnh ${fieldName} qua multipart/form-data`));
    }
    middleware(req, res, (error: unknown) => {
      if (error instanceof multer.MulterError) {
        if (error.code === 'LIMIT_FILE_SIZE') {
          return next(new ApiError(413, 'FILE_TOO_LARGE', 'Ảnh tải lên phải có dung lượng tối đa 5 MiB'));
        }
        return next(new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu tải lên không hợp lệ'));
      }
      if (error) {
        return next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu tải lên không hợp lệ'));
      }
      if (!req.file) {
        return next(new ApiError(400, 'FILE_REQUIRED', `Cần tải lên ảnh ${fieldName}`));
      }
      const image = validateUploadedImageFile(req.file.mimetype, req.file.buffer);
      if (!image.valid) {
        return next(new ApiError(400, 'INVALID_FILE_UPLOAD', image.reason ?? 'Ảnh không hợp lệ'));
      }
      next();
    });
  };
}

const unilateralSchema = z.strictObject({
  unilateralReason: z.string().trim().min(10).max(1000),
  targetRoomStatus: z.enum([
    LIQUIDATION_TARGET_ROOM_STATUS.VACANT,
    LIQUIDATION_TARGET_ROOM_STATUS.MAINTENANCE,
  ]).default(LIQUIDATION_TARGET_ROOM_STATUS.VACANT),
});

export function validateUnilateralLiquidation(contractId: unknown, body: unknown) {
  const validId = validateLiquidationId(contractId, 'contractId');
  const parsed = unilateralSchema.safeParse(body);
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Cần lý do đơn phương thanh lý từ 10 đến 1000 ký tự', toFieldErrors(parsed.error));
  }
  return { contractId: validId, ...parsed.data };
}

const adminBadDebtsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(20),
});

export function validateAdminBadDebtsQuery(query: unknown) {
  const parsed = adminBadDebtsQuerySchema.safeParse(query ?? {});
  if (!parsed.success) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Tham số phân trang không hợp lệ', toFieldErrors(parsed.error));
  }
  return parsed.data;
}
