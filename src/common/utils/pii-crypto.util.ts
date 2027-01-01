import crypto from 'node:crypto';

const ENCRYPTION_ENV_NAME = 'PII_ENCRYPTION_KEY';
const HMAC_ENV_NAME = 'PII_HMAC_KEY';
const CIPHER_ALGORITHM = 'aes-256-gcm';
const CIPHER_VERSION = 'v1';
const REQUIRED_KEY_BYTES = 32;
const IV_BYTES = 12;
const AUTH_TAG_BYTES = 16;

const HEX_KEY_PATTERN = /^[0-9a-f]{64}$/i;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const LEGACY_ID_CARD_PATTERN = /^\d{9,12}$/;

type PiiKeyEnvName = typeof ENCRYPTION_ENV_NAME | typeof HMAC_ENV_NAME;

function decodeStrictBase64(value: string): Buffer | null {
  if (!value || !BASE64_PATTERN.test(value)) {
    return null;
  }
  const buffer = Buffer.from(value, 'base64');
  if (buffer.toString('base64') !== value) {
    return null;
  }
  return buffer;
}

function parsePiiKey(envName: PiiKeyEnvName): Buffer {
  const raw = process.env[envName]?.trim();
  if (!raw) {
    throw new Error(
      `Thiếu biến môi trường ${envName}. Vui lòng tạo khóa hợp lệ bằng lệnh: npm run pii:keygen`,
    );
  }

  if (HEX_KEY_PATTERN.test(raw)) {
    return Buffer.from(raw, 'hex');
  }

  const decoded = decodeStrictBase64(raw);
  if (decoded && decoded.length === REQUIRED_KEY_BYTES) {
    return decoded;
  }

  throw new Error(
    `Biến môi trường ${envName} không hợp lệ (cần đúng 32 bytes dạng 64 ký tự hex hoặc base64). Vui lòng tạo khóa hợp lệ bằng lệnh: npm run pii:keygen`,
  );
}

/**
 * Kiểm tra cấu hình khóa mã hóa và khóa HMAC blind index cho dữ liệu CCCD/CMND.
 */
export function assertPiiKeysConfigured(): void {
  parsePiiKey(ENCRYPTION_ENV_NAME);
  parsePiiKey(HMAC_ENV_NAME);
}

/**
 * Mã hóa số CCCD/CMND bằng AES-256-GCM với IV ngẫu nhiên 12 bytes.
 * Định dạng trả về: v1:<iv_base64>:<authTag_base64>:<ciphertext_base64>.
 */
export function encryptIdCardNumber(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    throw new Error('Số CCCD/CMND không được để trống');
  }

  const encryptionKey = parsePiiKey(ENCRYPTION_ENV_NAME);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(CIPHER_ALGORITHM, encryptionKey, iv);
  const ciphertext = Buffer.concat([cipher.update(trimmed, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();

  return `${CIPHER_VERSION}:${iv.toString('base64')}:${authTag.toString('base64')}:${ciphertext.toString('base64')}`;
}

/**
 * Giải mã số CCCD/CMND đã lưu (hỗ trợ cả bản mã v1 và dữ liệu plaintext cũ 9-12 chữ số trước backfill).
 * Ném lỗi rõ ràng khi sai khóa, dữ liệu bị thay đổi hoặc không hợp lệ; không bao giờ trả về bản mã thô.
 */
export function decryptIdCardNumber(stored: string | null | undefined): string | null {
  if (stored === null || stored === undefined) {
    return null;
  }

  const trimmed = stored.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.startsWith(`${CIPHER_VERSION}:`)) {
    const parts = trimmed.split(':');
    if (parts.length !== 4) {
      throw new Error('Định dạng dữ liệu số CCCD/CMND mã hóa không hợp lệ');
    }

    const [, ivB64, authTagB64, ciphertextB64] = parts;
    const iv = decodeStrictBase64(ivB64);
    const authTag = decodeStrictBase64(authTagB64);
    const ciphertext = decodeStrictBase64(ciphertextB64);

    if (
      !iv ||
      iv.length !== IV_BYTES ||
      !authTag ||
      authTag.length !== AUTH_TAG_BYTES ||
      !ciphertext ||
      ciphertext.length === 0
    ) {
      throw new Error('Định dạng dữ liệu số CCCD/CMND mã hóa không hợp lệ');
    }

    const encryptionKey = parsePiiKey(ENCRYPTION_ENV_NAME);
    try {
      const decipher = crypto.createDecipheriv(CIPHER_ALGORITHM, encryptionKey, iv);
      decipher.setAuthTag(authTag);
      const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8');
      return plaintext;
    } catch {
      throw new Error('Không thể giải mã số CCCD/CMND (sai khóa hoặc dữ liệu đã bị thay đổi)');
    }
  }

  if (LEGACY_ID_CARD_PATTERN.test(trimmed)) {
    return trimmed;
  }

  throw new Error('Dữ liệu số CCCD/CMND không hợp lệ');
}

/**
 * Tạo HMAC-SHA256 blind index (64 ký tự hex viết thường) cho số CCCD/CMND đã trim.
 */
export function computeIdCardBlindIndex(plaintext: string): string {
  const trimmed = plaintext.trim();
  if (!trimmed) {
    throw new Error('Số CCCD/CMND không được để trống');
  }

  const hmacKey = parsePiiKey(HMAC_ENV_NAME);
  return crypto.createHmac('sha256', hmacKey).update(trimmed, 'utf8').digest('hex');
}

/**
 * Che số CCCD/CMND, chỉ giữ tối đa 4 ký tự cuối (hoặc che toàn bộ nếu độ dài <= 4).
 */
export function maskIdCardNumber(value: string | null | undefined): string | null {
  if (value === null || value === undefined) {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  if (trimmed.length <= 4) {
    return '*'.repeat(trimmed.length);
  }

  return '*'.repeat(trimmed.length - 4) + trimmed.slice(-4);
}
