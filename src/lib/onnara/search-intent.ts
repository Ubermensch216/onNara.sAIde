/**
 * `/검색` — 온나라 문서등록대장 상세검색 조건 스키마 및 자연어 해석기.
 *
 * ★ `@일정`([lib/schedule/intent.ts])과 같은 원칙을 따른다.
 *   1) 로컬 모델은 자연어를 JSON 스키마로 구조화만 한다.
 *   2) 날짜 범위와 체크박스 옵션(부분 문자열이 겹치는 항목들)은 코드가 검산한다.
 *   3) Ollama가 꺼져 있거나 실패해도 규칙 기반 폴백으로 검색이 동작한다.
 *   4) 사용자가 기간을 말하지 않으면 `dateFrom`/`dateTo`를 비워 두고 온나라 화면의
 *      기본 기간을 그대로 유지한다.
 */

import { extractDateRange } from '@/lib/schedule/nl-date';
import { normalizeDate } from '@/lib/schedule/intent';
import type { DocumentListLocation } from './document-navigation';

/* ── 명령 상수 ─────────────────────────────────────────── */

export const SEARCH_PRESET_ID = 'doc-search';
/** 결과가 AI 창에 테이블로 남는 명령이므로 `/` 그룹이다. */
export const SEARCH_SLASH = '/검색';
export const SEARCH_ALIASES = ['/search', '/find', '/문서검색'];

/* ── 온나라 문서등록대장 상세검색 17개 옵션 상수 ────────── */

export const DOCUMENT_STATUSES = [
  '종료',
  '발송대기',
  '발송',
  '접수',
  '담당확인',
  '반송',
  '이송',
  '경유',
  '발송안함',
] as const;
export type DocumentStatusOption = (typeof DOCUMENT_STATUSES)[number];

export const DISCLOSURE_OPTIONS = ['전체', '공개', '부분공개', '비공개'] as const;
export type DisclosureOption = (typeof DISCLOSURE_OPTIONS)[number];

export const DOC_DIRECTIONS = ['생산문서', '접수문서'] as const;
export type DocDirectionOption = (typeof DOC_DIRECTIONS)[number];

export const DOC_KINDS = ['전자', '비전자'] as const;
export type DocKindOption = (typeof DOC_KINDS)[number];

export const ENFORCEMENT_TYPES = ['대내', '대외', '대내외'] as const;
export type EnforcementTypeOption = (typeof ENFORCEMENT_TYPES)[number];

export const SEPARATION_TYPES = ['분리등록 문서', '미분리등록 문서'] as const;
export type SeparationTypeOption = (typeof SEPARATION_TYPES)[number];

export const REG_CATEGORIES = [
  '일반문서',
  '일반문서 접수',
  '도면류',
  '도면류 접수',
  '사진.필름류',
  '녹음.동영상류',
  '카드류',
] as const;
export type RegCategoryOption = (typeof REG_CATEGORIES)[number];

export const SPECIAL_RECORDS = [
  '대통령관련',
  '비밀',
  '개별관리',
  '저작권보호',
  '특수규격',
] as const;
export type SpecialRecordOption = (typeof SPECIAL_RECORDS)[number];

export interface AdvancedSearchCriteria {
  /** 제목 (온나라 규칙: AND 검색은 `&`로 구분) */
  title?: string;
  /** 키워드 */
  keyword?: string;
  /** 문서번호 */
  documentNumber?: string;
  /** 보고경로내 사용자 역할 (예: 전체, 기안자, 검토자, 협조자, 결재자, 보고자) */
  routeUserRole?: string;
  /** 보고경로내 사용자 이름 */
  routeUserName?: string;
  /** 처리 상태 (복수 선택) */
  statuses?: DocumentStatusOption[];
  /** 공개여부 */
  disclosure?: DisclosureOption;
  /** 단위과제카드 (팝업 전용 화면에서는 미적용 경고로 안내) */
  taskCard?: string;
  /** 보고일자 시작 (YYYY-MM-DD). 비어 있으면 온나라 기본 기간 유지 */
  dateFrom?: string;
  /** 보고일자 종료 (YYYY-MM-DD). 비어 있으면 온나라 기본 기간 유지 */
  dateTo?: string;
  /** 수(발)신자 */
  sender?: string;
  /** 문서구분 (생산문서 / 접수문서) */
  docDirections?: DocDirectionOption[];
  /** 문서종류 (전자 / 비전자) */
  docKinds?: DocKindOption[];
  /** 시행구분 (대내 / 대외 / 대내외) */
  enforcementTypes?: EnforcementTypeOption[];
  /** 분리등록여부 (분리등록 문서 / 미분리등록 문서) */
  separationTypes?: SeparationTypeOption[];
  /** 생산등록번호 */
  prodRegNumber?: string;
  /** 이미지검색 체크박스 (30초 타임아웃 위험) */
  imageSearch?: boolean;
  /** 등록구분 */
  regCategories?: RegCategoryOption[];
  /** 특수기록물 */
  specialRecords?: SpecialRecordOption[];
}

/* ── 검색 결과 데이터 모델 (메시지 영속화 및 UI 공유) ───── */

export interface SearchResultRow {
  /** 행 식별자 (sourceDocId 또는 목록 키) */
  id: string;
  /** 번호 (문서등록대장 일련번호, 예: '14347') */
  rowNumber: string;
  /** 보고일자 (예: '2026.12.03') */
  reportDate: string;
  /** 공문 제목 */
  title: string;
  /** 수(발)신자 */
  sender: string;
  /** 처리 상태 원문 (예: '접수', '종료', '반송') */
  status: string;
  /** 보고자 (툴팁 보조) */
  reporter?: string;
  /** 붙임/첨부 아이콘 감지 여부 */
  hasAttachment?: boolean;
  /** 검색 결과 내 페이지 번호 (1부터 시작) */
  pageNumber: number;
}

export interface DocumentSearchResult {
  /** 사용자가 입력한 원본 검색 지시 */
  query: string;
  /** 해석된 검색 조건 */
  criteria: AdvancedSearchCriteria;
  /** 실제 적용된 검색 조건 요약 라벨 (기본 기간 포함) */
  appliedLabels: string[];
  /** 미적용·주의 안내 문구 (단위과제카드, 이미지검색 등) */
  warnings?: string[];
  /** 검색 대상 목록 이름 (예: '문서등록대장(감사담당관)') */
  listName: string;
  /** 전체 검색 결과 건수 */
  totalCount: number;
  /** 수집 상한에 도달해 일부만 표시하는지 여부 */
  truncated: boolean;
  /** 검색 결과 행 목록 */
  rows: SearchResultRow[];
  /** 페이지 번호별 목록 복원 위치 (다운로드 시 원본 화면과 무관하게 복원) */
  pageLocations: Record<number, DocumentListLocation>;
  /** 검색 수행 온나라 출처 URL */
  originUrl: string;
  /** 검색 실행 시각 (ms) */
  searchedAt: number;
}

