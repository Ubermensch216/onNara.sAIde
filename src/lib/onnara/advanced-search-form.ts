/**
 * 온나라 `문서대장 > 문서등록대장 > 상세검색` 폼 자동 조작 모듈.
 *
 * ★ 한 행(tr)에 `<th>라벨1</th><td>컨트롤1</td><th>라벨2</th><td>컨트롤2</td>`처럼
 *   2쌍이 나란히 놓이는 온나라 상세검색 표 구조를 정확히 스코핑해 처리한다.
 * ★ 체크박스 그룹은 부분 문자열 충돌(`대내` vs `대내외`, `발송` vs `발송대기`·`발송안함`,
 *   `일반문서` vs `일반문서 접수`)을 막기 위해 정규화 정확 일치(`===`)를 최우선으로 쓴다.
 * ★ 사용자가 보고일자를 지정하지 않으면 화면 기본 기간을 유지하고 실제 적용된 날짜를 읽어 돌려준다.
 */

import type { AdvancedSearchCriteria } from './search-intent';

export interface EffectiveDateRange {
  from?: string;
  to?: string;
  isDefault: boolean;
}

export interface AdvancedSearchExecutionResult {
  submitted: boolean;
  applied: string[];
  missing: string[];
  unsupported: string[];
  effectiveDateRange: EffectiveDateRange;
  buttonDescription?: string;
  error?: string;
}

function normalizeText(value: string | null | undefined): string {
  return (value ?? '')
    .toLowerCase()
    .replace(/[\s()（）[\]{}·:：*~〜\-_.\/,]/g, '')
    .trim();
}

function isVisible(el: Element | null | undefined): el is HTMLElement {
  if (!el) return false;
  const view = el.ownerDocument?.defaultView;
  let cur: Element | null = el;
  while (cur && cur.nodeType === Node.ELEMENT_NODE) {
    const htmlEl = cur as HTMLElement;
    if (htmlEl.hidden || cur.getAttribute('aria-hidden') === 'true') return false;
    if (htmlEl.style?.display === 'none' || htmlEl.style?.visibility === 'hidden') return false;
    const computed = view?.getComputedStyle?.(htmlEl);
    if (computed && (computed.display === 'none' || computed.visibility === 'hidden')) return false;
    cur = cur.parentElement;
  }
  return true;
}

/** 상세검색 고유 행 라벨. 이 중 2개 이상이 보이면 상세검색 패널이 열린 상태로 판정한다. */
const ADVANCED_ANCHOR_LABELS = [
  '보고경로내사용자',
  '공개여부',
  '단위과제카드',
  '시행구분',
  '분리등록여부',
  '생산등록번호',
  '이미지검색',
  '등록구분',
  '특수기록물',
];

function collectHeaderPairs(container: ParentNode): Array<{ label: string; rawLabel: string; cell: HTMLElement }> {
  const pairs: Array<{ label: string; rawLabel: string; cell: HTMLElement }> = [];
  const rows = [...container.querySelectorAll('tr')];
  for (const row of rows) {
    if (!isVisible(row)) continue;
    const cells = [...row.children].filter(
      (el): el is HTMLElement => el.tagName === 'TH' || el.tagName === 'TD',
    );
    for (let i = 0; i < cells.length; i++) {
      const current = cells[i]!;
      if (current.tagName !== 'TH') continue;
      const next = cells[i + 1];
      if (!next || next.tagName !== 'TD') continue;
      const rawLabel = (current.textContent ?? '').replace(/\s+/g, ' ').trim();
      const label = normalizeText(rawLabel);
      if (label) pairs.push({ label, rawLabel, cell: next });
    }
  }
  return pairs;
}

/** 상세검색 표 컨테이너를 찾는다. 기본 검색바나 문서 목록 표와 구분된다. */
export function findAdvancedSearchContainer(root: ParentNode = document): HTMLElement | null {
  let best: { el: HTMLElement; score: number } | null = null;
  for (const table of root.querySelectorAll<HTMLElement>('table')) {
    if (!isVisible(table)) continue;
    const pairs = collectHeaderPairs(table);
    if (!pairs.length) continue;
    const score = pairs.filter(pair => ADVANCED_ANCHOR_LABELS.some(anchor => pair.label.includes(anchor))).length;
    if (score >= 2 && (!best || score > best.score)) {
      best = { el: table, score };
    }
  }
  return best?.el ?? null;
}

export function isAdvancedSearchOpen(root: ParentNode = document): boolean {
  return findAdvancedSearchContainer(root) !== null;
}

/** 현재 프레임에 문서등록대장 상세검색 UI(펼쳐진 폼 또는 '상세검색' 버튼)가 있는가. */
export function hasAdvancedSearchUi(root: ParentNode = document): boolean {
  return isAdvancedSearchOpen(root) || findAdvancedSearchToggleButton(root) !== null;
}

export type LedgerMenuPhase = 'ledger' | 'group' | 'approval';

