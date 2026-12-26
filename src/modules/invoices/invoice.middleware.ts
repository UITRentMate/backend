import type { RequestHandler } from 'express';
import multer from 'multer';

import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import { findContractForMeterReading } from './invoice.repository';

const MAX_METER_PHOTO_BYTES = 5 * 1024 * 1024;

const receiveMeterPhoto = multer({
  storage: multer.memoryStorage(),
  limits: {
    files: 1,
    fields: 10,
    fieldSize: 64,
    fileSize: MAX_METER_PHOTO_BYTES,
  },
}).single('photo');

/**
 * Kiểm tra quyền truy cập hợp đồng trước khi cho phép Multer nhận file ảnh vào bộ nhớ.
 */
export const authorizeMeterReadingPreUpload: RequestHandler = async (req, res, next) => {
  try {
    const actor = res.locals.currentUser;
    if (!actor) {
      return next(new ApiError(401, 'UNAUTHORIZED', 'Cần access token'));
    }

    const contractId = String(req.params.contractId);
    const contract = await findContractForMeterReading(contractId, actor);
    if (!contract) {
      return next(new ApiError(404, 'NOT_FOUND', 'Không tìm thấy hợp đồng'));
    }

    next();
  } catch (error) {
    next(error);
  }
};

/**
 * Middleware nhận ảnh chụp đồng hồ điện/nước tùy chọn cho ghi nhận hàng tháng.
 * Cho phép cả application/json (không ảnh) lẫn multipart/form-data (có hoặc không có file photo).
 */
export const uploadOptionalMeterPhoto: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    next();
    return;
  }

  receiveMeterPhoto(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(
          new ApiError(413, 'FILE_TOO_LARGE', 'Ảnh chỉ số đồng hồ phải có dung lượng tối đa 5 MiB'),
        );
      }
      return next(
        new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu biểu mẫu tải lên không hợp lệ'),
      );
    }

    if (error) {
      return next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu tải lên không hợp lệ'));
    }

    if (!req.file) {
      next();
      return;
    }

    const image = validateUploadedImageFile(req.file.mimetype, req.file.buffer);
    if (!image.valid) {
      return next(
        new ApiError(
          400,
          'INVALID_FILE_UPLOAD',
          image.reason ?? 'Ảnh chụp chỉ số đồng hồ không hợp lệ',
        ),
      );
    }

    next();
  });
};

/**
 * Middleware nhận ảnh chụp đồng hồ điện/nước (tối đa 5MB, xác thực Magic Bytes JPEG/PNG/WEBP).
 */
export const uploadMeterPhoto: RequestHandler = (req, res, next) => {
  if (!req.is('multipart/form-data')) {
    return next(
      new ApiError(400, 'FILE_REQUIRED', 'Cần gửi ảnh chỉ số đồng hồ qua multipart/form-data'),
    );
  }

  receiveMeterPhoto(req, res, (error: unknown) => {
    if (error instanceof multer.MulterError) {
      if (error.code === 'LIMIT_FILE_SIZE') {
        return next(
          new ApiError(413, 'FILE_TOO_LARGE', 'Ảnh chỉ số đồng hồ phải có dung lượng tối đa 5 MiB'),
        );
      }
      return next(
        new ApiError(400, 'VALIDATION_ERROR', 'Dữ liệu biểu mẫu tải lên không hợp lệ'),
      );
    }

    if (error) {
      return next(new ApiError(400, 'INVALID_FILE_UPLOAD', 'Dữ liệu tải lên không hợp lệ'));
    }

    if (!req.file) {
      return next(new ApiError(400, 'FILE_REQUIRED', 'Cần tải lên ảnh chụp chỉ số đồng hồ'));
    }

    const image = validateUploadedImageFile(req.file.mimetype, req.file.buffer);
    if (!image.valid) {
      return next(
        new ApiError(
          400,
          'INVALID_FILE_UPLOAD',
          image.reason ?? 'Ảnh chụp chỉ số đồng hồ không hợp lệ',
        ),
      );
    }

    next();
  });
};
