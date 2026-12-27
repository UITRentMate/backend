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

export class AiRequestAbortedError extends Error {
  constructor(message = 'Yêu cầu trợ lý AI đã bị hủy bởi người dùng') {
    super(message);
    this.name = 'AiRequestAbortedError';
  }
}

export interface AiGenerateOptions {
  systemInstruction?: string;
  prompt: string;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
}

export interface GeminiFunctionDeclaration {
  name: string;
  description: string;
  parameters?: Record<string, unknown>;
}

export interface GeminiFunctionCallPart {
  functionCall: {
    name: string;
    args?: Record<string, unknown>;
  };
  thoughtSignature?: string;
}

export interface GeminiFunctionResponsePart {
  functionResponse: {
    name: string;
    response: Record<string, unknown>;
  };
}

export interface GeminiTextPart {
  text: string;
  thoughtSignature?: string;
}

export type GeminiContentPart =
  | GeminiTextPart
  | GeminiFunctionCallPart
  | GeminiFunctionResponsePart;

export interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiContentPart[];
}

export interface AiToolLoopOptions {
  systemInstruction?: string;
  contents: GeminiContent[];
  tools: GeminiFunctionDeclaration[];
  executeTool: (name: string, args: Record<string, unknown>) => Promise<Record<string, unknown>>;
  maxToolRounds?: number;
  temperature?: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  signal?: AbortSignal;
  onTextDelta?: (delta: string) => void;
}

export interface AiToolLoopResult {
  text: string;
  roundsUsed: number;
  toolCallsExecuted: number;
}

export interface AiClient {
  generateText(options: AiGenerateOptions): Promise<string>;
  generateJson<T>(options: AiGenerateOptions): Promise<T>;
  runToolLoop?(options: AiToolLoopOptions): Promise<AiToolLoopResult>;
}

