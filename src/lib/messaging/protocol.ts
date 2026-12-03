import type { RelatedDocumentRequest, RelatedDocumentSources } from '@/lib/onnara/related-document-fetch';
import type { CapturedOpenRequest } from '@/lib/onnara/related-open-capture';
import { abortable, deadlineSignal } from '@/lib/async';
import type { StructuredDocumentList } from '@/lib/onnara/document-list';
import type { AttachmentItem, AttachmentScan } from '@/lib/onnara/attachments';
import type { DocumentListLocation } from '@/lib/onnara/document-navigation';
import type { AdvancedSearchCriteria, DocumentSearchResult } from '@/lib/onnara/search-intent';
import type { PdfSource } from '@/lib/extract/pdf-text';
import { randomId } from '@/lib/random-id';

/**
 * 계약 ② — Side Panel ↔ Service Worker ↔ Content Script 3자 통신 규약.
 * 계획서 §4.2
 *
 * 이 파일이 없으면 Phase 3·5에서 반드시 꼬인다. 코드보다 먼저 고정한다.
 *
 * 방향 규칙:
 *   Panel  → SW      : PanelToSW  (sendMessage, 응답을 await)
 *   SW     → Panel   : SWToPanel  (요청의 반환값 또는 push)
 *   SW     → Content : SWToContent (tabs.sendMessage)
 */

/* ── 오류 분류 ─────────────────────────────────────────── */

export type ErrorCode =
  /** Ollama 프로세스가 없음. fetch가 TypeError로 즉시 실패. */
  | 'OLLAMA_DOWN'
  /** 서버는 살아 있으나 요청한 모델이 /api/tags에 없음. */
  | 'MODEL_MISSING'
  /** ★ 서버는 응답하나 chrome-extension:// origin이 거부됨. OLLAMA_ORIGINS 미설정. */
  | 'CORS_BLOCKED'
  /** 메모리 부족. 16GB에 6.9GB 상주 + 임베딩 1.2GB 동시 로드 시 발생 가능. */
  | 'OOM'
  | 'TIMEOUT'
  /** 사용자가 중단(AbortController). 오류가 아니라 정상 흐름. */
  | 'ABORTED'
  /** chrome://, 웹스토어 등 content script 주입이 금지된 페이지. */
  | 'TAB_RESTRICTED'
  /**
   * 해당 사이트의 호스트 권한이 아직 없음.
   * activeTab은 사이드패널 사용 패턴에서 신뢰할 수 없어 optional_host_permissions로
   * 그때그때 요청한다. src/lib/permissions.ts 참조.
   */
  | 'HOST_PERMISSION_REQUIRED'
  /** 승인 카드에서 사용자가 거부. */
  | 'ACTION_DENIED'
  /** 기억이 꺼진 채로 `/기억`을 쳤다. 설정에서 켜야 풀린다. */
  | 'MEMORY_OFF'
  /** `/기억`을 찾을 말 없이 쳤다. 실패가 아니라 입력이 덜 끝난 것이다. */
  | 'MEMORY_QUERY_REQUIRED'
  /** `@일정`을 할 말 없이 쳤다. 마찬가지로 입력이 덜 끝난 것이다. */
  | 'SCHEDULE_INPUT_REQUIRED'
  /** `/검색`을 검색 조건 없이 쳤다. */
  | 'SEARCH_QUERY_REQUIRED'
  | 'UNKNOWN';

export interface AppError {
  code: ErrorCode;
  message: string;
  /** 사용자에게 보여줄 해결 방법. 없으면 UI가 기본 문구를 쓴다. */
  hint?: string;
  /** HOST_PERMISSION_REQUIRED일 때 추가로 허용받아야 하는 주소. 없으면 현재 탭 주소를 요청한다. */
  origins?: string[];
}

/* ── 페이지 추출 결과 ──────────────────────────────────── */

export type ExtractMethod = 'readability' | 'innerText' | 'youtube-caption' | 'onnara-document-list' | 'pdf';

