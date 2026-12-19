import { describe, expect, it, vi } from 'vitest';
import {
  checkDeepHealth,
  consumeSseLine,
  MagnitudeError,
  streamMagnitudeChat,
  unloadOllamaModel,
} from './magnitude-client';

function sseResponse(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      for (const c of chunks) controller.enqueue(encoder.encode(c));
      controller.close();
    },
  });
  return new Response(stream, { status, headers: { 'Content-Type': 'text/event-stream' } });
}

describe('magnitude-client', () => {
  it('parses SSE lines including content, reasoning_content, usage, and [DONE]', () => {
    const tokens: string[] = [];
    const thoughts: string[] = [];
    let usage = { promptTokens: 0, outputTokens: 0 };

    expect(consumeSseLine(': keep-alive', { onToken: t => tokens.push(t) })).toBe(false);
    expect(consumeSseLine(
      'data: {"choices":[{"delta":{"reasoning_content":"생각"}}]}',
      { onThinking: t => thoughts.push(t) },
    )).toBe(false);
    expect(consumeSseLine(
      'data: {"choices":[{"delta":{"content":"안녕"}}],"usage":{"prompt_tokens":120,"completion_tokens":15}}',
      { onToken: t => tokens.push(t) },
      u => { usage = u; },
    )).toBe(false);
    expect(consumeSseLine('data: [DONE]', {})).toBe(true);

    expect(thoughts).toEqual(['생각']);
    expect(tokens).toEqual(['안녕']);
    expect(usage).toEqual({ promptTokens: 120, outputTokens: 15 });
  });

  it('streams SSE chunks across arbitrary chunk boundaries', async () => {
    const transport = vi.fn().mockResolvedValue(
      sseResponse([
        'data: {"choices":[{"delta":{"content":"핵심 "}}]}\n\nda',
        'ta: {"choices":[{"delta":{"content":"쟁점"}}],"usage":{"prompt_tokens":500,"completion_tokens":40}}\n',
        'data: [DONE]\n',
      ]),
    );

    let out = '';
    const perf = await streamMagnitudeChat(
      'http://127.0.0.1:10100',
      { model: 'Qwen3.5-9B-GGUF', messages: [{ role: 'user', content: '분석해줘' }] },
      { onToken: t => { out += t; } },
      undefined,
      transport,
    );

    expect(out).toBe('핵심 쟁점');
    expect(perf.promptTokens).toBe(500);
    expect(perf.outputTokens).toBe(40);
  });

  it('reports CORS/host block on 403 or 421 during health check', async () => {
    const transport = vi.fn().mockResolvedValue(new Response('Invalid Host header', { status: 421 }));
    const report = await checkDeepHealth('http://127.0.0.1:10100', 'Qwen3.5-9B-GGUF', undefined, transport);
    expect(report.state).toBe('cors-blocked');
    expect(report.error?.code).toBe('CORS_BLOCKED');
  });

  it('reports ok and lists models when health and models succeed', async () => {
    const transport = vi.fn()
      .mockResolvedValueOnce(new Response('OK', { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ data: [{ id: 'Qwen3.5-9B-GGUF' }] }), { status: 200 }));

    const report = await checkDeepHealth('http://127.0.0.1:10100', 'Qwen3.5-9B-GGUF', undefined, transport);
    expect(report.state).toBe('ok');
    expect(report.models).toEqual(['Qwen3.5-9B-GGUF']);
  });

  it('silently ignores Ollama unload failure when Ollama is offline', async () => {
    const transport = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'));
    await expect(unloadOllamaModel('http://127.0.0.1:11434', 'gemma4:e2b', undefined, transport)).resolves.toBeUndefined();
  });

  it('throws MagnitudeError on invalid JSON chunk', () => {
    expect(() => consumeSseLine('data: {broken', {})).toThrow(MagnitudeError);
  });
});
