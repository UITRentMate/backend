import { randomUUID } from 'node:crypto';

const AUTH_ASSET_REF_PREFIX = 'cloudinary-auth:v1:';
const AUTH_FORMAT_REGEX = /^[a-z0-9]+$/;

function isValidAuthenticatedPublicId(publicId: string): boolean {
  if (!publicId || typeof publicId !== 'string') {
    return false;
  }
  if (
    publicId.startsWith('/') ||
    publicId.endsWith('/') ||
    publicId.includes('..') ||
    publicId.includes('//') ||
    publicId.includes('\\') ||
    publicId.includes('?') ||
    publicId.includes('#') ||
    /[\s\x00-\x1f\x7f]/.test(publicId)
  ) {
    return false;
  }
  return publicId.split('/').every((segment) => segment !== '' && segment !== '.');
}

/**
 * Tạo chuỗi tham chiếu tài nguyên Cloudinary authenticated theo định dạng:
 * cloudinary-auth:v1:<format>:<publicId>
 */
export function buildAuthenticatedAssetRef(publicId: string, format: string): string {
  if (typeof format !== 'string' || !AUTH_FORMAT_REGEX.test(format)) {
    throw new Error(`Invalid Cloudinary asset format: ${String(format)}`);
  }
  if (!isValidAuthenticatedPublicId(publicId)) {
    throw new Error('Invalid Cloudinary authenticated publicId');
  }
  return `${AUTH_ASSET_REF_PREFIX}${format}:${publicId}`;
}

/**
 * Phân tích chuỗi tham chiếu cloudinary-auth:v1:<format>:<publicId>.
 * Trả về null nếu sai định dạng hoặc chứa ký tự không an toàn.
 */
export function parseAuthenticatedAssetRef(
  value: string,
): { format: string; publicId: string } | null {
  if (typeof value !== 'string' || !value.startsWith(AUTH_ASSET_REF_PREFIX)) {
    return null;
  }

  const remainder = value.slice(AUTH_ASSET_REF_PREFIX.length);
  const colonIndex = remainder.indexOf(':');
  if (colonIndex <= 0) {
    return null;
  }

  const format = remainder.slice(0, colonIndex);
  const publicId = remainder.slice(colonIndex + 1);
  if (!AUTH_FORMAT_REGEX.test(format) || !isValidAuthenticatedPublicId(publicId)) {
    return null;
  }

  return { format, publicId };
}

/**
 * Trích xuất public_id từ tham chiếu authenticated hoặc URL Cloudinary (/upload/, /authenticated/)
 * Ví dụ:
 * - cloudinary-auth:v1:jpg:rentmate/verifications/u-1/cccd_front -> rentmate/verifications/u-1/cccd_front
 * - https://res.cloudinary.com/demo/image/upload/v1731835000/rentmate/rooms/r-101/img-001.webp
 *   -> rentmate/rooms/r-101/img-001
 * - https://res.cloudinary.com/demo/image/authenticated/s--sig--/v1731835000/rentmate/deposits/d-1/proof.png
 *   -> rentmate/deposits/d-1/proof
 */
