import { Readable } from 'node:stream';
import { ApiError } from '../../common/errors/api-error';
import {
  buildAuthenticatedAssetRef,
  parseAuthenticatedAssetRef,
} from '../../common/utils/cloudinary.util';
import { getCloudinaryClient } from '../../infrastructure/cloudinary/cloudinary.client';
import type {
  MediaDeliveryType,
  MediaPreset,
  UploadResult,
  UploadStreamOptions,
} from './media.types';

export { buildAuthenticatedAssetRef, parseAuthenticatedAssetRef };

const DEFAULT_SIGNED_URL_TTL_SECONDS = 600;
const MAX_SIGNED_URL_TTL_SECONDS = 3600;

function resolveSignedUrlTtlSeconds(override?: number): number {
  const raw =
    override !== undefined ? override : Number(process.env.CLOUDINARY_SIGNED_URL_TTL_SECONDS);
  const floored = Math.floor(raw);
  if (!Number.isFinite(floored) || floored <= 0) {
    return DEFAULT_SIGNED_URL_TTL_SECONDS;
  }
  return Math.min(floored, MAX_SIGNED_URL_TTL_SECONDS);
}

function invalidEvidenceRefError(): ApiError {
  return new ApiError(
    422,
    'INVALID_EVIDENCE_REF',
    'Liên kết ảnh bằng chứng không hợp lệ hoặc không thuộc hồ sơ này',
  );
}

/**
 * Chuyển đổi tham chiếu authenticated sang signed private_download_url có thời hạn.
 * Giữ nguyên URL legacy (/upload/, placehold.co) và null/undefined/''.
 * Fail closed (trả về null) nếu chuỗi cloudinary-auth: không hợp lệ.
 */
export function resolveAssetUrl(
  value: string | null | undefined,
  options?: { ttlSeconds?: number; nowMs?: number },
): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  if (value === '') {
    return '';
  }
  if (!value.startsWith('cloudinary-auth:')) {
    return value;
  }

  const parsed = parseAuthenticatedAssetRef(value);
  if (!parsed) {
    return null;
  }

  const ttlSeconds = resolveSignedUrlTtlSeconds(options?.ttlSeconds);
  const nowMs = options?.nowMs ?? Date.now();
  const expiresAt = Math.floor(nowMs / 1000) + ttlSeconds;
  const client = getCloudinaryClient();

  return client.utils.private_download_url(parsed.publicId, parsed.format, {
    type: 'authenticated',
    resource_type: 'image',
    attachment: false,
    expires_at: expiresAt,
  });
}

/**
 * Chuẩn hóa tham chiếu ảnh bằng chứng đã upload về dạng cloudinary-auth:v1:<format>:<publicId>.
 * Chỉ chấp nhận ref hợp lệ hoặc Cloudinary private_download_url (type=authenticated) cùng cloud name.
 */
export function canonicalizeUploadedEvidenceRef(
  value: string,
  expectedFolderPrefix?: string,
): string {
  if (typeof value !== 'string') {
    throw invalidEvidenceRefError();
  }
  const trimmed = value.trim();
  if (!trimmed) {
    throw invalidEvidenceRefError();
  }

  let publicId: string;
  let format: string;

  if (trimmed.startsWith('cloudinary-auth:')) {
    const parsed = parseAuthenticatedAssetRef(trimmed);
    if (!parsed) {
      throw invalidEvidenceRefError();
    }
    publicId = parsed.publicId;
    format = parsed.format;
  } else {
    let url: URL;
    try {
      url = new URL(trimmed);
    } catch {
      throw invalidEvidenceRefError();
    }

    const cloudName = process.env.CLOUDINARY_CLOUD_NAME?.trim();
    if (!cloudName || url.protocol !== 'https:' || url.hostname !== 'api.cloudinary.com') {
      throw invalidEvidenceRefError();
    }

    const segments = url.pathname.split('/');
    let urlCloudName: string;
    try {
      urlCloudName = decodeURIComponent(segments[2] ?? '');
    } catch {
      throw invalidEvidenceRefError();
    }

    if (
      segments.length !== 5 ||
      segments[0] !== '' ||
      segments[1] !== 'v1_1' ||
      urlCloudName !== cloudName ||
      segments[3] !== 'image' ||
      segments[4] !== 'download' ||
      url.searchParams.get('type') !== 'authenticated'
    ) {
      throw invalidEvidenceRefError();
    }

    publicId = url.searchParams.get('public_id') ?? '';
    format = url.searchParams.get('format') ?? '';
  }

  let canonicalRef: string;
  try {
    canonicalRef = buildAuthenticatedAssetRef(publicId, format);
  } catch {
    throw invalidEvidenceRefError();
  }

  if (expectedFolderPrefix) {
    const normalizedPrefix = expectedFolderPrefix.endsWith('/')
      ? expectedFolderPrefix
      : `${expectedFolderPrefix}/`;
    if (!publicId.startsWith(normalizedPrefix)) {
      throw invalidEvidenceRefError();
    }
  }

  return canonicalRef;
}