export interface ExtractedPage {
  attachments?: AttachmentScan;
  url: string;
  title: string;
  /** ★ 이미 토큰 예산 내로 절단된 상태로 전달된다. 수신 측에서 다시 자르지 않는다. */
  text: string;
  /** 절단 전 원본 길이 (자) */
  charCount: number;
  /** true면 UI가 절단 고지 칩을 반드시 표시한다. 계획서 §6 완료 기준. */
  truncated: boolean;
  /** 0~1. 원본 대비 실제로 모델에 넣은 비율. */
  keptRatio: number;
  /** 추정 토큰 수 — 대기시간 예측에 쓴다. */
  estimatedTokens: number;
  method: ExtractMethod;
  extractedAt: number;
  /** 온나라 표를 DOM에서 행·열로 검증해 추출했을 때만 존재한다. */
  structuredData?: StructuredDocumentList;
  /** iframe에서 선택된 결과라면 실제 추출 프레임을 기록한다. */
  sourceFrameId?: number;
  sourceFrameUrl?: string;
  /** 사이트 권한이 없어 읽지 못한 하위 프레임 주소. 본문이 다른 호스트의 뷰어에 있을 때 채워진다. */
  blockedFrameUrls?: string[];
  /**
   * 본문이 PDF 한 건에서 왔을 때 쪽마다의 첫머리 표식(pdf-text.ts `pageAnchors`). 근거 문장의 쪽 번호를 찾는 데 쓴다.
   *
   * ★ 글자 위치(offset)를 들고 다니지 않는 이유: 본문은 프레임 합치기·예산 절단을 거치며 앞뒤가 바뀐다.
   *   쪽 첫머리 글자는 그 과정을 지나도 본문 안에서 다시 찾을 수 있다.
   */
  pdfPageAnchors?: string[];
}

/* ── 페이지 액션 (Phase 5 에이전트) ─────────────────────── */

export type PageAction =
  | { kind: 'read_page' }
  | { kind: 'find_element'; query: string }
  /**
   * 승인 카드에 보여줄 대상 요소를 미리 확인한다. 부작용 없음.
   * click / type_text를 승인받기 **전에** 무엇을 건드리는지 알아야 하기 때문에 있다.
   * 계획서 §7 — 승인 카드는 대상 요소의 텍스트/aria-label을 표시해야 한다.
   */
  | { kind: 'describe_target'; selector: string }
  | { kind: 'scroll'; direction: 'up' | 'down' | 'top' | 'bottom'; amount?: number }
  | { kind: 'click'; selector: string }
  | { kind: 'type_text'; selector: string; text: string }
  | { kind: 'navigate'; url: string };

/** 부작용이 있어 사용자 승인이 반드시 필요한 액션. 예외를 만들지 않는다. */
export const SIDE_EFFECT_ACTIONS = ['click', 'type_text', 'navigate'] as const;

export function requiresApproval(action: PageAction): boolean {
  return (SIDE_EFFECT_ACTIONS as readonly string[]).includes(action.kind);
}

/** 승인 카드가 사용자에게 보여줄 내용. 모델이 아니라 우리가 만든다. */
export interface ApprovalRequest {
  action: PageAction;
  /** 사람이 읽는 설명. 예: "'제출' 버튼을 클릭합니다" */
  humanDescription: string;
  /** 대상 요소의 표시 텍스트 또는 aria-label */
  targetLabel?: string;
  pageUrl: string;
  pageTitle: string;
}

/**
 * 액션 결과. **문구가 아니라 코드다.**
 *
 * ★ 주입 스크립트는 페이지 컨텍스트에서 돌아 설정 저장소에 닿지 않는다.
 *   거기서 한국어 문장을 만들면 영어 사용자에게 한국어가 그대로 남는다.
 *   로케일을 페이지로 내려보내는 방법도 있지만, 그러면 카탈로그 전체가
 *   모든 페이지 주입에 실린다. 그래서 반대로 한다 — 주입 스크립트는 무슨
 *   일이 있었는지만 알리고, i18n이 있는 패널이 문구를 만든다.
 *
 * ★ 이 결과는 화면(실행 단계 목록)과 모델(툴 결과) 양쪽으로 간다.
 *   둘 다 사용자의 로케일을 따라야 하므로 번역 지점은 패널 하나면 된다.
 */
export type ActionResultCode =
  | 'read'
  | 'found'
  | 'described'
  | 'scrolled'
  | 'clicked'
  | 'typed'
  | 'navigated'
  | 'notFound'
  | 'noElement'
  | 'notTextInput'
  | 'wrongRoute';

