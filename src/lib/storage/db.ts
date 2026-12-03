/**
 * 대화 영속화 — Dexie(IndexedDB). 계획서 §4.3 / Phase 2-4
 *
 * 설정은 chrome.storage.local(settings.ts), 대화는 여기다. 대화는 양이
 * 커지고 인덱스 조회가 필요하므로 IndexedDB가 맞다.
 */

import Dexie, { type EntityTable } from 'dexie';
import type { PerfSample } from '@/types/ollama';
import type { AgentStep } from '@/lib/agent/loop';
import type { ScheduleTask } from '@/lib/schedule/task';
import type { TaskCandidate } from '@/lib/schedule/candidates';
import type { WorkPlanHandoff } from '@/lib/ai/work-plan';
import type { DocResult } from '@/lib/cache/doc-results';
import type { FeedbackEntry } from '@/lib/feedback/store';
import type { InboxFeedbackExample } from '@/lib/inbox/personalize';
import type { InboxDoc, InboxRun } from '@/lib/inbox/types';
import type { UserRef } from '@/lib/storage/user-refs';
import type { KnowledgeSource } from '@/lib/tongdal/evidence';
import type { DocumentSearchResult } from '@/lib/onnara/search-intent';
import { sameDocument } from '@/lib/messaging/protocol';

export interface Conversation {
  id: number;
  /** ★ 탭별 세션 분리(Phase 2-5)의 키. -1이면 탭에 묶이지 않은 대화. */
  tabId: number;
  title: string;
  /** 이 대화가 시작된 페이지. 탭이 다른 곳으로 이동하면 새 대화를 연다. */
  originUrl: string;
  createdAt: number;
  updatedAt: number;
  /**
   * 모델에 넣기 시작할 시점(ms). 이보다 앞선 메시지는 화면에는 남지만 문맥에는 넣지 않는다.
   *
   * ★ 문서를 바꿔 새로 읽으면 앞 문서에 대한 문답은 더 이상 근거가 아니다. 그대로 두면
   *   작은 모델이 지난 문서 이야기를 섞고, 좁은 문맥(num_ctx)도 그만큼 잡아먹는다.
   */
  contextFrom?: number;
}

export interface StoredMessage {
  id: number;
  /** Links a stopped streaming bubble to its eventual saved record. */
  clientId?: string;
  conversationId: number;
  role: 'user' | 'assistant' | 'system';
  content: string;
  /** 모델의 추론 텍스트. 접이식으로 보여주고, 다음 턴 컨텍스트에는 넣지 않는다. */
  thinking?: string;
  /** 페이지 본문을 절단했을 때의 고지. 메시지에 붙여 영구 보존한다. */
  notice?: string;
  /** 성능 계측. 계획서 §6 목표 대조와 Phase 7-1 대시보드에 쓴다. */
  perf?: PerfSample;
  /** 생성이 중단되었는가 */
  aborted?: boolean;
  error?: string;
  /**
   * Phase 5. 에이전트가 실제로 무엇을 했는지의 기록.
   *
   * ★ 저장하는 이유는 감사(監査)다. 승인해서 클릭·입력이 일어난 대화라면,
   *   나중에 "무엇을 눌렀는지"를 사용자가 되짚을 수 있어야 한다.
   *   스키마 버전을 올리지 않아도 되는 비인덱스 필드다.
   */
  steps?: AgentStep[];
  /** 'automation'이면 AI가 생성한 글이 아니라 자동화 실행 결과다. 없으면 AI 답변으로 본다. 비인덱스 필드. */
  origin?: 'automation';
  /**
   * 핵심·조치사항 카드에서 뽑은 일정 후보(계획서 S07). 비인덱스 필드.
   *
   * ★ 답변 문자열만 남기면 패널을 닫았다 열었을 때 "일정으로 등록" 버튼이 사라진다.
   *   원문 대조까지 끝난 후보를 메시지에 붙여 두면 며칠 뒤에 다시 열어도 그대로 등록할 수 있다.
   *   원문 전체가 아니라 후보만 저장한다 — 본문을 대화마다 복사해 두지 않는다.
   */
  taskCandidates?: TaskCandidate[];
  /** 그 후보가 나온 공문. 일정 항목의 출처가 된다. */
  sourceDoc?: { title: string; url?: string };
  /**
   * 업무계획 카드의 회신 준비 묶음(4번 칸). 비인덱스 필드.
   *
   * ★ `회신 기안으로 보내기`가 이 값을 기안 코파일럿에 넘긴다. 답변 문자열만 남기면 패널을 다시 열었을 때
   *   버튼이 사라진다. 원문 대조까지 끝난 항목만 저장한다 — 본문은 복사해 두지 않는다.
   */
  workPlan?: WorkPlanHandoff;
  /**
   * 이 답변이 캐시에서 나왔다면 **처음 분석한 시각**(ms). 비인덱스 필드.
   *
   * ★ 있다는 사실 자체가 화면의 표시가 된다. 모델을 방금 부른 답변과 다시 꺼내 온 답변이
   *   똑같이 보이면, 캐시는 사용자에게 조용한 거짓말이 된다(B1).
   */
  cached?: number;
  /**
   * "내 지식 포함"으로 답할 때 근거로 붙인 TONGDAL.ai 자료. 비인덱스 필드.
   *
   * ★ 답변 속 [n] 번호가 가리키는 대상이다. 저장하지 않으면 다시 열었을 때 번호만 남고 출처가 사라진다.
   *   본문은 저장하지 않는다 — 원본은 TONGDAL에 있다.
   */
  sources?: KnowledgeSource[];
  /** `/검색` 문서등록대장 상세검색 결과 테이블 데이터. 비인덱스 필드. */
  searchResult?: DocumentSearchResult;
  createdAt: number;
}