export interface GeminiAiClientDependencies {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

interface GeminiResponsePayload {
  error?: {
    code?: number;
    message?: string;
    status?: string;
  };
  candidates?: Array<{
    finishReason?: string;
    content?: {
      parts?: Array<{
        text?: string;
        functionCall?: {
          name?: string;
          args?: Record<string, unknown>;
        };
        thought?: boolean;
        thoughtSignature?: string;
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

  /**
   * Vòng lặp function calling + streaming SSE trực tiếp từ Gemini REST API.
   * Giữ kín thought/tool calls với người dùng cuối; chỉ stream delta văn bản khi lượt hiện tại
   * không phát sinh functionCall.
   */
  async runToolLoop(options: AiToolLoopOptions): Promise<AiToolLoopResult> {
    if (!this.apiKey) {
      throw new AiServiceUnavailableError(
        'MISSING_API_KEY',
        'GEMINI_API_KEY chưa được cấu hình trên máy chủ',
      );
    }

    const maxToolRounds = Math.max(1, Math.min(5, options.maxToolRounds ?? 3));
    const totalTimeoutMs =
      options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
        ? Math.floor(options.timeoutMs)
        : 20_000;
    const deadlineAt = Date.now() + totalTimeoutMs;
    const contents: GeminiContent[] = options.contents.map((item) => ({
      role: item.role,
      parts: [...item.parts],
    }));

    let toolCallsExecuted = 0;

    for (let round = 0; round <= maxToolRounds; round += 1) {
      const remainingMs = deadlineAt - Date.now();
      if (remainingMs <= 0) {
        throw new AiServiceUnavailableError(
          'TIMEOUT',
          `Yêu cầu Gemini AI vượt quá giới hạn ${totalTimeoutMs}ms`,
        );
      }

      const allowTools = options.tools.length > 0 && round < maxToolRounds;
      const turnResult = await this.requestStreamTurn({
        systemInstruction: options.systemInstruction,
        contents,
        tools: options.tools,
        toolMode: allowTools ? 'AUTO' : 'NONE',
        temperature: options.temperature,
        maxOutputTokens: options.maxOutputTokens,
        timeoutMs: remainingMs,
        externalSignal: options.signal,
        // Chỉ stream trực tiếp nếu đã tắt tools (lượt chốt cuối) để đảm bảo không lộ câu chữ lửng trước functionCall
        streamTextImmediately: !allowTools,
        onTextDelta: options.onTextDelta,
      });

      if (turnResult.functionCalls.length > 0 && allowTools) {
        contents.push({
          role: 'model',
          parts: turnResult.modelParts,
        });

        const responseParts: GeminiFunctionResponsePart[] = [];
        for (const call of turnResult.functionCalls) {
          if (options.signal?.aborted) {
            throw new AiRequestAbortedError();
          }
          toolCallsExecuted += 1;
          const toolResult = await options.executeTool(call.name, call.args ?? {});
          responseParts.push({
            functionResponse: {
              name: call.name,
              response: toolResult,
            },
          });
        }

        contents.push({
          role: 'user',
          parts: responseParts,
        });
        continue;
      }

      const finalText = turnResult.text.trim();
      if (!finalText) {
        throw new AiServiceUnavailableError(
          'EMPTY_RESPONSE',
          'Dịch vụ Gemini AI không trả về nội dung văn bản hợp lệ',
        );
      }

      // Nếu allowTools = true nhưng model không gọi tool nào, lúc này text chưa được stream → phát ngay!
      if (allowTools && options.onTextDelta && turnResult.text) {
        options.onTextDelta(turnResult.text);
      }

      return {
        text: finalText,
        roundsUsed: round + 1,
        toolCallsExecuted,
      };
    }

    throw new AiServiceUnavailableError(
      'EMPTY_RESPONSE',
      'Trợ lý AI không hoàn tất được phản hồi sau số vòng tra cứu tối đa',
    );
  }

  private async requestStreamTurn(params: {
    systemInstruction?: string;
    contents: GeminiContent[];
    tools: GeminiFunctionDeclaration[];
    toolMode: 'AUTO' | 'NONE';
    temperature?: number;
    maxOutputTokens?: number;
    timeoutMs: number;
    externalSignal?: AbortSignal;
    streamTextImmediately: boolean;
    onTextDelta?: (delta: string) => void;
  }): Promise<{
    text: string;
    functionCalls: Array<{ name: string; args: Record<string, unknown> }>;
    modelParts: GeminiContentPart[];
  }> {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort();
    }, params.timeoutMs);

    const onExternalAbort = () => controller.abort();
    if (params.externalSignal) {
      if (params.externalSignal.aborted) {
        controller.abort();
      } else {
        params.externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const endpoint = `${GEMINI_API_BASE_URL}/${encodeURIComponent(this.model)}:streamGenerateContent?alt=sse`;
    const payload: Record<string, unknown> = {
      contents: params.contents,
    };

    if (params.systemInstruction?.trim()) {
      payload.systemInstruction = {
        parts: [{ text: params.systemInstruction.trim() }],
      };
    }

    if (params.tools.length > 0) {
      payload.tools = [{ functionDeclarations: params.tools }];
      payload.toolConfig = {
        functionCallingConfig: {
          mode: params.toolMode,
        },
      };
    }

    const generationConfig: Record<string, unknown> = {};
    if (params.temperature !== undefined) {
      generationConfig.temperature = params.temperature;
    }
    if (params.maxOutputTokens !== undefined) {
      generationConfig.maxOutputTokens = params.maxOutputTokens;
    }
    if (Object.keys(generationConfig).length > 0) {
      payload.generationConfig = generationConfig;
    }

    let text = '';
    const functionCalls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const modelParts: GeminiContentPart[] = [];

    const processPayloadChunk = (body: GeminiResponsePayload | null) => {
      if (!body || typeof body !== 'object') {
        return;
      }
      if (body.error) {
        const statusCode = typeof body.error.code === 'number' ? body.error.code : undefined;
        throw new AiServiceUnavailableError(
          statusCode === 429 ? 'RATE_LIMITED' : 'UPSTREAM_ERROR',
          body.error.message || 'Dịch vụ Gemini AI trả về lỗi trong luồng phản hồi',
          statusCode,
        );
      }
      if (body.promptFeedback?.blockReason) {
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
      if (!Array.isArray(parts)) {
        return;
      }

      for (const part of parts) {
        if (part.thought) {
          continue;
        }
        if (part.functionCall && typeof part.functionCall.name === 'string' && part.functionCall.name) {
          const callArgs =
            part.functionCall.args && typeof part.functionCall.args === 'object'
              ? part.functionCall.args
              : {};
          functionCalls.push({
            name: part.functionCall.name,
            args: callArgs,
          });
          const savedPart: GeminiFunctionCallPart = {
            functionCall: {
              name: part.functionCall.name,
              args: callArgs,
            },
          };
          if (typeof part.thoughtSignature === 'string') {
            savedPart.thoughtSignature = part.thoughtSignature;
          }
          modelParts.push(savedPart);
        } else if (typeof part.text === 'string' && part.text.length > 0) {
          text += part.text;
          const savedTextPart: GeminiTextPart = { text: part.text };
          if (typeof part.thoughtSignature === 'string') {
            savedTextPart.thoughtSignature = part.thoughtSignature;
          }
          modelParts.push(savedTextPart);
          if (params.streamTextImmediately && params.onTextDelta) {
            params.onTextDelta(part.text);
          }
        }
      }
    };

    let streamReader: ReadableStreamDefaultReader<Uint8Array> | null = null;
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
        if (params.externalSignal?.aborted) {
          throw new AiRequestAbortedError();
        }
        if (error instanceof Error && error.name === 'AbortError') {
          throw new AiServiceUnavailableError(
            'TIMEOUT',
            `Yêu cầu Gemini AI vượt quá giới hạn ${params.timeoutMs}ms`,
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

      const contentType = response.headers.get('content-type') ?? '';
      if (contentType.includes('application/json') && !contentType.includes('event-stream')) {
        const parsed = (await response.json()) as GeminiResponsePayload | null;
        processPayloadChunk(parsed);
      } else if (response.body) {
        streamReader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (true) {
          const { value, done } = await streamReader.read();
          if (done) {
            break;
          }
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';

          for (const rawLine of lines) {
            const line = rawLine.trim();
            if (!line.startsWith('data:')) {
              continue;
            }
            const jsonStr = line.slice(5).trim();
            if (!jsonStr || jsonStr === '[DONE]') {
              continue;
            }
            let chunk: GeminiResponsePayload | null = null;
            try {
              chunk = JSON.parse(jsonStr) as GeminiResponsePayload;
            } catch {
              continue;
            }
            processPayloadChunk(chunk);
          }
        }

        const trailing = (buffer + decoder.decode()).trim();
        if (trailing.startsWith('data:')) {
          const jsonStr = trailing.slice(5).trim();
          if (jsonStr && jsonStr !== '[DONE]') {
            try {
              processPayloadChunk(JSON.parse(jsonStr) as GeminiResponsePayload);
            } catch {
              // ignore malformed trailing chunk
            }
          }
        }
      } else {
        const rawText = await response.text();
        for (const rawLine of rawText.split(/\r?\n/)) {
          const line = rawLine.trim();
          if (!line.startsWith('data:')) {
            continue;
          }
          const jsonStr = line.slice(5).trim();
          if (!jsonStr || jsonStr === '[DONE]') {
            continue;
          }
          try {
            processPayloadChunk(JSON.parse(jsonStr) as GeminiResponsePayload);
          } catch {
            continue;
          }
        }
      }
    } catch (error) {
      if (error instanceof AiRequestAbortedError || error instanceof AiServiceUnavailableError) {
        throw error;
      }
      if (params.externalSignal?.aborted) {
        throw new AiRequestAbortedError();
      }
      if (error instanceof Error && error.name === 'AbortError') {
        throw new AiServiceUnavailableError(
          'TIMEOUT',
          `Yêu cầu Gemini AI vượt quá giới hạn ${params.timeoutMs}ms`,
        );
      }
      throw new AiServiceUnavailableError(
        'UPSTREAM_ERROR',
        'Lỗi đọc luồng phản hồi từ dịch vụ Gemini AI',
      );
    } finally {
      clearTimeout(timer);
      if (streamReader) {
        await streamReader.cancel().catch(() => {});
      }
      if (params.externalSignal) {
        params.externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }

    return { text, functionCalls, modelParts };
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
