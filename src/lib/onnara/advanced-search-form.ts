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
    // ★ 온나라 판본에 따라 빠른검색 줄과 상세검색 표를 감싼 바깥 레이아웃 표가 같은 점수를 얻는다.
    //   동점이면 안쪽(실제 상세검색) 표를 고른다. 바깥 표를 고르면 빠른검색 줄 날짜가 '상세검색 안'으로 오인되어 동기화되지 않는다.
    if (score >= 2 && (!best || score > best.score || (score === best.score && best.el.contains(table)))) {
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
  // ★ 온나라 판본에 따라 버튼이 이미지(`<a><img alt="상세검색"></a>`, `<input type="image" alt=…>`)로만 되어 있으므로
  //   글자뿐 아니라 alt/title도 읽는다.
  const candidates = [...root.querySelectorAll<HTMLElement>('button, a, input[type="button"], input[type="submit"], input[type="image"], span[onclick], img[onclick], [role="button"]')];
  const WANTED = ['상세검색', '상세검색열기', '상세검색펼치기', '상세검색닫기', '상세조회'];
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    if (el.matches(':disabled, [aria-disabled="true"]')) continue;
    const img = el.tagName === 'IMG' ? el : el.querySelector('img');
    const labels = [
      el.textContent,
      el.getAttribute('value'),
      el.getAttribute('title'),
      el.getAttribute('aria-label'),
      el.getAttribute('alt'),
      img?.getAttribute('alt'),
      img?.getAttribute('title'),
    ].map(normalizeText).filter(Boolean);
    if (labels.some(label => WANTED.includes(label))) {
      // 이미지가 링크 안에 있으면 바깥 링크를 토글로 본다.
      return el.tagName === 'IMG' ? (el.closest<HTMLElement>('a, button') ?? el) : el;
    }
  }
  return null;
}

export const LEDGER_MENU_MARK = 'data-saide-ledger-menu';
export const ADVANCED_TOGGLE_MARK = 'data-saide-advanced-toggle';

/**
 * 온나라 메뉴 링크(`href="javascript:..."`)를 ISOLATED world에서 직접 클릭하면 MV3 CSP에 막히므로
 * DOM에 표지만 남기고 실제 클릭은 Service Worker가 MAIN world에서 수행한다.
 */
export function markLedgerMenuTarget(
  phase: LedgerMenuPhase,
  root: ParentNode = document,
): { marked: boolean; label?: string } {
  for (const old of root.querySelectorAll(`[${LEDGER_MENU_MARK}]`)) old.removeAttribute(LEDGER_MENU_MARK);
  const target = findLedgerMenuTarget(phase, root);
  if (!target) return { marked: false };
  target.setAttribute(LEDGER_MENU_MARK, '1');
  const label = (target.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40) || undefined;
  return { marked: true, ...(label ? { label } : {}) };
}

/**
 * 상세검색 패널이 이미 열려 있으면 'open', 닫혀 있으면 토글 버튼에 표지를 붙여 'marked'를 돌려준다.
 * (`href="javascript:..."` 토글도 MV3 CSP 차단을 피하기 위해 MAIN world에서 클릭한다.)
 */
export function markAdvancedSearchToggle(root: ParentNode = document): 'open' | 'marked' | 'missing' {
  for (const old of root.querySelectorAll(`[${ADVANCED_TOGGLE_MARK}]`)) old.removeAttribute(ADVANCED_TOGGLE_MARK);
  if (findAdvancedSearchContainer(root)) return 'open';
  const toggle = findAdvancedSearchToggleButton(root);
  if (!toggle) return 'missing';
  toggle.setAttribute(ADVANCED_TOGGLE_MARK, '1');
  return 'marked';
}

/**
 * MAIN world에서 표지 속성이 붙은 요소를 찾아 클릭한다.
 * ★ `chrome.scripting.executeScript`의 `func`로 직렬화되므로 바깥 이름을 참조하지 않는다.
 */
