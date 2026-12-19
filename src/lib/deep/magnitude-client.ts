import { abortable, deadlineSignal } from '@/lib/async';
import { aiFetch, AiDestinationError } from '@/lib/llm/destination';
import type { AppError } from '@/lib/messaging/protocol';
import type { PerfSample } from '@/types/ollama';
import { deepFetch } from './deep-fetch';

export interface DeepChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface DeepChatRequest {
  model: string;
  messages: DeepChatMessage[];
  temperature?: number;
  maxTokens?: number;
}

export interface DeepStreamHandlers {
  onToken?: (text: string) => void;
  onThinking?: (text: string) => void;
}

export type DeepHealthState = 'ok' | 'model-missing' | 'cors-blocked' | 'down';

export interface DeepHealthReport {
  state: DeepHealthState;
  models: string[];
  error?: AppError;
}

export class MagnitudeError extends Error implements AppError {
  readonly code: AppError['code'];
  readonly hint?: string;

  constructor(code: AppError['code'], message: string, hint?: string) {
    super(message);
    this.name = 'MagnitudeError';
    this.code = code;
    this.hint = hint;
  }

  toAppError(): AppError {
    return { code: this.code, message: this.message, ...(this.hint ? { hint: this.hint } : {}) };
  }
}

export const MAGNITUDE_DOWN_HINT =
  'Magnitude가 실행 중인지 확인하세요. 기본 주소는 http://127.0.0.1:10100 입니다.';
export const MAGNITUDE_CORS_HINT =
  'Magnitude가 브라우저 확장(chrome-extension://) 요청을 거부했습니다. Magnitude 설정의 network.allowedHosts 또는 CORS 설정을 확인하세요.';

async function classifyMagnitudeResponse(res: Response): Promise<MagnitudeError> {
  const detail = await res.text().catch(() => '');
  if (res.status === 403 || res.status === 421) {
    return new MagnitudeError(
      'CORS_BLOCKED',
      `Magnitude 서버가 요청을 거부했습니다 (HTTP ${res.status}).`,
      MAGNITUDE_CORS_HINT,
    );
  }
  if (res.status === 404) {
    return new MagnitudeError(
      'MODEL_MISSING',
      'Magnitude에서 선택한 모델 또는 API 경로를 찾지 못했습니다.',
      detail ? detail.slice(0, 200) : '설정에서 심층분석 모델을 다시 선택하세요.',
    );
  }
  return new MagnitudeError(
    'UNKNOWN',
    `Magnitude 서버 오류 (HTTP ${res.status})`,
    detail ? detail.slice(0, 200) : undefined,
  );
}

function classifyMagnitudeFetchError(e: unknown): MagnitudeError {
  if (e instanceof MagnitudeError) return e;
  if (e instanceof AiDestinationError) return new MagnitudeError('ACTION_DENIED', e.message);
  if (e instanceof DOMException && e.name === 'AbortError') {
    return new MagnitudeError('ABORTED', '심층분석을 중단했습니다.');
  }
  return new MagnitudeError('OLLAMA_DOWN', 'Magnitude 서버에 연결할 수 없습니다.', MAGNITUDE_DOWN_HINT);
}

