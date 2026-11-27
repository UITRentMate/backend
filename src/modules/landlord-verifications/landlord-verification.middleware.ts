import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { ApiError } from '../../common/errors/api-error';
import type { UploadedVerificationFiles } from './landlord-verification.types';
import { extractAndValidateVerificationFiles } from './landlord-verification.validation';

const MAX_VERIFICATION_FILE_SIZE = 5 * 1024 * 1024; // 5 MiB

declare global {
  namespace Express {
    interface Locals {
      verificationFiles?: UploadedVerificationFiles;
    }
  }
}

const verificationMulter = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_VERIFICATION_FILE_SIZE,
  },
}).fields([
  { name: 'cccdFront', maxCount: 1 },
  { name: 'cccdBack', maxCount: 1 },
  { name: 'ownershipProof', maxCount: 1 },
]);

/**
 * Middleware tiếp nhận 3 file tài liệu xác minh Chủ trọ (cccdFront, cccdBack, ownershipProof)
 * và xác thực MIME + Magic Bytes trước khi chuyển xuống Controller/Service.
 */
export const uploadLandlordVerificationDocuments: RequestHandler = (
  req: Request,
  res: Response,
  next: NextFunction,
): void => {
  verificationMulter(req, res, (err: unknown) => {
    if (err) {
      if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
          next(
            new ApiError(
              413,
              'FILE_TOO_LARGE',
              'Dung lượng mỗi file ảnh không được vượt quá giới hạn tối đa 5MB',
            ),
          );
          return;
        }
        if (err.code === 'LIMIT_UNEXPECTED_FILE') {
          const fieldDetail = err.field ? `: "${err.field}"` : '';
          next(
            new ApiError(
              400,
              'INVALID_FILE_UPLOAD',
              `Trường tải file không hợp lệ hoặc vượt quá số lượng cho phép${fieldDetail}`,
            ),
          );
          return;
        }
        next(new ApiError(400, 'INVALID_FILE_UPLOAD', err.message));
        return;
      }

      next(err);
      return;
    }

    try {
      res.locals.verificationFiles = extractAndValidateVerificationFiles(req.files);
      next();
    } catch (validationError) {
      next(validationError);
    }
  });
};
