import { AI_LIMITS, DEFAULT_GEMINI_MODEL } from '../common/constants/ai.constants';

// Nạp biến môi trường an toàn từ file .env nếu có, không gây lỗi nếu file chưa tồn tại
try {
  process.loadEnvFile();
} catch {
  // Bỏ qua lỗi nếu file .env chưa được tạo hoặc môi trường đã set sẵn biến
}

export const PORT = Number(process.env.PORT) || 5000;
export const DATABASE_URL = process.env.DATABASE_URL || '';

/**
 * Chuyển đổi biến môi trường TRUST_PROXY sang cấu hình `trust proxy` của Express.
 */
export function getTrustProxySetting(
  env: NodeJS.ProcessEnv = process.env,
): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw || raw.toLowerCase() === 'false') {
    return false;
  }
  if (raw.toLowerCase() === 'true') {
    return true;
  }
  if (/^\d+$/.test(raw)) {
    return Number(raw);
  }
  return raw;
}

/**
 * Phân tách danh sách origin được phép CORS từ biến môi trường CORS_ORIGINS.
 */
export function getAllowedCorsOrigins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env.CORS_ORIGINS ?? '')
      .split(',')
      .map((value) => value.trim())
      .filter(Boolean),
  );
}

const DEFAULT_FRONTEND_RESET_PASSWORD_URL = 'http://localhost:5173/reset-password';

/**
 * Trả về URL trang đặt lại mật khẩu ở frontend, đọc từ biến môi trường hoặc fallback khi không ở production.
 */
export function getFrontendResetPasswordUrl(env: NodeJS.ProcessEnv = process.env): string {
  const raw = env.FRONTEND_RESET_PASSWORD_URL?.trim();
  if (!raw) {
    if (env.NODE_ENV === 'production') {
      throw new Error('FRONTEND_RESET_PASSWORD_URL is required in production');
    }
    return DEFAULT_FRONTEND_RESET_PASSWORD_URL;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(`Invalid FRONTEND_RESET_PASSWORD_URL: "${raw}"`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Invalid FRONTEND_RESET_PASSWORD_URL protocol: "${parsed.protocol}"`);
  }

  return raw;
}

export interface AiConfig {
  apiKey: string;
  model: string;
  timeoutMs: number;
}

/**
 * Đọc cấu hình Gemini AI từ biến môi trường một cách an toàn; không làm sập server khi thiếu GEMINI_API_KEY.
 */
export function getAiConfig(env: NodeJS.ProcessEnv = process.env): AiConfig {
  const apiKey = env.GEMINI_API_KEY?.trim() || '';
  const model = env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  const parsedTimeout = Number(env.AI_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(parsedTimeout) && parsedTimeout > 0
      ? Math.floor(parsedTimeout)
      : AI_LIMITS.DEFAULT_TIMEOUT_MS;

  return {
    apiKey,
    model,
    timeoutMs,
  };
}