/* ── Ollama JSON Schema ────────────────────────────────── */

export const ADVANCED_SEARCH_SCHEMA = {
  type: 'object',
  properties: {
    title: { type: 'string' },
    keyword: { type: 'string' },
    documentNumber: { type: 'string' },
    routeUserRole: { type: 'string' },
    routeUserName: { type: 'string' },
    statuses: { type: 'array', items: { type: 'string', enum: [...DOCUMENT_STATUSES] } },
    disclosure: { type: 'string', enum: [...DISCLOSURE_OPTIONS] },
    taskCard: { type: 'string' },
    dateFrom: { type: 'string' },
    dateTo: { type: 'string' },
    sender: { type: 'string' },
    docDirections: { type: 'array', items: { type: 'string', enum: [...DOC_DIRECTIONS] } },
    docKinds: { type: 'array', items: { type: 'string', enum: [...DOC_KINDS] } },
    enforcementTypes: { type: 'array', items: { type: 'string', enum: [...ENFORCEMENT_TYPES] } },
    separationTypes: { type: 'array', items: { type: 'string', enum: [...SEPARATION_TYPES] } },
    prodRegNumber: { type: 'string' },
    imageSearch: { type: 'boolean' },
    regCategories: { type: 'array', items: { type: 'string', enum: [...REG_CATEGORIES] } },
    specialRecords: { type: 'array', items: { type: 'string', enum: [...SPECIAL_RECORDS] } },
  },
} as const;

function pad(value: number): string {
  return String(value).padStart(2, '0');
}

function iso(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/**
 * 상세검색 조건 추출 시스템 프롬프트.
 * 지시는 영어, 예시는 한국어 실무 문장으로 구성한다(소형 모델 형식 안정성).
 */
export function buildSearchIntentPrompt(now: Date = new Date()): string {
  const today = iso(now);
  const year = now.getFullYear();
  const prevMonth = new Date(year, now.getMonth() - 1, 1);
  const prevMonthEnd = new Date(year, now.getMonth(), 0);
  const prevFrom = iso(prevMonth);
  const prevTo = iso(prevMonthEnd);

  return [
    'You convert a Korean public-servant\'s search request for the On-Nara Document Registration Ledger (문서등록대장 상세검색) into a JSON object.',
    `Today is ${today}. Time zone: Asia/Seoul.`,
    '',
    'Output STRICTLY a single JSON object containing ONLY the fields explicitly requested by the user. Omit unspecified fields.',
    '',
    'Fields:',
    '- title: string (words to search in document title ONLY; join multiple AND keywords with " & " as required by On-Nara. OMIT if the user only filters by sender, routeUserName, documentNumber, prodRegNumber, taskCard, keyword, dates, or checkboxes)',
    '- keyword: string (only when user explicitly mentions "키워드")',
    '- documentNumber: string (문서번호)',
    '- routeUserRole: string (optional role like "전체", "보고자", "기안자", "검토자", "협조자", "결재자")',
    '- routeUserName: string (person name in approval route)',
    `- statuses: array of [${DOCUMENT_STATUSES.join(', ')}]`,
    `- disclosure: one of [${DISCLOSURE_OPTIONS.join(', ')}]`,
    '- taskCard: string (단위과제카드)',
    '- dateFrom: "YYYY-MM-DD" (OMIT if the user did NOT mention any date or period!)',
    '- dateTo: "YYYY-MM-DD" (OMIT if the user did NOT mention any date or period!)',
    '- sender: string (수신자 or 발신자 or 수(발)신자 — agency/department name)',
    `- docDirections: array of [${DOC_DIRECTIONS.join(', ')}] ("생산", "기안" -> "생산문서"; "접수", "받은" -> "접수문서")`,
    `- docKinds: array of [${DOC_KINDS.join(', ')}]`,
    `- enforcementTypes: array of [${ENFORCEMENT_TYPES.join(', ')}]`,
    `- separationTypes: array of [${SEPARATION_TYPES.join(', ')}]`,
    '- prodRegNumber: string (생산등록번호)',
    '- imageSearch: boolean (true only if user asks for 이미지검색 / 이미지 첨부 문서)',
    `- regCategories: array of [${REG_CATEGORIES.join(', ')}]`,
    `- specialRecords: array of [${SPECIAL_RECORDS.join(', ')}]`,
    '',
    'CRITICAL RULES:',
    '- If the user does NOT mention any date/period, DO NOT output dateFrom or dateTo.',
    '- NEVER copy or duplicate sender, routeUserName, documentNumber, prodRegNumber, taskCard, or keyword into title. Only output title when the user explicitly requests title search ("제목") or gives a separate subject/topic keyword.',
    '- Do NOT put general search phrases or discourse fillers like "이 중에서", "그 중에서", "찾아줘", "검색해줘", "공문", "문서", "것만" into title.',
    '- Preserve exact Korean department/person names without particles (조사 제거: "인사과에서" -> "인사과").',
    '',
    'Examples:',
    'User: "이 중에서 수발신자가 상수도인것만 찾아줘."',
    '→ {"sender":"상수도"}',
    '',
    'User: "보고자가 박경범인 문서 찾아줘"',
    '→ {"routeUserRole":"보고자","routeUserName":"박경범"}',
    '',
    'User: "문서번호가 감사담당관-1234인 공문"',
    '→ {"documentNumber":"감사담당관-1234"}',
    '',
    'User: "지난달 부산광역시 인사과에서 온 휴직 관련 접수문서 찾아줘"',
    `→ {"title":"휴직","sender":"부산광역시 인사과","dateFrom":"${prevFrom}","dateTo":"${prevTo}","docDirections":["접수문서"]}`,
    '',
    'User: "제목에 정부합동감사랑 자료가 둘 다 들어가고 보고자가 박경범인 문서"',
    '→ {"title":"정부합동감사 & 자료","routeUserRole":"보고자","routeUserName":"박경범"}',
    '',
    'User: "반송되거나 발송대기 상태인 대외 비공개 생산문서"',
    '→ {"statuses":["반송","발송대기"],"enforcementTypes":["대외"],"disclosure":"비공개","docDirections":["생산문서"]}',
    '',
    'User: "환경법령 위반사례"',
    '→ {"title":"환경법령 위반사례"}',
    '',
    'User: "2020년부터 2026년까지 인사발령&승진"',
    '→ {"title":"인사발령 & 승진","dateFrom":"2020-01-01","dateTo":"2026-12-31"}',
  ].join('\n');
}

/* ── 유틸리티 & 정규화 ─────────────────────────────────── */

function cleanString(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.replace(/\s+/g, ' ').trim();
  return trimmed || undefined;
}

function filterAllowed<T extends string>(value: unknown, allowed: readonly T[]): T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const allowedSet = new Set<string>(allowed);
  const picked = [...new Set(
    value
      .map(item => (typeof item === 'string' ? item.trim() : ''))
      .filter((item): item is T => allowedSet.has(item)),
  )];
  return picked.length ? picked : undefined;
}

