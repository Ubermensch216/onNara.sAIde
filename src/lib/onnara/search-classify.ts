/**
 * `/검색` 자연어 지시를 모델로 구조화한다.
 *
 * ★ `@일정`([lib/schedule/classify.ts])과 같은 방식으로 대화 문맥을 싣지 않고
 *   단발 JSON Schema 호출만 수행해 KV 캐시를 보호한다.
 * ★ Ollama가 꺼져 있거나 오류가 나면 규칙 기반 파서([parseSearchCriteriaFromRules])로
 *   자동 폴백하여 모델 없이도 기본 검색이 동작하게 한다.
 */

import { streamChat } from '@/lib/ollama/stream';
import { requireCapabilities } from '@/lib/ollama/client';
import type { Settings } from '@/lib/storage/settings';
import {
  ADVANCED_SEARCH_SCHEMA,
  buildSearchIntentPrompt,
  parseSearchCriteriaFromRules,
  readSearchCriteria,
  type AdvancedSearchCriteria,
} from './search-intent';

const CLASSIFY_NUM_CTX = 4096;

export interface SearchClassifyResult {
  criteria: AdvancedSearchCriteria;
  usedModel: boolean;
}

export async function classifySearchCriteria(
  settings: Settings,
  prompt: string,
  signal?: AbortSignal,
  now: Date = new Date(),
): Promise<SearchClassifyResult> {
  const text = prompt.trim();
  if (!text) return { criteria: {}, usedModel: false };

  try {
    await requireCapabilities(settings.endpoint, settings.model, [], signal);

    let raw = '';
    await streamChat(
      settings.endpoint,
      {
        model: settings.model,
        messages: [
          { role: 'system', content: buildSearchIntentPrompt(now) },
          { role: 'user', content: text },
        ],
        stream: true,
        think: false,
        keep_alive: settings.keepAlive,
        format: ADVANCED_SEARCH_SCHEMA as unknown as Record<string, unknown>,
        options: { temperature: 0, num_ctx: Math.min(CLASSIFY_NUM_CTX, settings.numCtx) },
      },
      { onToken: token => { raw += token; } },
      signal,
    );

    signal?.throwIfAborted();
    return { criteria: readSearchCriteria(raw, text, now), usedModel: true };
  } catch (error) {
    if (signal?.aborted) throw error;
    // Ollama 미실행·네트워크 오류 시 규칙 파서로 폴백한다.
    return { criteria: parseSearchCriteriaFromRules(text, now), usedModel: false };
  }
}