class SaideDB extends Dexie {
  conversations!: EntityTable<Conversation, 'id'>;
  messages!: EntityTable<StoredMessage, 'id'>;
  /** 일정(기한·후속조치 보드). 계획서 S07 — 대화를 지워도 남는 별도 수명이다. */
  tasks!: EntityTable<ScheduleTask, 'id'>;
  /** 문서 분석 결과 캐시(B1). 같은 공문을 다시 분석할 때 모델을 부르지 않는다. */
  docResults!: EntityTable<DocResult, 'key'>;
  /** 정확도 피드백(B4). 대화를 지워도 남는다 — 누적 수치가 이 기능의 목적이다. */
  feedback!: EntityTable<FeedbackEntry, 'id'>;
  /** 사용자가 확인한 공유/공람 분류 사례. 제목은 이 기능에만 쓰며 로컬에 보관한다. */
  inboxFeedback!: EntityTable<InboxFeedbackExample, 'key'>;
  /** 브리핑 원장(N1). "이 문서를 이미 브리핑했는가"를 여기서만 판단한다. */
  inboxDocs!: EntityTable<InboxDoc, 'key'>;
  /** 브리핑 실행 기록(N1). 건너뛴 실행도 남긴다. */
  inboxRuns!: EntityTable<InboxRun, 'id'>;
  /** 기안 코파일럿 '내 참고자료'(사용자가 올린 파일의 글자와 분석). 대화·캐시와 수명이 다르다. */
  userRefs!: EntityTable<UserRef, 'id'>;

