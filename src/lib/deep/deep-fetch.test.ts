import { describe, expect, it, vi } from 'vitest';
import { deepFetch } from './deep-fetch';

describe('deepFetch', () => {
  it('allows only Magnitude health, models, and chat completions paths', async () => {
    const transport = vi.fn().mockResolvedValue(new Response('{}', { status: 200 }));

    await deepFetch('http://127.0.0.1:10100/', '/health', { method: 'GET' }, transport);
    await deepFetch('http://127.0.0.1:10100', '/inference/v1/models', { method: 'GET' }, transport);
    await deepFetch('http://127.0.0.1:10100', '/inference/v1/chat/completions', { method: 'POST', body: '{}' }, transport);

    expect(transport).toHaveBeenCalledTimes(3);
    expect(transport.mock.calls[0]?.[0]).toBe('http://127.0.0.1:10100/health');
    expect(transport.mock.calls[0]?.[1]).toMatchObject({ credentials: 'omit', redirect: 'error' });
  });

  it('rejects disallowed paths including Ollama paths and arbitrary endpoints', async () => {
    const transport = vi.fn();

    await expect(deepFetch('http://127.0.0.1:10100', '/api/chat', {}, transport)).rejects.toThrow('허용되지 않은 심층분석 API 경로');
    await expect(deepFetch('http://127.0.0.1:10100', '/inference/v1/embeddings', {}, transport)).rejects.toThrow('허용되지 않은 심층분석 API 경로');
    await expect(deepFetch('http://127.0.0.1:10100', '/v1/chat/completions', {}, transport)).rejects.toThrow('허용되지 않은 심층분석 API 경로');
    expect(transport).not.toHaveBeenCalled();
  });
});
