import { isUserInitiatedEvent } from '@/lib/browser/guards';
/**
 * 본 화면 에디터 영역의 블록 지정(Selection) 플로팅 에디팅 툴바 (Bubble Menu).
 *
 * Shadow DOM 기반으로 렌더링되어 온나라 시스템 기존 CSS와 충돌하지 않으며,
 * 맞춤법 검사, 문장 다듬기(6대 모드), 개인정보 마스킹, 번호 매기기, Diff 미리보기 및 즉시 치환을 제공합니다.
 */

import {
  captureActiveSelection,
  captureWebHwpSelection,
  replaceSelectedText,
  calculateBubblePosition,
  type SelectionInfo,
  type SelectionInsertMode,
} from './selection-manager';
import {
  maskPrivacyInfo,
  autoNumberAdminDraft,
  transformTextWithAI,
  extractDocumentContext,
  type PolishMode,
  type TransformAction,
} from './bubble-transform';
import { copyDraftToClipboard } from './draft-format';
import { isSameSpellText } from './spell-guard';
import { computeTextDiff } from './text-diff';

export interface SelectionBubbleOptions {
  onSendToSidecar?: (text: string) => void;
  showToast?: (message: string) => void;
}

export interface SelectionBubbleController {
  element: HTMLElement;
  bindEvents(doc: Document): () => void;
  hide(): void;
  destroy(): void;
}

const MATERIAL_ICON_PATHS: Record<string, string> = {
  spellcheck: 'M12.45 16h2.09L9.43 3H7.57L2.46 16h2.09l1.12-3h5.64l1.14 3ZM6.41 11 8.5 5.43 10.59 11H6.41ZM21.59 5.58 16.5 10.67l-2.09-2.09L13 10l3.5 3.5L23 7l-1.41-1.42Z',
  auto_fix_high: 'm19 3 1.5 3.5L24 8l-3.5 1.5L19 13l-1.5-3.5L14 8l3.5-1.5L19 3ZM5 3l1.5 3.5L10 8l-3.5 1.5L5 13 3.5 9.5 0 8l3.5-1.5L5 3Zm12 11 1.5 3.5L22 19l-3.5 1.5L17 24l-1.5-3.5L12 19l3.5-1.5L17 14ZM3 17l6 6 9-9-6-6-9 9Zm6 3.17L5.83 17 12 10.83 15.17 14 9 20.17Z',
  lock: 'M18 8h-1V6a5 5 0 0 0-10 0v2H6a2 2 0 0 0-2 2v10a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V10a2 2 0 0 0-2-2ZM9 6a3 3 0 0 1 6 0v2H9V6Zm9 14H6V10h12v10Zm-6-2a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z',
  format_list_numbered: 'M3 4h2v1H4v1h1v1H3v1h3V3H3v1Zm0 6h1v1H3v1h1v1H3v1h3v-4H3v1Zm2 5H3v1h2v1H3v1h2v1H3v1h3v-5H3v1h2v1Zm4-11h12v2H9V4Zm0 6h12v2H9v-2Zm0 6h12v2H9v-2Z',
  chat: 'M20 2H4a2 2 0 0 0-2 2v18l4-4h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm0 14H5.17L4 17.17V4h16v12Z',
  close: 'M19 6.41 17.59 5 12 10.59 6.41 5 5 6.41 10.59 12 5 17.59 6.41 19 12 13.41 17.59 19 19 17.59 13.41 12 19 6.41Z',
  content_cut: 'M6.5 3a3.5 3.5 0 1 0 2.45 6L12 12l-3.05 3.05a3.5 3.5 0 1 0 1.41 1.41L12 14.83l6.5 6.5 1.41-1.41L9.91 9.91A3.5 3.5 0 0 0 6.5 3Zm0 5A1.5 1.5 0 1 1 8 6.5 1.5 1.5 0 0 1 6.5 8Zm0 13A1.5 1.5 0 1 1 8 19.5 1.5 1.5 0 0 1 6.5 21ZM12 12l2-2 6-6-1.41-1.41L12 9.17 10.83 10.3 12 12Z',
  article: 'M19 2H5a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2V4a2 2 0 0 0-2-2Zm0 18H5V4h14v16ZM7 7h10v2H7V7Zm0 4h10v2H7v-2Zm0 4h7v2H7v-2Z',
  account_balance: 'M12 3 2 8v2h20V8L12 3ZM4 12h2v7H4v-7Zm7 0h2v7h-2v-7Zm7 0h2v7h-2v-7ZM2 21h20v-2H2v2Z',
  checklist: 'M3 5h2v2H3V5Zm4 0h14v2H7V5ZM3 11h2v2H3v-2Zm4 0h14v2H7v-2Zm-4 6h2v2H3v-2Zm4 0h14v2H7v-2Z',
  translate: 'M12.87 15.07 10.33 12.56l.03-.03a17.52 17.52 0 0 0 3.71-6.53H17V4h-7V2H8v2H1v1.99h11.17a15.58 15.58 0 0 1-3 5.02 15.62 15.62 0 0 1-2.18-3.02H5a17.57 17.57 0 0 0 2.82 4.42L2.69 18.2 4.1 19.6 8.5 15.2l2.73 2.73.64-2.86ZM18.5 10h-2L12 22h2l1.12-3h4.75L21 22h2l-4.5-12Zm-2.13 7 1.13-3.02L18.63 17h-2.26Z',
  arrow_back: 'M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2Z',
  arrow_forward: 'M12 4l-1.41 1.41L16.17 11H4v2h12.17l-5.58 5.59L12 20l8-8-8-8Z',
  check: 'M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41L9 16.17Z',
};

function materialIcon(name: keyof typeof MATERIAL_ICON_PATHS, size = 16): string {
  return `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${MATERIAL_ICON_PATHS[name]}"/></svg>`;
}

