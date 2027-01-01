import { randomUUID } from 'node:crypto';

import { ApiError } from '../../common/errors/api-error';
import { mediaService } from '../media/media.service';
import type { UploadResult } from '../media/media.types';

/**
 * Tải ảnh chụp chỉ số đồng hồ lên Cloudinary theo thư mục hợp đồng.
 */
export async function uploadMeterReadingPhoto(
  contractId: string,
  buffer: Buffer,
): Promise<UploadResult> {
  try {
    return await mediaService.uploadStream(buffer, {
      publicId: randomUUID(),
      folder: `rentmate/meter-readings/${contractId}`,
      preset: 'sensitive',
    });
  } catch (error) {
    const httpStatus =
      typeof error === 'object' &&
      error !== null &&
      'http_code' in error &&
      typeof error.http_code === 'number'
        ? error.http_code
        : undefined;
    console.error('[Invoices] Tải ảnh chỉ số đồng hồ lên Cloudinary thất bại', {
      contractId,
      httpStatus,
    });
    throw new ApiError(502, 'CLOUDINARY_UPLOAD_FAILED', 'Không thể lưu ảnh chỉ số đồng hồ');
  }
}

/**
 * Xóa ảnh đã tải lên Cloudinary khi giao dịch CSDL thất bại (không che khuất lỗi gốc).
 */
export async function rollbackMeterReadingPhoto(publicId: string): Promise<void> {
  const deleted = await mediaService.deleteResource(publicId, { type: 'authenticated' });
  if (!deleted) {
    console.warn('[Invoices] Không thể xóa ảnh chỉ số đồng hồ sau khi giao dịch thất bại', {
      publicId,
    });
  }
}