/**
 * 온나라 메뉴 트리에서 `문서등록대장`으로 이동하기 위한 클릭 대상을 찾는다.
 *
 * - `ledger`: 좌측 메뉴의 '문서등록대장' (또는 '기록물등록대장')
 * - `group`: 접혀 있을 수 있는 상위 메뉴 '문서대장'
 * - `approval`: 다른 최상위 탭(나의업무/메모보고)에 있을 때 전자문서/결재 영역으로 이동하는 상단 메뉴
 */
export function findLedgerMenuTarget(
  phase: LedgerMenuPhase,
  root: ParentNode = document,
): HTMLElement | null {
  const wantedByPhase: Record<LedgerMenuPhase, string[]> = {
    ledger: ['문서등록대장', '기록물등록대장'],
    group: ['문서대장'],
    approval: ['결재', '전자문서', '전자결재'],
  };
  const wanted = wantedByPhase[phase].map(normalizeText);

  const candidates = [
    ...root.querySelectorAll<HTMLElement>(
      'a, button, [role="menuitem"], [role="treeitem"], [role="tab"], [onclick], li, dt, dd, span, div',
    ),
  ];

  const scored: Array<{ el: HTMLElement; score: number }> = [];
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    if (el.matches(':disabled, [aria-disabled="true"]')) continue;
    // 본문 영역이나 큰 컨테이너를 메뉴로 오인하지 않도록 짧은 라벨의 말단/준말단 요소만 본다.
    if (el.closest('table')) continue;
    const raw = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
    if (!raw || raw.length > 30) continue;
    const norm = normalizeText(raw);
    if (!wanted.includes(norm)) continue;

    // 자식 중에 같은 글자를 가진 더 구체적인 클릭 요소(a/button)가 있으면 바깥 래퍼는 건너뛴다.
    const innerClickable = el.querySelector<HTMLElement>('a, button, [onclick]');
    if (innerClickable && innerClickable !== el && normalizeText(innerClickable.textContent) === norm) {
      continue;
    }

    let score = 0;
    if (el.matches('a, button, [role="menuitem"], [role="treeitem"], [role="tab"]')) score += 10;
    if (el.hasAttribute('onclick') || el.getAttribute('href')) score += 6;
    if (el.closest('nav, aside, [class*="menu" i], [id*="menu" i], [class*="lnb" i], [id*="lnb" i], [class*="gnb" i], [id*="gnb" i], [class*="left" i], [id*="left" i], [class*="tree" i]')) {
      score += 8;
    }
    // 화면 제목(h1~h4)은 메뉴가 아니다.
    if (/^H[1-4]$/.test(el.tagName)) continue;
    // 이미 클릭 가능한 요소거나 메뉴 영역 안에 있으면 후보로 채택한다.
    if (score > 0 || el.matches('li, dt, dd, span, div')) {
      scored.push({ el, score: score + (el.children.length === 0 ? 3 : 0) });
    }
  }

  scored.sort((a, b) => b.score - a.score);
  return scored[0]?.el ?? null;
}

/** '상세검색' 토글 버튼을 찾는다. */
export function findAdvancedSearchToggleButton(root: ParentNode = document): HTMLElement | null {
  const candidates = [...root.querySelectorAll<HTMLElement>('button, a, input[type="button"], input[type="submit"], span[onclick], [role="button"]')];
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    if (el.matches(':disabled, [aria-disabled="true"]')) continue;
    const text = normalizeText(
      el.textContent
      || el.getAttribute('value')
      || el.getAttribute('title')
      || el.getAttribute('aria-label'),
    );
    if (text === '상세검색' || text === '상세검색열기' || text === '상세검색펼치기' || text === '상세조회') {
      return el;
    }
  }
  return null;
}

/** 상세검색 영역이 닫혀 있으면 펼쳐서 컨테이너를 반환한다. */
export async function openAdvancedSearchPanel(
  root: ParentNode = document,
  timeoutMs = 3000,
): Promise<HTMLElement | null> {
  const existing = findAdvancedSearchContainer(root);
  if (existing) return existing;

  const toggle = findAdvancedSearchToggleButton(root);
  if (!toggle) return null;
  toggle.click();

  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const opened = findAdvancedSearchContainer(root);
    if (opened) return opened;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  return findAdvancedSearchContainer(root);
}

/* ── 컨트롤 조작 헬퍼 ──────────────────────────────────── */

function dispatchChangeEvents(el: HTMLElement): void {
  const view = el.ownerDocument?.defaultView;
  const EventCtor = view?.Event ?? Event;
  el.dispatchEvent(new EventCtor('input', { bubbles: true }));
  el.dispatchEvent(new EventCtor('change', { bubbles: true }));
  el.dispatchEvent(new EventCtor('blur', { bubbles: true }));
}

function setInputValue(input: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto = input instanceof HTMLTextAreaElement
    ? HTMLTextAreaElement.prototype
    : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(input, value);
  else input.value = value;
  dispatchChangeEvents(input);
}

function setCheckboxChecked(checkbox: HTMLInputElement, checked: boolean): void {
  if (checkbox.checked === checked) return;
  checkbox.checked = checked;
  const view = checkbox.ownerDocument?.defaultView;
  const EventCtor = view?.Event ?? Event;
  checkbox.dispatchEvent(new EventCtor('click', { bubbles: true }));
  checkbox.dispatchEvent(new EventCtor('change', { bubbles: true }));
}