export async function listDeepModels(
  endpoint: string,
  signal?: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<string[]> {
  const guard = deadlineSignal(10_000, signal);
  try {
    const res = await abortable(
      deepFetch(endpoint, '/inference/v1/models', { method: 'GET', cache: 'no-store', signal: guard.signal }, transport),
      guard.signal,
    );
    if (!res.ok) throw await abortable(classifyMagnitudeResponse(res), guard.signal);
    const json = await abortable(res.json(), guard.signal) as { data?: Array<{ id?: string }> };
    return (json.data ?? [])
      .map(item => (typeof item?.id === 'string' ? item.id.trim() : ''))
      .filter(Boolean);
  } catch (error) {
    if (guard.signal.aborted) {
      throw new MagnitudeError(
        signal?.aborted ? 'ABORTED' : 'TIMEOUT',
        signal?.aborted ? '요청을 중단했습니다.' : 'Magnitude 응답 시간이 초과되었습니다.',
      );
    }
    throw classifyMagnitudeFetchError(error);
  } finally {
    guard.dispose();
  }
}

export async function checkDeepHealth(
  endpoint: string,
  model: string,
  signal?: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<DeepHealthReport> {
  const guard = deadlineSignal(8_000, signal);
  try {
    const healthRes = await abortable(
      deepFetch(endpoint, '/health', { method: 'GET', cache: 'no-store', signal: guard.signal }, transport),
      guard.signal,
    );
    if (!healthRes.ok) {
      const err = await abortable(classifyMagnitudeResponse(healthRes), guard.signal);
      return {
        state: err.code === 'CORS_BLOCKED' ? 'cors-blocked' : 'down',
        models: [],
        error: err.toAppError(),
      };
    }
    const models = await listDeepModels(endpoint, guard.signal, transport);
    if (model && !models.includes(model)) {
      return {
        state: 'model-missing',
        models,
        error: {
          code: 'MODEL_MISSING',
          message: `Magnitude에 모델 '${model}'이 없습니다.`,
          hint: models.length
            ? `사용 가능한 모델: ${models.slice(0, 5).join(', ')}`
            : 'Magnitude 앱에서 사용할 GGUF 모델을 먼저 내려받으세요.',
        },
      };
    }
    return { state: 'ok', models };
  } catch (error) {
    const err = classifyMagnitudeFetchError(error);
    return {
      state: err.code === 'CORS_BLOCKED' ? 'cors-blocked' : 'down',
      models: [],
      error: err.toAppError(),
    };
  } finally {
    guard.dispose();
  }
}

/**
 * 심층분석 시작 전에 Ollama에 상주한 모델을 내린다.
 * 16GB RAM PC에서 Ollama(gemma4:e2b)와 Magnitude가 메모리를 놓고 경합하는 것을 줄인다.
 * Ollama가 꺼져 있거나 실패해도 심층분석 진행을 막지 않는다.
 */
export async function unloadOllamaModel(
  ollamaEndpoint: string,
  model: string,
  signal?: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<void> {
  if (!ollamaEndpoint || !model) return;
  const guard = deadlineSignal(3_000, signal);
  try {
    await abortable(
      aiFetch(
        ollamaEndpoint,
        '/api/generate',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ model, prompt: '', keep_alive: 0, stream: false }),
          signal: guard.signal,
        },
        transport,
      ),
      guard.signal,
    );
  } catch {
    /* Ollama 미실행·타임아웃은 무시한다 */
  } finally {
    guard.dispose();
  }
}

interface SseChunk {
  choices?: Array<{
    delta?: {
      content?: string | null;
      reasoning_content?: string | null;
      reasoning?: string | null;
    };
    finish_reason?: string | null;
  }>;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
  error?: { message?: string } | string;
}

/**
 * OpenAI SSE 데이터 한 줄(`data: ...`)을 파싱해 핸들러에 전달한다.
 * `[DONE]`을 만나면 true를 돌려준다.
 */
export function consumeSseLine(
  line: string,
  handlers: DeepStreamHandlers,
  onUsage?: (usage: { promptTokens: number; outputTokens: number }) => void,
): boolean {
  const trimmed = line.trim();
  if (!trimmed || trimmed.startsWith(':')) return false;
  if (!trimmed.startsWith('data:')) return false;
  const payload = trimmed.slice(5).trim();
  if (!payload) return false;
  if (payload === '[DONE]') return true;

  let chunk: SseChunk;
  try {
    chunk = JSON.parse(payload) as SseChunk;
  } catch {
    throw new MagnitudeError('UNKNOWN', 'Magnitude 서버에서 올바르지 않은 스트림 JSON을 받았습니다.');
  }

  if (chunk.error) {
    const msg = typeof chunk.error === 'string' ? chunk.error : chunk.error.message ?? 'Magnitude 생성 오류';
    throw new MagnitudeError('UNKNOWN', msg);
  }

  const delta = chunk.choices?.[0]?.delta;
  const thinking = delta?.reasoning_content ?? delta?.reasoning;
  if (thinking) handlers.onThinking?.(thinking);
  if (delta?.content) handlers.onToken?.(delta.content);

  if (chunk.usage && onUsage) {
    onUsage({
      promptTokens: chunk.usage.prompt_tokens ?? 0,
      outputTokens: chunk.usage.completion_tokens ?? 0,
    });
  }
  return false;
}