  /**
   * 스키마 판본. **사용자 데이터가 살아남는 규칙이 여기에 있다.**
   *
   * ★ ① 판본은 되돌리지 않는다.
   *   판본을 낮춘 빌드도 DB 자체는 연다(Dexie 4는 VersionError를 던지지 않는다). 다만
   *   **그 빌드가 선언하지 않은 표는 없는 것이 된다** — 사용자 DB가 v5인데 v4까지만 선언한
   *   빌드가 깔리면 inboxDocs를 만지는 순간 `InvalidTableError`로 던진다. 데이터는
   *   IndexedDB에 그대로 남아 있어 판본을 다시 올리면 돌아오지만, 롤백해 있는 동안 그
   *   기능은 오류로 멈춘다. 되돌려야 하면 번호를 낮추지 말고 더 올린 새 판본으로 내려간다.
   *   [migration.test.ts]가 이 동작을 그대로 고정해 두었다.
   *
   * ★ ② 표는 지우지 않는다.
   *   `stores({ x: null })`은 그 표를 **삭제**한다. 쓰지 않게 된 표라도 남겨 둔다 —
   *   지우는 순간 그 안의 것은 백업 파일에만 남고, 판본을 되돌릴 길이 사라진다.
   *
   * ★ ③ 새 필드는 색인 없이 더한다.
   *   Dexie의 `stores()`에 적는 것은 **색인**이지 필드가 아니다. 인터페이스에 필드를
   *   더하는 데에는 새 판본이 필요 없고, 새 판본을 만들지 않는 편이 안전하다
   *   (StoredMessage의 steps·origin·cached가 그렇게 들어왔다).
   *   범위 조회가 필요한 필드만 색인을 만들고, 그때는 판본을 하나 올린다.
   *
   * ★ ④ 새 판본은 **더하기만** 한다.
   *   기존 표의 색인을 바꾸면 Dexie가 그 표를 다시 만든다. 색인을 고쳐야 하면
   *   `upgrade()`로 옮겨 담는 길을 함께 적어, 옮기지 못한 행이 없는지 시험으로 고정한다.
   *
   * ★ ⑤ 이 규칙은 [migration.test.ts]가 지킨다 — 옛 판본 DB를 열어 보존을 확인하고,
   *   선언된 표가 사라지면 실패한다.
   */
  constructor() {
    super('saide');
    this.version(1).stores({
      conversations: '++id, tabId, createdAt, updatedAt, title',
      messages: '++id, conversationId, createdAt',
      // Phase 6 (선택) — bge-m3 임베딩 1024-dim
      pageVectors: '++id, url, visitedAt',
    });
    this.version(2).stores({ memoryControl: 'id' });
    // ★ dueDate는 중첩 객체(due.date)가 아니라 평평한 필드로 색인한다. "다음 7일" 같은
    //   범위 조회를 걸어야 하고, Dexie는 중첩 필드에 범위 색인을 만들지 못한다.
    this.version(3).stores({ tasks: '++id, status, dueDate, updatedAt, dedupeKey' });
    /**
     * v4 — 분석 결과 캐시와 정확도 피드백.
     *
     * ★ docResults의 기본키는 자동 증가가 아니라 문자열이다. 같은 문서·같은 명령·같은 본문이면
     *   같은 자리에 덮어써야 한다. 자동 증가면 같은 분석이 계속 쌓인다.
     * ★ 둘 다 대화와 수명이 다르다. 대화를 지워도 캐시와 피드백은 남는다(tasks와 같은 태도).
     */
    this.version(4).stores({
      docResults: 'key, identity, createdAt',
      feedback: '++id, kind, at',
    });
    /**
     * v5 — 브리핑 원장과 브리핑 실행 기록(N1).
     *
     * ★ `inboxDocs`의 기본키도 자동 증가가 아니라 문자열이다. 같은 공문을 하루에도 여러 번
     *   목록에서 만나므로, 같은 자리에 덮어써야 "이미 브리핑했는가"가 한 줄로 유지된다.
     * ★ `group`을 색인한다. 목록이 제목을 줄여 그려 정체성 키가 어긋났을 때,
     *   보고일자·수발신자가 같은 문서들 안에서만 제목을 견주기 위해서다.
     * ★ 실행 기록을 문서와 같은 테이블에 섞지 않는다. 수명이 다르다 —
     *   문서는 보관 기간으로 지우고, 실행 기록은 건수로 지운다.
     */
    this.version(5).stores({
      inboxDocs: 'key, group, firstSeenAt, briefedAt, category',
      inboxRuns: '++id, at',
    });
    /**
     * v6 — 기안 코파일럿 '내 참고자료'.
     *
     * ★ 원본 파일은 담지 않는다. 뽑은 글자와 분석만 담는다(용량·개인정보).
     * ★ contentHash를 색인한다. 같은 파일을 다시 올리면 새로 만들지 않고 기존 항목을 쓴다.
     * ★ 계획서 §7 업무 지식 저장소(personal 컬렉션)의 전 단계다. 그때는 upgrade()로 옮겨 담는다.
     */
    this.version(6).stores({ userRefs: 'id, contentHash, createdAt, lastUsedAt' });
    this.version(7).stores({ inboxFeedback: 'key, at' });
  }
}

export const db = new SaideDB();

/* ── 대화 ──────────────────────────────────────────────── */

export async function createConversation(
  tabId: number,
  originUrl: string,
  title = '새 대화',
): Promise<number> {
  const now = Date.now();
  return db.conversations.add({ tabId, originUrl, title, createdAt: now, updatedAt: now });
}

/**
 * 해당 탭의 이어갈 만한 대화를 찾는다. **없으면 만들지 않고 null을 준다.**
 *
 * ★ 여기서 대화를 만들면 안 된다.
 *   사이드패널은 탭이 열릴 때마다 함께 열리므로, 열자마자 레코드를 만들면
 *   말 한마디 오가지 않은 빈 대화방이 탭 수만큼 쌓인다. 실제 저장은 첫
 *   메시지를 보내는 순간에만 한다(store.ts의 ensureConversation).
 *
 * ★ 이어가는 조건은 **같은 문서**다. 호스트가 아니다.
 *
 *   호스트로 판정하면 뉴스 사이트에서 기사 A를 요약한 뒤 기사 B로 넘어갈 때
 *   같은 대화가 이어진다. 붙어 있는 페이지 본문은 B로 바뀌는데 대화 이력에는
 *   A에 대한 요약이 그대로 남아, 모델이 자기가 방금 한 A 얘기에 이끌려
 *   B를 묻는 질문에도 A 기준으로 답하게 된다.
 *
 *   해시(#)만 다른 것은 같은 문서로 본다 — 문서 내 이동일 뿐이다.
 */