export function createSelectionBubble(
  options: SelectionBubbleOptions = {}
): SelectionBubbleController {
  const wrapper = document.createElement('div');
  wrapper.className = 'saide-bubble-container';
  wrapper.style.display = 'none';
  wrapper.addEventListener('click', event => {
    if (!isUserInitiatedEvent(event)) event.stopImmediatePropagation();
  }, { capture: true });

  let currentSelection: SelectionInfo | null = null;
  let lastValidRect: DOMRect | null = null;
  let lastMousePos: { clientX: number; clientY: number } | null = null;
  let isDropdownOpen = false;
  let isLoading = false;
  let pendingResult: { original: string; transformed: string; actionTitle: string } | null = null;
  /** 적용할 것이 없는 안내 카드("맞춤법 오류가 없습니다")가 열려 있는지 */
  let isNoticeOpen = false;
  let abortController: AbortController | null = null;
  let isApplying = false;
  /** 타이핑할 때마다 올려, 예약됐거나 진행 중인 편집기 선택 읽기를 버린다 */
  let typingEpoch = 0;
  /** 한글 등 IME 조합 중인지 (compositionstart ~ compositionend) */
  let isComposingText = false;

  // 1. 내부 마크업 생성
  wrapper.innerHTML = `
    <style>
      .saide-bubble-container { pointer-events: auto; }
      .saide-bubble-wrapper {
        position: fixed;
        z-index: 2147483647;
        font-family: -apple-system, BlinkMacSystemFont, "Pretendard", "Malgun Gothic", sans-serif;
        font-size: 12px;
        line-height: 1.4;
        color: #1e293b;
        user-select: none;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        animation: saideBubbleFadeIn 0.15s ease-out;
      }

      /* 메인 툴바 바 */
      .saide-bubble-bar {
        display: flex;
        align-items: center;
        gap: 3px;
        background: #1e293b;
        color: #ffffff;
        padding: 5px 7px;
        border-radius: 9px;
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.35), 0 8px 10px -6px rgba(0, 0, 0, 0.25);
        border: 1px solid #334155;
        position: relative;
        overflow: hidden;
        box-sizing: border-box;
        max-width: 100%;
        transition: border-color 0.25s ease, box-shadow 0.25s ease;
      }

      /* AI 작업 중 툴바 옅은 애니메이션 */
      .saide-bubble-bar.is-ai-working {
        border-color: rgba(99, 102, 241, 0.65);
        box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.35), 0 0 16px rgba(99, 102, 241, 0.35);
        animation: saideAiBarPulse 2s ease-in-out infinite alternate;
      }

      /* AI 작업 중 툴바 하단 옅은 광채/쉬머 흐름 라인 */
      .saide-bubble-bar.is-ai-working::after {
        content: '';
        position: absolute;
        bottom: 0;
        left: -100%;
        width: 200%;
        height: 2px;
        background: linear-gradient(
          90deg,
          transparent 0%,
          rgba(96, 165, 250, 0.2) 20%,
          rgba(99, 102, 241, 0.85) 50%,
          rgba(168, 85, 247, 0.85) 80%,
          transparent 100%
        );
        animation: saideAiShimmerLine 1.8s ease-in-out infinite;
        pointer-events: none;
      }

      .saide-bubble-btn {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        background: transparent;
        color: #f1f5f9;
        border: none;
        padding: 5px 8px;
        border-radius: 6px;
        font-size: 11.5px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s ease, color 0.15s ease, opacity 0.2s ease;
        white-space: nowrap;
      }
      .saide-bubble-btn svg, .saide-dropdown-item svg, .saide-action-btn svg { flex: none; }
      .saide-bubble-btn:hover {
        background: #334155;
        color: #ffffff;
      }
      .saide-bubble-btn.active {
        background: #2563eb;
        color: #ffffff;
      }
      .saide-bubble-btn.is-ai-active {
        background: rgba(37, 99, 235, 0.4);
        color: #93c5fd;
      }
      .saide-bubble-btn.is-ai-active svg {
        animation: saideIconBreath 1.3s ease-in-out infinite alternate;
      }
      .saide-bubble-btn.is-busy {
        opacity: 0.45;
        cursor: not-allowed;
        pointer-events: none;
      }
      .saide-bubble-btn.close-btn {
        padding: 5px 6px;
        color: #94a3b8;
      }
      .saide-bubble-btn.close-btn:hover {
        color: #ffffff;
        background: #ef4444;
      }

      .saide-bubble-divider {
        width: 1px;
        height: 14px;
        background: #475569;
        margin: 0 2px;
      }

      /* 문장 다듬기 드롭다운 서브메뉴 */
      .saide-bubble-dropdown {
        position: absolute;
        top: calc(100% + 5px);
        left: 80px;
        background: #ffffff;
        color: #1e293b;
        border: 1px solid #cbd5e1;
        border-radius: 8px;
        box-shadow: 0 10px 20px rgba(0, 0, 0, 0.18);
        padding: 4px;
        display: flex;
        flex-direction: column;
        gap: 2px;
        min-width: 190px;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        z-index: 10;
        animation: saideBubbleFadeIn 0.12s ease-out;
      }
      .saide-bubble-dropdown.align-right {
        left: auto;
        right: 6px;
      }
      .saide-dropdown-item {
        display: flex;
        align-items: center;
        justify-content: space-between;
        padding: 6px 10px;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 500;
        color: #334155;
        cursor: pointer;
        border: none;
        background: transparent;
        text-align: left;
        width: 100%;
      }
      .saide-dropdown-item:hover {
        background: #eff6ff;
        color: #1d4ed8;
      }
      .saide-dropdown-item .desc {
        font-size: 10px;
        color: #64748b;
      }

      /* 프리뷰 및 Diff 카드 */
      .saide-preview-card {
        margin-top: 6px;
        background: #ffffff;
        color: #1e293b;
        border: 1px solid #cbd5e1;
        border-radius: 9px;
        box-shadow: 0 12px 28px rgba(0, 0, 0, 0.22);
        padding: 10px 12px;
        width: 440px;
        max-width: calc(100vw - 24px);
        box-sizing: border-box;
        animation: saideBubbleFadeIn 0.15s ease-out;
      }
      .saide-preview-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        margin-bottom: 8px;
        padding-bottom: 6px;
        border-bottom: 1px solid #f1f5f9;
      }
      .saide-preview-badge {
        font-size: 10.5px;
        font-weight: 700;
        color: #2563eb;
        background: #eff6ff;
        padding: 2px 7px;
        border-radius: 4px;
        border: 1px solid #dbeafe;
      }
      .saide-preview-body {
        max-height: 140px;
        overflow-y: auto;
        font-size: 11.5px;
        line-height: 1.6;
        color: #1e293b;
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 6px;
        padding: 8px;
        white-space: pre-wrap;
        user-select: text;
      }
      /* 맞춤법 검사에서 고친 곳 표시 */
      .saide-diff-added {
        background: #fde047;
        color: #713f12;
        font-weight: 700;
        border-radius: 3px;
        padding: 0 2px;
        box-shadow: 0 0 0 1px #eab308;
      }
      .saide-diff-legend {
        font-size: 10px;
        color: #64748b;
        margin-top: 4px;
      }
      .saide-preview-actions {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 6px;
        margin-top: 8px;
        flex-wrap: wrap;
      }
      .saide-preview-left-actions,
      .saide-preview-right-actions {
        display: inline-flex;
        align-items: center;
        gap: 4px;
      }
      .saide-action-btn {
        display: inline-flex;
        align-items: center;
        gap: 3px;
        padding: 5px 8px;
        border-radius: 5px;
        font-size: 11px;
        font-weight: 600;
        cursor: pointer;
        border: 1px solid transparent;
        transition: all 0.15s;
        white-space: nowrap;
      }
      .saide-action-btn.apply {
        background: #2563eb;
        color: #ffffff;
        border-color: #1d4ed8;
      }
      .saide-action-btn.apply:hover {
        background: #1d4ed8;
      }
      .saide-action-btn.insert-mode {
        background: #f1f5f9;
        border-color: #cbd5e1;
        color: #334155;
      }
      .saide-action-btn.insert-mode:hover {
        background: #e2e8f0;
        border-color: #94a3b8;
        color: #0f172a;
      }
      .saide-action-btn.copy {
        background: #ffffff;
        border-color: #cbd5e1;
        color: #334155;
      }
      .saide-action-btn.copy:hover {
        background: #f1f5f9;
      }
      .saide-action-btn.cancel {
        background: transparent;
        color: #64748b;
      }
      .saide-action-btn.cancel:hover {
        color: #0f172a;
      }

      /* 로딩 인디케이터 */
      .saide-loading-box {
        margin-top: 6px;
        background: #ffffff;
        border: 1px solid #cbd5e1;
        border-radius: 9px;
        padding: 9px 12px;
        box-shadow: 0 10px 22px rgba(0, 0, 0, 0.12), 0 0 12px rgba(99, 102, 241, 0.15);
        display: flex;
        align-items: center;
        gap: 10px;
        width: 360px;
        max-width: 90vw;
        position: relative;
        overflow: hidden;
        animation: saideBubbleFadeIn 0.15s ease-out;
      }
      .saide-loading-box::after {
        content: '';
        position: absolute;
        bottom: 0;
        left: -100%;
        width: 200%;
        height: 2px;
        background: linear-gradient(
          90deg,
          transparent 0%,
          rgba(59, 130, 246, 0.2) 20%,
          #3b82f6 50%,
          #8b5cf6 80%,
          transparent 100%
        );
        animation: saideAiShimmerLine 1.6s ease-in-out infinite;
      }
      .saide-spinner {
        width: 18px;
        height: 18px;
        border: 2px solid #e2e8f0;
        border-top-color: #2563eb;
        border-right-color: #818cf8;
        border-radius: 50%;
        flex: none;
        animation: saideSpin 0.75s linear infinite;
      }
      .saide-loading-text-wrap {
        flex: 1;
        min-width: 0;
        display: flex;
        flex-direction: column;
        gap: 2px;
      }
      .saide-loading-title {
        display: flex;
        align-items: center;
        gap: 6px;
        font-size: 11px;
        font-weight: 600;
        color: #1e293b;
      }
      .saide-loading-badge {
        font-size: 9.5px;
        font-weight: 700;
        color: #2563eb;
        background: #eff6ff;
        padding: 1px 6px;
        border-radius: 4px;
        border: 1px solid #dbeafe;
      }
      .saide-loading-sub {
        font-size: 10px;
        color: #64748b;
        font-weight: normal;
      }
      .saide-loading-detail {
        font-size: 11px;
        color: #475569;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .saide-loading-cancel-btn {
        flex: none;
        background: transparent;
        border: 1px solid #cbd5e1;
        color: #64748b;
        font-size: 11px;
        font-weight: 500;
        padding: 3px 8px;
        border-radius: 5px;
        cursor: pointer;
        transition: all 0.15s ease;
      }
      .saide-loading-cancel-btn:hover {
        background: #f1f5f9;
        color: #0f172a;
        border-color: #94a3b8;
      }

      @keyframes saideBubbleFadeIn {
        from { opacity: 0; transform: translateY(4px); }
        to { opacity: 1; transform: translateY(0); }
      }
      @keyframes saideSpin {
        to { transform: rotate(360deg); }
      }
      @keyframes saideAiBarPulse {
        0% {
          border-color: rgba(99, 102, 241, 0.45);
          box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.35), 0 0 8px rgba(99, 102, 241, 0.25);
        }
        100% {
          border-color: rgba(147, 197, 253, 0.8);
          box-shadow: 0 10px 25px -5px rgba(0, 0, 0, 0.35), 0 0 20px rgba(129, 140, 248, 0.5);
        }
      }
      @keyframes saideAiShimmerLine {
        0% { transform: translateX(0); }
        100% { transform: translateX(50%); }
      }
      @keyframes saideIconBreath {
        0% {
          transform: scale(1);
          filter: drop-shadow(0 0 1px rgba(147, 197, 253, 0.5));
          opacity: 0.85;
        }
        100% {
          transform: scale(1.18);
          filter: drop-shadow(0 0 5px rgba(96, 165, 250, 0.9));
          opacity: 1;
        }
      }
    </style>

    <div class="saide-bubble-wrapper" id="saideBubbleWrapper">
      <!-- 메인 툴바 -->
      <div class="saide-bubble-bar">
        <button type="button" class="saide-bubble-btn" id="btnSpellcheck" title="오탈자 및 띄어쓰기 교정">
          ${materialIcon('spellcheck')}
          <span>맞춤법 검사</span>
        </button>

        <button type="button" class="saide-bubble-btn" id="btnPolishMenu" title="공문서 어투, 개조식, 줄이기/늘리기 등">
          ${materialIcon('auto_fix_high')}
          <span>문장 다듬기 <span aria-hidden="true">▾</span></span>
        </button>

        <div class="saide-bubble-divider"></div>

        <button type="button" class="saide-bubble-btn" id="btnPrivacyMask" title="주민번호, 전화번호, 이메일 마스킹">
          ${materialIcon('lock')}
          <span>개인정보 마스킹</span>
        </button>

        <button type="button" class="saide-bubble-btn" id="btnAutoNumber" title="1. 가. (1) 계층별 번호 자동 부여">
          ${materialIcon('format_list_numbered')}
          <span>번호 매기기</span>
        </button>

        <button type="button" class="saide-bubble-btn" id="btnSendSidecar" title="sAIde 사이드카에 이 내용 질의">
          ${materialIcon('chat')}
          <span>sAIde 질의</span>
        </button>

        <button type="button" class="saide-bubble-btn close-btn" id="btnCloseBubble" title="닫기 (Esc)">
          ${materialIcon('close', 14)}
        </button>
      </div>

      <!-- 문장 다듬기 드롭다운 서브메뉴 -->
      <div class="saide-bubble-dropdown" id="dropdownPolish" style="display: none;">
        <button type="button" class="saide-dropdown-item" data-mode="shorten">
          <span>${materialIcon('content_cut', 14)} 간결하게</span>
          <span class="desc">내용 줄이기</span>
        </button>
        <button type="button" class="saide-dropdown-item" data-mode="expand">
          <span>${materialIcon('article', 14)} 풍부하게</span>
          <span class="desc">내용 늘리기</span>
        </button>
        <button type="button" class="saide-dropdown-item" data-mode="official">
          <span>${materialIcon('account_balance', 14)} 공문서 표준 어투</span>
          <span class="desc">~코자 함, ~바람</span>
        </button>
        <button type="button" class="saide-dropdown-item" data-mode="bullet">
          <span>${materialIcon('checklist', 14)} 개조식 변환</span>
          <span class="desc">- · 항목화</span>
        </button>
        <button type="button" class="saide-dropdown-item" data-mode="refine">
          <span>${materialIcon('translate', 14)} 쉬운 행정용어</span>
          <span class="desc">순화어 치환</span>
        </button>
        <button type="button" class="saide-dropdown-item" data-mode="courtesy">
          <span>${materialIcon('chat', 14)} 정중한 협조체</span>
          <span class="desc">대외 협조 공문</span>
        </button>
      </div>

      <!-- 로딩 인디케이터 -->
      <div class="saide-loading-box" id="bubbleLoading" style="display: none;">
        <div class="saide-spinner"></div>
        <div class="saide-loading-text-wrap">
          <div class="saide-loading-title">
            <span class="saide-loading-badge">AI 처리 중</span>
            <span class="saide-loading-sub" id="bubbleLoadingSub">잠시만 기다려 주세요</span>
          </div>
          <div class="saide-loading-detail" id="bubbleLoadingText">
            AI가 내용을 분석하고 있습니다...
          </div>
        </div>
        <button type="button" class="saide-loading-cancel-btn" id="btnLoadingCancel" title="작업 취소">취소</button>
      </div>

      <!-- 프리뷰 & Diff 카드 -->
      <div class="saide-preview-card" id="bubblePreview" style="display: none;">
        <div class="saide-preview-header">
          <span class="saide-preview-badge" id="previewBadge">맞춤법 검사 결과</span>
          <span id="previewHint" style="font-size: 10px; color: #64748b;">원하는 적용 방식을 선택하세요</span>
        </div>
        <div class="saide-preview-body" id="previewContent"></div>
        <div class="saide-diff-legend" id="previewLegend" style="display: none;"></div>
        <div class="saide-preview-actions">
          <div class="saide-preview-left-actions">
            <button type="button" class="saide-action-btn cancel" id="btnPreviewCancel">취소</button>
            <button type="button" class="saide-action-btn copy" id="btnPreviewCopy">${materialIcon('article', 13)} 복사</button>
          </div>
          <div class="saide-preview-right-actions" id="previewApplyActions">
            <button type="button" class="saide-action-btn insert-mode" id="btnPreviewInsertBefore" title="선택한 블럭 시작 부분에 추가">
              ${materialIcon('arrow_back', 13)} 앞에 삽입
            </button>
            <button type="button" class="saide-action-btn insert-mode" id="btnPreviewInsertAfter" title="선택한 블럭 끝 부분에 추가">
              ${materialIcon('arrow_forward', 13)} 뒤에 삽입
            </button>
            <button type="button" class="saide-action-btn apply" id="btnPreviewApply" title="선택한 블럭을 AI 결과물로 교체 (Enter)">
              ${materialIcon('check', 13)} 대체하기 (Enter)
            </button>
          </div>
        </div>
      </div>
    </div>
  `;

  // 엘리먼트 참조
  const bubbleWrapper = wrapper.querySelector<HTMLElement>('#saideBubbleWrapper')!;
  const bubbleBar = wrapper.querySelector<HTMLElement>('.saide-bubble-bar')!;
  const btnSpellcheck = wrapper.querySelector<HTMLButtonElement>('#btnSpellcheck')!;
  const btnPolishMenu = wrapper.querySelector<HTMLButtonElement>('#btnPolishMenu')!;
  const btnPrivacyMask = wrapper.querySelector<HTMLButtonElement>('#btnPrivacyMask')!;
  const btnAutoNumber = wrapper.querySelector<HTMLButtonElement>('#btnAutoNumber')!;
  const btnSendSidecar = wrapper.querySelector<HTMLButtonElement>('#btnSendSidecar')!;
  const btnCloseBubble = wrapper.querySelector<HTMLButtonElement>('#btnCloseBubble')!;

  const dropdownPolish = wrapper.querySelector<HTMLElement>('#dropdownPolish')!;
  const bubbleLoading = wrapper.querySelector<HTMLElement>('#bubbleLoading')!;
  const bubbleLoadingSub = wrapper.querySelector<HTMLElement>('#bubbleLoadingSub')!;
  const bubbleLoadingText = wrapper.querySelector<HTMLElement>('#bubbleLoadingText')!;
  const btnLoadingCancel = wrapper.querySelector<HTMLButtonElement>('#btnLoadingCancel')!;
  const bubblePreview = wrapper.querySelector<HTMLElement>('#bubblePreview')!;
  const previewBadge = wrapper.querySelector<HTMLElement>('#previewBadge')!;
  const previewContent = wrapper.querySelector<HTMLElement>('#previewContent')!;
  const previewLegend = wrapper.querySelector<HTMLElement>('#previewLegend')!;
  const previewHint = wrapper.querySelector<HTMLElement>('#previewHint')!;
  const previewApplyActions = wrapper.querySelector<HTMLElement>('#previewApplyActions')!;
  const btnPreviewApply = wrapper.querySelector<HTMLButtonElement>('#btnPreviewApply')!;
  const btnPreviewInsertBefore = wrapper.querySelector<HTMLButtonElement>('#btnPreviewInsertBefore')!;
  const btnPreviewInsertAfter = wrapper.querySelector<HTMLButtonElement>('#btnPreviewInsertAfter')!;
  const btnPreviewCopy = wrapper.querySelector<HTMLButtonElement>('#btnPreviewCopy')!;
  const btnPreviewCancel = wrapper.querySelector<HTMLButtonElement>('#btnPreviewCancel')!;

  // Shadow DOM의 버튼을 누를 때 편집기의 포커스와 선택 블럭을 빼앗지 않는다.
  // click은 그대로 전달되므로 메뉴와 프리뷰의 모든 동작은 유지된다.
  const preserveEditorSelection = (event: MouseEvent | PointerEvent) => {
    if (event.button === 0 && wrapper.style.display !== 'none') {
      event.preventDefault();
    }
  };
  wrapper.addEventListener('pointerdown', preserveEditorSelection, true);
  wrapper.addEventListener('mousedown', preserveEditorSelection, true);

  const DEFAULT_BUBBLE_WIDTH = 580;
  const DEFAULT_BUBBLE_HEIGHT = 44;

  /** 버블 메뉴 전체가 화면 경계(좌우 12px, 상하 10px)를 벗어나지 않도록 실제 DOM 크기 기반 정밀 클램프 */
  function clampBubbleToViewport(targetRect?: DOMRect) {
    const rect = targetRect || currentSelection?.clientRect || lastValidRect;
    if (!rect) return;

    // 현재 렌더링된 bubbleWrapper의 크기 측정 (display !== 'none'인 경우 실제 너비/높이 취득 가능)
    const bubbleRect = bubbleWrapper.getBoundingClientRect();
    const actualWidth = bubbleRect.width > 50 ? bubbleRect.width : DEFAULT_BUBBLE_WIDTH;
    const actualHeight = bubbleRect.height > 20 ? bubbleRect.height : DEFAULT_BUBBLE_HEIGHT;

    const pos = calculateBubblePosition(rect, actualWidth, actualHeight, 8);

    const winWidth = typeof window !== 'undefined' ? window.innerWidth : 1200;
    const winHeight = typeof window !== 'undefined' ? window.innerHeight : 800;

    let left = pos.left;
    let top = pos.top;

    // 좌우 12px 안전 여백 보장 (화면 가장자리 블럭 지정 시 우측/좌측 잘림 원천 차단)
    if (left + actualWidth > winWidth - 12) {
      left = Math.max(12, winWidth - actualWidth - 12);
    }
    if (left < 12) {
      left = 12;
    }

    // 상하 10px 안전 여백 보장
    if (top + actualHeight > winHeight - 10) {
      top = Math.max(10, winHeight - actualHeight - 10);
    }
    if (top < 10) {
      top = 10;
    }

    bubbleWrapper.style.top = `${Math.round(top)}px`;
    bubbleWrapper.style.left = `${Math.round(left)}px`;

    // 문장 다듬기 드롭다운이 화면 우측 경계를 벗어나는지 확인 후 우측 정렬 클래스 토글
    if (left + 80 + 200 > winWidth - 12) {
      dropdownPolish.classList.add('align-right');
    } else {
      dropdownPolish.classList.remove('align-right');
    }
  }

  function setDropdownOpen(open: boolean) {
    isDropdownOpen = open;
    dropdownPolish.style.display = open ? 'flex' : 'none';
    if (open) {
      btnPolishMenu.classList.add('active');
      clampBubbleToViewport();
    } else {
      btnPolishMenu.classList.remove('active');
    }
  }

  function setAiLoading(loading: boolean, text?: string, activeBtn?: HTMLElement | null, subTitle?: string) {
    isLoading = loading;
    if (loading) {
      isNoticeOpen = false;
      bubbleBar.classList.add('is-ai-working');
      if (activeBtn) {
        activeBtn.classList.add('is-ai-active');
      }
      // AI 작업 중 다른 메뉴 버튼 비활성화 (오작동/중복 클릭 방지)
      bubbleBar.querySelectorAll<HTMLButtonElement>('.saide-bubble-btn').forEach((b) => {
        if (b !== activeBtn && b !== btnCloseBubble) {
          b.classList.add('is-busy');
        }
      });
      bubblePreview.style.display = 'none';
      if (text) bubbleLoadingText.textContent = text;
      if (subTitle && bubbleLoadingSub) bubbleLoadingSub.textContent = subTitle;
      bubbleLoading.style.display = 'flex';
      clampBubbleToViewport();
    } else {
      bubbleBar.classList.remove('is-ai-working');
      bubbleBar.querySelectorAll<HTMLButtonElement>('.saide-bubble-btn').forEach((b) => {
        b.classList.remove('is-ai-active', 'is-busy');
      });
      bubbleLoading.style.display = 'none';
    }
  }

  function hidePreviewAndLoading() {
    setAiLoading(false);
    pendingResult = null;
    isNoticeOpen = false;
    isApplying = false;
    bubblePreview.style.display = 'none';
    if (abortController) {
      abortController.abort();
      abortController = null;
    }
  }

  function hide() {
    wrapper.style.display = 'none';
    setDropdownOpen(false);
    hidePreviewAndLoading();
    currentSelection = null;
  }

  function showAtSelection(selection: SelectionInfo) {
    currentSelection = selection;
    lastValidRect = selection.clientRect;
    hidePreviewAndLoading();
    setDropdownOpen(false);

    // 1단계: 기본 툴바 크기(580x44) 기준으로 1차 배치
    const estWidth = bubbleWrapper.offsetWidth > 50 ? bubbleWrapper.offsetWidth : DEFAULT_BUBBLE_WIDTH;
    const estHeight = bubbleWrapper.offsetHeight > 20 ? bubbleWrapper.offsetHeight : DEFAULT_BUBBLE_HEIGHT;
    const pos = calculateBubblePosition(selection.clientRect, estWidth, estHeight, 8);
    bubbleWrapper.style.top = `${pos.top}px`;
    bubbleWrapper.style.left = `${pos.left}px`;
    wrapper.style.display = 'block';

    // 2단계: DOM 렌더링 직후 실제 측정된 크기를 반영하여 뷰포트 내 완벽 피팅 (1px도 잘리지 않도록 보정)
    clampBubbleToViewport(selection.clientRect);

    // 3단계: 프레임 틱에서 추가 보정
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (wrapper.style.display !== 'none') {
          clampBubbleToViewport(selection.clientRect);
        }
      });
    }
  }

  function showPreview(actionTitle: string, transformedText: string, highlightAgainst?: string) {
    if (!currentSelection) return;
    setAiLoading(false);

    const safeText = transformedText?.trim() || '(변환 결과가 비어 있습니다)';

    pendingResult = {
      original: currentSelection.text,
      transformed: safeText,
      actionTitle,
    };

    openPreviewCard(actionTitle, safeText, false, highlightAgainst);
  }

  /** 고친 곳이 없을 때: 적용·복사할 것 없이 안내만 보여 준다. */
  function showNoSpellingError() {
    if (!currentSelection) return;
    setAiLoading(false);
    pendingResult = null;
    openPreviewCard('✓ 맞춤법 검사 결과', '맞춤법 오류가 없습니다.', true);
  }

  /** 고친 결과를 보여 줄 때 원문과 달라진 말을 노란색으로 표시한다. 본문 글자는 결과 그대로 두고, 바뀌기 전 말은 마우스를 올리면 보인다. */
  function renderHighlightedPreview(original: string, fixed: string): number {
    previewContent.textContent = '';
    const doc = previewContent.ownerDocument;
    const parts = computeTextDiff(original, fixed);
    let changes = 0;
    parts.forEach((part, index) => {
      if (part.type === 'removed') return;
      if (part.type === 'unchanged' || part.value.trim() === '') {
        previewContent.appendChild(doc.createTextNode(part.value));
        return;
      }
      const span = doc.createElement('span');
      span.className = 'saide-diff-added';
      span.textContent = part.value;
      const before = parts[index - 1];
      if (before?.type === 'removed') span.title = `원래: ${before.value}`;
      previewContent.appendChild(span);
      changes++;
    });
    return changes;
  }

  function openPreviewCard(title: string, body: string, noticeOnly: boolean, highlightAgainst?: string) {
    isNoticeOpen = noticeOnly;
    previewBadge.textContent = title;
    previewLegend.style.display = 'none';
    if (highlightAgainst !== undefined && !noticeOnly) {
      const changes = renderHighlightedPreview(highlightAgainst, body);
      previewLegend.textContent = `고친 곳 ${changes}군데 · 노란색으로 표시한 말이 고친 부분입니다(올려 보면 원래 말)`;
      previewLegend.style.display = changes > 0 ? '' : 'none';
    } else {
      previewContent.textContent = body;
    }
    previewHint.style.display = noticeOnly ? 'none' : '';
    previewApplyActions.style.display = noticeOnly ? 'none' : '';
    btnPreviewCopy.style.display = noticeOnly ? 'none' : '';
    btnPreviewCancel.textContent = noticeOnly ? '닫기' : '취소';
    bubblePreview.style.display = 'block';

    clampBubbleToViewport();
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        if (wrapper.style.display !== 'none') {
          clampBubbleToViewport();
        }
      });
    }
  }

  async function applyPendingResult(mode: SelectionInsertMode = 'replace') {
    if (isApplying) return;
    if (!currentSelection || !pendingResult) return;

    isApplying = true;
    try {
      const textToInsert = pendingResult.transformed;
      const targetSelection = currentSelection;
      const res = await replaceSelectedText(targetSelection, textToInsert, mode);

      if (options.showToast) {
        options.showToast(res.message || '본문에 반영되었습니다.');
      }
      if (res.success) hide();
    } catch (err: any) {
      if (options.showToast) {
        options.showToast(`적용 실패: ${err.message || '오류 발생'}`);
      }
    } finally {
      isApplying = false;
    }
  }

  // 1. 맞춤법 검사 클릭
  btnSpellcheck.addEventListener('click', async (e) => {
    e.stopPropagation();
    setDropdownOpen(false);
    if (!currentSelection || isLoading) return;

    abortController = new AbortController();
    setAiLoading(
      true,
      'AI가 맞춤법과 띄어쓰기를 정밀 교정 중입니다...',
      btnSpellcheck,
      '맞춤법 검사'
    );

    try {
      const docContext = currentSelection.ownerDoc ? extractDocumentContext(currentSelection.ownerDoc) : undefined;
      const original = currentSelection.text;
      const fixed = await transformTextWithAI('spellcheck', original, abortController.signal, docContext);
      if (isSameSpellText(original, fixed)) showNoSpellingError();
      else showPreview('✓ 맞춤법 검사 결과', fixed, original);
    } catch (err: any) {
      if (err.name === 'AbortError') return;
      showPreview('오류 발생', `교정 실패: ${err.message}`);
    } finally {
      setAiLoading(false);
    }
  });

  // 2. 문장 다듬기 메뉴 토글
  btnPolishMenu.addEventListener('click', (e) => {
    e.stopPropagation();
    if (isLoading) return;
    setDropdownOpen(!isDropdownOpen);
  });

  // 문장 다듬기 하위 모드 클릭
  dropdownPolish.querySelectorAll<HTMLButtonElement>('.saide-dropdown-item').forEach((item) => {
    item.addEventListener('click', async (e) => {
      e.stopPropagation();
      setDropdownOpen(false);
      if (!currentSelection || isLoading) return;

      const mode = item.getAttribute('data-mode') as PolishMode;
      const titleMap: Record<PolishMode, string> = {
        shorten: '내용 줄이기 결과',
        expand: '내용 늘리기 결과',
        official: '공문서 표준 어투 결과',
        bullet: '개조식 변환 결과',
        refine: '행정용어 순화 결과',
        courtesy: '정중한 협조체 결과',
      };
      const modeLabel = item.querySelector('span')?.textContent?.trim() || '문장 다듬기';
      const descLabel = item.querySelector('.desc')?.textContent?.trim() || '';

      abortController = new AbortController();
      setAiLoading(
        true,
        `AI가 [${modeLabel}${descLabel ? ' · ' + descLabel : ''}] 변환 중입니다...`,
        btnPolishMenu,
        titleMap[mode] || '문장 다듬기'
      );

      try {
        const docContext = currentSelection.ownerDoc ? extractDocumentContext(currentSelection.ownerDoc) : undefined;
        const polished = await transformTextWithAI(mode, currentSelection.text, abortController.signal, docContext);
        showPreview(titleMap[mode] || '문장 다듬기 결과', polished);
      } catch (err: any) {
        if (err.name === 'AbortError') return;
        showPreview('오류 발생', `다듬기 실패: ${err.message}`);
      } finally {
        setAiLoading(false);
      }
    });
  });

  // 로딩 취소 버튼 클릭
  btnLoadingCancel.addEventListener('click', (e) => {
    e.stopPropagation();
    hidePreviewAndLoading();
    if (options.showToast) {
      options.showToast('AI 작업이 취소되었습니다.');
    }
  });

  // 3. 개인정보 마스킹 클릭 (로컬 즉시 실행)
  btnPrivacyMask.addEventListener('click', (e) => {
    e.stopPropagation();
    setDropdownOpen(false);
    if (!currentSelection) return;

    const res = maskPrivacyInfo(currentSelection.text);
    if (res.count === 0) {
      if (options.showToast) {
        options.showToast('감지된 개인정보(주민번호/연락처/계좌/이메일)가 없습니다.');
      }
      return;
    }

    const typeStr = res.types.join(', ');
    showPreview(`개인정보 마스킹 (${res.count}건: ${typeStr})`, res.text);
  });

  // 4. 번호 매기기 클릭 (로컬 즉시 실행)
  btnAutoNumber.addEventListener('click', (e) => {
    e.stopPropagation();
    setDropdownOpen(false);
    if (!currentSelection) return;

    const numbered = autoNumberAdminDraft(currentSelection.text);
    showPreview('공문서 번호 매기기 결과', numbered);
  });

  // 5. sAIde 질의 클릭
  btnSendSidecar.addEventListener('click', (e) => {
    e.stopPropagation();
    if (currentSelection && options.onSendToSidecar) {
      options.onSendToSidecar(currentSelection.text);
      hide();
    }
  });

  // 6. 닫기 버튼
  btnCloseBubble.addEventListener('click', (e) => {
    e.stopPropagation();
    hide();
  });

  // 프리뷰 액션 버튼들
  btnPreviewApply.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyPendingResult('replace');
  });

  btnPreviewInsertBefore.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyPendingResult('insert-before');
  });

  btnPreviewInsertAfter.addEventListener('click', (e) => {
    e.preventDefault();
    e.stopPropagation();
    applyPendingResult('insert-after');
  });

  btnPreviewCopy.addEventListener('click', async (e) => {
    e.stopPropagation();
    if (!pendingResult) return;
    const ok = await copyDraftToClipboard(pendingResult.transformed);
    if (ok) {
      if (options.showToast) options.showToast('클립보드에 복사되었습니다.');
    } else {
      if (options.showToast) options.showToast('복사에 실패했습니다.');
    }
  });

  btnPreviewCancel.addEventListener('click', (e) => {
    e.stopPropagation();
    hidePreviewAndLoading();
  });

  // 7. 문서 이벤트 바인딩 함수
  function bindEvents(doc: Document): () => void {
    let timer: any = null;
    // ★ 편집기 선택 읽기(HwpCtrl GetTextFile)는 조합 중인 글자를 확정시켜 "옌"이 "예ㄴ"이 된다.
    //   그래서 블럭을 지정할 수 있는 조작이 있었을 때만 읽는다. 값은 그 조작 시점의 typingEpoch다.
    let gestureEpoch = -1;
    let keyboardSelecting = false;
    let blockMode = false; // 한글의 F3·F5 블록 지정: 이때는 Shift 없는 화살표도 블럭을 넓힌다

    const MODIFIER_KEYS = new Set(['Alt', 'Control', 'Shift', 'Meta', 'AltGraph', 'CapsLock', 'Tab']);
    const NAV_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
    const isImeKey = (e: KeyboardEvent) => e.isComposing || e.keyCode === 229;

    const isInsideBubble = (e: Event) => {
      const path = typeof e.composedPath === 'function' ? e.composedPath() : [];
      const target = e.target as Node | null;
      return Boolean(target?.nodeType && wrapper.contains(target))
        || path.includes(wrapper)
        || path.some((item: any) => Boolean(item?.nodeType && wrapper.contains(item as Node)));
    };

    const recordPointerCoords = (e: MouseEvent | PointerEvent) => {
      if (typeof e.clientX === 'number' && typeof e.clientY === 'number' && (e.clientX > 0 || e.clientY > 0)) {
        lastMousePos = { clientX: e.clientX, clientY: e.clientY };
      }
    };

    const handleSelectionChange = (e?: Event) => {
      if (isLoading) return; // 로딩 중에는 선택 변경으로 닫히지 않음
      // IME 조합 중에는 아무것도 하지 않는다. 조합 중의 Shift(ㅖ, ㅆ) 떼기도 여기서 걸러진다.
      if (isComposingText || (e?.type === 'keyup' && isImeKey(e as KeyboardEvent))) return;

      // 1. 키보드 액션인 경우:
      // Alt, Control, Shift 등 수식키를 단독으로 누르거나 뗐을 때:
      // 이미 버블이 떠 있고 선택 텍스트가 유효하다면 위치 재계산/화면 중앙 점프를 방지하고 상태를 완벽 유지!
      if (e && e.type === 'keyup') {
        const keyEvt = e as KeyboardEvent;
        if (MODIFIER_KEYS.has(keyEvt.key) && wrapper.style.display !== 'none' && currentSelection) {
          return;
        }
      }

      // 2. 마우스 좌표 계속 추적 (드래그 끝점 및 클릭 위치 보존)
      if (e instanceof MouseEvent) {
        recordPointerCoords(e);
      }

      // 버블 메뉴 내부 클릭(문장 다듬기 드롭다운 등)이면 선택 변경 처리 건너뜀
      if (e && isInsideBubble(e)) return;

      // 드롭다운이 열려 있거나 프리뷰/로딩 UI가 활성 중이면 닫지 않음
      if (isDropdownOpen || pendingResult || isNoticeOpen) return;

      if (e?.type === 'mouseup' || e?.type === 'pointerup' || (e?.type === 'keyup' && keyboardSelecting)) {
        gestureEpoch = typingEpoch;
      }

      if (timer) clearTimeout(timer);

      timer = setTimeout(async () => {
        const readEditor = gestureEpoch === typingEpoch;
        gestureEpoch = -1;
        if (isComposingText) return;
        // 이미 툴바 내부를 조작 중이면 무시
        const shadowRoot = wrapper.getRootNode() as ShadowRoot;
        if (wrapper.contains(doc.activeElement) || shadowRoot.activeElement === wrapper || (shadowRoot.activeElement && wrapper.contains(shadowRoot.activeElement))) return;

        // 드롭다운/프리뷰가 타이머 대기 중에 열렸을 수 있으므로 재확인
        if (isDropdownOpen || pendingResult || isNoticeOpen || isLoading) return;

        let targetEl: HTMLElement | null = null;
        if (e?.target && (e.target as any).nodeType === 1) {
          targetEl = e.target as HTMLElement;
        } else if (doc.activeElement && (doc.activeElement as any).nodeType === 1) {
          targetEl = doc.activeElement as HTMLElement;
        }
        let sel = captureActiveSelection(doc, targetEl);

        // DOM 선택이 없고 본문작성 에디터(WebHWP) 환경이면 WebHWP 비동기 선택 조회
        if (!sel && readEditor) {
          const mouseEvent = (e instanceof MouseEvent) ? e : undefined;
          const mouseCoords = mouseEvent
            ? { clientX: mouseEvent.clientX, clientY: mouseEvent.clientY }
            : (lastMousePos || undefined);

          const epoch = typingEpoch;
          sel = await captureWebHwpSelection(
            doc,
            mouseCoords,
            targetEl,
            lastValidRect,
            () => epoch !== typingEpoch
          );
          if (epoch !== typingEpoch) return;
        }

        if (sel) {
          // 이미 같은 텍스트와 같은 위치에 열려 있다면 불필요한 위치 재계산/깜빡임 방지
          if (
            wrapper.style.display !== 'none' &&
            currentSelection &&
            currentSelection.text === sel.text &&
            Math.abs(currentSelection.clientRect.left - sel.clientRect.left) < 5 &&
            Math.abs(currentSelection.clientRect.top - sel.clientRect.top) < 5
          ) {
            return;
          }
          showAtSelection(sel);
        } else {
          // 편집기에서 읽어 띄운 메뉴는 DOM 선택이 없는 것이 정상이다. 블럭 지정 조작이 아니면 닫지 않는다.
          if (!readEditor && wrapper.style.display !== 'none' && currentSelection
            && !currentSelection.domRange && !currentSelection.inputRange) return;
          // 프리뷰가 열려있지 않은 상태면 닫기
          if (!pendingResult && !isNoticeOpen && !isLoading) {
            hide();
          }
        }
      }, 150);
    };

    const handlePointerDown = (e: MouseEvent | PointerEvent) => {
      recordPointerCoords(e);
      if (isInsideBubble(e)) return;

      // 클릭하면 조합은 끝난다. compositionend를 놓쳤어도 여기서 풀린다.
      isComposingText = false;
      keyboardSelecting = false;
      blockMode = false;

      // 바깥 클릭 시 닫기
      if (wrapper.style.display !== 'none' && !isLoading) {
        hide();
      }
    };

    const handleCompositionStart = () => {
      isComposingText = true;
      typingEpoch += 1;
      if (timer) clearTimeout(timer);
    };
    const handleCompositionEnd = () => {
      isComposingText = false;
    };

    /** 키 입력이 블럭 지정인지, 타이핑·커서 이동인지 가른다. */
    const trackKeydown = (e: KeyboardEvent) => {
      if (isInsideBubble(e)) return;
      const ime = isImeKey(e);
      if (!ime) isComposingText = false;
      if (MODIFIER_KEYS.has(e.key) && e.key !== 'Tab') return;

      const command = (e.ctrlKey || e.metaKey) && !e.altKey;
      const blockKey = e.key === 'F3' || e.key === 'F5';
      if (!ime && (blockKey || (command && e.code === 'KeyA') || ((e.shiftKey || blockMode) && NAV_KEYS.has(e.key)))) {
        keyboardSelecting = true;
        if (blockKey) blockMode = true;
        return;
      }

      const plain = !e.ctrlKey && !e.metaKey && !e.altKey;
      const edits = ime
        || (plain && (e.key.length === 1 || ['Backspace', 'Delete', 'Enter', 'Tab'].includes(e.key)))
        || (command && ['KeyV', 'KeyX', 'KeyY', 'KeyZ'].includes(e.code));
      if (!edits && !NAV_KEYS.has(e.key) && e.key !== 'Escape') return;

      typingEpoch += 1;
      keyboardSelecting = false;
      blockMode = false;
      // 블럭이 바뀌거나 풀리므로 도구 모음을 닫는다. 결과 카드·메뉴가 열려 있으면 그대로 둔다.
      // Esc는 handleKeydown이 편집기로 넘기지 않고 직접 닫는다.
      if (e.key !== 'Escape' && wrapper.style.display !== 'none' && !isDropdownOpen && !pendingResult && !isNoticeOpen && !isLoading) {
        hide();
      }
    };

    const handleKeydown = (e: KeyboardEvent) => {
      trackKeydown(e);
      if (wrapper.style.display === 'none' || isImeKey(e)) return;

      if (e.key === 'Escape') {
        e.preventDefault();
        hide();
      } else if (e.key === 'Enter' && pendingResult && !isApplying && isUserInitiatedEvent(e)) {
        // 프리뷰 상태에서 Enter를 누르면 기본 '대체하기' 수행 (중복 전파 차단)
        e.preventDefault();
        e.stopPropagation();
        applyPendingResult('replace');
      } else if (e.key === 'Enter' && isNoticeOpen && isUserInitiatedEvent(e)) {
        // 선택 블럭이 남아 있어 Enter가 편집기로 넘어가면 문장이 지워진다. 막고 안내만 닫는다.
        e.preventDefault();
        e.stopPropagation();
        hidePreviewAndLoading();
      }
    };

    const handleResize = () => {
      if (wrapper.style.display !== 'none') {
        clampBubbleToViewport();
      }
    };

    const win = doc.defaultView || (typeof window !== 'undefined' ? window : null);

    // 한컴 웹기안기(Canvas)의 stopPropagation에 가로채이지 않도록 capture 단계에서 감지
    doc.addEventListener('selectionchange', handleSelectionChange, true);
    doc.addEventListener('mouseup', handleSelectionChange, true);
    doc.addEventListener('pointerup', handleSelectionChange, true);
    doc.addEventListener('mousemove', recordPointerCoords, { capture: true, passive: true });
    doc.addEventListener('pointermove', recordPointerCoords, { capture: true, passive: true });
    doc.addEventListener('keyup', handleSelectionChange, true);
    doc.addEventListener('mousedown', handlePointerDown, true);
    doc.addEventListener('pointerdown', handlePointerDown, true);
    doc.addEventListener('keydown', handleKeydown, true);
    doc.addEventListener('compositionstart', handleCompositionStart, true);
    doc.addEventListener('compositionend', handleCompositionEnd, true);

    if (win) {
      win.addEventListener('resize', handleResize, { passive: true });
      if ((win as any) !== doc) {
        win.addEventListener('mouseup', handleSelectionChange, true);
        win.addEventListener('pointerup', handleSelectionChange, true);
        win.addEventListener('mousemove', recordPointerCoords, { capture: true, passive: true });
        win.addEventListener('pointermove', recordPointerCoords, { capture: true, passive: true });
      }
    }

    return () => {
      doc.removeEventListener('selectionchange', handleSelectionChange, true);
      doc.removeEventListener('mouseup', handleSelectionChange, true);
      doc.removeEventListener('pointerup', handleSelectionChange, true);
      doc.removeEventListener('mousemove', recordPointerCoords, true);
      doc.removeEventListener('pointermove', recordPointerCoords, true);
      doc.removeEventListener('keyup', handleSelectionChange, true);
      doc.removeEventListener('mousedown', handlePointerDown, true);
      doc.removeEventListener('pointerdown', handlePointerDown, true);
      doc.removeEventListener('keydown', handleKeydown, true);
      doc.removeEventListener('compositionstart', handleCompositionStart, true);
      doc.removeEventListener('compositionend', handleCompositionEnd, true);
      if (timer) clearTimeout(timer);

      if (win) {
        win.removeEventListener('resize', handleResize);
        if ((win as any) !== doc) {
          win.removeEventListener('mouseup', handleSelectionChange, true);
          win.removeEventListener('pointerup', handleSelectionChange, true);
          win.removeEventListener('mousemove', recordPointerCoords, true);
          win.removeEventListener('pointermove', recordPointerCoords, true);
        }
      }
    };
  }

  return {
    element: wrapper,
    bindEvents,
    hide,
    destroy: () => {
      hide();
      wrapper.remove();
    },
  };
}
