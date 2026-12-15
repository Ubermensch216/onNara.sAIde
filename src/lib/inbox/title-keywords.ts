/**
 * 공문 제목에서 "내 업무 키워드" 후보를 뽑고 기존 목록과 합친다.
 *
 * ★ 모델 없이 코드만으로 동작한다. 제목의 낱말을 그대로 돌려주므로,
 *   사용자가 고른 키워드는 언제나 이 문서 제목에 걸린다(classify-rules.ts).
 */

import { normalizeForMatch } from '@/lib/onnara/document-list';
import { isUsableKeyword } from './classify-rules';

/** 설정(settings.ts)의 키워드 글자 수 상한과 맞춘다. */
const MAX_KEYWORD_LENGTH = 40;

/**
 * 제목의 괄호·구분 기호·공백을 기준으로 낱말을 나눈다.
 * `v2.0` 같은 영숫자 사이 점과 `e-호조` 같은 단어 안 하이픈은 살려 두고,
 * `9. 30.까지`처럼 날짜·구분으로 쓰인 점은 나눈다.
 */
const SPLIT_PATTERN = /[\s()[\]{}<>「」『』《》〈〉【】〔〕,/|·•ㆍ;:!?~─—–_*#@&=+"'`“”‘’]+|\.(?!\d)/;

/** 양끝에 남은 구두점·기호를 걷어낸다. */
const EDGE_PUNCT = /^[\p{P}\p{S}]+|[\p{P}\p{S}]+$/gu;

/** 연도·월·일·순수 숫자처럼 업무 구분력이 없는 표기. */
const DATE_OR_NUMBER_ONLY = /^\d+(?:[.\-/]\d+)*(?:년|년도|월|일)?$/;

/**
 * 공문 제목에서 선택 가능한 키워드 후보를 순서대로 뽑는다.
 *
 * - 한 글자 이하(`!isUsableKeyword`)는 판정에 쓰이지 않으므로 뺀다.
 * - 연도·날짜·순수 숫자(`2027년`, `12월`, `2026.12.16`)는 거의 모든 공문에 걸려
 *   오분류를 부르므로 기본적으로 걸러낸다. 다만 제목이 그런 표기뿐이면
 *   빈 목록 대신 그대로 남겨 사용자가 고를 수 있게 한다.
 * - 정규화 기준 중복은 첫 등장 하나만 남긴다.
 */
export function extractTitleKeywords(title: string): string[] {
  const normalized = String(title ?? '').normalize('NFC').trim();
  if (!normalized) return [];

  const all: string[] = [];
  const filtered: string[] = [];
  const seenAll = new Set<string>();
  const seenFiltered = new Set<string>();

  for (const piece of normalized.split(SPLIT_PATTERN)) {
    const token = piece.replace(EDGE_PUNCT, '').trim();
    if (!token || token.length > MAX_KEYWORD_LENGTH || !isUsableKeyword(token)) continue;
    const key = normalizeForMatch(token);
    if (!seenAll.has(key)) {
      seenAll.add(key);
      all.push(token);
    }
    if (!DATE_OR_NUMBER_ONLY.test(token) && !seenFiltered.has(key)) {
      seenFiltered.add(key);
      filtered.push(token);
    }
  }

  return filtered.length > 0 ? filtered : all;
}

/**
 * 기존 내 업무 키워드에 새로 고른 키워드를 합친다.
 *
 * - 기존 키워드의 순서와 표기는 그대로 유지한다.
 * - `normalizeForMatch` 기준으로 이미 들어 있는 키워드는 중복 추가하지 않는다.
 * - 판정에 쓰이지 않는 한 글자 이하 키워드는 넣지 않는다.
 */
export function mergeMyWorkKeywords(existing: readonly string[], additions: readonly string[]): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  for (const raw of existing) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const key = normalizeForMatch(trimmed);
    if (key && seen.has(key)) continue;
    if (key) seen.add(key);
    result.push(trimmed);
  }

  for (const raw of additions) {
    const trimmed = raw.trim();
    if (!trimmed || trimmed.length > MAX_KEYWORD_LENGTH || !isUsableKeyword(trimmed)) continue;
    const key = normalizeForMatch(trimmed);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(trimmed);
  }

  return result;
}
