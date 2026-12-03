import { describe, expect, it } from 'vitest';
import {
  formatAppliedCriteriaLabels,
  parseSearchCriteriaFromRules,
  readSearchCriteria,
  splitDateRangeByYear,
} from './search-intent';

/** 2026-12-03 (목) — 첨부 온나라 화면 기준일 */
const BASE = new Date(2026, 11, 3);

describe('parseSearchCriteriaFromRules (오프라인 규칙 폴백)', () => {
  it('명시적 키:값 형식과 체크박스 옵션을 정확히 분리한다', () => {
    const result = parseSearchCriteriaFromRules(
      '제목:휴직, 수발신자:부산광역시 인사과 보고자:박상구 접수문서 대외 비공개',
      BASE,
    );
    expect(result).toEqual({
      title: '휴직',
      sender: '부산광역시 인사과',
      routeUserRole: '보고자',
      routeUserName: '박상구',
      docDirections: ['접수문서'],
      enforcementTypes: ['대외'],
      disclosure: '비공개',
    });
  });

  it('부분 문자열이 겹치는 옵션(발송대기/발송안함, 대내외, 미분리등록, 일반문서 접수)을 오매칭하지 않는다', () => {
    const result = parseSearchCriteriaFromRules(
      '발송대기 발송안함 대내외 미분리등록 문서 일반문서 접수 비전자 이미지검색',
      BASE,
    );
    expect(result.statuses).toEqual(['발송대기', '발송안함']);
    expect(result.enforcementTypes).toEqual(['대내외']);
    expect(result.separationTypes).toEqual(['미분리등록 문서']);
    expect(result.regCategories).toEqual(['일반문서 접수']);
    expect(result.docKinds).toEqual(['비전자']);
    expect(result.imageSearch).toBe(true);
  });

  it('기간을 말하지 않으면 dateFrom/dateTo를 비워 기본 기간을 유지한다', () => {
    const result = parseSearchCriteriaFromRules('정부합동감사 자료 찾아줘', BASE);
    expect(result.dateFrom).toBeUndefined();
    expect(result.dateTo).toBeUndefined();
    expect(result.title).toBe('정부합동감사 자료');
  });

  it('최근 3개월 / 명시 기간을 추출한다', () => {
    const recent = parseSearchCriteriaFromRules('최근 3개월 환경법령', BASE);
    expect(recent.dateFrom).toBe('2026-09-03');
    expect(recent.dateTo).toBe('2026-12-03');

    const span = parseSearchCriteriaFromRules('2026.10.01~2026.11.15 감사 자료', BASE);
    expect(span.dateFrom).toBe('2026-10-01');
    expect(span.dateTo).toBe('2026-11-15');
  });
});

describe('readSearchCriteria (모델 응답 검산)', () => {
  it('모델이 기간 언급이 없는데 임의로 채운 날짜를 제거한다', () => {
    const raw = JSON.stringify({
      title: '정부합동감사',
      dateFrom: '2026-11-01',
      dateTo: '2026-12-03',
    });
    const result = readSearchCriteria(raw, '정부합동감사 관련 문서 찾아줘', BASE);
    expect(result).toEqual({ title: '정부합동감사' });
  });

  it('모델이 날짜를 틀렸을 때 코드 추출 범위로 보정한다', () => {
    const raw = JSON.stringify({
      title: '휴직',
      sender: '부산광역시 인사과',
      dateFrom: '2026-12-01',
      dateTo: '2026-12-03',
    });
    const result = readSearchCriteria(raw, '지난달 부산광역시 인사과 휴직 접수문서', BASE);
    expect(result.dateFrom).toBe('2026-11-01');
    expect(result.dateTo).toBe('2026-11-30');
    expect(result.docDirections).toEqual(['접수문서']);
    expect(result.sender).toBe('부산광역시 인사과');
  });

  it('허용되지 않은 enum 값은 필터링하고 JSON 파싱 실패 시 규칙 폴백을 쓴다', () => {
    const bad = JSON.stringify({
      title: '예산',
      statuses: ['접수', '존재하지않는상태'],
      disclosure: '임의값',
    });
    const parsed = readSearchCriteria(bad, '상태 접수 예산', BASE);
    expect(parsed.statuses).toEqual(['접수']);
    expect(parsed.disclosure).toBeUndefined();

    const fallback = readSearchCriteria('not-json', '제목:인사 발송대기', BASE);
    expect(fallback).toEqual({ title: '인사', statuses: ['발송대기'] });
  });
});

describe('formatAppliedCriteriaLabels', () => {
  it('기간 미지정 시 온나라 화면 기본 기간을 칩으로 표시한다', () => {
    const labels = formatAppliedCriteriaLabels(
      { title: '휴직', statuses: ['접수'] },
      { from: '2026.11.03', to: '2026.12.03', isDefault: true },
    );
    expect(labels).toContain('제목: 휴직');
    expect(labels).toContain('상태: 접수');
    expect(labels).toContain('보고일자(기본): 2026.11.03 ~ 2026.12.03');
  });
});

describe('splitDateRangeByYear (온나라 1년 제한 대응)', () => {
  it('올해 전체(2026-01-01~2026-12-31)는 미래 종료일을 오늘(2026-12-03)로 클램핑해 1건으로 반환한다', () => {
    const res = splitDateRangeByYear('2026-01-01', '2026-12-31', BASE);
    expect(res.truncatedChunks).toBe(false);
    expect(res.chunks).toEqual([{ from: '2026-01-01', to: '2026-12-03', label: '2026년' }]);
  });

  it('다중 연도(2020-01-01~2026-12-31)는 최신 연도부터 역순으로 7개 1년 이하 청크로 분할한다', () => {
    const res = splitDateRangeByYear('2020-01-01', '2026-12-31', BASE);
    expect(res.truncatedChunks).toBe(false);
    expect(res.chunks).toEqual([
      { from: '2026-01-01', to: '2026-12-03', label: '2026년' },
      { from: '2025-01-01', to: '2025-12-31', label: '2025년' },
      { from: '2024-01-01', to: '2024-12-31', label: '2024년' },
      { from: '2023-01-01', to: '2023-12-31', label: '2023년' },
      { from: '2022-01-01', to: '2022-12-31', label: '2022년' },
      { from: '2021-01-01', to: '2021-12-31', label: '2021년' },
      { from: '2020-01-01', to: '2020-12-31', label: '2020년' },
    ]);
  });
});
