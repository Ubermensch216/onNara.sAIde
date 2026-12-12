/**
 * 기안 코파일럿 · 비식별화 — safeDoc 엔진을 기안기의 제목·본문에 맞춘 층.
 *
 * safeDoc는 파일 하나(본문 한 덩어리)를 다룬다. 기안기는 제목과 본문 두 필드라서, 후보마다
 * documentPart('title' | 'body')를 달고 필드별로 탐지·적용한다. 치환 일련번호는 한 작업에서
 * 이어지므로 제목과 본문의 같은 값은 같은 기호([성명_001])가 된다.
 *
 * ★ 원칙(safeDoc 그대로): 탐지 결과를 자동으로 적용하지 않는다. 사람이 후보마다 처리/제외를 정하고,
 *   미확인이 남아 있으면 적용하지 않는다. 대응표(원문↔기호)는 만들지 않는다.
 * ★ 규칙 탐지는 이 PC 안에서만 돈다. AI 추가 탐지는 내 PC(루프백)의 Ollama일 때만 허용한다.
 *   본문에 개인정보가 그대로 실리는 요청이라 원격 서버로는 보내지 않는다.
 */
import {
  PII_TYPES,
  REVIEW_STATES,
  WorkSession,
  applyToText,
  detectAll,
  ensureReviewStates,
  findUncoveredOccurrences,
  getContext,
  presetPolicies,
  previewReplacement,
  resetIdCounter,
  runAiDetection,
  checkAvailability,
  setAiTransport,
  setReviewState,
  type AiAvailability,
  type AiChunkEvent,
  type AiRunStats,
  type PiiAction,
  type PiiCandidate,
  type PiiType,
  type PresetKey,
} from './safedoc/index.js';
import { aiFetch, isLoopbackEndpoint, normalizeAiEndpoint } from '@/lib/llm/destination';

export type DraftPart = 'title' | 'body';
export interface DraftFields {
  title: string;
  body: string;
}
export type DraftCandidate = PiiCandidate & { documentPart: DraftPart };

export const PART_LABELS: Record<DraftPart, string> = { title: '제목', body: '본문' };
const PARTS: DraftPart[] = ['title', 'body'];

/** 화면 선택지에 쓰는 유형 순서(사용자 지정 제외). */
export const SELECTABLE_TYPES = (Object.keys(PII_TYPES) as PiiType[]);

export function typeLabel(type: PiiType): string {
  return PII_TYPES[type]?.label ?? '개인정보';
}

/** 유형별 기본 처리방식에 문서 용도(프리셋)를 입힌 정책. */
export function policiesFor(preset: PresetKey): Record<PiiType, PiiAction> {
  const base = new WorkSession().defaultPolicies();
  return presetPolicies(preset, base);
}

export function effectiveAction(c: PiiCandidate, policies: Record<PiiType, PiiAction>): PiiAction {
  return c.action ?? policies[c.type] ?? 'REPLACE';
}

/** 결과 예시. 일련번호는 실제 적용할 때 매기므로 여기서는 _001로 보인다. */
export function previewFor(c: PiiCandidate, policies: Record<PiiType, PiiAction>): string {
  return previewReplacement(c.type, effectiveAction(c, policies), c.originalText);
}

function partText(fields: DraftFields, part: DraftPart): string {
  return part === 'title' ? fields.title : fields.body;
}

/** 규칙 탐지. 모든 후보는 미확인(PENDING)으로 시작한다. */
export function detectDraftPii(fields: DraftFields): DraftCandidate[] {
  resetIdCounter();
  const out: DraftCandidate[] = [];
  for (const part of PARTS) {
    const text = partText(fields, part);
    if (!text.trim()) continue;
    out.push(...(detectAll(text, part) as DraftCandidate[]));
  }
  return ensureReviewStates(out) as DraftCandidate[];
}

let manualSeq = 0;
function overlaps(list: PiiCandidate[], start: number, end: number): boolean {
  return list.some((c) => start < c.end && c.start < end);
}

/**
 * 탐지가 놓친 값을 사용자가 직접 지정한다. 제목·본문에서 그 값이 나오는 자리를 모두 찾아
 * 처리(PROCESS) 후보로 올린다. 이미 후보가 있는 자리는 건너뛴다.
 */