export function clickMarkedElement(attr: string): boolean {
  const el = document.querySelector<HTMLElement>(`[${attr}]`);
  if (!el) return false;
  el.removeAttribute(attr);
  try {
    el.click();
    return true;
  } catch {
    return false;
  }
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

/** YYYY-MM-DD를 기존 input의 구분자 포맷(예: YYYY.MM.DD, hidden은 YYYYMMDD)에 맞춰 변환한다. */
function formatDateForInput(
  isoDate: string,
  existingValue: string,
  options?: { isHidden?: boolean; isEnd?: boolean },
): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate.trim());
  if (!m) return isoDate;
  const trimmed = existingValue.trim();
  if (/\d{4}\.\d{2}\.\d{2}/.test(trimmed)) return `${m[1]}.${m[2]}.${m[3]}`;
  if (/\d{4}\/\d{2}\/\d{2}/.test(trimmed)) return `${m[1]}/${m[2]}/${m[3]}`;
  if (/\d{4}-\d{2}-\d{2}/.test(trimmed)) return `${m[1]}-${m[2]}-${m[3]}`;
  if (/^\d{14}$/.test(trimmed)) return `${m[1]}${m[2]}${m[3]}${options?.isEnd ? '235959' : '000000'}`;
  if (/^\d{8}$/.test(trimmed)) return `${m[1]}${m[2]}${m[3]}`;
  // BMS hidden 날짜 필드(searchsday_value, reportsday 등)가 비어 있으면 8자리 YYYYMMDD로 채운다.
  if (options?.isHidden) return `${m[1]}${m[2]}${m[3]}`;
  // 첨부 온나라 기본 표시 포맷은 YYYY.MM.DD 이므로 기존 값이 비어 있어도 점(.) 구분으로 맞춘다.
  return trimmed.includes('-') ? `${m[1]}-${m[2]}-${m[3]}` : `${m[1]}.${m[2]}.${m[3]}`;
}

function dateDigits8(value: string): string | null {
  const m = /^(\d{4})[.\-/]?(\d{2})[.\-/]?(\d{2})(?:\d{6})?$/.exec(value.trim());
  return m ? `${m[1]}${m[2]}${m[3]}` : null;
}

/**
 * 온나라 BMS `*_disp`(표시 입력칸)에 대응하는 `*_value`(실제 전송 hidden 입력칸)를 찾는다.
 * 예: `searchsday_disp` → `searchsday_value`, `searcheday_disp` → `searcheday_value`
 */
