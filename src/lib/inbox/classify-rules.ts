/**
 * 브리핑 갈래 분류 — 규칙 편(모델 0회).
 *
 * ★ 이 기능은 모델 없이 성립해야 한다. Ollama가 꺼져 있어도, 패널이 닫혀 있어 모델을
 *   부를 수 없는 아침 알람에서도 브리핑은 나와야 한다(진단 ① · 계획 §4).
 *
 * ★ 날짜는 코드가 뽑는다. 모델에게 기한을 묻지 않는다 — 원칙 2. `/조치`가 쓰는
 *   [due-date.ts]를 그대로 쓰므로, 제목에서 읽어낸 기한의 정확도는 이미 검증된 것과 같다.
 *
 * ★ 판정 이유를 반드시 문장으로 남긴다. 왜 '내 업무로 보임'인지 모르는 분류는
 *   사용자가 신뢰하지 않고, 신뢰하지 않는 분류는 화면을 열 이유가 되지 못한다.
 */

import { normalizeForMatch } from '@/lib/onnara/document-list';
import { normalizeDueDate, parseReferenceDate, type TaskDue } from '@/lib/schedule/due-date';
import { daysUntil } from '@/lib/schedule/task';
import type { InboxCategory, InboxRow } from './types';

/** 키워드에 걸리지 않은 문서의 이유. 등록한 키워드가 없을 때도 같은 문장이다. */
export const NO_KEYWORD_REASON = '등록한 내 업무 키워드에 걸리지 않았습니다';

export interface ClassifyOptions {
  now?: Date;
  /** '내 업무로 보임' 판정에 쓸 키워드. 설정에 등록한 "내 업무 키워드"가 그대로 들어온다. 비어 있으면 아무것도 내 업무가 아니다. */
  interests?: string[];
  /** 며칠 앞까지를 `기한 임박`으로 볼 것인가. */
  deadlineWithinDays?: number;
  /** 며칠 지난 기한까지 `기한 임박`으로 볼 것인가. 그보다 오래된 날짜는 기한이 아니라 표기로 본다. */
  overdueWithinDays?: number;
}

export interface RuleVerdict {
  category: Exclude<InboxCategory, 'filtered'>;
  reason: string;
  /** 제목에서 읽어낸 기한. 갈래가 `deadline`이 아니어도 읽어냈으면 남긴다. */
  due?: TaskDue;
}

/**
 * 제목의 축약 기한 표기를 명시 표기로 바꾼다.
 *
 * ★ 본문 파서([action-card.ts]의 `findDates`)는 `9. 22.`처럼 연도도 월·일 글자도 없는 표기를
 *   **일부러 거른다.** 본문에는 "1. 2." 같은 항목 번호가 널려 있어 그러지 않으면 목차가 기한이 된다.
 *   그런데 공문 **제목**에는 `(9. 22.까지)`가 흔하다. 본문 파서를 느슨하게 푸는 대신,
 *   여기서 `까지`·`마감` 같은 기한 낱말이 바로 뒤에 붙은 경우에만 명시 표기로 고쳐 넘긴다.
 */
export function expandDeadlineNotation(title: string): string {
  return String(title ?? '').replace(
    /(?<![\d.])(\d{1,2})\s*\.\s*(\d{1,2})\s*\.?(?=\s*(?:까지|마감|한|限))/g,
    '$1월 $2일',
  );
}

/**
 * 제목에서 기한을 읽는다. 기준일은 **보고일자**다.
 *
 * ★ 오늘이 아니다. 지난달 공문을 오늘 브리핑하면, 오늘을 기준으로 삼는 순간
 *   연도가 없는 기한("9. 30.까지")이 한 해 뒤로 밀린다.
 */
export function readTitleDue(row: InboxRow, now: Date): TaskDue | undefined {
  const reference = parseReferenceDate(row.reportDate) ?? now;
  return normalizeDueDate(expandDeadlineNotation(row.title), reference) ?? undefined;
}

/** 키워드로 쓸 수 있는가. 한 글자는 변별력이 없어 목록 전체가 걸리므로 받지 않는다. */
export function isUsableKeyword(keyword: string): boolean {
  return normalizeForMatch(keyword).length >= 2;
}

/**
 * 설정에 등록한 "내 업무 키워드"가 하나라도 있는가.
 *
 * ★ 화면이 "등록하세요" 안내를 띄울지 가르는 기준이다. 한 글자뿐인 키워드는 판정에 쓰이지 않으므로 없는 것으로 센다.
 */
export function hasMyWorkKeywords(keywords: readonly string[] | undefined): boolean {
  return (keywords ?? []).some(isUsableKeyword);
}

/**
 * 이 문서에서 걸린 "내 업무 키워드". 사용자가 설정에 등록한 낱말만 쓴다.
 *
 * ★ 내 업무 판정의 **유일한** 근거다. 기본 키워드도, 모델의 짐작도, 비슷한 제목의 학습도 없다.
 *   등록한 것이 없으면 어떤 문서도 걸리지 않는다.
 */
export function findMyWorkKeyword(row: Pick<InboxRow, 'title' | 'department'>, keywords: readonly string[] | undefined): string | undefined {
  const text = normalizeForMatch(`${row.title} ${row.department}`);
  return (keywords ?? []).filter(isUsableKeyword).find(keyword => text.includes(normalizeForMatch(keyword)));
}

/**
 * 내 업무로 판정한 이유. 키워드가 제목이 아니라 부서 칸에서 걸렸으면 그렇게 적는다.
 *
 * ★ 부서명을 키워드로 등록하면 그 부서의 문서가 모두 내 업무가 된다. 사용자가 그 사실을 이유 줄에서 바로 알아야 한다.
 */
export function myWorkReason(row: Pick<InboxRow, 'title'>, keyword: string): string {
  const inTitle = normalizeForMatch(row.title).includes(normalizeForMatch(keyword));
  return inTitle ? `내 업무 키워드 "${keyword}"` : `내 업무 키워드 "${keyword}" (부서에서 일치)`;
}

export function classifyByRules(row: InboxRow, options: ClassifyOptions = {}): RuleVerdict {
  const now = options.now ?? new Date();
  const within = options.deadlineWithinDays ?? 7;
  const overdue = options.overdueWithinDays ?? 14;
  const due = readTitleDue(row, now);

  if (due) {
    const days = daysUntil(due.date, now);
    // 날짜가 있어도 한참 지났으면 기한이 아니라 제목에 박힌 표기다("2026. 3. 31. 기준 현황").
    if (days !== null && days <= within && days >= -overdue) {
      const label = days < 0 ? `기한 ${-days}일 지남` : days === 0 ? '오늘 기한' : `기한 D-${days}`;
      return { category: 'deadline', reason: `${label} · 제목의 "${due.text}"`, due };
    }
  }

  const interest = findMyWorkKeyword(row, options.interests);
  if (interest) return { category: 'mine', reason: myWorkReason(row, interest), ...(due ? { due } : {}) };

  return { category: 'notice', reason: NO_KEYWORD_REASON, ...(due ? { due } : {}) };
}