export function addValueCandidates(
  fields: DraftFields,
  candidates: DraftCandidate[],
  value: string,
  type: PiiType,
  method: 'MANUAL' | 'SEARCH' = 'MANUAL',
): DraftCandidate[] {
  const needle = value.trim();
  if (needle.length < 2) return [];
  const added: DraftCandidate[] = [];
  for (const part of PARTS) {
    const text = partText(fields, part);
    const taken = candidates.filter((c) => c.documentPart === part);
    let at = text.indexOf(needle);
    while (at >= 0) {
      const end = at + needle.length;
      if (!overlaps(taken, at, end) && !overlaps(added.filter((c) => c.documentPart === part), at, end)) {
        manualSeq += 1;
        const c = {
          id: `pii-manual-${String(manualSeq).padStart(5, '0')}`,
          documentPart: part,
          start: at,
          end,
          originalText: needle,
          type,
          confidence: 1,
          detectionMethod: method,
          context: getContext(text, at, end),
          selected: true,
          action: null,
          replacementText: null,
        } as DraftCandidate;
        setReviewState(c, REVIEW_STATES.PROCESS);
        added.push(c);
      }
      at = text.indexOf(needle, end);
    }
  }
  return added;
}

export interface ResidueSpot {
  part: DraftPart;
  value: string;
  type: PiiType;
  start: number;
  end: number;
}

/**
 * 처리하기로 한 값이 후보 목록에 없는 다른 자리(제목↔본문 포함)에 또 나오는지 찾는다.
 * safeDoc의 '잔여 확인'과 같다.
 */
export function findResidue(fields: DraftFields, candidates: DraftCandidate[]): ResidueSpot[] {
  const spots: ResidueSpot[] = [];
  for (const part of PARTS) {
    const text = partText(fields, part);
    if (!text) continue;
    // 다른 필드에서 처리한 값도 찾되, 위치는 이 필드 기준이 아니므로 범위 계산에서 빠지게 둔다.
    const scoped = candidates.map((c) => (c.documentPart === part ? c : { ...c, start: -1, end: -1 }));
    for (const hit of findUncoveredOccurrences(text, scoped)) spots.push({ part, ...hit });
  }
  return spots;
}

export function residueToCandidates(fields: DraftFields, spots: ResidueSpot[]): DraftCandidate[] {
  return spots.map((s) => {
    manualSeq += 1;
    const c = {
      id: `pii-residue-${String(manualSeq).padStart(5, '0')}`,
      documentPart: s.part,
      start: s.start,
      end: s.end,
      originalText: s.value,
      type: s.type,
      confidence: 1,
      detectionMethod: 'SEARCH',
      context: getContext(partText(fields, s.part), s.start, s.end),
      selected: true,
      action: null,
      replacementText: null,
    } as DraftCandidate;
    // 같은 값을 이미 처리하기로 정했으므로 처리로 올린다. 목록에서 제외로 바꿀 수 있다.
    return setReviewState(c, REVIEW_STATES.PROCESS) as DraftCandidate;
  });
}

export interface DeidentifyResult {
  title: string;
  body: string;
  appliedCount: number;
  /** 유형 이름 → 처리 건수 */
  byType: Record<string, number>;
  /** 원문 위치가 바뀌어(본문을 그새 고쳤다 등) 적용하지 못한 후보 수 */
  skipped: number;
}

/** 처리(PROCESS)로 정한 후보만 적용한다. 미확인 후보가 있으면 호출하기 전에 막아야 한다. */
export function applyDraftDeidentify(
  fields: DraftFields,
  candidates: DraftCandidate[],
  policies: Record<PiiType, PiiAction>,
): DeidentifyResult {
  const session = new WorkSession();
  session.typePolicies = { ...policies };
  // 원문에 [성명_001] 같은 기호가 이미 있으면 다른 이름공간을 쓴다(두 필드를 함께 본다).
  session.ensureTokenNamespace(`${fields.title}\n${fields.body}`);
  const out: DraftFields = { title: fields.title, body: fields.body };
  const byType: Record<string, number> = {};
  let appliedCount = 0;
  let wanted = 0;
  for (const part of PARTS) {
    const mine = candidates.filter((c) => c.documentPart === part && c.reviewState === REVIEW_STATES.PROCESS);
    wanted += mine.length;
    if (!mine.length) continue;
    const { text, applied } = applyToText(partText(fields, part), mine, session);
    out[part] = text;
    appliedCount += applied.length;
    for (const a of applied) byType[typeLabel(a.type)] = (byType[typeLabel(a.type)] ?? 0) + 1;
  }
  session.dispose();
  return { ...out, appliedCount, byType, skipped: wanted - appliedCount };
}

