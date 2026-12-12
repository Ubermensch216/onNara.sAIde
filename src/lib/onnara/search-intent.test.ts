import { describe, expect, it } from 'vitest';
import {
  chunksInRunOrder,
  countRowsOutsideRange,
  formatAppliedCriteriaLabels,
  formatSplitPassLabel,
  reportDateSortKey,
  parseSearchCriteriaFromRules,
  readSearchCriteria,
  rowTitleMatchesSearch,
  splitDateRangeByYear,
  titleSearchTerms,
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

  it('자연어 수발신자·보고자 단독 검색 시 제목 항목을 채우지 않는다', () => {
    expect(parseSearchCriteriaFromRules('이 중에서 수발신자가 상수도인것만 찾아줘.', BASE)).toEqual({
      sender: '상수도',
    });
    expect(parseSearchCriteriaFromRules('수발신자가 디자인과인 문서 찾아줘', BASE)).toEqual({
      sender: '디자인과',
    });
    expect(parseSearchCriteriaFromRules('수발신자가 만덕동인 것만 찾아줘', BASE)).toEqual({
      sender: '만덕동',
    });
    expect(parseSearchCriteriaFromRules('보고자가 박경범인 문서 찾아줘', BASE)).toEqual({
      routeUserRole: '보고자',
      routeUserName: '박경범',
    });
    expect(parseSearchCriteriaFromRules('수발신자가 상수도이고 휴직 관련 문서 찾아줘', BASE)).toEqual({
      sender: '상수도',
      title: '휴직',
    });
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

  it('수(발)신자·보고자·문서번호만 요청했는데 모델이 제목에도 같은 값을 복사한 경우 제목을 제거한다', () => {
    // 사용자 실제 제보 사례: 수발신자가 상수도인 것만 요청했는데 title/sender 둘 다 상수도로 채워진 경우
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도', sender: '상수도' }),
        '이 중에서 수발신자가 상수도인것만 찾아줘.',
        BASE,
      ),
    ).toEqual({ sender: '상수도' });

    // 모델이 sender 일부나 조사 결합형, 안내 문구를 title로 넣은 경우
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도', sender: '부산광역시 상수도사업본부' }),
        '수발신자가 부산광역시 상수도사업본부인 문서 찾아줘',
        BASE,
      ),
    ).toEqual({ sender: '부산광역시 상수도사업본부' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도인것만', sender: '상수도' }),
        '이 중에서 수발신자가 상수도인것만 찾아줘.',
        BASE,
      ),
    ).toEqual({ sender: '상수도' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '이 중에서', sender: '상수도' }),
        '이 중에서 수발신자가 상수도인것만 찾아줘.',
        BASE,
      ),
    ).toEqual({ sender: '상수도' });

    // 모델이 sender를 빠뜨리고 title에만 넣은 경우에도 명시적 수발신자를 복원하고 제목을 비운다
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도' }),
        '이 중에서 수발신자가 상수도인것만 찾아줘.',
        BASE,
      ),
    ).toEqual({ sender: '상수도' });

    // AND 제목에 수발신자 값이 섞여 들어간 경우 수발신자 토큰만 걷어낸다
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도 & 누수', sender: '상수도' }),
        '수발신자가 상수도이고 누수 관련 문서 찾아줘',
        BASE,
      ),
    ).toEqual({ title: '누수', sender: '상수도' });

    // 보고자/문서번호 단독 요청 시 제목 중복 제거
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '박경범', routeUserRole: '보고자', routeUserName: '박경범' }),
        '보고자가 박경범인 문서 찾아줘',
        BASE,
      ),
    ).toEqual({ routeUserRole: '보고자', routeUserName: '박경범' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '감사담당관-1234', documentNumber: '감사담당관-1234' }),
        '문서번호가 감사담당관-1234인 공문',
        BASE,
      ),
    ).toEqual({ documentNumber: '감사담당관-1234' });
  });

  it('제목과 수(발)신자를 모두 명시했거나 제목 키워드가 별도로 등장하면 제목을 유지한다', () => {
    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도', sender: '상수도' }),
        '제목과 수발신자에 상수도 들어간 문서',
        BASE,
      ),
    ).toEqual({ title: '상수도', sender: '상수도' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도', sender: '상수도' }),
        '제목 말고 수발신자가 상수도인 것만 찾아줘',
        BASE,
      ),
    ).toEqual({ sender: '상수도' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도', sender: '상수도사업본부' }),
        '상수도사업본부에서 온 상수도 공문',
        BASE,
      ),
    ).toEqual({ title: '상수도', sender: '상수도사업본부' });

    expect(
      readSearchCriteria(
        JSON.stringify({ title: '상수도 누수', sender: '상수도사업본부' }),
        '상수도사업본부에서 온 상수도 누수 관련 공문',
        BASE,
      ),
    ).toEqual({ title: '상수도 누수', sender: '상수도사업본부' });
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

