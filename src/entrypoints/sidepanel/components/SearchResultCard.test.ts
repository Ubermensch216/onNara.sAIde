// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { SearchResultCard } from './SearchResultCard';
import type { DocumentSearchResult } from '@/lib/onnara/search-intent';
import * as downloadMod from '@/lib/onnara/download';

let root: Root;

const SAMPLE_RESULT: DocumentSearchResult = {
  query: '휴직 인사과',
  criteria: { title: '휴직', sender: '인사과' },
  appliedLabels: ['제목: 휴직', '수(발)신자: 인사과', '보고일자(기본): 2026.11.03 ~ 2026.12.03'],
  listName: '문서등록대장(감사담당관)',
  totalCount: 2,
  truncated: false,
  originUrl: 'https://onnara.test/bms/ledger',
  searchedAt: Date.now(),
  pageLocations: {
    1: { url: 'https://onnara.test/bms/ledger', framePath: [0] },
  },
  rows: [
    {
      id: 'DOC-14347',
      rowNumber: '14347',
      reportDate: '2026.12.03',
      title: '기후에너지환경부장관 표창 후보자 추천',
      sender: '부산광역시 환경정책과',
      status: '접수',
      reporter: '신승주',
      hasAttachment: true,
      pageNumber: 1,
    },
    {
      id: 'DOC-14345',
      rowNumber: '14345',
      reportDate: '2026.12.03',
      title: '일반직 공무원 휴직 알림(6급 이하)',
      sender: '부산광역시 인사과',
      status: '반송',
      reporter: '박상구',
      pageNumber: 1,
    },
  ],
};

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  document.body.innerHTML = '<div id="fixture"></div>';
  root = createRoot(document.getElementById('fixture')!);
});

afterEach(async () => {
  await act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function renderCard(result: DocumentSearchResult = SAMPLE_RESULT) {
  await act(() =>
    root.render(
      createElement(SearchResultCard, {
        result,
        activeTabId: 77,
      }),
    ),
  );
}

describe('SearchResultCard', () => {
  it('번호/보고일자/제목/수(발)신자/상태(아이콘) 테이블을 그리고 기본 다운로드 모드는 공문만(body)이다', async () => {
    await renderCard();

    const headers = [...document.querySelectorAll('.srch-table thead th')].map(th => th.textContent?.trim());
    expect(headers).toEqual(['', '번호', '보고일자', '제목', '수(발)신자', '상태', '받기']);

    const rows = [...document.querySelectorAll('.srch-table tbody tr')];
    expect(rows.length).toBe(2);
    expect(rows[0]!.textContent).toContain('14347');
    expect(rows[0]!.textContent).toContain('2026.12.03');
    expect(rows[0]!.textContent).toContain('기후에너지환경부장관 표창 후보자 추천');
    expect(rows[0]!.textContent).toContain('부산광역시 환경정책과');

    const statusBadges = [...document.querySelectorAll('.srch-status')];
    expect(statusBadges[0]!.getAttribute('aria-label')).toBe('접수');
    expect(statusBadges[0]!.className).toContain('tone-ok');
    expect(statusBadges[1]!.getAttribute('aria-label')).toBe('반송');
    expect(statusBadges[1]!.className).toContain('tone-danger');

    // 기본 다운로드 모드 = '공문만'(body)
    const activeMode = document.querySelector<HTMLButtonElement>('.srch-mode-btn.active');
    expect(activeMode?.textContent).toContain('본문');
  });

  it('개별 다운로드와 선택 일괄 다운로드를 올바른 모드로 실행한다', async () => {
    const spy = vi.spyOn(downloadMod, 'queueSearchResultDownloads').mockResolvedValue([]);
    await renderCard();

    // 1. 첫 번째 행 개별 다운로드 (기본 body 모드)
    const rowBtns = document.querySelectorAll<HTMLButtonElement>('.srch-row-dl');
    await act(async () => {
      rowBtns[0]!.click();
    });
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0]![0]).toMatchObject({
      tabId: 77,
      mode: 'body',
      rows: [SAMPLE_RESULT.rows[0]],
    });

    // 2. 전체 선택 후 '본문+첨부(all)' 모드로 전환하여 일괄 다운로드
    const selectAll = document.querySelector<HTMLInputElement>('.srch-table thead input[type="checkbox"]')!;
    await act(async () => {
      selectAll.click();
    });
    const modeBtns = document.querySelectorAll<HTMLButtonElement>('.srch-mode-btn');
    await act(async () => {
      modeBtns[1]!.click(); // all
    });
    const batchBtn = document.querySelector<HTMLButtonElement>('.srch-btn.primary')!;
    expect(batchBtn.textContent).toContain('2건');
    await act(async () => {
      batchBtn.click();
    });
    expect(spy).toHaveBeenCalledTimes(2);
    expect(spy.mock.calls[1]![0]).toMatchObject({
      tabId: 77,
      mode: 'all',
      rows: SAMPLE_RESULT.rows,
    });
  });

  it('검색 결과가 0건이면 빈 상태 안내를 표시한다', async () => {
    await renderCard({ ...SAMPLE_RESULT, rows: [], totalCount: 0 });
    expect(document.querySelector('.srch-empty')?.textContent).toContain('조건에 맞는 공문이 없습니다');
    expect(document.querySelector('.srch-table')).toBeNull();
  });
});
