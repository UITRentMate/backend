import { randomUUID } from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import multer from 'multer';
import { CHAT_LIMITS } from '../../common/constants/chat.constants';
import { ApiError } from '../../common/errors/api-error';
import { validateUploadedImageFile } from '../../common/utils/cloudinary.util';
import { mediaService } from '../media/media.service';
import type { UploadedConversationAttachment } from './conversation.types';

export const CONVERSATION_ATTACHMENT_FIELD_NAME = 'file';

const memoryStorage = multer.memoryStorage();

/**
 * Middleware xử lý upload tùy chọn 1 ảnh đính kèm cho tin nhắn hội thoại.
 * - Chấp nhận application/json (không có file) hoặc multipart/form-data (1 field `file` tùy chọn).
 * - Kiểm tra kích thước <= 5MB và xác thực MIME + Magic Bytes (JPEG/PNG/WEBP).
 */
export function uploadConversationAttachmentMiddleware(): RequestHandler {
  const upload = multer({
    storage: memoryStorage,
    limits: {
      fileSize: CHAT_LIMITS.MAX_ATTACHMENT_BYTES,
      files: 1,
    },
  }).single(CONVERSATION_ATTACHMENT_FIELD_NAME);

  return (req: Request, res: Response, next: NextFunction): void => {
    if (req.is('application/json')) {
      next();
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
                'Dung lượng ảnh đính kèm vượt quá giới hạn tối đa 5MB',
              ),
            );
            return;
          }
          if (err.code === 'LIMIT_UNEXPECTED_FILE' || err.code === 'LIMIT_FILE_COUNT') {
            next(
              new ApiError(
                400,
                'INVALID_FILE_UPLOAD',
                `Mỗi tin nhắn chỉ được đính kèm tối đa 1 ảnh với tên trường "${CONVERSATION_ATTACHMENT_FIELD_NAME}"`,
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

      if (req.file) {
        const validation = validateUploadedImageFile(req.file.mimetype, req.file.buffer);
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
      }

      next();
    });
  };
}

export function buildConversationAttachmentPublicId(
  conversationId: string,
  attachmentId: string = randomUUID(),
): string {
  return `rentmate/conversations/${conversationId}/${attachmentId}`;
}

export function sanitizeAttachmentName(originalName?: string): string {
  const withoutControls = (originalName ?? '').replace(/[\x00-\x1f\x7f]/g, '');
  const parts = withoutControls.split(/[/\\]/);
  const baseName = (parts[parts.length - 1] ?? '').trim();
  if (baseName.length === 0) {
    return 'image';
  }
  return baseName.slice(0, 255);
}

export async function uploadConversationAttachment(
  conversationId: string,
  file: Express.Multer.File,
): Promise<UploadedConversationAttachment> {
  const publicId = buildConversationAttachmentPublicId(conversationId);
  try {
    const result = await mediaService.uploadStream(file.buffer, {
      publicId,
      preset: 'sensitive',
    });
    return {
      url: result.assetRef,
      name: sanitizeAttachmentName(file.originalname),
      publicId: result.publicId || publicId,
    };
  } catch {
    throw new ApiError(
      502,
      'CLOUDINARY_UPLOAD_FAILED',
      'Không thể tải ảnh đính kèm lên hệ thống lưu trữ, vui lòng thử lại',
    );
  }
}

export async function cleanupConversationAttachments(
  publicIds: readonly string[],
): Promise<void> {
  if (publicIds.length === 0) {
    return;
  }

  const results = await Promise.allSettled(
    publicIds.map((publicId) =>
      mediaService.deleteResource(publicId, { type: 'authenticated' }),
    ),
  );

  results.forEach((result, index) => {
    const publicId = publicIds[index];
    if (result.status === 'rejected') {
      console.warn(
        `[ConversationUpload] Không thể xóa ảnh Cloudinary ${publicId}:`,
        result.reason,
      );
    } else if (!result.value) {
      console.warn(`[ConversationUpload] Xóa ảnh Cloudinary ${publicId} trả về false`);
    }
  });
}