export class MediaService {
  /**
   * Upload buffer lên Cloudinary qua upload_stream
   */
  async uploadStream(buffer: Buffer, options: UploadStreamOptions): Promise<UploadResult> {
    const client = getCloudinaryClient();
    const preset: MediaPreset = options.preset ?? 'default';
    // Preset kyc/sensitive luôn ép deliveryType = authenticated để tránh rò rỉ tài liệu nhạy cảm
    const deliveryType: MediaDeliveryType =
      preset === 'default' ? (options.deliveryType ?? 'upload') : 'authenticated';

    const uploadOptions =
      preset === 'kyc'
        ? {
            public_id: options.publicId,
            folder: options.folder,
            overwrite: true,
            resource_type: 'image' as const,
            type: 'authenticated' as const,
            transformation: {
              crop: 'limit',
              width: 2400,
              quality: 90,
              ...(options.transformation ?? {}),
              flags: 'strip_profile',
            },
          }
        : preset === 'sensitive'
          ? {
              public_id: options.publicId,
              folder: options.folder,
              overwrite: true,
              resource_type: 'image' as const,
              type: 'authenticated' as const,
              transformation: {
                crop: 'limit',
                width: 1920,
                quality: 'auto',
                ...(options.transformation ?? {}),
                flags: 'strip_profile',
              },
            }
          : {
              public_id: options.publicId,
              folder: options.folder,
              overwrite: true,
              resource_type: 'image' as const,
              type: deliveryType,
              // Tối ưu hóa tự động theo quyết định Q3
              fetch_format: 'auto',
              quality: 'auto',
              crop: 'limit',
              width: 1920,
              ...(options.transformation ?? {}),
            };

    return new Promise<UploadResult>((resolve, reject) => {
      const stream = client.uploader.upload_stream(uploadOptions, (error, result) => {
        if (error || !result) {
          return reject(error || new Error('Upload to Cloudinary failed without result'));
        }
        try {
          const normalizedFormat =
            typeof result.format === 'string' ? result.format.trim().toLowerCase() : '';
          const assetRef =
            deliveryType === 'authenticated'
              ? buildAuthenticatedAssetRef(result.public_id, normalizedFormat)
              : result.secure_url;

          resolve({
            secureUrl: result.secure_url,
            publicId: result.public_id,
            format: normalizedFormat,
            deliveryType,
            assetRef,
          });
        } catch (formatError) {
          reject(formatError);
        }
      });

      Readable.from(buffer).pipe(stream);
    });
  }

  /**
   * Xóa tài nguyên trên Cloudinary an toàn
   * Trả về true nếu thành công, false nếu gặp lỗi (không throw)
   */
  async deleteResource(
    refOrPublicId: string,
    options?: { type?: MediaDeliveryType },
  ): Promise<boolean> {
    let resolvedPublicId = refOrPublicId;
    let resolvedType = options?.type;

    if (typeof refOrPublicId === 'string' && refOrPublicId.startsWith('cloudinary-auth:')) {
      const parsed = parseAuthenticatedAssetRef(refOrPublicId);
      if (!parsed) {
        console.warn('[MediaService] Refused to delete malformed authenticated asset ref');
        return false;
      }
      resolvedPublicId = parsed.publicId;
      resolvedType = options?.type ?? 'authenticated';
    }

    try {
      const client = getCloudinaryClient();
      const destroyOptions: { invalidate: boolean; type?: MediaDeliveryType } = {
        invalidate: true,
      };
      if (resolvedType) {
        destroyOptions.type = resolvedType;
      }
      const result = await client.uploader.destroy(resolvedPublicId, destroyOptions);
      return result?.result === 'ok' || result?.result === 'not found';
    } catch (error) {
      console.warn(`[MediaService] Failed to delete Cloudinary resource ${resolvedPublicId}:`, error);
      return false;
    }
  }
}

export const mediaService = new MediaService();
