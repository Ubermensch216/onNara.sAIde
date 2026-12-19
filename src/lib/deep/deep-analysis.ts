import { findDueDates, locateEvidence } from '@/lib/ai/action-card';
import { fitToBudget } from '@/lib/extract/budget';
import type { DeepChatMessage } from './magnitude-client';

/**
 * 심층분석(Magnitude) 3가지 모드.
 * - `report`: 공문 심층 분석 보고서 (쟁점·변경·영향·위험·회신 전략·근거)
 * - `draft`: 기안 초안 고품질 재작성 (행정 표준 번호체계·문체·근거 보존)
 * - `timeline`: 다중/연간 공문 흐름 분석 (시계열 변화·지침 변경 이력·상충점)
 */
export type DeepAnalysisMode = 'report' | 'draft' | 'timeline';

export interface DeepModeMeta {
  id: DeepAnalysisMode;
  label: string;
  hint: string;
  temperature: number;
  maxTokens: number;
}

export const DEEP_MODES: readonly DeepModeMeta[] = [
  {
    id: 'report',
    label: '심층 보고서',
    hint: '핵심 쟁점, 지침 변경·상충, 부서 영향·위험, 회신·후속 전략을 근거와 함께 정리합니다',
    temperature: 0.25,
    maxTokens: 3072,
  },
  {
    id: 'draft',
    label: '기안 초안 재작성',
    hint: '공문 본문·참고자료를 바탕으로 행정 표준 서식에 맞춘 고품질 기안 초안을 작성합니다',
    temperature: 0.35,
    maxTokens: 3072,
  },
  {
    id: 'timeline',
    label: '공문 흐름 분석',
    hint: '여러 공문의 시계열 변화, 지침·기준 변경 이력, 상충·미해결 쟁점을 추적합니다',
    temperature: 0.2,
    maxTokens: 3072,
  },
] as const;

export function findDeepMode(mode: DeepAnalysisMode): DeepModeMeta {
  return DEEP_MODES.find(m => m.id === mode) ?? DEEP_MODES[0]!;
}

/**
 * `/심층분석` 뒤에 붙은 첫 단어로 모드를 판별한다.
 * 예: `/심층분석 초안 추진계획 위주로` -> { mode: 'draft', instruction: '추진계획 위주로' }
 *     `/심층분석 흐름 2025~2026 지침 변화` -> { mode: 'timeline', instruction: '2025~2026 지침 변화' }
 */
export function parseDeepArgs(rawArgs: string): { mode: DeepAnalysisMode; instruction: string } {
  const trimmed = rawArgs.trim();
  if (!trimmed) return { mode: 'report', instruction: '' };

  const match = /^(\S+)(?:\s+([\s\S]*))?$/.exec(trimmed);
  if (!match) return { mode: 'report', instruction: trimmed };

  const head = match[1]!.toLowerCase();
  const rest = (match[2] ?? '').trim();

  if (['초안', '기안', '재작성', 'draft', 'rewrite'].includes(head)) {
    return { mode: 'draft', instruction: rest };
  }
  if (['흐름', '연간', '추이', '이력', 'timeline', 'history'].includes(head)) {
    return { mode: 'timeline', instruction: rest };
  }
  if (['보고', '보고서', '분석', 'report'].includes(head)) {
    return { mode: 'report', instruction: rest };
  }
  return { mode: 'report', instruction: trimmed };
}

/**
 * 심층분석용 입력 토큰 예산을 계산한다.
 * 시스템 프롬프트와 출력 자리(maxTokens)를 뺀 나머지를 문서 본문·첨부에 할당한다.
 */
export function deepInputBudget(deepNumCtx: number, mode: DeepAnalysisMode): number {
  const meta = findDeepMode(mode);
  const reserve = meta.maxTokens + 768;
  return Math.max(1500, deepNumCtx - reserve);
}

const COMMON_SYSTEM_RULES = [
  '당신은 대한민국 공공기관·행정기관 실무자를 돕는 온나라 공문 심층분석 전문가이다.',
  '원문과 첨부문서에 없는 사실·수치·기한·법령 조문은 절대 지어내지 마라.',
  '근거가 없는 내용은 "원문에서 확인되지 않음"으로 명시하라.',
  '날짜·금액·기관명·문서번호는 원문 표기 그대로 인용하라.',
  '핵심 근거 문장을 인용할 때는 반드시 원문 문구 그대로 큰따옴표("...")로 감싸서 표기하라(시스템이 원문과 자동 대조한다).',
].join('\n');

