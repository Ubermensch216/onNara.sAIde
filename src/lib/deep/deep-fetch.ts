import {
  AiDestinationError,
  assertAiDestination,
  mayContainSensitiveContent,
} from '@/lib/llm/destination';

/**
 * Magnitude 심층분석 전용 전송 게이트.
 *
 * ★ Ollama의 aiFetch 경로 화이트리스트(/api/*)를 넓히지 않고,
 *   Magnitude가 사용하는 3개 경로만 별도로 허용한다.
 * ★ 원격 주소 승인·기관 차단 정책은 assertAiDestination 단일 판정점을 공유한다.
 */
const ALLOWED_DEEP_PATH = /^\/(?:health|inference\/v1\/(?:models|chat\/completions))$/;

export async function deepFetch(
  endpoint: string,
  apiPath: string,
  init: RequestInit = {},
  transport: typeof fetch = fetch,
): Promise<Response> {
  if (!ALLOWED_DEEP_PATH.test(apiPath)) {
    throw new AiDestinationError('허용되지 않은 심층분석 API 경로입니다.');
  }
  const normalized = await assertAiDestination(
    endpoint,
    init.signal ?? undefined,
    mayContainSensitiveContent(init.body),
    { enforceOllamaPolicy: false },
  );
  return transport(normalized + apiPath, { ...init, credentials: 'omit', redirect: 'error' });
}