describe('다중 연도 분할 조회 보조 함수 (/검색 2025년부터 2026년 회귀)', () => {
  const TODAY = new Date(2026, 11, 12);

  it('2025~2026 검색은 2025년을 먼저, 2026년(오늘까지)을 마지막에 조회해 온나라 화면에 최신 연도가 남는다', () => {
    const { chunks } = splitDateRangeByYear('2025-01-01', '2026-12-31', TODAY);
    expect(chunksInRunOrder(chunks)).toEqual([
      { from: '2025-01-01', to: '2025-12-31', label: '2025년' },
      { from: '2026-01-01', to: '2026-12-12', label: '2026년' },
    ]);
    // 원본 배열(최신 연도 우선, 10년 초과 시 최근 연도 유지 기준)은 바꾸지 않는다.
    expect(chunks[0]!.label).toBe('2026년');
  });

  it('보고일자 정렬 키는 점·하이픈·한글 표기를 모두 YYYYMMDD로 맞춘다', () => {
    expect(reportDateSortKey('2026.12.11')).toBe('20261211');
    expect(reportDateSortKey('2025-3-7')).toBe('20250307');
    expect(reportDateSortKey('2025년 3월 7일')).toBe('20250307');
    expect(reportDateSortKey('')).toBe('');
  });

  it('두 연도 결과를 합치면 최신 보고일자 순으로 정렬되고 2025년 행도 남는다', () => {
    const rows = [
      { reportDate: '2025.11.20', title: 'AI 우수사례 2025-b' },
      { reportDate: '2025.03.02', title: 'AI 우수사례 2025-a' },
      { reportDate: '2026.12.11', title: 'AI 우수사례 2026-b' },
      { reportDate: '2026.06.30', title: 'AI 우수사례 2026-a' },
    ];
    rows.sort((a, b) => reportDateSortKey(b.reportDate).localeCompare(reportDateSortKey(a.reportDate)));
    expect(rows.map(r => r.reportDate)).toEqual(['2026.12.11', '2026.06.30', '2025.11.20', '2025.03.02']);
  });

  it('조회 기간 밖 보고일자 행을 센다(날짜 조건이 적용되지 않았는지 판별)', () => {
    const rows = [{ reportDate: '2026.12.11' }, { reportDate: '2026.06.30' }, { reportDate: '' }];
    expect(countRowsOutsideRange(rows, '2025-01-01', '2025-12-31')).toBe(2);
    expect(countRowsOutsideRange(rows, '2026-01-01', '2026-12-12')).toBe(0);
  });

  it('분할 조회 라벨에 연도별 건수를 표시해 빠진 연도를 드러낸다', () => {
    expect(formatSplitPassLabel(2, [
      { label: '2025년', count: 0 },
      { label: '2026년', count: 6 },
    ])).toBe('2개 연도 분할 조회(2025년 0건·2026년 6건)');
    expect(formatSplitPassLabel(2, [{ label: '2025년', count: null }])).toBe('2개 연도 분할 조회(2025년 확인 불가)');
    expect(formatSplitPassLabel(2, [])).toBe('2개 연도 분할 조회');
  });
});

describe('rowTitleMatchesSearch (검색 결과 제목 검증)', () => {
  const terms = titleSearchTerms('인사발령 & 승진');

  it('검색어를 AND 목록으로 정규화한다', () => {
    expect(terms).toEqual(['인사발령', '승진']);
    expect(titleSearchTerms(undefined)).toEqual([]);
  });

  it('검색어가 들어 있는 제목(띄어쓰기·말줄임 포함)은 관련 있음으로 본다', () => {
    expect(rowTitleMatchesSearch('인사발령사항 알림(명예퇴직 및 특별승진)', terms)).toBe(true);
    expect(rowTitleMatchesSearch('부산광역시의회 인사 발령 사항 알림(승진 및 전보)', terms)).toBe(true);
    expect(rowTitleMatchesSearch('인사발령사항 알림(4~5급…', terms)).toBe(true);
  });

  it('검색어가 하나도 없는 제목은 무관한 행으로 본다', () => {
    expect(rowTitleMatchesSearch('유료도로법 일부개정법률안 의견조회', terms)).toBe(false);
    expect(rowTitleMatchesSearch('2027년 재산등록 고지거부 심사기준 운영지침', terms)).toBe(false);
  });

  it('제목 조건이 없으면 모든 행을 통과시킨다', () => {
    expect(rowTitleMatchesSearch('아무 제목', [])).toBe(true);
  });
});