export interface ActionResult {
  ok: boolean;
  code: ActionResultCode;
  /** 문구에 끼워 넣을 값(요소 설명·선택자·방향 등). 페이지에서 온 텍스트다. */
  vars?: Record<string, string>;
  /** read_page 본문. 이것만은 문구가 아니라 데이터라 그대로 싣는다. */
  text?: string;
}

/* ── Panel → Service Worker ────────────────────────────── */

export interface RequestControl {
  id: string;
  deadline: number;
  expectedUrl?: string;
  approvalToken?: string;
}

export type DownloadTargetMode = 'attachments' | 'body' | 'all';

export type PanelToSW = (
  /** title이 있으면 목록에서 그 문서를 백그라운드로 열고, 없으면 현재 상세 화면의 첨부/본문을 받는다. */
  /** naming: 저장할 파일 이름을 정규화한다(B5). 없으면 브라우저가 정한 이름을 그대로 쓴다. */
  /** mode: 'attachments'(첨부만) | 'body'(본문만 PDF) | 'all'(본문+첨부). 기본값은 'attachments'. */
  | { type: 'DOWNLOAD_ATTACHMENTS'; tabId: number; title?: string; keepWorkTab?: boolean; naming?: AttachmentNaming; mode?: DownloadTargetMode; listLocation?: DocumentListLocation }
  /** 문서등록대장 상세검색을 백그라운드 작업 탭에서 수행하고 결과를 수집한다(`/검색`). */
  | { type: 'SEARCH_DOCUMENT_LEDGER'; tabId?: number; query: string; criteria: AdvancedSearchCriteria; maxRows?: number }
  | { type: 'EXTRACT_PAGE'; tabId: number; budgetTokens: number; includeAttachments?: boolean }
  /**
   * withAttachments: 본문을 읽은 같은 상세 화면에서 첨부도 받는다(문서를 두 번 열지 않는다).
   * keepWorkTab: 여러 문서를 이어서 처리할 때 복제한 목록 탭을 닫지 않고 다음 문서에 재사용한다.
   */
  | { type: 'READ_DOCUMENT'; tabId: number; title: string; budgetTokens: number; withAttachments?: boolean; includeAttachments?: boolean; keepWorkTab?: boolean }
  /** keepWorkTab으로 남겨 둔 작업 탭을 닫는다. 여러 문서 처리가 끝나면 반드시 보낸다. */
  | { type: 'RELEASE_WORK_TAB'; tabId: number }
  | { type: 'CAPTURE_SCREENSHOT'; tabId: number }
  | { type: 'EXEC_ACTION'; tabId: number; action: PageAction }
  | { type: 'LIST_TABS' }
  | { type: 'GET_ACTIVE_TAB'; windowId?: number }
  | { type: 'PREPARE_ACTION'; tabId: number; action: PageAction }
  | { type: 'CANCEL_REQUEST'; requestId: string }
  /** 지금 보고 있는 화면을 브리핑 대상(공유/공람 > 받은문서)으로 지정한다(N1). */
  | { type: 'CAPTURE_INBOX_LOCATION'; tabId: number }
  /**
   * 지정해 둔 공유/공람 목록을 읽어 온다(N1).
   *
   * ★ tabId는 힌트다. 없으면 서비스 워커가 저장된 출처로 온나라 탭을 찾는다 —
   *   알람이 깨운 실행에는 "지금 보고 있는 탭"이 없기 때문이다.
   */
  | { type: 'COLLECT_INBOX'; tabId?: number; budgetTokens: number }
  /**
   * 받은문서 목록에서 이 문서들을 체크하고 `읽기처리`를 누른다(미열람 → 열람).
   *
   * ★ 되돌릴 수 없다. 사용자가 누른 동작(넘기기, 열람 정책 설정)에서만 보낸다.
   */
  | { type: 'MARK_DOCUMENTS_READ'; tabId: number; titles: string[] }
) & { control?: RequestControl };

/* ── Service Worker → Panel ────────────────────────────── */

/** 첨부 파일명 정규화 계획(B5). 구현은 lib/downloads/naming.ts에 있다. */
export interface AttachmentNaming {
  docTitle: string;
  reportDate?: string;
  folder?: boolean;
  /** false면 파일 이름은 브라우저가 정한 대로 두고 폴더만 나눈다. */
  rename?: boolean;
  /** 다운로드 폴더 아래의 기준 폴더. 눈치코치 꾸러미가 한 실행의 파일을 한곳에 모을 때 쓴다. */
  root?: string;
}