export async function streamMagnitudeChat(
  endpoint: string,
  req: DeepChatRequest,
  handlers: DeepStreamHandlers,
  signal?: AbortSignal,
  transport: typeof fetch = fetch,
): Promise<PerfSample> {
  signal?.throwIfAborted();
  const startedAt = performance.now();
  let res: Response;
  try {
    res = await abortable(
      deepFetch(
        endpoint,
        '/inference/v1/chat/completions',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: req.model,
            messages: req.messages,
            stream: true,
            stream_options: { include_usage: true },
            temperature: req.temperature ?? 0.3,
            ...(req.maxTokens ? { max_tokens: req.maxTokens } : {}),
          }),
          signal,
        },
        transport,
      ),
      signal,
    );
  } catch (e) {
    throw classifyMagnitudeFetchError(e);
  }

  if (!res.ok || !res.body) throw await abortable(classifyMagnitudeResponse(res), signal);

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let ttfbMs: number | null = null;
  let firstTokenAt: number | null = null;
  let usage = { promptTokens: 0, outputTokens: 0 };
  let tokenEvents = 0;

  const markFirst = () => {
    if (ttfbMs === null) {
      firstTokenAt = performance.now();
      ttfbMs = Math.round(firstTokenAt - startedAt);
    }
  };

  const wrapped: DeepStreamHandlers = {
    onToken: text => {
      markFirst();
      tokenEvents += 1;
      handlers.onToken?.(text);
    },
    onThinking: text => {
      markFirst();
      tokenEvents += 1;
      handlers.onThinking?.(text);
    },
  };

  let done = false;
  try {
    for (;;) {
      const { done: eof, value } = await abortable(reader.read(), signal);
      if (eof) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        if (consumeSseLine(line, wrapped, u => { usage = u; })) {
          done = true;
          break;
        }
      }
      if (done) break;
      if (buffer.length > 2_000_000) {
        throw new MagnitudeError('UNKNOWN', 'Magnitude 스트림 한 줄이 허용 크기를 초과했습니다.');
      }
    }
    if (!done && buffer.trim()) {
      consumeSseLine(buffer, wrapped, u => { usage = u; });
    }
  } catch (error) {
    if (signal?.aborted) throw new MagnitudeError('ABORTED', '심층분석을 중단했습니다.');
    throw classifyMagnitudeFetchError(error);
  } finally {
    void reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }

  const totalMs = Math.max(1, Math.round(performance.now() - startedAt));
  const decodeSec = firstTokenAt !== null ? Math.max(0.001, (performance.now() - firstTokenAt) / 1000) : 0;
  const outputTokens = usage.outputTokens || tokenEvents;
  const prefillSec = ttfbMs !== null ? Math.max(0.001, ttfbMs / 1000) : 0;

  return {
    ttfbMs: ttfbMs ?? totalMs,
    prefillTokPerSec: usage.promptTokens > 0 && prefillSec > 0 ? Math.round(usage.promptTokens / prefillSec) : 0,
    decodeTokPerSec: outputTokens > 0 && decodeSec > 0 ? Math.round(outputTokens / decodeSec) : 0,
    promptTokens: usage.promptTokens,
    outputTokens,
    totalMs,
    wasCold: false,
  };
}
