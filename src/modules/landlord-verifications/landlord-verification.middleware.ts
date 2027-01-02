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
    files: 3,
    fields: 10,
  },
}).fields([
  { name: 'cccdFront', maxCount: 1 },
  { name: 'cccdBack', maxCount: 1 },
  { name: 'ownershipProof', maxCount: 1 },
]);

/**
 * Middleware kiểm tra nhanh vai trò người nộp hồ sơ trước khi Multer đọc/validate file tải lên.
 * Dùng kết quả `res.locals.currentUser` từ `requireActiveUser()` (không truy vấn DB bổ sung).
 */
export const requireLandlordVerificationApplicant: RequestHandler = (
  _req: Request,
  res: Response,
  next: NextFunction,
): void => {
  const role = res.locals.currentUser?.role;
  if (!role) {
    next(
      new ApiError(
        401,
        'UNAUTHORIZED',
        'Tài khoản không tồn tại hoặc phiên đăng nhập không hợp lệ',
      ),
    );
    return;
  }

  if (role === 'LANDLORD') {
    next(new ApiError(409, 'ALREADY_LANDLORD', 'Tài khoản của bạn đã là Chủ trọ'));
    return;
  }

  if (role !== 'TENANT') {
    next(
      new ApiError(
        403,
        'FORBIDDEN',
        'Chỉ người thuê mới được nộp hồ sơ xác minh Chủ trọ',
      ),
    );
    return;
  }

  next();
};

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
        if (err.code === 'LIMIT_FILE_COUNT') {
          next(
            new ApiError(
              400,
              'INVALID_FILE_UPLOAD',
              'Số lượng file tải lên vượt quá giới hạn tối đa 3 file',
            ),
          );
          return;
        }
        if (err.code === 'LIMIT_FIELD_COUNT') {
          next(
            new ApiError(
              400,
              'INVALID_FILE_UPLOAD',
              'Số lượng trường dữ liệu gửi lên vượt quá giới hạn cho phép',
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
        next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu file tải lên không hợp lệ'));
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