/** AI 추가 탐지를 쓸 수 있는 주소인지. 개인정보가 실리므로 내 PC(루프백)만 허용한다. */
export function canUseAiDetection(endpoint: string): boolean {
  return isLoopbackEndpoint(endpoint);
}

function bindTransport(endpoint: string): string {
  const normalized = normalizeAiEndpoint(endpoint);
  if (!isLoopbackEndpoint(normalized)) throw new Error('AI 추가 탐지는 내 PC의 Ollama에서만 쓸 수 있습니다.');
  setAiTransport((url, init) => {
    if (!url.startsWith(normalized + '/')) return Promise.reject(new Error('허용되지 않은 AI 주소입니다.'));
    return aiFetch(normalized, url.slice(normalized.length), init ?? {});
  });
  return normalized;
}

export async function checkAiForDeidentify(endpoint: string, model: string): Promise<AiAvailability> {
  const normalized = bindTransport(endpoint);
  return checkAvailability({ endpoint: normalized, model });
}

export interface DraftAiProgress {
  part: DraftPart;
  index: number;
  total: number;
  added: number;
  reopened: number;
}

/**
 * safeDoc의 AI 추가 탐지(백지 탐지 → 애매한 후보 검증 → 규칙 결과와 병합)를 필드별로 돌린다.
 * candidates 배열과 그 안의 후보를 직접 고친다(safeDoc 방식). 화면은 onProgress마다 새 배열로 다시 그린다.
 */
export async function runDraftAiDetection(
  fields: DraftFields,
  candidates: DraftCandidate[],
  options: {
    endpoint: string;
    model: string;
    signal?: AbortSignal;
    onProgress?: (event: DraftAiProgress) => void;
  },
): Promise<{ stats: Partial<Record<DraftPart, AiRunStats>> }> {
  const endpoint = bindTransport(options.endpoint);
  const stats: Partial<Record<DraftPart, AiRunStats>> = {};
  // 본문이 길고 중요하므로 먼저, 제목은 뒤에 짧게 본다.
  for (const part of ['body', 'title'] as DraftPart[]) {
    const text = partText(fields, part);
    if (!text.trim()) continue;
    if (options.signal?.aborted) break;
    // own은 이 필드 후보만 담은 사본 배열이다. AI가 새로 찾은 후보는 구간마다 전체 목록에도 바로 넣는다.
    const own = candidates.filter((c) => c.documentPart === part);
    stats[part] = await runAiDetection({ text }, own, {
      endpoint,
      model: options.model,
      signal: options.signal,
      onChunkMerged: (e: AiChunkEvent) => {
        for (const c of e.added) {
          c.documentPart = part;
          if (!c.reviewState) setReviewState(c, REVIEW_STATES.PENDING, { userModified: false });
          candidates.push(c as DraftCandidate);
        }
        options.onProgress?.({ part, index: e.index, total: e.total, added: e.added.length, reopened: e.reopened?.length ?? 0 });
      },
    });
  }
  return { stats };
}

/** 화면 정렬: 제목 → 본문, 문서 순서. */
export function sortCandidates(list: DraftCandidate[]): DraftCandidate[] {
  return list.slice().sort((a, b) =>
    a.documentPart === b.documentPart ? a.start - b.start : a.documentPart === 'title' ? -1 : 1,
  );
}

export { PRESETS, DEFAULT_PRESET, LEGAL_BASES, ACTION_LABELS, REVIEW_STATES, confidenceLabel, reviewCounts, isCertain, setReviewState, describeIncomplete } from './safedoc/index.js';
export type { PiiAction, PiiType, PresetKey, AiRunStats } from './safedoc/index.js';