function parseJson(text: string): unknown {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    const match = /\{[\s\S]*\}/.exec(raw);
    if (!match) return null;
    try {
      return JSON.parse(match[0]);
    } catch {
      return null;
    }
  }
}

export function normalizeCriteria(raw: unknown): AdvancedSearchCriteria {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const obj = raw as Record<string, unknown>;
  const out: AdvancedSearchCriteria = {};

  const title = cleanString(obj.title);
  if (title) out.title = title;
  const keyword = cleanString(obj.keyword);
  if (keyword) out.keyword = keyword;
  const documentNumber = cleanString(obj.documentNumber);
  if (documentNumber) out.documentNumber = documentNumber;
  const routeUserRole = cleanString(obj.routeUserRole);
  if (routeUserRole) out.routeUserRole = routeUserRole;
  const routeUserName = cleanString(obj.routeUserName);
  if (routeUserName) out.routeUserName = routeUserName;
  const taskCard = cleanString(obj.taskCard);
  if (taskCard) out.taskCard = taskCard;
  const sender = cleanString(obj.sender);
  if (sender) out.sender = sender;
  const prodRegNumber = cleanString(obj.prodRegNumber);
  if (prodRegNumber) out.prodRegNumber = prodRegNumber;

  const statuses = filterAllowed(obj.statuses, DOCUMENT_STATUSES);
  if (statuses) out.statuses = statuses;

  const rawDisclosure = cleanString(obj.disclosure);
  if (rawDisclosure && (DISCLOSURE_OPTIONS as readonly string[]).includes(rawDisclosure) && rawDisclosure !== '전체') {
    out.disclosure = rawDisclosure as DisclosureOption;
  }

  const from = normalizeDate(obj.dateFrom);
  const to = normalizeDate(obj.dateTo);
  if (from && to) {
    const [start, end] = from <= to ? [from, to] : [to, from];
    out.dateFrom = start;
    out.dateTo = end;
  } else if (from) {
    out.dateFrom = from;
  } else if (to) {
    out.dateTo = to;
  }

  const docDirections = filterAllowed(obj.docDirections, DOC_DIRECTIONS);
  if (docDirections) out.docDirections = docDirections;
  const docKinds = filterAllowed(obj.docKinds, DOC_KINDS);
  if (docKinds) out.docKinds = docKinds;
  const enforcementTypes = filterAllowed(obj.enforcementTypes, ENFORCEMENT_TYPES);
  if (enforcementTypes) out.enforcementTypes = enforcementTypes;
  const separationTypes = filterAllowed(obj.separationTypes, SEPARATION_TYPES);
  if (separationTypes) out.separationTypes = separationTypes;
  if (obj.imageSearch === true) out.imageSearch = true;
  const regCategories = filterAllowed(obj.regCategories, REG_CATEGORIES);
  if (regCategories) out.regCategories = regCategories;
  const specialRecords = filterAllowed(obj.specialRecords, SPECIAL_RECORDS);
  if (specialRecords) out.specialRecords = specialRecords;

  return out;
}

export function hasAnyCriteria(criteria: AdvancedSearchCriteria): boolean {
  return Boolean(
    criteria.title
    || criteria.keyword
    || criteria.documentNumber
    || criteria.routeUserName
    || criteria.statuses?.length
    || (criteria.disclosure && criteria.disclosure !== '전체')
    || criteria.taskCard
    || criteria.dateFrom
    || criteria.dateTo
    || criteria.sender
    || criteria.docDirections?.length
    || criteria.docKinds?.length
    || criteria.enforcementTypes?.length
    || criteria.separationTypes?.length
    || criteria.prodRegNumber
    || criteria.imageSearch
    || criteria.regCategories?.length
    || criteria.specialRecords?.length,
  );
}

/* ── 코드 기반 규칙 파서 & 검산기 (오프라인 폴백 겸용) ──── */

/**
 * 명시적 옵션(체크박스·드롭다운)과 날짜를 문장에서 코드로 추출한다.
 * ★ 긴 이름부터 소비해 부분 문자열 충돌(예: `발송대기` vs `발송`, `대내외` vs `대내`)을 막는다.
 */