export async function findForTab(
  tabId: number,
  url: string,
): Promise<Conversation | null> {
  const existing = await db.conversations
    .where('tabId')
    .equals(tabId)
    .reverse()
    .sortBy('updatedAt');

  return existing.find(conversation => sameDocument(conversation.originUrl, url)) ?? null;
}

/**
 * 메시지가 하나도 없는 대화를 지운다.
 *
 * 이전 버전이 탭을 열 때마다 빈 대화를 만들어 두었기 때문에 그 잔재를
 * 청소한다. 지금 로직에서는 생기지 않지만, 생성 직후 실패 같은 경로가
 * 남아 있을 수 있어 패널을 열 때마다 한 번씩 돌린다.
 */
export async function pruneEmptyConversations(): Promise<number> {
  const all = await db.conversations.toArray();
  if (all.length === 0) return 0;

  const withMessages = new Set<number>();
  await db.messages.each((m) => withMessages.add(m.conversationId));

  const empty = all.filter((c) => !withMessages.has(c.id)).map((c) => c.id);
  if (empty.length > 0) await db.conversations.bulkDelete(empty);
  return empty.length;
}

export async function listConversations(limit = 50): Promise<Conversation[]> {
  return db.conversations.orderBy('updatedAt').reverse().limit(limit).toArray();
}

export async function renameConversation(id: number, title: string): Promise<void> {
  await db.conversations.update(id, { title, updatedAt: Date.now() });
}

export async function deleteConversation(id: number): Promise<void> {
  // 메시지를 먼저 지운다. 순서가 반대면 고아 레코드가 남는다.
  await db.transaction('rw', db.messages, db.conversations, async () => {
    await db.messages.where('conversationId').equals(id).delete();
    await db.conversations.delete(id);
  });
}

export async function deleteAllConversations(): Promise<void> {
  await db.transaction('rw', db.messages, db.conversations, async () => {
    await db.messages.clear();
    await db.conversations.clear();
  });
}

/* ── 메시지 ────────────────────────────────────────────── */

export async function listMessages(conversationId: number): Promise<StoredMessage[]> {
  return db.messages.where('conversationId').equals(conversationId).sortBy('createdAt');
}

export async function addMessage(
  msg: Omit<StoredMessage, 'id' | 'createdAt'> & { createdAt?: number },
): Promise<number> {
  return db.transaction('rw', db.messages, db.conversations, async () => {
    if (!(await db.conversations.get(msg.conversationId))) throw new Error('삭제된 대화에는 메시지를 저장할 수 없습니다.');
    const id = await db.messages.add({ ...msg, createdAt: msg.createdAt ?? Date.now() });
    await db.conversations.update(msg.conversationId, { updatedAt: Date.now() });
    return id;
  });
}

export async function updateMessage(
  id: number,
  patch: Partial<StoredMessage>,
): Promise<void> {
  await db.messages.update(id, patch);
}

/** Delete only the selected message belonging to this conversation. */
export async function deleteMessage(conversationId: number, id: number | string): Promise<void> {
  await db.transaction('rw', db.messages, db.conversations, async () => {
    await db.messages.where('conversationId').equals(conversationId)
      .filter(message => typeof id === 'number' ? message.id === id : message.clientId === id).delete();
    await db.conversations.update(conversationId, { updatedAt: Date.now() });
  });
}

export async function deleteMessagesFrom(
  conversationId: number,
  createdAtInclusive: number,
): Promise<void> {
  // 재생성: 해당 시점 이후 메시지를 걷어낸다.
  await db.messages
    .where('conversationId')
    .equals(conversationId)
    .filter((m) => m.createdAt >= createdAtInclusive)
    .delete();
}

/**
 * 성능 계측 표본을 모은다. 계획서 Phase 7-1
 *
 * 별도 테이블을 두지 않는 이유: 계측치는 이미 메시지마다 `perf`로 저장되고
 * 있고, 대화를 지우면 그 계측도 함께 사라지는 편이 사용자 기대에 맞는다.
 * (설정의 "모든 대화 삭제"가 곧 계측 초기화다.)
 */
export async function listPerfSamples(limit = 500): Promise<PerfSample[]> {
  const rows = await db.messages.orderBy('createdAt').reverse().limit(limit).toArray();
  return rows.map((m) => m.perf).filter((p): p is PerfSample => Boolean(p));
}

/** 첫 사용자 메시지로 대화 제목을 만든다. 별도 LLM 호출은 낭비다(21 tok/s). */
export function titleFrom(text: string): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length <= 28 ? clean || '새 대화' : `${clean.slice(0, 28)}…`;
}