function findCompanionDateHiddens(el: HTMLInputElement, root: ParentNode): HTMLInputElement[] {
  const candidates = new Set<string>();
  for (const rawKey of [el.name, el.id]) {
    const key = (rawKey || '').trim();
    if (!key) continue;
    const m = /^(.+?)(?:_(?:disp|view|text|txt|str|label|show)|(?:Disp|View|Text|Txt|Str|Label|Show))$/.exec(key);
    if (m?.[1]) {
      const base = m[1];
      candidates.add(`${base}_value`);
      candidates.add(`${base}_val`);
      candidates.add(`${base}Value`);
      candidates.add(`${base}Val`);
      candidates.add(base);
    } else {
      candidates.add(`${key}_value`);
      candidates.add(`${key}_val`);
      candidates.add(`${key}Value`);
      candidates.add(`${key}Val`);
    }
  }
  if (!candidates.size) return [];
  const found: HTMLInputElement[] = [];
  for (const hidden of root.querySelectorAll<HTMLInputElement>('input[type="hidden"]')) {
    if (candidates.has(hidden.name) || candidates.has(hidden.id)) {
      found.push(hidden);
    }
  }
  return found;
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
      // 보고일자 입력칸은 미지정 시 보존하고, 지정 시에도 곧 덮어쓰므로 빈값으로 비워 불필요한 onchange를 유발하지 않는다.
      if (dateInputSet.has(input)) continue;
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
const EXCLUDED_BUTTON_PATTERN = /상세검색|상세조회|초기화|리셋|새로고침|갱신|reset|refresh|reload|사용자|직원|부서선택|과제카드|인쇄|닫기|엑셀|다운로드|user|member|org|print|close|excel/i;
/** 검색 버튼의 문구는 짧다. 이보다 긴 문구(예: 목록의 공문 제목 "…의견조회")는 절대 검색 버튼이 아니다. */
const MAX_SEARCH_BUTTON_TEXT = 8;

/**
 * 기간 조정 컨트롤(`-1년`, `+1년`, `6개월`, `▲`/`▼`, `오늘`, 달력 아이콘)의 표시 문구.
 * ★ 온나라 보고일자 행의 `-1년` 버튼은 onclick에 `searchsday` 같은 필드명을 담고 있어
 *   코드 점수(`search`)만으로 검색 버튼으로 오인되면, 2026년을 넣어도 클릭 한 번에 전년도(2025.01.01~2025.12.31)로 바뀐다.
 */
const DATE_ADJUST_TEXT_PATTERN = /^(?:[+\-－]?\s*\d+\s*(?:년|개월|달|주|일|y|m|d)|[▲▼△▽◀▶←→↑↓<>«»]+|오늘|금일|당일|당월|전월|익월|전년|익년|이전|다음|달력|calendar)$/i;
const DATE_ADJUST_CODE_PATTERN = /(?:calendar|datepicker|ico_?cal|btn_?cal|addyear|addmonth|addday|setyear|setmonth|setperiod|prevyear|nextyear|premonth|prevmonth|nextmonth)/i;
const DATE_ROW_LABEL_PATTERN = /^(?:보고일자|등록일자|기간|일자|생산일자|접수일자|시행일자)$/;

/** 상세검색 표의 날짜 행(보고일자 등) 안에 있는 요소인지 확인한다. */
function isInDateRow(el: HTMLElement, container: HTMLElement | null | undefined): boolean {
  if (!container) return false;
  const row = el.closest('tr');
  if (!row || !container.contains(row)) return false;
  for (const header of row.querySelectorAll('th')) {
    if (DATE_ROW_LABEL_PATTERN.test(normalizeText(header.textContent))) {
      // 같은 행에 다른 항목(예: '문서종류')이 함께 있으면, 요소가 날짜 머리칸 바로 뒤 칸에 있을 때만 날짜 행으로 본다.
      const cell = el.closest('td');
      if (!cell) return true;
      let prev = cell.previousElementSibling;
      while (prev && prev.tagName !== 'TH') prev = prev.previousElementSibling;
      if (!prev || prev === header) return true;
    }
  }
  return false;
}

function isExcludedSearchButton(el: HTMLElement, rawText: string, code: string): boolean {
  if (el.closest(EXCLUDED_BUTTON_AREA)) return true;
  if (EXCLUDED_BUTTON_PATTERN.test(rawText)) return true;
  if (DATE_ADJUST_TEXT_PATTERN.test(rawText.replace(/\s+/g, ' ').trim())) return true;
  if (/(?:user|member|emp|org|print|reset|refresh|reload|detail|close|taskcard|excel|download)/i.test(code)) return true;
  if (DATE_ADJUST_CODE_PATTERN.test(code)) return true;
  return false;
}

const CLICKABLE_SELECTOR = 'button, a, input, [role="button"], [onclick]';
/** 이벤트가 jQuery로 붙어 onclick 속성이 없는 아이콘 버튼까지 포함한 검색바 요소 선택자 */
const BAR_ITEM_SELECTOR = `${CLICKABLE_SELECTOR}, img, [class*="search" i], [class*="srch" i], [class*="btn" i], [class*="ico" i]`;

interface SearchCandidateInfo {
  clickable: HTMLElement;
  rawText: string;
  code: string;
}

function readSearchCandidate(el: HTMLElement): SearchCandidateInfo | null {
  if (!isVisible(el)) return null;
  const clickable = el.closest<HTMLElement>(CLICKABLE_SELECTOR) ?? el;
  if (!isVisible(clickable)) return null;
  if (clickable.matches(':disabled, [aria-disabled="true"]')) return null;
  if (clickable instanceof HTMLInputElement && !['button', 'submit', 'image'].includes((clickable.type || '').toLowerCase())) return null;
  if (clickable instanceof HTMLSelectElement || clickable instanceof HTMLTextAreaElement) return null;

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
  ].filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
  const code = [
    clickable.getAttribute('onclick'),
    clickable.getAttribute('href'),
    clickable.id,
    typeof clickable.className === 'string' ? clickable.className : '',
    img?.getAttribute('src'),
    iconEl && typeof iconEl.className === 'string' ? iconEl.className : '',
  ].filter(Boolean).join(' ').toLowerCase();
  return { clickable, rawText, code };
}

/**
 * 검색 결과 목록(체크박스+일자가 있는 데이터 행) 안의 요소인지 확인한다.
 * ★ 목록의 공문 제목 링크를 누르면 문서가 열린다. 어떤 경우에도 검색 버튼 후보가 될 수 없다.
 */
function isInResultListRow(el: HTMLElement, container: HTMLElement | null | undefined): boolean {
  const row = el.closest('tr');
  if (!row) return false;
  if (container?.contains(row)) return false;
  const hasCheckbox = Boolean(row.querySelector('input[type="checkbox"]'));
  const hasDate = /\d{4}[.\-/]\d{2}[.\-/]\d{2}/.test(row.textContent ?? '');
  const hasDateInput = [...row.querySelectorAll('input')].some(input => /\d{4}[.\-/]\d{2}[.\-/]\d{2}/.test(input.value));
  // 검색바 자체가 표로 되어 있으면 날짜는 입력칸 값으로만 존재한다. 데이터 행은 날짜가 셀 텍스트로 있다.
  return hasDate && !hasDateInput && (hasCheckbox || row.querySelectorAll('td').length >= 4);
}