export function extractCloudinaryPublicId(urlOrRef: string): string | null {
  if (!urlOrRef || typeof urlOrRef !== 'string') {
    return null;
  }

  if (urlOrRef.startsWith('cloudinary-auth:')) {
    return parseAuthenticatedAssetRef(urlOrRef)?.publicId ?? null;
  }

  try {
    const parsedUrl = new URL(urlOrRef);
    if (parsedUrl.hostname !== 'res.cloudinary.com') {
      return null;
    }

    const markerMatch = parsedUrl.pathname.match(/\/(?:upload|authenticated)\//);
    if (!markerMatch || markerMatch.index === undefined) {
      return null;
    }

    const pathAfterMarker = parsedUrl.pathname.substring(
      markerMatch.index + markerMatch[0].length,
    );
    const segments = pathAfterMarker.split('/').filter(Boolean);

    // Bỏ qua chữ ký (s--...--), transformation (chứa _ hoặc ,) và version (v1731835000)
    let startIndex = 0;
    while (startIndex < segments.length) {
      const segment = segments[startIndex];
      if (/^v\d+$/.test(segment)) {
        startIndex++;
        break; // Sau version luôn là public_id path
      }
      if (/^s--[^/]+--$/.test(segment) || segment.includes('_') || segment.includes(',')) {
        startIndex++;
        continue;
      }
      break;
    }

    if (startIndex >= segments.length) {
      return null;
    }

    const publicIdWithExt = segments.slice(startIndex).join('/');
    // Bỏ đuôi mở rộng file ở segment cuối (.jpg, .png, .webp, ...)
    const lastDotIndex = publicIdWithExt.lastIndexOf('.');
    const lastSlashIndex = publicIdWithExt.lastIndexOf('/');
    if (lastDotIndex > lastSlashIndex) {
      return publicIdWithExt.substring(0, lastDotIndex);
    }

    return publicIdWithExt;
  } catch {
    return null;
  }
}

/**
 * Tạo public_id cho ảnh bìa khu trọ
 */
export function buildPropertyCoverPublicId(propertyId: string): string {
  return `rentmate/properties/${propertyId}/cover_${Date.now()}`;
}

/**
 * Tạo public_id cho ảnh đại diện người dùng
 */
export function buildUserAvatarPublicId(userId: string): string {
  return `rentmate/avatars/${userId}/avatar_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

export type LandlordVerificationDocType = 'cccd_front' | 'cccd_back' | 'ownership_proof';

/**
 * Tạo public_id cho tài liệu xác minh Chủ trọ (CCCD mặt trước, CCCD mặt sau, giấy tờ sở hữu)
 */
export function buildLandlordVerificationPublicId(
  userId: string,
  docType: LandlordVerificationDocType,
): string {
  return `rentmate/verifications/${userId}/${docType}_${Date.now()}_${randomUUID().slice(0, 8)}`;
}

/**
 * Tạo public_id cho ảnh phòng trọ
 */
export function buildRoomImagePublicId(roomId: string, imageId: string): string {
  return `rentmate/rooms/${roomId}/${imageId}`;
}

/**
 * Kiểm tra tính hợp lệ của định dạng ảnh bằng chữ ký nhị phân (Magic Bytes)
 * Hỗ trợ: JPEG, PNG, WEBP
 */
export function validateImageBufferMagicBytes(buffer: Buffer): { valid: boolean; format?: string } {
  if (!buffer || !Buffer.isBuffer(buffer) || buffer.length < 3) {
    return { valid: false };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, format: 'jpeg' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { valid: true, format: 'png' };
  }

  // WEBP: RIFF at 0..3 and WEBP at 8..11
  if (
    buffer.length >= 12 &&
    buffer[0] === 0x52 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x46 &&
    buffer[8] === 0x57 &&
    buffer[9] === 0x45 &&
    buffer[10] === 0x42 &&
    buffer[11] === 0x50
  ) {
    return { valid: true, format: 'webp' };
  }

  return { valid: false };
}

export const ALLOWED_IMAGE_MIME_TYPES = ['image/jpeg', 'image/png', 'image/webp'] as const;

const MIME_TO_MAGIC_FORMAT: Record<string, string> = {
  'image/jpeg': 'jpeg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/**
 * Xác thực file ảnh kết hợp cả MIME type được khai báo và chữ ký nhị phân (Magic Bytes).
 * Đảm bảo file thuộc nhóm JPEG, PNG, WebP và nội dung nhị phân khớp với MIME type.
 */
export function validateUploadedImageFile(
  mimetype: string,
  buffer: Buffer,
): { valid: boolean; format?: string; reason?: string } {
  const expectedFormat = MIME_TO_MAGIC_FORMAT[mimetype];
  if (!expectedFormat) {
    return {
      valid: false,
      reason: 'Định dạng MIME không được hỗ trợ. Chỉ chấp nhận JPEG, PNG hoặc WebP',
    };
  }

  const magicCheck = validateImageBufferMagicBytes(buffer);
  if (!magicCheck.valid) {
    return {
      valid: false,
      reason: 'Nội dung file không đúng định dạng ảnh hợp lệ (chỉ hỗ trợ JPEG, PNG, WebP)',
    };
  }

  if (magicCheck.format !== expectedFormat) {
    return {
      valid: false,
      reason: 'Định dạng MIME khai báo không khớp với nội dung nhị phân của file ảnh',
    };
  }

  return { valid: true, format: magicCheck.format };
}