export interface AttachmentDownloadResult {
  name: string;
  /** complete: 저장 완료 · in_progress: 브라우저가 아직 받는 중 · not_started: 눌렀지만 다운로드가 생기지 않음 */
  status: 'complete' | 'in_progress' | 'not_started' | 'failed';
  message?: string;
  /** 브라우저 다운로드 ID. 답변의 링크가 이 ID로 파일을 열거나 폴더를 보여 준다. */
  downloadId?: number;
  /** 저장된 파일의 전체 경로. 완료된 경우에만 채워진다. */
  path?: string;
  /** 본문 PDF를 온나라 원본이 아니라 화면에서 읽은 글자로 만들었다. 원본과 같은 파일이 아니다. */
  generated?: boolean;
  /** 본문을 화면에서 읽은 글자 그대로 `.md`로 저장했다(눈치코치 꾸러미). */
  extractedText?: boolean;
  /** 읽은 본문이 예산에서 잘렸다. 본문 전체가 아니다. */
  truncated?: boolean;
}

export interface TabSummary {
  tabId: number;
  url: string;
  title: string;
  active: boolean;
  /**
   * 이 탭이 속한 창.
   *
   * ★ 온나라 문서는 새 창 팝업으로 열린다. 창 구분이 없으면 패널이 다른 창의
   *   팝업까지 따라가 대화를 갈아끼운다 — 사용자가 보는 화면은 그대로인데
   *   패널만 빈 대화로 바뀌는 증상이 여기서 나온다.
   */
  windowId?: number;
  /** 이 탭을 띄운 탭. 문서 팝업이면 목록 탭이 들어온다. 대화를 유지한 채 대상만 옮기는 근거다. */
  openedFrom?: number;
}

export type SWToPanel =
  | { type: 'ATTACHMENTS_DOWNLOADED'; results: AttachmentDownloadResult[] }
  | { type: 'DOCUMENT_LEDGER_SEARCHED'; result: DocumentSearchResult }
  | { type: 'ACTION_PREPARED'; token: string; label?: string }
  | { type: 'PAGE_EXTRACTED'; payload: ExtractedPage }
  | { type: 'DOCUMENT_READ'; payload: ExtractedPage; requestedTitle: string; attachments?: AttachmentDownloadResult[]; attachmentError?: AppError }
  | { type: 'SCREENSHOT'; dataUrl: string }
  | { type: 'ACTION_RESULT'; result: ActionResult }
  | { type: 'TABS'; tabs: TabSummary[] }
  | { type: 'ACTIVE_TAB'; tab: TabSummary | null }
  | { type: 'TAB_CHANGED'; tab: TabSummary }
  /** 패널이 붙들고 있던 탭이 닫혔다. 문서 팝업을 닫은 경우가 대부분이다. */
  | { type: 'TAB_CLOSED'; tabId: number }
  /**
   * 같은 탭 안에서 화면(프레임)이 바뀌었다.
   *
   * ★ 온나라는 목록에서 문서를 골라도 탭 주소가 그대로인 경우가 많다.
   *   주소 비교만으로는 알 수 없어, 붙여 둔 본문이 다른 문서인 채로 답이 만들어진다.
   */
  | { type: 'SCREEN_CHANGED'; tabId: number; frameId: number; url: string }
  | { type: 'CONTEXT_MENU'; preset: string; selectionText: string; tab: TabSummary }
  /** 브리핑 대상으로 지정했다(N1). listName은 화면이 밝힌 목록 이름이다. */
  | { type: 'INBOX_LOCATION_SAVED'; listName: string }
  /** 공유/공람 목록을 읽었다(N1). 본문은 읽지 않는다 — 열람 상태를 바꾸지 않기 위해서다. */
  | { type: 'INBOX_COLLECTED'; list: StructuredDocumentList; via: 'active-tab' | 'work-tab' | 'background-request' }
  /**
   * `읽기처리` 결과. marked는 목록에서 열람으로 바뀐 것(또는 미열람 목록에서 빠진 것)을
   * 코드가 확인한 제목, unconfirmed는 눌렀지만 확인하지 못한 제목이다.
   */
  | { type: 'DOCUMENTS_MARKED_READ'; marked: string[]; unconfirmed: string[]; missing: string[]; dialogs: string[] }
  /**
   * 브리핑할 때가 되었다(N1). 패널이 열려 있을 때만 온다.
   *
   * ★ 실행은 패널이 한다. 패널에는 모델도, 작업 기록도, 화면도 있다.
   *   서비스 워커가 직접 하는 것은 패널이 닫혀 있을 때뿐이다.
   */
  | { type: 'BRIEFING_DUE' }
  /** 단축키로 입력창을 부른다. AI 탭으로 옮기고 커서를 입력창에 둔다. */
  | { type: 'FOCUS_COMPOSER' }
  | { type: 'ERROR'; error: AppError };