function extractExplicitOptions(prompt: string): {
  partial: AdvancedSearchCriteria;
  stripped: string;
} {
  let text = prompt.replace(/\s+/g, ' ').trim();
  const partial: AdvancedSearchCriteria = {};

  // 1. 상태 (긴 토큰 우선: 발송대기·발송안함·담당확인 → 나머지)
  const statuses: DocumentStatusOption[] = [];
  const statusTokens: Array<{ pattern: RegExp; value: DocumentStatusOption }> = [
    { pattern: /발송\s*대기/g, value: '발송대기' },
    { pattern: /발송\s*안함/g, value: '발송안함' },
    { pattern: /담당\s*확인/g, value: '담당확인' },
    { pattern: /(?:상태\s*[:=]?\s*)?종료(?:된|상태|문서)?/g, value: '종료' },
    { pattern: /(?:상태\s*[:=]?\s*)?반송(?:된|상태|문서)?/g, value: '반송' },
    { pattern: /(?:상태\s*[:=]?\s*)?이송(?:된|상태|문서)?/g, value: '이송' },
    { pattern: /(?:상태\s*[:=]?\s*)?경유(?:된|상태|문서)?/g, value: '경유' },
    // `접수문서`/`일반문서 접수`와 겹치지 않게 `상태` 문맥이거나 단독 토큰인 경우만 상태 '접수'로 본다.
    { pattern: /(?:상태\s*[:=는은이가]?\s*|처리상태\s*[:=]?\s*)접수/g, value: '접수' },
    { pattern: /(?:상태\s*[:=는은이가]?\s*|처리상태\s*[:=]?\s*)발송(?![대안])/g, value: '발송' },
  ];
  for (const { pattern, value } of statusTokens) {
    if (pattern.test(text)) {
      statuses.push(value);
      text = text.replace(pattern, ' ');
    }
  }
  if (statuses.length) partial.statuses = [...new Set(statuses)];

  // 2. 문서구분
  const directions: DocDirectionOption[] = [];
  if (/생산\s*문서/.test(text)) {
    directions.push('생산문서');
    text = text.replace(/생산\s*문서/g, ' ');
  }
  if (/접수\s*문서/.test(text)) {
    directions.push('접수문서');
    text = text.replace(/접수\s*문서/g, ' ');
  }
  if (directions.length) partial.docDirections = directions;

  // 3. 시행구분 (대내외 먼저!)
  const enforcements: EnforcementTypeOption[] = [];
  if (/대내외/.test(text)) {
    enforcements.push('대내외');
    text = text.replace(/대내외/g, ' ');
  }
  if (/대내(?![외])/.test(text)) {
    enforcements.push('대내');
    text = text.replace(/대내(?![외])/g, ' ');
  }
  if (/대외/.test(text)) {
    enforcements.push('대외');
    text = text.replace(/대외/g, ' ');
  }
  if (enforcements.length) partial.enforcementTypes = enforcements;

  // 4. 공개여부 (부분공개·비공개 먼저!)
  if (/부분\s*공개/.test(text)) {
    partial.disclosure = '부분공개';
    text = text.replace(/부분\s*공개/g, ' ');
  } else if (/비\s*공개/.test(text)) {
    partial.disclosure = '비공개';
    text = text.replace(/비\s*공개/g, ' ');
  } else if (/(?:공개여부\s*[:=]?\s*|공개\s*문서|공개만)/.test(text)) {
    partial.disclosure = '공개';
    text = text.replace(/공개여부\s*[:=]?\s*공개|공개\s*문서|공개만/g, ' ');
  }

  // 5. 분리등록여부 (미분리 먼저!)
  const separations: SeparationTypeOption[] = [];
  if (/미분리\s*등록(?:\s*문서)?/.test(text)) {
    separations.push('미분리등록 문서');
    text = text.replace(/미분리\s*등록(?:\s*문서)?/g, ' ');
  }
  if (/(?<!미)분리\s*등록(?:\s*문서)?/.test(text)) {
    separations.push('분리등록 문서');
    text = text.replace(/(?<!미)분리\s*등록(?:\s*문서)?/g, ' ');
  }
  if (separations.length) partial.separationTypes = separations;

  // 6. 문서종류 (비전자 먼저!)
  const kinds: DocKindOption[] = [];
  if (/비전자(?:\s*문서)?/.test(text)) {
    kinds.push('비전자');
    text = text.replace(/비전자(?:\s*문서)?/g, ' ');
  }
  if (/(?<!비)전자\s*문서|문서종류\s*[:=]?\s*전자/.test(text)) {
    kinds.push('전자');
    text = text.replace(/(?<!비)전자\s*문서|문서종류\s*[:=]?\s*전자/g, ' ');
  }
  if (kinds.length) partial.docKinds = kinds;

  // 7. 이미지검색
  if (/이미지\s*검색|이미지\s*(?:가\s*)?첨부/.test(text)) {
    partial.imageSearch = true;
    text = text.replace(/이미지\s*검색|이미지\s*(?:가\s*)?첨부(?:된\s*문서)?/g, ' ');
  }

  // 8. 등록구분 (긴 이름 우선)
  const regCategories: RegCategoryOption[] = [];
  const regTokens: Array<{ pattern: RegExp; value: RegCategoryOption }> = [
    { pattern: /일반\s*문서\s*접수/g, value: '일반문서 접수' },
    { pattern: /도면류\s*접수/g, value: '도면류 접수' },
    { pattern: /일반\s*문서/g, value: '일반문서' },
    { pattern: /도면류/g, value: '도면류' },
    { pattern: /사진[.\s·]*필름류/g, value: '사진.필름류' },
    { pattern: /녹음[.\s·]*동영상류/g, value: '녹음.동영상류' },
    { pattern: /카드류/g, value: '카드류' },
  ];
  for (const { pattern, value } of regTokens) {
    if (pattern.test(text)) {
      regCategories.push(value);
      text = text.replace(pattern, ' ');
    }
  }
  if (regCategories.length) partial.regCategories = [...new Set(regCategories)];

  // 9. 특수기록물
  const specialRecords: SpecialRecordOption[] = [];
  for (const item of SPECIAL_RECORDS) {
    const pattern = new RegExp(item.replace(/\s+/g, '\\s*'), 'g');
    if (pattern.test(text)) {
      specialRecords.push(item);
      text = text.replace(pattern, ' ');
    }
  }
  if (specialRecords.length) partial.specialRecords = specialRecords;

  return { partial, stripped: text.replace(/\s+/g, ' ').trim() };
}

const NEGATED_OR_EMPTY_FIELD_VALUE_RE = /^(?:아니라|아닌|말고|말구|빼고|제외|없이|없는|없음|전체|모두|아무거나)(?:\s|$)/;

/**
 * 명시적 키:값(`수발신자:상수도`)과 자연어 필드 지정(`수발신자가 상수도인것만`, `보고자가 박경범인`)을 추출한다.
 */