/** 후보가 검색 버튼일 수 없으면 true. (어느 범위에서 찾든 공통으로 적용한다.) */
function isForbiddenSearchCandidate(
  info: SearchCandidateInfo,
  toggleButton: HTMLElement | null,
  container: HTMLElement | null | undefined,
): boolean {
  const { clickable, rawText, code } = info;
  if (toggleButton && (clickable === toggleButton || clickable.contains(toggleButton) || toggleButton.contains(clickable))) return true;
  // 보고일자 행 안의 버튼(-1년·+1년·▲▼·달력)은 날짜를 바꾸는 컨트롤이지 검색 버튼이 아니다.
  if (isInDateRow(clickable, container)) return true;
  if (isInResultListRow(clickable, container)) return true;
  if (normalizeText(rawText).length > MAX_SEARCH_BUTTON_TEXT) return true;
  return isExcludedSearchButton(clickable, rawText, code);
}

/**
 * '상세검색' 토글이 놓인 검색바를 찾는다: 토글의 가장 가까운 조상 중 다른 클릭 요소를 품은 것.
 * 상세검색 표나 결과 목록까지 품을 만큼 넓어지면 멈춘다.
 */
function findToggleBar(toggleButton: HTMLElement | null, container: HTMLElement | null | undefined): HTMLElement | null {
  if (!toggleButton) return null;
  let node = toggleButton.parentElement;
  for (let depth = 0; node && depth < 5; depth++, node = node.parentElement) {
    if (node === document.body || node === document.documentElement) return null;
    if (container && node.contains(container)) return null;
    if (node.querySelectorAll('tr').length > 3) return null;
    const others = [...node.querySelectorAll<HTMLElement>(BAR_ITEM_SELECTOR)]
      .filter(el => el !== toggleButton && !toggleButton.contains(el) && !el.contains(toggleButton) && isVisible(el));
    if (others.length) return node;
  }
  return null;
}

/** 검색바에서 돋보기를 찾을 때 건너뛸 요소: 날짜 조정·새로고침/초기화·목록 행·긴 문구 */
function isSkippableBarItem(
  info: SearchCandidateInfo,
  toggleButton: HTMLElement,
  container: HTMLElement | null | undefined,
): boolean {
  const { clickable, rawText, code } = info;
  if (clickable === toggleButton || clickable.contains(toggleButton) || toggleButton.contains(clickable)) return true;
  if (isInDateRow(clickable, container) || isInResultListRow(clickable, container)) return true;
  if (normalizeText(rawText).length > MAX_SEARCH_BUTTON_TEXT) return true;
  if (DATE_ADJUST_TEXT_PATTERN.test(rawText) || DATE_ADJUST_CODE_PATTERN.test(code)) return true;
  if (/초기화|리셋|새로고침|갱신|reset|refresh|reload/i.test(rawText) || /reset|refresh|reload|init/i.test(code)) return true;
  return false;
}

/**
 * 온나라 검색바 `[-1년] [+1년] [↻] [🔍] [상세검색]`에서 상세검색 토글 바로 앞의 클릭 요소(돋보기)를 찾는다.
 * 돋보기는 문구 없이 이미지·아이콘만 있는 경우가 많아 문구 점수만으로는 찾지 못한다.
 */
function findButtonBeforeToggle(
  toggleBar: HTMLElement | null,
  toggleButton: HTMLElement | null,
  container: HTMLElement | null | undefined,
): HTMLElement | null {
  if (!toggleBar || !toggleButton) return null;
  const before: HTMLElement[] = [];
  const seen = new Set<HTMLElement>();
  for (const el of toggleBar.querySelectorAll<HTMLElement>(BAR_ITEM_SELECTOR)) {
    if (!(el.compareDocumentPosition(toggleButton) & Node.DOCUMENT_POSITION_FOLLOWING)) continue;
    if (el.contains(toggleButton)) continue;
    const info = readSearchCandidate(el);
    if (!info || seen.has(info.clickable)) continue;
    // 바깥 래퍼(아이콘을 품은 span 등)보다 안쪽 실제 아이콘/링크를 남긴다.
    const nestedIdx = before.findIndex(prev => prev.contains(info.clickable));
    if (nestedIdx >= 0) before.splice(nestedIdx, 1);
    if (before.some(prev => info.clickable.contains(prev))) continue;
    seen.add(info.clickable);
    before.push(info.clickable);
  }
  for (let i = before.length - 1; i >= 0; i--) {
    const info = readSearchCandidate(before[i]!);
    if (!info) continue;
    // ★ 검색바 안에서는 넓은 제외 규칙(header 영역·detail/org/emp 코드 등)을 적용하지 않는다.
    //   돋보기의 onclick이 `fn_detailSearch()`처럼 'detail'을 품어도 돋보기다. 날짜 조정·새로고침만 건너뛴다.
    if (isSkippableBarItem(info, toggleButton, container)) continue;
    const norm = normalizeText(info.rawText);
    // 문구가 있으면 검색/조회 계열이어야 하고, 문구가 없으면(아이콘 버튼) 그대로 채택한다.
    if (!norm || norm === 'search' || norm.includes('검색') || norm.includes('조회') || /search|srch|find/i.test(info.code)) {
      return info.clickable;
    }
    return null;
  }
  return null;
}