function modePrompt(mode: DeepAnalysisMode, titles: string[], userInstruction: string): string {
  const docSummary = titles.length > 1
    ? `분석 대상 공문 (${titles.length}건): ${titles.join(' / ')}`
    : `분석 대상 공문: ${titles[0] ?? '현재 문서'}`;

  const extra = userInstruction ? `\n\n[사용자 추가 지시]\n${userInstruction}` : '';

  if (mode === 'draft') {
    return [
      docSummary,
      '',
      '아래 제공된 공문 본문·첨부자료를 근거로 행정기관 실무에 바로 활용할 수 있는 고품질 기안 초안을 작성하라.',
      '',
      '[작성 기준]',
      '1. 제목: 공문 성격과 핵심 주제가 드러나는 표준 공문 제목 1줄을 맨 위에 제시하라.',
      '2. 항목 번호 체계: 행정 효율과 협업 촉진에 관한 규정에 따라 `1. → 가. → (1) → 1) → 가) → (가)` 순서를 지켜라.',
      '3. 문체: 간결한 개조식과 명사형 종결("~ 추진", "~ 제출", "~ 협조 요청")을 사용하고, 불필요한 마크다운 장식(`**`, `###`)은 쓰지 마라.',
      '4. 사실 보존: 원문에 있는 기한·대상·제출서식·근거 공문번호를 누락 없이 반영하라. 원문에 없는 수치·담당자 연락처는 `[확인 필요]`로 표시하라.',
      '5. 마무리: 본문 마지막 글자 뒤 두 칸 띄우고 `끝.`을 표기하라.',
      '6. 별도 [반영 근거] 절을 초안 아래에 짧게 붙여, 초안의 핵심 기한·요구사항이 원문의 어느 문장에서 나왔는지 원문 그대로 `"..."`로 인용하라.',
    ].join('\n') + extra;
  }

  if (mode === 'timeline') {
    return [
      docSummary,
      '',
      '아래 제공된 공문들을 시간·사안 흐름 순으로 종합 분석하여 다음 4개 절로 정리하라.',
      '',
      '## 1. 시계열 추진 흐름',
      '- 문서별 보고일자·발신기관·핵심 조치 변화를 시간순으로 정리',
      '',
      '## 2. 지침·기준 변경 및 문서 간 상충',
      '- 이전 공문 대비 변경·강화·완화된 기준이나 서로 상충하는 요구사항을 구체적으로 대비',
      '',
      '## 3. 누적 미해결 과제 및 반복 요구사항',
      '- 여러 공문에 걸쳐 계속 요구되거나 아직 마감·해결되지 않은 과제와 기한',
      '',
      '## 4. 향후 대응 방향 및 원문 근거',
      '- 우리 부서가 우선 점검할 사항과 핵심 원문 근거 문장(`"..."` 원문 그대로 인용)',
    ].join('\n') + extra;
  }

  return [
    docSummary,
    '',
    '아래 제공된 공문 본문 및 첨부문서를 깊이 분석하여 다음 5개 절로 보고서를 작성하라.',
    '',
    '## 1. 핵심 쟁점 및 요청 배경',
    '- 이 공문(들)의 목적, 핵심 요구사항, 배경 맥락',
    '',
    '## 2. 지침 변경·상충 및 예외 조건',
    '- 기존 기준 대비 달라진 점, 문서 간 상충, 적용 대상·제외·예외 조건',
    '',
    '## 3. 우리 부서 영향 및 위험 요소',
    '- 누락·지연 시 발생할 행정적·일정상 위험과 사전 확인이 필요한 쟁점',
    '',
    '## 4. 회신·후속 조치 전략',
    '- 우선순위별 할 일, 제출 서식·증빙, 협조 필요 부서, 권장 처리 일정',
    '',
    '## 5. 원문 근거 문장',
    '- 위 판단의 근거가 된 핵심 원문 문장 3~6개를 원문 그대로 `"..."`로 인용',
  ].join('\n') + extra;
}

export function buildDeepMessages(
  mode: DeepAnalysisMode,
  sourceText: string,
  titles: string[],
  userInstruction: string,
  deepNumCtx: number,
): { messages: DeepChatMessage[]; truncated: boolean; keptRatio: number; estimatedTokens: number } {
  const budget = deepInputBudget(deepNumCtx, mode);
  const fitted = fitToBudget(sourceText, budget);
  const instruction = modePrompt(mode, titles, userInstruction);

  return {
    messages: [
      { role: 'system', content: COMMON_SYSTEM_RULES },
      {
        role: 'user',
        content: `${instruction}\n\n<source_documents>\n${fitted.text}\n</source_documents>`,
      },
    ],
    truncated: fitted.truncated,
    keptRatio: fitted.keptRatio,
    estimatedTokens: fitted.estimatedTokens,
  };
}

/**
 * 심층분석 결과에서 큰따옴표("...")·낫표(「...」) 인용 문장과 원문 기한을 추출해
 * action-card.ts의 규칙(locateEvidence, findDueDates)으로 원문 대조 검증 요약을 덧붙인다.
 */
export function verifyDeepReport(report: string, sourceText: string): string {
  if (!report.trim() || !sourceText.trim()) return report;

  const quotePattern = /["“「]([^"”」\n]{12,180})["”」]/g;
  const quotes: string[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = quotePattern.exec(report)) !== null) {
    const q = m[1]!.trim();
    if (!seen.has(q)) {
      seen.add(q);
      quotes.push(q);
      if (quotes.length >= 8) break;
    }
  }

  const verifiedQuotes: string[] = [];
  const unverifiedQuotes: string[] = [];
  for (const quote of quotes) {
    if (locateEvidence(quote, sourceText)) verifiedQuotes.push(quote);
    else unverifiedQuotes.push(quote);
  }

  const dueDates = findDueDates(sourceText).slice(0, 6);
  const missedDates = dueDates.filter(d => !report.includes(d.text));

  if (!quotes.length && !dueDates.length) return report;

  const lines: string[] = ['', '---', '### 원문 대조 검증 (시스템 자동 확인)'];
  if (quotes.length) {
    lines.push(`- 인용 근거 대조: 총 ${quotes.length}건 중 **원문 확인 ${verifiedQuotes.length}건**${unverifiedQuotes.length ? ` · 원문에서 정확 일치 미확인 ${unverifiedQuotes.length}건` : ''}`);
    for (const uq of unverifiedQuotes.slice(0, 3)) {
      lines.push(`  - [확인 필요] "${uq}"`);
    }
  }
  if (dueDates.length) {
    lines.push(`- 원문에서 탐지된 기한 표현 (${dueDates.length}건): ${dueDates.map(d => d.text).join(', ')}`);
    if (missedDates.length) {
      lines.push(`  - [본문 누락 기한 주의] ${missedDates.map(d => d.text).join(', ')}`);
    }
  }

  return `${report.trimEnd()}\n${lines.join('\n')}`;
}