function setSelectByLabel(select: HTMLSelectElement, wanted: string): boolean {
  const target = normalizeText(wanted);
  if (!target) return false;
  const options = [...select.options];
  const exact = options.find(opt => normalizeText(opt.text) === target || normalizeText(opt.value) === target);
  const partial = exact ?? options.find(opt => normalizeText(opt.text).includes(target));
  if (!partial) return false;
  select.value = partial.value;
  dispatchChangeEvents(select);
  return true;
}

/** 체크박스 하나에 붙은 표시 라벨을 추출한다. */
function checkboxLabel(checkbox: HTMLInputElement, cell: HTMLElement): string {
  if (checkbox.id) {
    const explicit = cell.ownerDocument?.querySelector(`label[for="${CSS.escape(checkbox.id)}"]`);
    if (explicit?.textContent?.trim()) return explicit.textContent.trim();
  }
  const wrapping = checkbox.closest('label');
  if (wrapping?.textContent?.trim()) return wrapping.textContent.trim();

  // 온나라 구형 마크업: <input type="checkbox"> 종료 <input type="checkbox"> 발송대기 ...
  let node: ChildNode | null = checkbox.nextSibling;
  const chunks: string[] = [];
  while (node) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text) {
        chunks.push(text);
        break;
      }
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.tagName === 'INPUT' || el.querySelector('input[type="checkbox"]')) break;
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim();
      if (text) {
        chunks.push(text);
        break;
      }
    }
    node = node.nextSibling;
  }
  if (chunks.length) return chunks.join(' ');
  return checkbox.getAttribute('title') || checkbox.getAttribute('aria-label') || checkbox.value || '';
}