/* ── Service Worker → Content Script ───────────────────── */

export type SWToContent = (
  | { type: 'CANCEL' }
  | { type: 'EXTRACT'; budgetTokens: number; purpose?: 'page' | 'document-detail'; preferredFrameId?: number; targetTitle?: string }
  | { type: 'OPEN_DOCUMENT'; title: string }
  /** 문서카드에 '본문보기' 버튼이 있으면 누른다(클라우드 온나라는 카드와 본문이 따로다). */
  | { type: 'OPEN_BODY_VIEW' }
  | { type: 'FETCH_RELATED_DOCUMENT'; doc: RelatedDocumentRequest }
  | { type: 'LOCATE_DOCUMENT'; title: string }
  | { type: 'RESTORE_DOCUMENT_LIST'; location: DocumentListLocation }
  | { type: 'SCAN_ATTACHMENTS' }
  | { type: 'CLICK_ATTACHMENT'; index: number; name: string }
  | { type: 'MARK_ATTACHMENT'; index: number; name: string }
  | { type: 'READ_ATTACHMENT'; name: string; url?: string; request?: CapturedOpenRequest }
  | { type: 'CHECK_DIALOG' }
  | { type: 'GET_BODY_PDF' }
  | { type: 'ACT'; action: PageAction }
  | { type: 'PREPARE'; action: PageAction }
  /** 이 프레임이 받은문서 목록이면 그 화면의 위치를 잡아 돌려준다(N1). */
  | { type: 'LOCATE_INBOX' }
  | { type: 'FETCH_INBOX_PAGE'; location: DocumentListLocation }
  /** 이 프레임의 목록에서 문서들을 체크한다. 같은 프레임에 버튼이 있으면 표지도 붙인다. */
  | { type: 'PREPARE_MARK_READ'; titles: string[] }
  /** 목록과 도구 모음이 다른 프레임에 있을 때 읽기처리 버튼을 찾는다. */
  | { type: 'MARK_READ_BUTTON' }
  /** 문서등록대장 상세검색 패널이 닫혀 있으면 토글 버튼에 MAIN world 클릭 표지를 붙인다. */
  | { type: 'PREPARE_ADVANCED_TOGGLE' }
  /** 문서등록대장 상세검색 영역을 열고 조건을 입력한 뒤 검색 버튼을 누른다(`/검색`). */
  | { type: 'EXECUTE_ADVANCED_SEARCH'; criteria: AdvancedSearchCriteria }
  /** 이 프레임에 문서등록대장 상세검색 UI(폼 또는 '상세검색' 버튼)가 있는지 확인한다. */
  | { type: 'PROBE_LEDGER_SCREEN' }
  /** 온나라 메뉴에서 문서등록대장으로 이동하기 위해 해당 단계의 메뉴 항목을 누른다. */
  | { type: 'CLICK_LEDGER_MENU'; phase: 'ledger' | 'group' | 'approval' }
) & { control: RequestControl };

