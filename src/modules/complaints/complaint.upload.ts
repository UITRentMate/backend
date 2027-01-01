import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import { mediaService } from '../media/media.service';
import type { UploadedComplaintEvidence } from './complaint.types';

export const COMPLAINT_EVIDENCE_FIELD_NAME = 'evidence';
export const MAX_COMPLAINT_EVIDENCE_FILE_SIZE = 5 * 1024 * 1024; // 5 MiB

const memoryStorage = multer.memoryStorage();

/**
 * Middleware tiếp nhận request JSON hoặc multipart/form-data (0..1 ảnh `evidence` ≤ 5MB,
 * xác thực MIME + Magic Bytes JPEG/PNG/WebP).
 */
export function uploadOptionalComplaintEvidence(): RequestHandler {
  const upload = multer({
    storage: memoryStorage,
    limits: {
      fileSize: MAX_COMPLAINT_EVIDENCE_FILE_SIZE,
    },
  }).array(COMPLAINT_EVIDENCE_FIELD_NAME, 1);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.is('application/json')) {
      req.file = undefined;
      next();
      return;
    }

    if (!req.is('multipart/form-data')) {
      next(
        new ApiError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Content-Type không được hỗ trợ. Chỉ chấp nhận application/json hoặc multipart/form-data',
        ),
      );
      return;
    }

    upload(req, res, (err: unknown) => {
      if (err) {
        if (err instanceof ApiError) {
          next(err);
          return;
        }
        if (err instanceof multer.MulterError) {
          if (err.code === 'LIMIT_FILE_SIZE') {
            next(
              new ApiError(
                413,
                'FILE_TOO_LARGE',
                'Dung lượng file ảnh vượt quá giới hạn tối đa 5MB',
              ),
            );
            return;
          }
          if (err.code === 'LIMIT_UNEXPECTED_FILE') {
            if (err.field === COMPLAINT_EVIDENCE_FIELD_NAME) {
              next(
                new ApiError(
                  400,
                  'EVIDENCE_LIMIT_EXCEEDED',
                  'Chỉ được tải lên tối đa 1 ảnh bằng chứng trong mỗi lần gửi',
                ),
              );
              return;
            }
            next(
              new ApiError(
                400,
                'INVALID_FILE_UPLOAD',
                `Tên trường dữ liệu file không hợp lệ: "${err.field ?? ''}". Yêu cầu tên trường là "${COMPLAINT_EVIDENCE_FIELD_NAME}"`,
              ),
            );
            return;
          }
          next(new ApiError(400, 'INVALID_FILE_UPLOAD', err.message));
          return;
        }
        next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu multipart tải lên không hợp lệ'));
        return;
      }

      const files = (req.files as Express.Multer.File[] | undefined) ?? [];
      if (files.length > 1) {
        next(
          new ApiError(
            400,
            'EVIDENCE_LIMIT_EXCEEDED',
            'Chỉ được tải lên tối đa 1 ảnh bằng chứng trong mỗi lần gửi',
          ),
        );
        return;
      }

      const file = files[0];
      if (!file) {
        req.file = undefined;
        next();
        return;
      }

      const validation = validateUploadedImageFile(file.mimetype, file.buffer);
      if (!validation.valid) {
        next(
          new ApiError(
            415,
            'UNSUPPORTED_MEDIA_TYPE',
            validation.reason ??
              'Nội dung file không đúng định dạng ảnh hợp lệ (chỉ hỗ trợ JPEG, PNG, WebP)',
          ),
        );
        return;
      }

      req.file = file;
      next();
    });
  };
}

/**
 * Middleware bắt buộc Content-Type application/json cho các endpoint Admin nhận JSON body.
 */
export function requireJsonContentType(): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.is('application/json')) {
      next(
        new ApiError(
          415,
          'UNSUPPORTED_MEDIA_TYPE',
          'Content-Type không được hỗ trợ. Yêu cầu application/json',
        ),
      );
      return;
    }
    next();
  };
}

export function buildComplaintEvidencePublicId(
  complaintId: string,
  stage: 'initial' | 'extra',
  fileId: string = randomUUID(),
): string {
  return `rentmate/complaints/${complaintId}/${stage}_${fileId}`;
}

export async function uploadComplaintEvidenceToCloudinary(
  file: Express.Multer.File,
  params: {
    complaintId: string;
    stage: 'initial' | 'extra';
  },
): Promise<UploadedComplaintEvidence> {
  const publicId = buildComplaintEvidencePublicId(params.complaintId, params.stage);

  try {
    const result = await mediaService.uploadStream(file.buffer, {
      publicId,
      preset: 'sensitive',
    });
    return {
      // Lưu assetRef (cloudinary-auth:v1:...) vào cột evidenceUrl/extraEvidenceUrl.
      secureUrl: result.assetRef,
      publicId: result.publicId || publicId,
    };
  } catch {
    throw new ApiError(
      502,
      'CLOUDINARY_UPLOAD_FAILED',
      'Không thể tải ảnh bằng chứng lên hệ thống lưu trữ, vui lòng thử lại',
    );
  }
}

/**
 * Xóa rollback ảnh vừa upload nếu DB transaction thất bại (không nuốt lỗi gốc).
 */
export async function cleanupUploadedComplaintEvidence(
  publicId: string | null | undefined,
): Promise<void> {
  if (!publicId) {
    return;
  }

  try {
    const deleted = await mediaService.deleteResource(publicId, { type: 'authenticated' });
    if (!deleted) {
      console.warn(`[ComplaintUpload] Xóa ảnh rollback ${publicId} trả về false`);
    }
  } catch (error) {
    console.warn(`[ComplaintUpload] Không thể xóa ảnh rollback ${publicId}:`, error);
  }
}
