import { getAiConfig } from '../../config/env';

const GEMINI_API_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/models';

export type AiUnavailableReason =
  | 'MISSING_API_KEY'
  | 'TIMEOUT'
  | 'RATE_LIMITED'
  | 'UPSTREAM_ERROR'
  | 'EMPTY_RESPONSE'
  | 'INVALID_JSON';

export class AiServiceUnavailableError extends Error {
  readonly reason: AiUnavailableReason;
  readonly statusCode?: number;

  constructor(reason: AiUnavailableReason, message: string, statusCode?: number) {
    super(message);
    this.name = 'AiServiceUnavailableError';
    this.reason = reason;
    this.statusCode = statusCode;
  }
}

export interface AiGenerateOptions {
  systemInstruction?: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface AiClient {
  generateText(options: AiGenerateOptions): Promise<string>;
  generateJson<T>(options: AiGenerateOptions): Promise<T>;
}

export interface GeminiAiClientDependencies {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface GeminiResponsePayload {
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        text?: string;
      }>;
    };
  }>;
  promptFeedback?: {
    blockReason?: string;
  };
}

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'PROHIBITED_CONTENT',
  'BLOCKLIST',
  'SPII',
]);

function stripMarkdownJsonFence(raw: string): string {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/**
 * Client dùng chung gọi Google AI Studio Gemini REST API bằng Node native fetch,
 * hỗ trợ timeout qua AbortController và ném AiServiceUnavailableError ngay khi lỗi/429 để service fallback tức thì.
 */
export class GeminiAiClient implements AiClient {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly defaultTimeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(deps: GeminiAiClientDependencies = {}) {
    const envConfig = getAiConfig();
    this.apiKey = (deps.apiKey ?? envConfig.apiKey).trim();
    this.model = (deps.model ?? envConfig.model).trim() || envConfig.model;
    this.defaultTimeoutMs =
      deps.timeoutMs !== undefined && Number.isFinite(deps.timeoutMs) && deps.timeoutMs > 0
        ? Math.floor(deps.timeoutMs)
        : envConfig.timeoutMs;
    this.fetchImpl = deps.fetchImpl ?? fetch;
  }

  async generateText(options: AiGenerateOptions): Promise<string> {
    return this.requestGenerateContent(options, false);
  }

  async generateJson<T>(options: AiGenerateOptions): Promise<T> {
    const rawText = await this.requestGenerateContent(options, true);
    const cleaned = stripMarkdownJsonFence(rawText);

    try {
      return JSON.parse(cleaned) as T;
    } catch {
      throw new AiServiceUnavailableError(
        'INVALID_JSON',
        'Phản hồi từ dịch vụ Gemini AI không đúng định dạng JSON',
      );
    }
  }

  private async requestGenerateContent(
    options: AiGenerateOptions,
    expectJson: boolean,
  ): Promise<string> {
    if (!this.apiKey) {
      throw new AiServiceUnavailableError(
        'MISSING_API_KEY',
        'GEMINI_API_KEY chưa được cấu hình trên máy chủ',
      );
    }

    const timeoutMs =
      options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : this.defaultTimeoutMs;

    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, timeoutMs);

    const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(this.model)}:generateContent`;
    const generationConfig: Record<string, unknown> = {};
    if (options.temperature !== undefined) {
      generationConfig.temperature = options.temperature;
    }
    if (options.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = options.maxOutputTokens;
    }
    if (expectJson) {
      generationConfig.responseMimeType = 'application/json';
    }

    const payload: Record<string, unknown> = {
      contents: [
        {
          role: 'user',
          parts: [{ text: options.prompt }],
        },
      ],
    };

    if (options.systemInstruction?.trim()) {
      payload.systemInstruction = {
        parts: [{ text: options.systemInstruction.trim() }],
      };
    }

    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }

    let body: GeminiResponsePayload | null;
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(endpoint, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': this.apiKey,
          },
          body: JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new AiServiceUnavailableError(
            'TIMEOUT',
            `Yêu cầu Gemini AI vượt quá giới hạn ${timeoutMs}ms`,
          );
        }
        throw new AiServiceUnavailableError(
          'UPSTREAM_ERROR',
          'Không thể kết nối tới dịch vụ Gemini AI',
        );
      }

      if (!response.ok) {
        if (response.status === 429) {
          throw new AiServiceUnavailableError(
            'RATE_LIMITED',
            'Dịch vụ Gemini AI tạm thời vượt giới hạn lượt gọi (429)',
            429,
          );
        }
        throw new AiServiceUnavailableError(
          'UPSTREAM_ERROR',
          `Dịch vụ Gemini AI trả về mã lỗi HTTP ${response.status}`,
          response.status,
        );
      }

      try {
        body = (await response.json()) as GeminiResponsePayload | null;
      } catch (error) {
        if (error instanceof Error && error.name === 'AbortError') {
          throw new AiServiceUnavailableError(
            'TIMEOUT',
            `Yêu cầu Gemini AI vượt quá giới hạn ${timeoutMs}ms khi đọc phản hồi`,
          );
        }
        throw new AiServiceUnavailableError(
          'EMPTY_RESPONSE',
          'Không thể đọc phản hồi JSON từ dịch vụ Gemini AI',
        );
      }
    } finally {
      clearTimeout(timer);
    }

    if (!body || typeof body !== 'object' || body.promptFeedback?.blockReason) {
      throw new AiServiceUnavailableError(
        'EMPTY_RESPONSE',
        'Phản hồi Gemini AI bị chặn hoặc không có dữ liệu hợp lệ',
      );
    }

    const candidate = body.candidates?.[0];
    if (candidate?.finishReason && BLOCKED_FINISH_REASONS.has(candidate.finishReason)) {
      throw new AiServiceUnavailableError(
        'EMPTY_RESPONSE',
        `Phản hồi Gemini AI bị chặn do chính sách nội dung (${candidate.finishReason})`,
      );
    }

    const parts = candidate?.content?.parts;
    const text = Array.isArray(parts)
      ? parts
          .map((part) => (typeof part.text === 'string' ? part.text : ''))
          .join('')
          .trim()
      : '';

    if (!text) {
      throw new AiServiceUnavailableError(
        'EMPTY_RESPONSE',
        'Dịch vụ Gemini AI không trả về nội dung văn bản hợp lệ',
      );
    }

    return text;
  }
}

export function createDefaultGeminiClient(): GeminiAiClient {
  return new GeminiAiClient();
}