function isTextControl(el: Element): el is HTMLInputElement {
  if (!(el instanceof HTMLInputElement)) return false;
  const type = (el.type || 'text').toLowerCase();
  if (['hidden', 'button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'image'].includes(type)) return false;
  return !el.disabled;
}

/** YYYY-MM-DD를 기존 input의 구분자 포맷(예: YYYY.MM.DD)에 맞춰 변환한다. */
function formatDateForInput(isoDate: string, existingValue: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  if (/\d{4}\.\d{2}\.\d{2}/.test(existingValue)) return `${m[1]}.${m[2]}.${m[3]}`;
  if (/\d{4}\/\d{2}\/\d{2}/.test(existingValue)) return `${m[1]}/${m[2]}/${m[3]}`;
  if (/^\d{8}$/.test(existingValue.trim())) return `${m[1]}${m[2]}${m[3]}`;
  // 첨부 온나라 기본 포맷은 YYYY.MM.DD 이므로 기존 값이 비어 있어도 점(.) 구분으로 맞춘다.
  return existingValue.includes('-') ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}.${m[2]}.${m[3]}`;
}

/* ── 초기화 및 조건 적용 ───────────────────────────────── */

function findPair(
  pairs: Array<{ label: string; rawLabel: string; cell: HTMLElement }>,
  exactNames: string[],
  fallbackIncludes: string[] = [],
): HTMLElement | null {
  const exactNorm = exactNames.map(normalizeText);
  const exact = pairs.find(p => exactNorm.includes(p.label));
  if (exact) return exact.cell;
  if (fallbackIncludes.length) {
    const incNorm = fallbackIncludes.map(normalizeText);
    const partial = pairs.find(p => incNorm.some(token => p.label.includes(token)));
    if (partial) return partial.cell;
  }
  return null;
}

function readDateInputs(dateCell: HTMLElement | null): HTMLInputElement[] {
  if (!dateCell) return [];
  return [...dateCell.querySelectorAll('input')].filter(input => {
    const type = (input.type || 'text').toLowerCase();
    return (type === 'text' || type === 'date' || !input.getAttribute('type')) && !input.disabled && isVisible(input);
  });
}

/**
 * 이전 검색 잔류 조건을 초기화한다.
 * `preserveDates === true`이면 보고일자 행의 입력값은 유지하고 현재 값을 반환한다.
 */
export function resetAdvancedSearchForm(
  container: HTMLElement,
  preserveDates: boolean,
): EffectiveDateRange {
  const pairs = collectHeaderPairs(container);
  const dateCell = findPair(pairs, ['보고일자', '등록일자', '기간'], ['보고일자', '등록일자']);
  const dateInputs = readDateInputs(dateCell);
  const dateInputSet = new Set<Element>(dateInputs);

  for (const input of container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')) {
    if (input instanceof HTMLInputElement) {
      const type = (input.type || 'text').toLowerCase();
      if (['hidden', 'button', 'submit', 'reset', 'image', 'file'].includes(type)) continue;
      if (input.disabled) continue;
      if (type === 'checkbox') {
        setCheckboxChecked(input, false);
        continue;
      }
      if (type === 'radio') continue;
      if (preserveDates && dateInputSet.has(input)) continue;
      if (!input.readOnly && input.value) setInputValue(input, '');
    } else if (!input.disabled && !input.readOnly && input.value) {
      setInputValue(input, '');
    }
  }

  for (const select of container.querySelectorAll<HTMLSelectElement>('select')) {
    if (select.disabled) continue;
    if (preserveDates && dateCell?.contains(select)) continue;
    const allOpt = [...select.options].find(opt => opt.value === '' || normalizeText(opt.text) === '전체');
    if (allOpt && select.value !== allOpt.value) {
      select.value = allOpt.value;
      dispatchChangeEvents(select);
    }
  }

  return {
    ...(dateInputs[0]?.value?.trim() ? { from: dateInputs[0].value.trim() } : {}),
    ...(dateInputs[1]?.value?.trim() ? { to: dateInputs[1].value.trim() } : {}),
    isDefault: preserveDates,
  };
}

function checkMatchingBoxes(cell: HTMLElement | null, wantedValues: string[]): { matched: number; missed: string[] } {
  if (!cell) return { matched: 0, missed: wantedValues };
  const boxes = [...cell.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].filter(b => !b.disabled);
  const labeled = boxes.map(box => ({ box, label: normalizeText(checkboxLabel(box, cell)) }));

  let matched = 0;
  const missed: string[] = [];
  for (const wanted of wantedValues) {
    const target = normalizeText(wanted);
    // ★ 정확 일치 최우선 (`대내` vs `대내외`, `발송` vs `발송대기`·`발송안함`, `일반문서` vs `일반문서 접수`)
    const hit = labeled.find(item => item.label === target);
    if (hit) {
      setCheckboxChecked(hit.box, true);
      matched++;
    } else {
      missed.push(wanted);
    }
  }
  return { matched, missed };
}

export const SEARCH_SUBMIT_MARK = 'data-saide-search-submit';
export const SEARCH_INPUT_MARK = 'data-saide-search-input';
export const SEARCH_DATE_FROM_MARK = 'data-saide-date-from';
export const SEARCH_DATE_TO_MARK = 'data-saide-date-to';

export interface SearchNetState {
  started: number;
  finished: number;
  submitted: boolean;
  at: number;
}

const EXCLUDED_BUTTON_AREA = 'header, #header, .header, .gnb, .top_menu, .top_wrap, [class*="gnb" i], [id*="gnb" i], [id*="header" i]';
const EXCLUDED_BUTTON_PATTERN = /상세검색|상세조회|초기화|리셋|reset|사용자|직원|부서선택|과제카드|인쇄|닫기|user|member|org|print|close/i;

function isExcludedSearchButton(el: HTMLElement, rawText: string, code: string): boolean {
  if (el.closest(EXCLUDED_BUTTON_AREA)) return true;
  if (EXCLUDED_BUTTON_PATTERN.test(rawText)) return true;
  if (/(?:user|member|emp|org|print|reset|detail|close|taskcard)/i.test(code)) return true;
  return false;
}

function scoreSearchCandidate(
  el: HTMLElement,
  toggleButton: HTMLElement | null,
): { target: HTMLElement; score: number; desc: string } | null {
  if (!isVisible(el)) return null;
  const clickable = el.closest<HTMLElement>('button, a, input, [role="button"], [onclick]') ?? el;
  if (!isVisible(clickable)) return null;
  if (clickable.matches(':disabled, [aria-disabled="true"]')) return null;
  if (toggleButton && (clickable === toggleButton || clickable.contains(toggleButton))) return null;

  const img = clickable.tagName === 'IMG' ? clickable : clickable.querySelector('img');
  const iconEl = clickable.querySelector('i, span, svg');
  const rawText = [
    clickable.textContent,
    clickable.getAttribute('value'),
    clickable.getAttribute('title'),
    clickable.getAttribute('aria-label'),
    clickable.getAttribute('alt'),
    img?.getAttribute('alt'),
    img?.getAttribute('title'),
  ].filter(Boolean).join(' ').trim();
  const code = [
    clickable.getAttribute('onclick'),
    clickable.getAttribute('href'),
    clickable.id,
    clickable.className,
    img?.getAttribute('src'),
    iconEl?.className,
  ].filter(Boolean).join(' ').toLowerCase();

  if (isExcludedSearchButton(clickable, rawText, code)) return null;

  const norm = normalizeText(rawText);
  let score = 0;
  if (norm === '검색' || norm === '조회' || norm === '검색하기' || norm === 'search') score += 14;
  else if (norm.includes('검색') || norm.includes('조회')) score += 8;
  if (/(?:fn_?|go|do|btn_?|ico_?|icon_?)?search|srch|find|조회|검색|submit/i.test(code)) score += 7;
  if (clickable instanceof HTMLInputElement && (clickable.type === 'submit' || clickable.type === 'image')) score += 4;

  // 온나라 문서등록대장: `[↻ 새로고침] [🔍 검색] [상세검색]` 처럼 상세검색 토글 바로 앞 인접 버튼에 가산점!
  if (toggleButton && clickable.nextElementSibling === toggleButton) {
    score += 12;
  } else if (toggleButton && toggleButton.parentElement && toggleButton.parentElement.contains(clickable)) {
    score += 4;
  }

  if (score <= 0) return null;
  const desc = `<${clickable.tagName.toLowerCase()}${clickable.id ? `#${clickable.id}` : ''}${rawText ? ` "${rawText.slice(0, 30)}"` : ''}>`;
  return { target: clickable, score, desc };
}

/**
 * 검색 실행 버튼(돋보기·검색·조회)을 찾는다.
 *
 * ★ 우선순위:
 *   1) 상세검색 표 내부 또는 바로 아래 하단 버튼 바
 *   2) '상세검색' 토글 버튼과 같은 검색바(부모/조부모) — 온나라 기본 검색바의 `[🔍] [상세검색]` 구조
 *   3) 상세검색 표를 감싸는 form 내부
 *   4) 문서 전체 (글로벌 헤더·사용자 찾기·초기화·상세검색 버튼은 모두 제외)
 */
export function findSearchSubmitButton(
  root: ParentNode = document,
  container?: HTMLElement | null,
): HTMLElement | null {
  const toggleButton = findAdvancedSearchToggleButton(root);
  const scopes: ParentNode[] = [];

  if (container) {
    scopes.push(container);
    if (container.nextElementSibling instanceof HTMLElement && !container.nextElementSibling.querySelector('table')) {
      scopes.push(container.nextElementSibling);
    }
  }
  if (toggleButton?.parentElement) {
    scopes.push(toggleButton.parentElement);
    if (toggleButton.parentElement.parentElement) {
      scopes.push(toggleButton.parentElement.parentElement);
    }
  }
  if (container) {
    const form = container.closest('form');
    if (form && !scopes.includes(form)) scopes.push(form);
  }
  if (!scopes.includes(root)) scopes.push(root);

  const SELECTOR = 'button, input[type="submit"], input[type="button"], input[type="image"], a, [role="button"], [onclick], span[class*="search" i], span[class*="srch" i], img[src*="search" i], img[alt*="검색"], img[title*="검색"]';

  for (const scope of scopes) {
    const seen = new Set<HTMLElement>();
    const scored: Array<{ target: HTMLElement; score: number; desc: string }> = [];
    for (const el of scope.querySelectorAll<HTMLElement>(SELECTOR)) {
      const hit = scoreSearchCandidate(el, toggleButton);
      if (!hit || seen.has(hit.target)) continue;
      seen.add(hit.target);
      scored.push(hit);
    }
    scored.sort((a, b) => b.score - a.score);
    if (scored[0]) return scored[0].target;
  }
  return null;
}

/**
 * MAIN world에서 표지(`SEARCH_SUBMIT_MARK`)가 붙은 검색 버튼을 클릭하고
 * XHR / fetch / form.submit 발생 여부를 감시한다.
 * ★ `chrome.scripting.executeScript`의 `func`로 직렬화되므로 바깥 이름을 참조하지 않는다.
 */
export function clickMarkedSearchButton(
  submitMark: string,
  inputMark: string,
  dateFromMark?: string,
  dateToMark?: string,
): { clicked: boolean; desc?: string; actualFrom?: string; actualTo?: string } {
  const button = document.querySelector<HTMLElement>(`[${submitMark}]`);
  const input = document.querySelector<HTMLInputElement>(`[${inputMark}]`);
  if (!button) return { clicked: false };
  button.removeAttribute(submitMark);
  if (input) input.removeAttribute(inputMark);

  const w = window as unknown as {
    __saide_search_net?: { started: number; finished: number; submitted: boolean; at: number };
    __saide_search_hooked?: boolean;
    jQuery?: (el: Element) => {
      trigger?: (ev: string) => void;
      datepicker?: (cmd: string, val?: Date) => void;
      hasClass?: (cls: string) => boolean;
    };
    $?: (el: Element) => {
      trigger?: (ev: string) => void;
      datepicker?: (cmd: string, val?: Date) => void;
      hasClass?: (cls: string) => boolean;
    };
  };

  // ★ MAIN world에서 jQuery datepicker 및 날짜 input/hidden 최종 동기화
  const syncDates = (mark: string | undefined, fireEvents: boolean): string | undefined => {
    if (!mark) return undefined;
    const targets = [...document.querySelectorAll<HTMLInputElement>(`[${mark}]`)];
    let firstVal: string | undefined;
    const jq = w.jQuery || w.$;
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set;

    for (const el of targets) {
      const payload = el.getAttribute(mark) || '';
      const sep = payload.indexOf('|');
      const isoDate = sep >= 0 ? payload.slice(0, sep) : payload;
      const formatted = sep >= 0 ? payload.slice(sep + 1) : payload;
      if (!fireEvents) el.removeAttribute(mark);
      if (!formatted) continue;

      if (fireEvents && jq && el.type !== 'hidden') {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
        if (m) {
          try {
            const $el = jq(el);
            if (typeof $el?.datepicker === 'function' && $el.hasClass?.('hasDatepicker')) {
              $el.datepicker('setDate', new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
            }
          } catch { /* ignore */ }
        }
      }
      if (el.value !== formatted) {
        if (setter) setter.call(el, formatted);
        else el.value = formatted;
        if (fireEvents) {
          el.dispatchEvent(new Event('input', { bubbles: true }));
          el.dispatchEvent(new Event('change', { bubbles: true }));
        }
      }
      if (firstVal === undefined && el.type !== 'hidden') firstVal = el.value;
    }
    return firstVal;
  };

  // 1차: datepicker + change 이벤트로 내부 상태 갱신
  syncDates(dateFromMark, true);
  syncDates(dateToMark, true);
  // 2차: 온나라의 1개월/6개월 자동연동 스크립트가 값을 이전 연도로 덮어썼을 경우 이벤트 없이 최종 값 확정
  const actualFrom = syncDates(dateFromMark, false);
  const actualTo = syncDates(dateToMark, false);

  const state = { started: 0, finished: 0, submitted: false, at: Date.now() };
  w.__saide_search_net = state;

  if (!w.__saide_search_hooked) {
    w.__saide_search_hooked = true;
    try {
      const origSend = XMLHttpRequest.prototype.send;
      XMLHttpRequest.prototype.send = function (...args: Parameters<XMLHttpRequest['send']>) {
        const cur = w.__saide_search_net;
        if (cur) {
          cur.started++;
          this.addEventListener('loadend', () => {
            if (w.__saide_search_net === cur) cur.finished++;
          }, { once: true });
        }
        return origSend.apply(this, args);
      };
    } catch { /* ignore */ }
    try {
      const origFetch = window.fetch;
      window.fetch = function (...args: Parameters<typeof window.fetch>) {
        const cur = w.__saide_search_net;
        if (cur) cur.started++;
        return origFetch.apply(this, args).finally(() => {
          if (cur && w.__saide_search_net === cur) cur.finished++;
        });
      };
    } catch { /* ignore */ }
    try {
      const origSubmit = HTMLFormElement.prototype.submit;
      HTMLFormElement.prototype.submit = function (...args: Parameters<HTMLFormElement['submit']>) {
        const cur = w.__saide_search_net;
        if (cur) cur.submitted = true;
        return origSubmit.apply(this, args);
      };
    } catch { /* ignore */ }
  }

  // jQuery 이벤트가 바인딩된 입력칸 동기화
  try {
    const jq = w.jQuery || w.$;
    if (jq && input) jq(input)?.trigger?.('change');
  } catch { /* ignore */ }

  const desc = `<${button.tagName.toLowerCase()}${button.id ? `#${button.id}` : ''}${button.className ? `.${String(button.className).trim().split(/\s+/).slice(0, 2).join('.')}` : ''}>`;
  try {
    button.click();
  } catch { /* ignore */ }

  // 클릭으로 아무 요청도 일어나지 않으면 입력칸 Enter 폴백을 한 번 더 시도한다.
  if (input) {
    setTimeout(() => {
      if (w.__saide_search_net === state && state.started === 0 && !state.submitted) {
        try {
          input.focus();
          const opts = { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true };
          input.dispatchEvent(new KeyboardEvent('keydown', opts));
          input.dispatchEvent(new KeyboardEvent('keypress', opts));
          input.dispatchEvent(new KeyboardEvent('keyup', opts));
        } catch { /* ignore */ }
      }
    }, 350);
  }

  return {
    clicked: true,
    desc,
    ...(actualFrom ? { actualFrom } : {}),
    ...(actualTo ? { actualTo } : {}),
  };
}

/** MAIN world의 검색 네트워크 감시 상태를 읽는다. */
export function readSearchNetState(): SearchNetState | null {
  const w = window as unknown as { __saide_search_net?: SearchNetState };
  return w.__saide_search_net ?? null;
}

export interface PreparedAdvancedSearch {
  submitButton: HTMLElement | null;
  applied: string[];
  missing: string[];
  unsupported: string[];
  effectiveDateRange: EffectiveDateRange;
  buttonDescription?: string;
  error?: string;
}

/**
 * 문서등록대장 상세검색을 열고 조건을 채운 뒤 누를 검색 버튼을 준비한다.
 * ★ 주입 스크립트(injected.ts)는 sendResponse 직후 setTimeout으로 클릭해 프레임 리로드 시에도 응답을 보존한다.
 */
export async function prepareAdvancedSearchInDom(
  criteria: AdvancedSearchCriteria,
  root: ParentNode = document,
): Promise<PreparedAdvancedSearch> {
  const container = await openAdvancedSearchPanel(root);
  if (!container) {
    return {
      submitButton: null,
      applied: [],
      missing: [],
      unsupported: [],
      effectiveDateRange: { isDefault: true },
      error: '현재 화면에서 문서등록대장 상세검색 영역을 찾지 못했습니다.',
    };
  }

  const preserveDates = !criteria.dateFrom && !criteria.dateTo;
  const effectiveDateRange = resetAdvancedSearchForm(container, preserveDates);
  const pairs = collectHeaderPairs(container);
  const applied: string[] = [];
  const missing: string[] = [];
  const unsupported: string[] = [];

  // 1. 텍스트 단일 필드들
  const textFields: Array<{
    value: string | undefined;
    label: string;
    exact: string[];
    fallback?: string[];
  }> = [
    { value: criteria.title, label: '제목', exact: ['제목', '문서제목'] },
    { value: criteria.keyword, label: '키워드', exact: ['키워드', '검색어'] },
    { value: criteria.documentNumber, label: '문서번호', exact: ['문서번호'] },
    { value: criteria.sender, label: '수(발)신자', exact: ['수발신자', '수신자', '발신자'], fallback: ['수발신'] },
    { value: criteria.prodRegNumber, label: '생산등록번호', exact: ['생산등록번호'] },
  ];

  let primaryInput: HTMLInputElement | null = null;
  for (const field of textFields) {
    if (!field.value) continue;
    const cell = findPair(pairs, field.exact, field.fallback);
    const input = cell ? [...cell.querySelectorAll('input')].find(el => isTextControl(el) && isVisible(el)) : undefined;
    if (input) {
      setInputValue(input, field.value);
      primaryInput ??= input;
      applied.push(field.label);
    } else {
      missing.push(field.label);
    }
  }

  // 2. 보고경로내 사용자 (역할 select + 이름 input)
  if (criteria.routeUserName || (criteria.routeUserRole && criteria.routeUserRole !== '전체')) {
    const cell = findPair(pairs, ['보고경로내사용자', '결재경로사용자', '보고자'], ['보고경로']);
    if (cell) {
      let ok = false;
      if (criteria.routeUserRole) {
        const select = cell.querySelector<HTMLSelectElement>('select');
        if (select && setSelectByLabel(select, criteria.routeUserRole)) ok = true;
      }
      if (criteria.routeUserName) {
        const input = [...cell.querySelectorAll('input')].find(el => isTextControl(el) && isVisible(el));
        if (input) {
          setInputValue(input, criteria.routeUserName);
          ok = true;
        }
      }
      if (ok) applied.push('보고경로내 사용자');
      else missing.push('보고경로내 사용자');
    } else {
      missing.push('보고경로내 사용자');
    }
  }

  // 3. 공개여부 (select)
  if (criteria.disclosure && criteria.disclosure !== '전체') {
    const cell = findPair(pairs, ['공개여부', '공개구분'], ['공개']);
    const select = cell?.querySelector<HTMLSelectElement>('select');
    if (select && setSelectByLabel(select, criteria.disclosure)) {
      applied.push('공개여부');
    } else {
      missing.push('공개여부');
    }
  }

  // 4. 단위과제카드 (텍스트 입력란이 있는 판본이면 입력, 팝업 전용 버튼만 있으면 unsupported)
  if (criteria.taskCard) {
    const cell = findPair(pairs, ['단위과제카드', '단위과제', '과제카드'], ['단위과제']);
    const input = cell
      ? [...cell.querySelectorAll('input')].find(el => isTextControl(el) && !el.readOnly && isVisible(el))
      : undefined;
    if (input) {
      setInputValue(input, criteria.taskCard);
      applied.push('단위과제카드');
    } else {
      unsupported.push('단위과제카드 (팝업 선택 전용 항목은 자동 입력을 지원하지 않습니다)');
    }
  }

  // 5. 보고일자 (명시된 경우에만 덮어쓴다. 미지정이면 기본 기간 유지)
  for (const old of root.querySelectorAll(`[${SEARCH_DATE_FROM_MARK}]`)) old.removeAttribute(SEARCH_DATE_FROM_MARK);
  for (const old of root.querySelectorAll(`[${SEARCH_DATE_TO_MARK}]`)) old.removeAttribute(SEARCH_DATE_TO_MARK);

  if (criteria.dateFrom || criteria.dateTo) {
    const dateCell = findPair(pairs, ['보고일자', '등록일자', '기간'], ['보고일자', '등록일자']);
    const dateInputs = readDateInputs(dateCell);
    const applyDateInput = (el: HTMLInputElement, isoDate: string, mark: string): string => {
      const formatted = formatDateForInput(isoDate, el.value);
      setInputValue(el, formatted);
      el.setAttribute(mark, `${isoDate}|${formatted}`);
      return formatted;
    };

    if (dateInputs.length >= 2) {
      if (criteria.dateFrom) {
        effectiveDateRange.from = applyDateInput(dateInputs[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK);
      }
      if (criteria.dateTo) {
        effectiveDateRange.to = applyDateInput(dateInputs[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK);
      }

      // ★ 같은 폼(또는 기본 검색바)의 동기화 날짜 입력칸과 hidden 날짜 필드도 함께 맞춘다.
      //   일부 온나라 판본은 상단 기본 검색바 날짜나 hidden input을 실제 조회 파라미터로 보낸다.
      const formScope: ParentNode = container.closest('form') ?? root;
      const DATE_VALUE_RE = /^\d{4}[.\-/]\d{2}[.\-/]\d{2}$/;
      const otherVisibleDates = [...formScope.querySelectorAll<HTMLInputElement>('input')]
        .filter(el =>
          !dateInputs.includes(el) &&
          !container.contains(el) &&
          isTextControl(el) &&
          isVisible(el) &&
          DATE_VALUE_RE.test(el.value.trim()),
        );
      if (otherVisibleDates.length >= 2) {
        if (criteria.dateFrom) applyDateInput(otherVisibleDates[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK);
        if (criteria.dateTo) applyDateInput(otherVisibleDates[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK);
      }

      const HIDDEN_DATE_RE = /^\d{4}[.\-/]?\d{2}[.\-/]?\d{2}$/;
      const START_NAME_RE = /(?:start|from|bgn|sdate|frdt|sdt|srchfr)/i;
      const END_NAME_RE = /(?:end|to|edate|todt|edt|srchto)/i;
      for (const hidden of formScope.querySelectorAll<HTMLInputElement>('input[type="hidden"]')) {
        const val = hidden.value.trim();
        if (!HIDDEN_DATE_RE.test(val)) continue;
        const key = `${hidden.name} ${hidden.id}`;
        if (criteria.dateFrom && START_NAME_RE.test(key) && !END_NAME_RE.test(key)) {
          applyDateInput(hidden, criteria.dateFrom, SEARCH_DATE_FROM_MARK);
        } else if (criteria.dateTo && END_NAME_RE.test(key) && !START_NAME_RE.test(key)) {
          applyDateInput(hidden, criteria.dateTo, SEARCH_DATE_TO_MARK);
        }
      }

      effectiveDateRange.isDefault = false;
      applied.push('보고일자');
    } else {
      missing.push('보고일자');
    }
  }

  // 6. 체크박스 그룹 7종
  const checkboxGroups: Array<{
    values: string[] | undefined;
    label: string;
    exact: string[];
    fallback?: string[];
  }> = [
    { values: criteria.statuses, label: '상태', exact: ['상태', '처리상태'] },
    { values: criteria.docDirections, label: '문서구분', exact: ['문서구분'] },
    { values: criteria.docKinds, label: '문서종류', exact: ['문서종류'] },
    { values: criteria.enforcementTypes, label: '시행구분', exact: ['시행구분'] },
    { values: criteria.separationTypes, label: '분리등록여부', exact: ['분리등록여부', '분리등록'] },
    { values: criteria.regCategories, label: '등록구분', exact: ['등록구분'] },
    { values: criteria.specialRecords, label: '특수기록물', exact: ['특수기록물'] },
  ];

  for (const group of checkboxGroups) {
    if (!group.values?.length) continue;
    const cell = findPair(pairs, group.exact, group.fallback);
    const outcome = checkMatchingBoxes(cell, group.values);
    if (outcome.matched > 0) applied.push(group.label);
    if (outcome.missed.length > 0) {
      missing.push(`${group.label}(${outcome.missed.join(', ')})`);
    }
  }

  // 7. 이미지검색 (단독 체크박스)
  if (criteria.imageSearch) {
    const cell = findPair(pairs, ['이미지검색'], ['이미지']);
    const box = cell?.querySelector<HTMLInputElement>('input[type="checkbox"]:not(:disabled)');
    if (box) {
      setCheckboxChecked(box, true);
      applied.push('이미지검색');
    } else {
      missing.push('이미지검색');
    }
  }

  // 8. 검색 버튼 탐색 및 MAIN world 클릭용 표지 부착
  const submitBtn = findSearchSubmitButton(root, container);
  if (!submitBtn) {
    return {
      submitButton: null,
      applied,
      missing,
      unsupported,
      effectiveDateRange,
      error: '상세검색 조건을 입력했으나 검색 실행 버튼을 찾지 못했습니다.',
    };
  }

  for (const old of root.querySelectorAll(`[${SEARCH_SUBMIT_MARK}]`)) old.removeAttribute(SEARCH_SUBMIT_MARK);
  for (const old of root.querySelectorAll(`[${SEARCH_INPUT_MARK}]`)) old.removeAttribute(SEARCH_INPUT_MARK);
  submitBtn.setAttribute(SEARCH_SUBMIT_MARK, '1');
  if (primaryInput) primaryInput.setAttribute(SEARCH_INPUT_MARK, '1');

  const buttonDescription = (submitBtn.textContent || submitBtn.getAttribute('title') || submitBtn.getAttribute('alt') || submitBtn.id || submitBtn.className || submitBtn.tagName).trim();
  return {
    submitButton: submitBtn,
    applied,
    missing,
    unsupported,
    effectiveDateRange,
    buttonDescription,
  };
}

/**
 * 문서등록대장 상세검색을 열고 조건을 채운 뒤 검색 버튼까지 실행한다.
 */
export async function executeAdvancedSearchInDom(
  criteria: AdvancedSearchCriteria,
  root: ParentNode = document,
): Promise<AdvancedSearchExecutionResult> {
  const prepared = await prepareAdvancedSearchInDom(criteria, root);
  if (!prepared.submitButton) {
    return {
      submitted: false,
      applied: prepared.applied,
      missing: prepared.missing,
      unsupported: prepared.unsupported,
      effectiveDateRange: prepared.effectiveDateRange,
      ...(prepared.error ? { error: prepared.error } : {}),
    };
  }
  prepared.submitButton.click();
  return {
    submitted: true,
    applied: prepared.applied,
    missing: prepared.missing,
    unsupported: prepared.unsupported,
    effectiveDateRange: prepared.effectiveDateRange,
    ...(prepared.buttonDescription ? { buttonDescription: prepared.buttonDescription } : {}),
  };
}