function scoreSearchCandidate(
  el: HTMLElement,
  toggleButton: HTMLElement | null,
  container?: HTMLElement | null,
  besideToggle?: HTMLElement | null,
): { target: HTMLElement; score: number; desc: string } | null {
  const info = readSearchCandidate(el);
  if (!info) return null;
  if (isForbiddenSearchCandidate(info, toggleButton, container)) return null;
  const { clickable, rawText, code } = info;

  const norm = normalizeText(rawText);
  let score = 0;
  if (norm === '검색' || norm === '조회' || norm === '검색하기' || norm === 'search') score += 14;
  else if (norm.includes('검색') || norm.includes('조회')) score += 8;
  if (/(?:fn_?|go|do|btn_?|ico_?|icon_?)?search|srch|find|조회|검색|submit/i.test(code)) score += 7;
  if (clickable instanceof HTMLInputElement && (clickable.type === 'submit' || clickable.type === 'image')) score += 4;

  // 온나라 문서등록대장: `[↻ 새로고침] [🔍 검색] [상세검색]` 처럼 상세검색 토글 바로 앞 버튼에 가산점!
  if (besideToggle && clickable === besideToggle) score += 12;
  else if (toggleButton && toggleButton.parentElement && toggleButton.parentElement.contains(clickable)) score += 4;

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
  const toggleBar = findToggleBar(toggleButton, container);
  const besideToggle = findButtonBeforeToggle(toggleBar, toggleButton, container);
  // 검색바 구조상 상세검색 토글 바로 앞 버튼(돋보기)이 확인되면 그것이 곧 검색 버튼이다.
  // 단, 상세검색 표 안에 '검색'·'조회' 문구 버튼이 따로 있으면 그쪽을 먼저 본다(아래 1순위 범위).

  // ★ 확실한 후보(문구 '검색'·'조회', 상세검색 바로 앞 돋보기)만 누른다. onclick/class 코드만 맞은 약한 후보는
  //   어느 범위에서도 채택하지 않는다(목록 링크·날짜 버튼 오클릭 → 문서 열림·전년도 이동 방지).
  //   확실한 후보가 없으면 호출부가 상세검색 입력칸 Enter로 검색한다.
  const scopes: ParentNode[] = [];
  const pushScope = (scope: ParentNode | null | undefined): void => {
    if (scope && !scopes.includes(scope)) scopes.push(scope);
  };

  if (container) {
    pushScope(container);
    if (container.nextElementSibling instanceof HTMLElement && !container.nextElementSibling.querySelector('table')) {
      pushScope(container.nextElementSibling);
    }
  }
  pushScope(toggleBar);
  pushScope(toggleButton?.parentElement);
  if (container) pushScope(container.closest('form'));
  pushScope(root);

  const SELECTOR = 'button, input[type="submit"], input[type="button"], input[type="image"], a, [role="button"], [onclick], span[class*="search" i], span[class*="srch" i], img[src*="search" i], img[alt*="검색"], img[title*="검색"]';

  const STRONG_SCORE = 8;
  for (const scope of scopes) {
    const seen = new Set<HTMLElement>();
    const scored: Array<{ target: HTMLElement; score: number; desc: string }> = [];
    for (const el of scope.querySelectorAll<HTMLElement>(SELECTOR)) {
      const hit = scoreSearchCandidate(el, toggleButton, container, besideToggle);
      if (!hit || seen.has(hit.target)) continue;
      seen.add(hit.target);
      scored.push(hit);
    }
    scored.sort((a, b) => b.score - a.score);
    const best = scored[0];
    if (!best) continue;
    if (best.score >= STRONG_SCORE) return best.target;
  }
  return besideToggle ?? null;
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
  if (!button && !input) return { clicked: false };
  if (button) button.removeAttribute(submitMark);
  if (input) input.removeAttribute(inputMark);

  // ★ Chrome은 KeyboardEvent 생성자의 keyCode/which를 무시하므로 직접 정의해 `event.keyCode == 13` 핸들러가 반응하게 한다.
  const pressEnter = (target: HTMLInputElement): void => {
    try { target.focus(); } catch { /* ignore */ }
    for (const type of ['keydown', 'keypress', 'keyup']) {
      const ev = new KeyboardEvent(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
      for (const prop of ['keyCode', 'which', 'charCode']) {
        try { Object.defineProperty(ev, prop, { get: () => (prop === 'charCode' && type !== 'keypress' ? 0 : 13) }); } catch { /* ignore */ }
      }
      target.dispatchEvent(ev);
    }
  };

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
      }
      if (fireEvents && el.type !== 'hidden') {
        el.dispatchEvent(new Event('input', { bubbles: true }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
        try {
          if (jq) jq(el)?.trigger?.('change');
        } catch { /* ignore */ }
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

  if (!button) {
    // 검색 버튼을 확실히 찾지 못한 경우: 온나라 상세검색 입력칸 Enter로 검색을 실행한다.
    try { pressEnter(input!); } catch { /* ignore */ }
    return {
      clicked: true,
      desc: `입력칸 Enter <input${input!.name ? ` name=${input!.name}` : ''}>`,
      ...(actualFrom ? { actualFrom } : {}),
      ...(actualTo ? { actualTo } : {}),
    };
  }

  const desc = `<${button.tagName.toLowerCase()}${button.id ? `#${button.id}` : ''}${button.className ? `.${String(button.className).trim().split(/\s+/).slice(0, 2).join('.')}` : ''}>`;
  try {
    button.click();
  } catch { /* ignore */ }

  // 클릭으로 아무 요청도 일어나지 않으면 입력칸 Enter 폴백을 한 번 더 시도한다.
  if (input) {
    setTimeout(() => {
      if (w.__saide_search_net === state && state.started === 0 && !state.submitted) {
        try { pressEnter(input); } catch { /* ignore */ }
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
  /** 검색 버튼을 확실히 찾지 못해 표지 붙인 입력칸에서 Enter로 검색을 실행할 때 true */
  submitByEnter?: boolean;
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
  options?: { allowToggleClick?: boolean },
): Promise<PreparedAdvancedSearch> {
  const container = options?.allowToggleClick === false
    ? findAdvancedSearchContainer(root)
    : await openAdvancedSearchPanel(root);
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
    const origFromDigits = dateInputs[0]?.value ? dateDigits8(dateInputs[0].value) : null;
    const origToDigits = dateInputs[1]?.value ? dateDigits8(dateInputs[1].value) : null;

    // 5-0. 기간 프리셋 select('직접입력' 등) 또는 동일 연도 조회 시 연도 select를 먼저 맞춘다.
    if (dateCell) {
      for (const select of dateCell.querySelectorAll<HTMLSelectElement>('select')) {
        if (select.disabled) continue;
        const customOpt = [...select.options].find(opt =>
          /직접입력|직접선택|사용자지정|기간지정|기간선택/.test(normalizeText(opt.text)),
        );
        if (customOpt && select.value !== customOpt.value) {
          select.value = customOpt.value;
          dispatchChangeEvents(select);
        }
      }
    }
    const targetYear = criteria.dateFrom && criteria.dateTo && criteria.dateFrom.slice(0, 4) === criteria.dateTo.slice(0, 4)
      ? criteria.dateFrom.slice(0, 4)
      : null;
    if (targetYear) {
      for (const select of root.querySelectorAll<HTMLSelectElement>('select')) {
        if (select.disabled || !isVisible(select) || select.closest('.ui-datepicker')) continue;
        const yearOpts = [...select.options].filter(opt => /^(?:19|20)\d{2}년?$/.test(normalizeText(opt.text)));
        if (yearOpts.length < 2) continue;
        const matchOpt = yearOpts.find(opt => normalizeText(opt.text).startsWith(targetYear) || opt.value.trim() === targetYear);
        if (matchOpt && select.value !== matchOpt.value) {
          select.value = matchOpt.value;
          dispatchChangeEvents(select);
        }
      }
    }

    const touchedHiddens = new Set<HTMLInputElement>();
    const applyDateInput = (
      el: HTMLInputElement,
      isoDate: string,
      mark: string,
      isEnd: boolean,
    ): string => {
      const isHidden = (el.type || '').toLowerCase() === 'hidden';
      const formatted = formatDateForInput(isoDate, el.value, { isHidden, isEnd });
      setInputValue(el, formatted);
      el.setAttribute(mark, `${isoDate}|${formatted}`);
      if (isHidden) touchedHiddens.add(el);
      return formatted;
    };

    const syncCompanions = (el: HTMLInputElement, isoDate: string, mark: string, isEnd: boolean): void => {
      for (const companion of findCompanionDateHiddens(el, root)) {
        applyDateInput(companion, isoDate, mark, isEnd);
      }
    };

    if (dateInputs.length >= 2) {
      if (criteria.dateFrom) {
        effectiveDateRange.from = applyDateInput(dateInputs[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
        syncCompanions(dateInputs[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
      }
      if (criteria.dateTo) {
        effectiveDateRange.to = applyDateInput(dateInputs[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
        syncCompanions(dateInputs[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
      }

      // ★ 같은 문서의 다른 날짜 입력칸(상단 기본 검색바의 숨겨진 날짜 입력칸 포함)과 그 *_value 쌍도 동기화한다.
      const DATE_VALUE_RE = /^\d{4}[.\-/]\d{2}[.\-/]\d{2}$/;
      //   상세검색 컨테이너 안에 있더라도 보고일자 칸이 아니면(바깥 레이아웃 표 안의 빠른검색 줄 등) 동기화 대상이다.
      const otherDateInputs = [...root.querySelectorAll<HTMLInputElement>('input')]
        .filter(el =>
          !dateInputs.includes(el) &&
          !(dateCell?.contains(el)) &&
          isTextControl(el) &&
          DATE_VALUE_RE.test(el.value.trim()),
        );
      if (otherDateInputs.length >= 2) {
        if (criteria.dateFrom) {
          applyDateInput(otherDateInputs[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
          syncCompanions(otherDateInputs[0]!, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
        }
        if (criteria.dateTo) {
          applyDateInput(otherDateInputs[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
          syncCompanions(otherDateInputs[1]!, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
        }
      }

      // ★ 온나라 BMS hidden 날짜 필드 동기화:
      //   1) `searchsday_value`/`searcheday_value`, `reportsday`/`reporteday`, `startDt`/`endDt`, `bgnDe`/`endDe` 등 이름 매칭
      //   2) 기존 시작/종료 날짜 8자리 숫자와 값이 일치하는 hidden 미러 필드 매칭
      //   ※ `istotal`, `isAutoInfo`처럼 날짜와 무관한 필드에 `to`가 포함된 경우를 배제하기 위해 DATE_KEY_RE를 함께 검사한다.
      const HIDDEN_DATE_RE = /^\d{4}[.\-/]?\d{2}[.\-/]?\d{2}(?:\d{6})?$/;
      const DATE_KEY_RE = /(?:date|day|dt|ymd|de$)/i;
      const CURRENT_DATE_NAME_RE = /(?:^|[_-])(?:today|nowdate|curdate|sysdate|currentdate)(?:$|[_-])/i;
      const START_NAME_RE = /(?:start|from|bgn|sdate|sday|frdt|frdate|fdate|sdt|stdt|strt|srchfr|dt1|date1|day1)/i;
      const END_NAME_RE = /(?:end|to(?!day|tal)|edate|eday|todt|todate|tdate|edt|eddt|srchto|dt2|date2|day2)/i;
      const distinctOriginals = Boolean(origFromDigits && origToDigits && origFromDigits !== origToDigits);

      for (const hidden of root.querySelectorAll<HTMLInputElement>('input[type="hidden"]')) {
        if (touchedHiddens.has(hidden)) continue;
        if (CURRENT_DATE_NAME_RE.test(hidden.name) || CURRENT_DATE_NAME_RE.test(hidden.id)) continue;
        const val = hidden.value.trim();
        const key = `${hidden.name} ${hidden.id}`.trim();
        const hasDateValue = HIDDEN_DATE_RE.test(val);
        const hasDateKey = DATE_KEY_RE.test(hidden.name) || DATE_KEY_RE.test(hidden.id);
        if (!hasDateValue && !hasDateKey) continue;

        const isStartByName = START_NAME_RE.test(key) && !END_NAME_RE.test(key);
        const isEndByName = END_NAME_RE.test(key) && !START_NAME_RE.test(key);

        if (criteria.dateFrom && isStartByName && (hasDateValue || hasDateKey)) {
          applyDateInput(hidden, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
        } else if (criteria.dateTo && isEndByName && (hasDateValue || hasDateKey)) {
          applyDateInput(hidden, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
        } else if (hasDateValue && distinctOriginals) {
          const valDigits = dateDigits8(val);
          if (criteria.dateFrom && valDigits === origFromDigits) {
            applyDateInput(hidden, criteria.dateFrom, SEARCH_DATE_FROM_MARK, false);
          } else if (criteria.dateTo && valDigits === origToDigits) {
            applyDateInput(hidden, criteria.dateTo, SEARCH_DATE_TO_MARK, true);
          }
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
  //    온나라는 상세검색 입력칸에서 Enter를 눌러도 검색이 실행되므로, 버튼을 확실히 찾지 못하면
  //    엉뚱한 요소를 누르는 대신 입력칸 Enter로 검색한다.
  for (const old of root.querySelectorAll(`[${SEARCH_SUBMIT_MARK}]`)) old.removeAttribute(SEARCH_SUBMIT_MARK);
  for (const old of root.querySelectorAll(`[${SEARCH_INPUT_MARK}]`)) old.removeAttribute(SEARCH_INPUT_MARK);
  const enterInput = primaryInput ?? findEnterTargetInput(container);
  if (enterInput) enterInput.setAttribute(SEARCH_INPUT_MARK, '1');

  const submitBtn = findSearchSubmitButton(root, container);
  if (!submitBtn) {
    if (enterInput) {
      return {
        submitButton: null,
        submitByEnter: true,
        applied,
        missing,
        unsupported,
        effectiveDateRange,
        buttonDescription: `입력칸 Enter(${enterInput.name || enterInput.id || 'input'})`,
      };
    }
    return {
      submitButton: null,
      applied,
      missing,
      unsupported,
      effectiveDateRange,
      error: '상세검색 조건을 입력했으나 검색 실행 버튼(돋보기)과 Enter를 누를 입력칸을 모두 찾지 못했습니다.',
    };
  }

  submitBtn.setAttribute(SEARCH_SUBMIT_MARK, '1');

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

/** Enter로 검색을 실행할 상세검색 입력칸: 제목 칸을 우선하고 없으면 처음 보이는 글자 입력칸 */
function findEnterTargetInput(container: HTMLElement): HTMLInputElement | null {
  const pairs = collectHeaderPairs(container);
  const titleCell = findPair(pairs, ['제목', '문서제목']);
  const titleInput = titleCell ? [...titleCell.querySelectorAll('input')].find(el => isTextControl(el) && isVisible(el) && !el.readOnly) : undefined;
  if (titleInput) return titleInput;
  return [...container.querySelectorAll('input')].find(el => isTextControl(el) && isVisible(el) && !el.readOnly) ?? null;
}

/** 입력칸에서 Enter 키를 누른 것처럼 keydown/keypress/keyup을 보낸다(keyCode·which 13 포함). */
export function dispatchEnterKey(input: HTMLElement): void {
  const view = input.ownerDocument?.defaultView ?? window;
  const KeyboardCtor = view.KeyboardEvent ?? KeyboardEvent;
  try { input.focus(); } catch { /* ignore */ }
  for (const type of ['keydown', 'keypress', 'keyup']) {
    const ev = new KeyboardCtor(type, { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true });
    // ★ Chrome은 생성자 옵션의 keyCode/which를 무시한다. 온나라 `if (event.keyCode == 13)` 핸들러를 위해 직접 정의한다.
    for (const prop of ['keyCode', 'which', 'charCode']) {
      try { Object.defineProperty(ev, prop, { get: () => (prop === 'charCode' && type !== 'keypress' ? 0 : 13) }); } catch { /* ignore */ }
    }
    input.dispatchEvent(ev);
  }
}

/**
 * 문서등록대장 상세검색을 열고 조건을 채운 뒤 검색 버튼까지 실행한다.
 */
export async function executeAdvancedSearchInDom(
  criteria: AdvancedSearchCriteria,
  root: ParentNode = document,
): Promise<AdvancedSearchExecutionResult> {
  const prepared = await prepareAdvancedSearchInDom(criteria, root);
  if (!prepared.submitButton && prepared.submitByEnter) {
    const input = root.querySelector<HTMLInputElement>(`[${SEARCH_INPUT_MARK}]`);
    if (input) {
      input.removeAttribute(SEARCH_INPUT_MARK);
      dispatchEnterKey(input);
      return {
        submitted: true,
        applied: prepared.applied,
        missing: prepared.missing,
        unsupported: prepared.unsupported,
        effectiveDateRange: prepared.effectiveDateRange,
        ...(prepared.buttonDescription ? { buttonDescription: prepared.buttonDescription } : {}),
      };
    }
  }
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