function extractExplicitNamedFields(input: string): {
  fields: AdvancedSearchCriteria;
  rest: string;
} {
  let rest = input.replace(/\s+/g, ' ').trim();
  const fields: AdvancedSearchCriteria = {};

  const pullField = (pattern: RegExp, rejectValue?: RegExp): string | undefined => {
    const match = pattern.exec(rest);
    if (!match?.[1]) return undefined;
    const cleaned = match[1].trim().replace(/^['"「『]+|['"」』]+$/g, '').trim();
    if (!cleaned || rejectValue?.test(cleaned)) return undefined;
    rest = `${rest.slice(0, match.index)} ${rest.slice(match.index + match[0].length)}`.replace(/\s+/g, ' ').trim();
    return cleaned;
  };

  // 1. 명시적 라벨:값 형태 (콤마·줄바꿈·다음 라벨 전까지)
  const NEXT_LABEL = '(?=\\s+(?:제목|키워드|문서번호|생산등록번호|수\\(?발\\)?신자|수신자|발신자|보고자|기안자|검토자|협조자|결재자|단위과제카드|단위과제|상태|기간|보고일자)\\s*[:=]|\\s*,|$)';
  const kvPatterns: Array<{ key: keyof AdvancedSearchCriteria; regex: RegExp; role?: string }> = [
    { key: 'title', regex: new RegExp(`제목\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'keyword', regex: new RegExp(`키워드\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'prodRegNumber', regex: new RegExp(`생산등록번호\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'documentNumber', regex: new RegExp(`문서번호\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'sender', regex: new RegExp(`(?:수\\(?발\\)?신자|수신자|발신자)\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'taskCard', regex: new RegExp(`(?:단위과제카드|단위과제)\\s*[:=]\\s*(.+?)${NEXT_LABEL}`) },
    { key: 'routeUserName', regex: new RegExp(`보고자\\s*[:=]\\s*(.+?)${NEXT_LABEL}`), role: '보고자' },
    { key: 'routeUserName', regex: new RegExp(`기안자\\s*[:=]\\s*(.+?)${NEXT_LABEL}`), role: '기안자' },
    { key: 'routeUserName', regex: new RegExp(`검토자\\s*[:=]\\s*(.+?)${NEXT_LABEL}`), role: '검토자' },
    { key: 'routeUserName', regex: new RegExp(`협조자\\s*[:=]\\s*(.+?)${NEXT_LABEL}`), role: '협조자' },
    { key: 'routeUserName', regex: new RegExp(`결재자\\s*[:=]\\s*(.+?)${NEXT_LABEL}`), role: '결재자' },
  ];

  for (const item of kvPatterns) {
    const val = pullField(item.regex);
    if (!val) continue;
    if (item.key === 'routeUserName') {
      fields.routeUserName = val;
      if (item.role) fields.routeUserRole = item.role;
    } else {
      (fields as Record<string, unknown>)[item.key] = val;
    }
  }

  // 2. 자연어 필드 지정 (`수발신자가 상수도인것만`, `보고자가 박경범인 문서`, `문서번호에 1234 들어간` 등)
  const NL_NEXT_FIELD = '(?:제목|키워드|문서번호|생산등록번호|수\\(?발\\)?신자|수신자|발신자|보고자|기안자|검토자|협조자|결재자|단위과제카드|단위과제|상태|기간|보고일자)(?:\\s*[:=]|(?:가|이|는|은|에|에서|으로|로)?\\s)';
  const NL_END = `(?:\\s*(?:인\\s*(?:것|거|문서|공문서?|자료)(?:만|들|도)?|인(?=\\s|$|[.,!?])|이면서(?=\\s|$|[.,!?])|이고(?=\\s|$|[.,!?])|이며(?=\\s|$|[.,!?])|면서(?=\\s|$|[.,!?])|(?:이|가|을|를)?\\s*(?:포함(?:된|되어|돼|하는)?|들어간|들어가(?:는|고)?|해당(?:하는|되는)?)(?=\\s|$|[.,!?]))|만(?=\\s|$|[.,!?])|(?=\\s*,|\\s+${NL_NEXT_FIELD}|\\s+(?:공문서?|문서|관련|찾아|검색|조회|보여|알려)|[.,!?]|$))`;

  const nlPatterns: Array<{ key: keyof AdvancedSearchCriteria; regex: RegExp; role?: string }> = [
    { key: 'sender', regex: new RegExp(`(?:수\\(?발\\)?신자|수신자|발신자)(?:가|이|는|은|에|에서|으로|로)?\\s+(.+?)${NL_END}`) },
    { key: 'prodRegNumber', regex: new RegExp(`생산등록번호(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`) },
    { key: 'documentNumber', regex: new RegExp(`문서번호(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`) },
    { key: 'taskCard', regex: new RegExp(`(?:단위과제카드|단위과제)(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`) },
    { key: 'keyword', regex: new RegExp(`키워드(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`) },
    { key: 'routeUserName', regex: new RegExp(`보고자(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`), role: '보고자' },
    { key: 'routeUserName', regex: new RegExp(`기안자(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`), role: '기안자' },
    { key: 'routeUserName', regex: new RegExp(`검토자(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`), role: '검토자' },
    { key: 'routeUserName', regex: new RegExp(`협조자(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`), role: '협조자' },
    { key: 'routeUserName', regex: new RegExp(`결재자(?:가|이|는|은|에)?\\s+(.+?)${NL_END}`), role: '결재자' },
    { key: 'title', regex: new RegExp(`제목(?:이|은|에)?\\s+(.+?)${NL_END}`) },
  ];

  for (const item of nlPatterns) {
    if (fields[item.key]) continue;
    const val = pullField(item.regex, NEGATED_OR_EMPTY_FIELD_VALUE_RE);
    if (!val) continue;
    if (item.key === 'routeUserName') {
      fields.routeUserName = val;
      if (item.role) fields.routeUserRole = item.role;
    } else {
      (fields as Record<string, unknown>)[item.key] = val;
    }
  }

  return { fields, rest };
}

/**
 * 키:값 형식(`제목:휴직`, `수발신자:인사과`, `보고자:박경범` 등)과 자연어 필드·규칙 옵션을 파싱한다.
 * Ollama가 꺼져 있을 때의 오프라인 폴백 파서로 사용한다.
 */
export function parseSearchCriteriaFromRules(
  prompt: string,
  now: Date = new Date(),
): AdvancedSearchCriteria {
  const raw = String(prompt || '').replace(/\s+/g, ' ').trim();
  if (!raw) return {};

  const { partial, stripped } = extractExplicitOptions(raw);
  const { fields, rest } = extractExplicitNamedFields(stripped);
  const criteria: AdvancedSearchCriteria = { ...partial, ...fields };

  const dateRange = extractDateRange(raw, now);
  if (dateRange) {
    criteria.dateFrom = dateRange.from;
    criteria.dateTo = dateRange.to;
  }

  // 날짜·명령 꼬리 문구를 떼어 내고 남은 글자가 있으면 제목으로 쓴다(아직 제목/키워드가 없을 때).
  if (!criteria.title && !criteria.keyword) {
    const cleaned = rest
      .replace(/\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2}(?:\s*(?:부터|에서|~|-)\s*\d{4}[.\-/]\s*\d{1,2}[.\-/]\s*\d{1,2})?/g, ' ')
      .replace(/(?:최근|지난)\s*\d+\s*(?:일|주일?|개월|달|년)/g, ' ')
      .replace(/(?:오늘|금일|어제|전일|그저께|그제|이번\s*주|금주|지난\s*주|저번\s*주|전주|이번\s*달|이달|금월|지난\s*달|저번\s*달|전월|올해|금년|작년|지난해|전년|\d{4}\s*년(?:도)?|\d{1,2}\s*월(?:\s*\d{1,2}\s*일)?(?:\s*(?:부터|에서|~|-)\s*(?:\d{4}\s*년\s*)?\d{1,2}\s*월)?)/g, ' ')
      .replace(/제목(?:은|이|을)?\s*(?:말고|말구|아니라|빼고|제외|없이)/g, ' ')
      .replace(/(?:(?:이|그)\s*중(?:에서)?|중에서|여기(?:서|에서)|인\s*(?:것|거)(?:만|들)?|것만|문서등록대장|상세검색|공문서?|문서|관련|에서|으로|로|의|를|을|이|가|은|는|찾아\s*줘|찾아\s*주세요|검색\s*해\s*줘|검색\s*해\s*주세요|조회\s*해\s*줘|보여\s*줘|알려\s*줘|찾기|검색|조회)/g, ' ')
      .replace(/[.,!?]+(?=\s|$)/g, ' ')
      .replace(/[,\s]+/g, ' ')
      .trim();
    if (cleaned.length >= 2) {
      criteria.title = cleaned;
    }
  }

  return normalizeCriteria(criteria);
}

const STANDALONE_TITLE_FILLER_RE = /^(?:이\s*중에서|그\s*중에서|이\s*중|그\s*중|중에서|여기(?:서|에서)|수\(?발\)?신자|수신자|발신자|보고자|기안자|검토자|협조자|결재자|문서번호|생산등록번호|단위과제(?:카드)?|키워드|공문서?|문서|관련|인\s*(?:것|거)(?:만|들)?|것만|찾아\s*줘|찾아\s*주세요|검색\s*해\s*줘|검색\s*해\s*주세요|조회\s*해\s*줘|보여\s*줘|알려\s*줘|[.,!?\s])+$/;
const TITLE_WRAPPER_NOISE_RE = /^(?:이\s*중에서|그\s*중에서|이\s*중|그\s*중|중에서|여기(?:서|에서)|수\(?발\)?신자|수신자|발신자|보고자|기안자|검토자|협조자|결재자|문서번호|생산등록번호|단위과제(?:카드)?|키워드|공문서?|문서|관련|에서\s*온|에서|으로|로|이|가|은|는|을|를|의|에|인\s*(?:것|거|문서|공문서?|자료)?(?:만|들|도)?|인|것만|것|만|찾아\s*줘|찾아\s*주세요|검색\s*해\s*줘|검색\s*해\s*주세요|조회\s*해\s*줘|보여\s*줘|알려\s*줘|포함(?:된)?|들어간|[.,!?\s])+$/;

function compactForCompare(value: string): string {
  return value.replace(/\s+/g, '').toLowerCase();
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while ((pos = haystack.indexOf(needle, pos)) !== -1) {
    count++;
    pos += needle.length;
  }
  return count;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function isTitleTermDuplicateOfOtherFields(
  term: string,
  otherTextFields: string[],
  prompt: string,
): boolean {
  const promptCompact = compactForCompare(prompt);
  const termCompact = compactForCompare(term);
  if (!termCompact) return true;

  for (const other of otherTextFields) {
    const otherCompact = compactForCompare(other);
    if (!otherCompact) continue;

    // 1) 제목이 다른 필드 값과 동일하거나 그 부분 문자열이고, 원문에 1번 이하만 등장한 경우
    if (otherCompact.includes(termCompact) && countOccurrences(promptCompact, termCompact) <= 1) {
      return true;
    }

    // 2) 공백으로 나뉜 제목의 모든 토큰이 다른 필드 안에 포함되고 각 토큰이 원문에 1번 이하만 등장한 경우
    const termTokens = term.split(/\s+/).map(compactForCompare).filter(Boolean);
    if (
      termTokens.length >= 2
      && termTokens.every(tok => otherCompact.includes(tok) && countOccurrences(promptCompact, tok) <= 1)
    ) {
      return true;
    }

    // 3) 제목이 다른 필드 값을 감싸고 나머지 글자가 조사·라벨·검색 꼬리뿐인 경우
    if (termCompact.includes(otherCompact) && countOccurrences(promptCompact, otherCompact) <= 1) {
      const flexibleOther = new RegExp(
        other.trim().split(/\s+/).map(escapeRegExp).join('\\s*'),
        'i',
      );
      const remainder = term.replace(flexibleOther, ' ').trim();
      if (!remainder || TITLE_WRAPPER_NOISE_RE.test(remainder)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * 모델이 뽑은 조건에 코드가 확실히 아는 날짜 범위·명시 옵션·중복 제목을 검산/보정한다.
 */
export function correctSearchCriteria(
  modelCriteria: AdvancedSearchCriteria,
  prompt: string,
  now: Date = new Date(),
): AdvancedSearchCriteria {
  const next: AdvancedSearchCriteria = { ...modelCriteria };

  // 1. 날짜 검산: 사용자가 문장에 기간을 명시했으면 코드 값으로 바로잡는다.
  //    반대로 문장에 기간 표현이 전혀 없는데 모델이 임의로 기간을 채웠으면 지운다(기본 기간 유지 원칙).
  const codeRange = extractDateRange(prompt, now);
  if (codeRange) {
    next.dateFrom = codeRange.from;
    next.dateTo = codeRange.to;
  } else if (!/\d{4}|\d{1,2}\s*월|오늘|어제|이번|지난|최근|올해|작년|금년|전년|금주|전주|금월|전월/.test(prompt)) {
    delete next.dateFrom;
    delete next.dateTo;
  }

  // 2. 명시적 체크박스·드롭다운 검산 (모델이 놓친 명시 옵션을 보완)
  const { partial, stripped } = extractExplicitOptions(prompt);
  if (partial.statuses?.length && !next.statuses?.length) next.statuses = partial.statuses;
  if (partial.docDirections?.length && !next.docDirections?.length) next.docDirections = partial.docDirections;
  if (partial.docKinds?.length && !next.docKinds?.length) next.docKinds = partial.docKinds;
  if (partial.enforcementTypes?.length && !next.enforcementTypes?.length) next.enforcementTypes = partial.enforcementTypes;
  if (partial.separationTypes?.length && !next.separationTypes?.length) next.separationTypes = partial.separationTypes;
  if (partial.disclosure && !next.disclosure) next.disclosure = partial.disclosure;
  if (partial.imageSearch && !next.imageSearch) next.imageSearch = true;
  if (partial.regCategories?.length && !next.regCategories?.length) next.regCategories = partial.regCategories;
  if (partial.specialRecords?.length && !next.specialRecords?.length) next.specialRecords = partial.specialRecords;

  // 3. 명시적 비-제목 필드 검산 (예: "수발신자가 상수도인것만"인데 모델이 sender를 빠뜨린 경우 보완)
  const { fields: explicitFields } = extractExplicitNamedFields(stripped);
  if (explicitFields.sender && !next.sender) next.sender = explicitFields.sender;
  if (explicitFields.routeUserName && !next.routeUserName) {
    next.routeUserName = explicitFields.routeUserName;
    if (explicitFields.routeUserRole && !next.routeUserRole) next.routeUserRole = explicitFields.routeUserRole;
  }
  if (explicitFields.documentNumber && !next.documentNumber) next.documentNumber = explicitFields.documentNumber;
  if (explicitFields.prodRegNumber && !next.prodRegNumber) next.prodRegNumber = explicitFields.prodRegNumber;
  if (explicitFields.taskCard && !next.taskCard) next.taskCard = explicitFields.taskCard;
  if (explicitFields.keyword && !next.keyword) next.keyword = explicitFields.keyword;

  // 4. 제목 중복/누수 제거: 사용자가 제목 검색을 요청하지 않았는데 모델이 수(발)신자 등
  //    다른 필드의 값을 제목에도 함께 넣었거나 안내 문구("이 중에서" 등)를 제목에 채운 경우 제거한다.
  if (next.title) {
    const hasOtherCriteria = hasAnyCriteria({ ...next, title: undefined });
    const mentionsTitle = /제목/.test(prompt)
      && !/제목(?:은|이|을)?\s*(?:말고|말구|아니라|빼고|제외|없이)/.test(prompt);
    const otherTextFields = [
      next.sender,
      next.routeUserName,
      next.documentNumber,
      next.prodRegNumber,
      next.taskCard,
      next.keyword,
    ].filter((v): v is string => Boolean(v));

    const terms = next.title.split(/\s*&\s*/).map(t => t.trim()).filter(Boolean);
    const keptTerms = terms.filter(term => {
      if (hasOtherCriteria && STANDALONE_TITLE_FILLER_RE.test(term)) return false;
      if (!mentionsTitle && otherTextFields.length > 0 && isTitleTermDuplicateOfOtherFields(term, otherTextFields, prompt)) {
        return false;
      }
      return true;
    });

    if (keptTerms.length) {
      next.title = keptTerms.join(' & ');
    } else {
      delete next.title;
    }
  }

  // 5. 모델이 아무 조건도 못 뽑았으면 규칙 파서로 폴백
  const normalized = normalizeCriteria(next);
  return hasAnyCriteria(normalized) ? normalized : parseSearchCriteriaFromRules(prompt, now);
}

/** 모델 원시 응답 → 최종 정규화·검산된 검색 조건. */
export function readSearchCriteria(
  raw: string,
  prompt: string,
  now: Date = new Date(),
): AdvancedSearchCriteria {
  const parsed = parseJson(raw);
  if (parsed === null) return parseSearchCriteriaFromRules(prompt, now);
  return correctSearchCriteria(normalizeCriteria(parsed), prompt, now);
}

/* ── 적용 조건 요약 칩 생성 ─────────────────────────────── */

export function formatAppliedCriteriaLabels(
  criteria: AdvancedSearchCriteria,
  effectiveDateRange?: { from?: string; to?: string; isDefault?: boolean },
): string[] {
  const labels: string[] = [];
  if (criteria.title) labels.push(`제목: ${criteria.title}`);
  if (criteria.keyword) labels.push(`키워드: ${criteria.keyword}`);
  if (criteria.documentNumber) labels.push(`문서번호: ${criteria.documentNumber}`);
  if (criteria.sender) labels.push(`수(발)신자: ${criteria.sender}`);
  if (criteria.routeUserName) {
    const role = criteria.routeUserRole && criteria.routeUserRole !== '전체' ? `${criteria.routeUserRole} ` : '';
    labels.push(`경로사용자: ${role}${criteria.routeUserName}`);
  }
  if (criteria.statuses?.length) labels.push(`상태: ${criteria.statuses.join(', ')}`);
  if (criteria.disclosure && criteria.disclosure !== '전체') labels.push(`공개여부: ${criteria.disclosure}`);
  if (criteria.docDirections?.length) labels.push(`문서구분: ${criteria.docDirections.join(', ')}`);
  if (criteria.docKinds?.length) labels.push(`문서종류: ${criteria.docKinds.join(', ')}`);
  if (criteria.enforcementTypes?.length) labels.push(`시행구분: ${criteria.enforcementTypes.join(', ')}`);
  if (criteria.separationTypes?.length) labels.push(`분리등록: ${criteria.separationTypes.join(', ')}`);
  if (criteria.prodRegNumber) labels.push(`생산등록번호: ${criteria.prodRegNumber}`);
  if (criteria.regCategories?.length) labels.push(`등록구분: ${criteria.regCategories.join(', ')}`);
  if (criteria.specialRecords?.length) labels.push(`특수기록물: ${criteria.specialRecords.join(', ')}`);
  if (criteria.imageSearch) labels.push('이미지검색');

  if (criteria.dateFrom || criteria.dateTo) {
    labels.push(`보고일자: ${criteria.dateFrom ?? ''} ~ ${criteria.dateTo ?? ''}`.trim());
  } else if (effectiveDateRange?.from || effectiveDateRange?.to) {
    labels.push(`보고일자(기본): ${effectiveDateRange.from ?? ''} ~ ${effectiveDateRange.to ?? ''}`.trim());
  }

  return labels;
}

/* ── 온나라 1년 조회 제한 대응: 다중 연도 구간 분할기 ─────── */

export interface DateChunk {
  from: string;
  to: string;
  label: string;
}

function parseIsoParts(value: string): [number, number, number] | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function daysBetweenIso(from: string, to: string): number {
  const a = parseIsoParts(from);
  const b = parseIsoParts(to);
  if (!a || !b) return 0;
  const msA = Date.UTC(a[0], a[1] - 1, a[2]);
  const msB = Date.UTC(b[0], b[1] - 1, b[2]);
  return Math.round((msB - msA) / 86_400_000);
}

/**
 * 온나라 문서등록대장의 1회 조회 기간 제한(최대 1년)에 맞춰 날짜 범위를 분할한다.
 *
 * ★ 1) 종료일이 오늘보다 미래이면(예: 2026-12-03에 '2026년' → 2026-12-31) 오늘로 클램핑한다.
 *      일부 온나라 판본은 미래 종료일을 거부하거나 이전 연도로 오보정한다.
 * ★ 2) 1년(365일) 이하 구간은 그대로 1건으로 반환한다.
 * ★ 3) 1년 초과 구간은 최신 연도부터 역순으로 연도별 1년 이하 청크로 분할한다(최대 maxChunks개).
 */
export function splitDateRangeByYear(
  dateFrom: string | undefined,
  dateTo: string | undefined,
  now: Date = new Date(),
  maxChunks = 10,
): { chunks: DateChunk[]; truncatedChunks: boolean } {
  if (!dateFrom && !dateTo) return { chunks: [], truncatedChunks: false };

  const todayISO = iso(now);
  let start = dateFrom || dateTo!;
  let end = dateTo || todayISO;
  if (start > end) [start, end] = [end, start];

  // 시작일이 오늘 이전/당일이고 종료일이 미래이면 오늘로 클램핑한다.
  if (start <= todayISO && end > todayISO) {
    end = todayISO;
  }

  // 1년(365일) 이내 단일 구간이면 분할하지 않는다.
  if (daysBetweenIso(start, end) <= 365) {
    const startYear = start.slice(0, 4);
    const endYear = end.slice(0, 4);
    const label = startYear === endYear ? `${startYear}년` : `${start}~${end}`;
    return { chunks: [{ from: start, to: end, label }], truncatedChunks: false };
  }

  const startParts = parseIsoParts(start);
  const endParts = parseIsoParts(end);
  if (!startParts || !endParts) {
    return { chunks: [{ from: start, to: end, label: `${start}~${end}` }], truncatedChunks: false };
  }

  // 최신 연도부터 역순으로 연도 단위 슬라이스 생성 (각 구간 <= 365일 보장)
  const all: DateChunk[] = [];
  for (let y = endParts[0]; y >= startParts[0]; y--) {
    const chunkFrom = y === startParts[0] ? start : `${y}-01-01`;
    const chunkTo = y === endParts[0] ? end : `${y}-12-31`;
    if (chunkFrom <= chunkTo) {
      all.push({ from: chunkFrom, to: chunkTo, label: `${y}년` });
    }
  }

  if (all.length > maxChunks) {
    return { chunks: all.slice(0, maxChunks), truncatedChunks: true };
  }
  return { chunks: all, truncatedChunks: false };
}

/**
 * 분할 구간을 실제 조회 순서(오래된 연도 → 최신 연도)로 돌려준다.
 * ★ 온나라 본 화면에는 마지막으로 실행한 구간의 결과만 남으므로, 최신 연도를 마지막에 조회해
 *   사이드패널 카드 상단 결과와 온나라 화면이 같은 연도를 보여 주게 한다.
 */
export function chunksInRunOrder(chunks: DateChunk[]): DateChunk[] {
  return [...chunks].sort((a, b) => a.from.localeCompare(b.from));
}

/** 보고일자('2026.12.03', '2026-12-03' 등)를 정렬·비교용 'YYYYMMDD'로 바꾼다. 해석 불가면 빈 문자열. */
export function reportDateSortKey(value: string | undefined): string {
  const m = /(\d{4})\s*[.\-/년]\s*(\d{1,2})\s*[.\-/월]\s*(\d{1,2})/.exec(value ?? '');
  return m ? `${m[1]}${m[2]!.padStart(2, '0')}${m[3]!.padStart(2, '0')}` : '';
}

/** 목록 행 중 보고일자가 조회 기간(YYYY-MM-DD) 밖에 있는 행 수. 보고일자를 읽지 못한 행은 세지 않는다. */
export function countRowsOutsideRange(
  rows: Array<{ reportDate?: string }>,
  dateFrom: string | undefined,
  dateTo: string | undefined,
): number {
  const from = dateFrom ? dateFrom.replace(/-/g, '') : '';
  const to = dateTo ? dateTo.replace(/-/g, '') : '';
  let outside = 0;
  for (const row of rows) {
    const key = reportDateSortKey(row.reportDate);
    if (!key) continue;
    if ((from && key < from) || (to && key > to)) outside++;
  }
  return outside;
}

/** 분할 조회 라벨: '2개 연도 분할 조회(2025년 0건·2026년 6건)'. 읽지 못한 구간은 '확인 불가'. */
export function formatSplitPassLabel(
  passCount: number,
  counts: Array<{ label: string; count: number | null }>,
): string {
  const base = `${passCount}개 연도 분할 조회`;
  if (!counts.length) return base;
  const detail = counts.map(c => `${c.label} ${c.count === null ? '확인 불가' : `${c.count}건`}`).join('·');
  return `${base}(${detail})`;
}

/** 제목 비교용 정규화: 공백·괄호·구두점을 지우고 소문자로 맞춘다. */
function normalizeTitleForMatch(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\s()（）[\]{}<>「」『』〈〉《》"'“”‘’·:：,.\-_/~…]/g, '');
}

/** 온나라 제목 검색어(`A & B`)를 AND 검색어 목록으로 나눈다. */
export function titleSearchTerms(title: string | undefined): string[] {
  if (!title) return [];
  return title
    .split(/\s*&\s*/)
    .map(term => normalizeTitleForMatch(term))
    .filter(Boolean);
}

/**
 * 검색 결과 행 제목이 제목 검색어와 관련 있는지 판단한다.
 * ★ 온나라 목록 제목은 말줄임(…)으로 잘려 나올 수 있으므로, 검색어 중 하나라도 들어 있으면 관련 있음으로 본다.
 *   검색어가 하나도 없는 행만 '조건과 무관한 행'으로 취급한다.
 */
export function rowTitleMatchesSearch(rowTitle: string, terms: string[]): boolean {
  if (!terms.length) return true;
  const normalized = normalizeTitleForMatch(rowTitle);
  return terms.some(term => normalized.includes(term));
}