export type ContentToSW =
  | { type: 'PREPARED'; token: string; label?: string }
  /** pdf: 이 프레임이 PDF 뷰어로 보여 준 본문 원본. 서비스 워커가 글자로 바꿔 payload에 합치고 패널에는 넘기지 않는다. */
  | { type: 'EXTRACTED'; payload: ExtractedPage; pdf?: PdfSource[] }
  | { type: 'BODY_PDF'; pdf: PdfSource | null }
  /** target: 실제로 누른 요소 설명. 열기에 반응이 없을 때 원인을 알리는 데 쓴다. */
  | { type: 'OPENING_DOCUMENT'; title: string; target?: string }
  | { type: 'BODY_VIEW_OPENING'; clicked: boolean; target?: string }
  | { type: 'RELATED_DOCUMENT_SOURCES'; sources: RelatedDocumentSources }
  | { type: 'DOCUMENT_LOCATED'; location: DocumentListLocation }
  | { type: 'INBOX_LOCATED'; location: DocumentListLocation; listName: string }
  | { type: 'INBOX_PAGE'; list: StructuredDocumentList; next: DocumentListLocation | null; total?: number | null }
  | { type: 'DOCUMENT_LIST_RESTORED'; restored: boolean }
  | { type: 'ATTACHMENTS_FOUND'; items: AttachmentItem[] }
  | { type: 'ATTACHMENT_CLICKED'; clicked: boolean }
  | { type: 'ATTACHMENT_MARKED'; marked: boolean }
  | { type: 'ATTACHMENT_READ'; name: string; text: string; pdf?: PdfSource; warning?: string }
  | { type: 'DIALOG_CHECKED'; message?: string | null }
  | { type: 'MARK_READ_PREPARED'; checked: string[]; missing: string[]; buttonMarked: boolean }
  | { type: 'READ_BUTTON_MARKED'; marked: boolean }
  | { type: 'ADVANCED_TOGGLE_PREPARED'; state: 'open' | 'marked' | 'missing' }
  | {
      type: 'ADVANCED_SEARCH_EXECUTED';
      submitted: boolean;
      applied: string[];
      missing: string[];
      unsupported: string[];
      effectiveDateRange: { from?: string; to?: string; isDefault: boolean };
      previousFingerprint: string;
      buttonDescription?: string;
      error?: string;
    }
  | { type: 'LEDGER_SCREEN_PROBED'; hasAdvancedSearch: boolean; listName?: string }
  | { type: 'LEDGER_MENU_CLICKED'; clicked: boolean; label?: string }
  | { type: 'ACTED'; result: ActionResult }
  | { type: 'FAILED'; error: AppError };

/* ── 타입 안전한 sendMessage 헬퍼 ──────────────────────── */

export async function sendToSW(msg: PanelToSW, signal?: AbortSignal, timeoutMs = 15_000): Promise<SWToPanel> {
  signal?.throwIfAborted();
  const guard = deadlineSignal(timeoutMs, signal);
  const control: RequestControl = {
    ...msg.control,
    id: randomId(),
    deadline: Date.now() + timeoutMs,
  };
  const cancel = () => {
    void chrome.runtime.sendMessage({ type: 'CANCEL_REQUEST', requestId: control.id }).catch(() => undefined);
  };
  guard.signal.addEventListener('abort', cancel, { once: true });
  try {
    return await abortable(chrome.runtime.sendMessage({ ...msg, control }), guard.signal) as SWToPanel;
  } finally {
    guard.signal.removeEventListener('abort', cancel);
    guard.dispose();
  }
}

export async function sendToContent(
  tabId: number,
  msg: SWToContent,
): Promise<ContentToSW> {
  return chrome.tabs.sendMessage(tabId, msg) as Promise<ContentToSW>;
}

/* ── URL 비교 ──────────────────────────────────────────── */

/**
 * 같은 문서인지 판정할 때 쓰는 정규화 형태.
 *
 * 해시(#)만 다른 것은 같은 문서로 본다 — 문서 내 이동일 뿐 내용이 바뀌지 않는다.
 * 반면 경로나 쿼리가 다르면 다른 글이다. 뉴스 사이트에서 기사 A와 B는
 * 호스트가 같아도 완전히 다른 내용이므로 반드시 구분해야 한다.
 */
export function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    u.hash = '';
    return u.href;
  } catch {
    return url;
  }
}

/** 두 URL이 같은 문서를 가리키는가. */
export function sameDocument(a: string, b: string): boolean {
  return normalizeUrl(a) === normalizeUrl(b);
}

/** content script를 주입할 수 없는 URL인지 판정. 시도 전에 거른다. */
export function isRestrictedUrl(url: string | undefined): boolean {
  if (!url) return true;
  return (
    url.startsWith('chrome://') ||
    url.startsWith('chrome-extension://') ||
    url.startsWith('edge://') ||
    url.startsWith('about:') ||
    url.startsWith('devtools://') ||
    url.startsWith('view-source:') ||
    url.startsWith('https://chromewebstore.google.com') ||
    url.startsWith('https://chrome.google.com/webstore')
  );
}
