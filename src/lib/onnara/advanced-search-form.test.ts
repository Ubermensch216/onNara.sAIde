// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  executeAdvancedSearchInDom,
  findLedgerMenuTarget,
  hasAdvancedSearchUi,
  isAdvancedSearchOpen,
} from './advanced-search-form';

/** 첨부된 온나라 `문서등록대장 > 상세검색` 실제 화면 구조를 그대로 재현한 픽스처 */
function mountOnnaraFixture(initiallyOpen = false): { isSubmitted: () => boolean } {
  let submitted = false;
  document.body.innerHTML = `
    <form id="ledgerForm">
      <div class="basic-search">
        <select name="basicType"><option value="">구분</option></select>
        <input type="text" name="basicQuery" value="이전 기본 검색어">
        <input type="text" name="basicFrom" value="2026.11.03">
        <input type="text" name="basicTo" value="2026.12.03">
        <button type="button" id="btnSearch" title="검색">검색</button>
        <button type="button" id="btnDetail">상세검색</button>
      </div>

      <table id="advancedSearchTable" style="display: ${initiallyOpen ? 'table' : 'none'}">
        <tr>
          <th>제목</th>
          <td colspan="3"><input type="text" name="title" value="옛 제목"></td>
        </tr>
        <tr>
          <th>키워드</th>
          <td colspan="3"><input type="text" name="keyword" value=""></td>
        </tr>
        <tr>
          <th>문서번호</th>
          <td><input type="text" name="docNo" value=""></td>
          <th>보고경로내 사용자</th>
          <td>
            <select name="routeRole">
              <option value="">전체</option>
              <option value="REP">보고자</option>
              <option value="DRA">기안자</option>
              <option value="REV">검토자</option>
            </select>
            <input type="text" name="routeUser" value="">
          </td>
        </tr>
        <tr>
          <th>상태</th>
          <td colspan="3">
            <input type="checkbox" name="st" value="END" checked> 종료
            <input type="checkbox" name="st" value="WAIT"> 발송대기
            <input type="checkbox" name="st" value="SEND"> 발송
            <input type="checkbox" name="st" value="RECV"> 접수
            <input type="checkbox" name="st" value="CHK"> 담당확인
            <input type="checkbox" name="st" value="RET"> 반송
            <input type="checkbox" name="st" value="TRN"> 이송
            <input type="checkbox" name="st" value="VIA"> 경유
            <input type="checkbox" name="st" value="NOSEND"> 발송안함
          </td>
        </tr>
        <tr>
          <th>공개여부</th>
          <td>
            <select name="openType">
              <option value="">전체</option>
              <option value="1">공개</option>
              <option value="2">부분공개</option>
              <option value="3">비공개</option>
            </select>
          </td>
          <th>단위과제카드</th>
          <td>
            <button type="button" id="btnTaskCard" title="단위과제카드 선택">선택</button>
          </td>
        </tr>
        <tr>
          <th>보고일자</th>
          <td colspan="3">
            <input type="text" name="startDt" value="2026.11.03" readonly> ~
            <input type="text" name="endDt" value="2026.12.03" readonly>
            <select name="periodPreset"><option value="6M">6개월</option></select>
          </td>
        </tr>
        <tr>
          <th>수(발)신자</th>
          <td colspan="3"><input type="text" name="senderNm" value=""></td>
        </tr>
        <tr>
          <th>문서구분</th>
          <td>
            <input type="checkbox" name="docDir" value="P"> 생산문서
            <input type="checkbox" name="docDir" value="R"> 접수문서
          </td>
          <th>문서종류</th>
          <td>
            <input type="checkbox" name="docKind" value="E"> 전자
            <input type="checkbox" name="docKind" value="N"> 비전자
          </td>
        </tr>
        <tr>
          <th>시행구분</th>
          <td>
            <input type="checkbox" name="enfType" value="IN"> 대내
            <input type="checkbox" name="enfType" value="OUT"> 대외
            <input type="checkbox" name="enfType" value="BOTH"> 대내외
          </td>
          <th>분리등록여부</th>
          <td>
            <input type="checkbox" name="sepType" value="Y"> 분리등록 문서
            <input type="checkbox" name="sepType" value="N"> 미분리등록 문서
          </td>
        </tr>
        <tr>
          <th>생산등록번호</th>
          <td colspan="3"><input type="text" name="prodNo" value=""></td>
        </tr>
        <tr>
          <th>이미지검색</th>
          <td colspan="3">
            <input type="checkbox" name="imgSrch" value="Y"> 붙임에 이미지(JPG, GIF, PNG, BMP, TIF)가 첨부된 문서를 검색
          </td>
        </tr>
        <tr>
          <th>등록구분</th>
          <td colspan="3">
            <input type="checkbox" name="regCat" value="1"> 일반문서
            <input type="checkbox" name="regCat" value="2"> 일반문서 접수
            <input type="checkbox" name="regCat" value="3"> 도면류
            <input type="checkbox" name="regCat" value="4"> 도면류 접수
            <input type="checkbox" name="regCat" value="5"> 사진.필름류
            <input type="checkbox" name="regCat" value="6"> 녹음.동영상류
            <input type="checkbox" name="regCat" value="7"> 카드류
          </td>
        </tr>
        <tr>
          <th>특수기록물</th>
          <td colspan="3">
            <input type="checkbox" name="spec" value="P"> 대통령관련
            <input type="checkbox" name="spec" value="S"> 비밀
            <input type="checkbox" name="spec" value="I"> 개별관리
            <input type="checkbox" name="spec" value="C"> 저작권보호
            <input type="checkbox" name="spec" value="X"> 특수규격
          </td>
        </tr>
      </table>
    </form>
  `;

  document.getElementById('btnDetail')!.addEventListener('click', () => {
    (document.getElementById('advancedSearchTable') as HTMLElement).style.display = 'table';
  });
  document.getElementById('btnSearch')!.addEventListener('click', () => {
    submitted = true;
  });

  return { isSubmitted: () => submitted };
}

describe('executeAdvancedSearchInDom', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('닫혀 있는 상세검색을 자동으로 펼치고 기존 조건 초기화 후 새 조건을 입력해 조회한다', async () => {
    const { isSubmitted } = mountOnnaraFixture(false);
    expect(isAdvancedSearchOpen()).toBe(false);

    const res = await executeAdvancedSearchInDom({
      title: '정부합동감사 & 자료',
      sender: '부산광역시 북구 기획감사실',
      routeUserRole: '보고자',
      routeUserName: '박경범',
      statuses: ['접수', '발송대기'],
      disclosure: '비공개',
      docDirections: ['접수문서'],
      docKinds: ['전자'],
      enforcementTypes: ['대내'],
      separationTypes: ['미분리등록 문서'],
      regCategories: ['일반문서 접수'],
      specialRecords: ['비밀'],
      imageSearch: true,
    });

    expect(isAdvancedSearchOpen()).toBe(true);
    expect(res.submitted).toBe(true);
    expect(isSubmitted()).toBe(true);
    expect(res.missing).toEqual([]);

    // 기존에 체크되어 있던 '종료'는 해제되고 요청한 '접수', '발송대기'만 체크되어야 한다('발송'은 미체크!).
    expect((document.querySelector('input[value="END"]') as HTMLInputElement).checked).toBe(false);
    expect((document.querySelector('input[value="RECV"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[value="WAIT"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[value="SEND"]') as HTMLInputElement).checked).toBe(false);

    // 부분 문자열 충돌 방지: '대내' 선택 시 '대내외'는 체크되지 않아야 한다.
    expect((document.querySelector('input[name="enfType"][value="IN"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[name="enfType"][value="BOTH"]') as HTMLInputElement).checked).toBe(false);
    // '일반문서 접수' 선택 시 '일반문서'는 체크되지 않아야 한다.
    expect((document.querySelector('input[name="regCat"][value="1"]') as HTMLInputElement).checked).toBe(false);
    expect((document.querySelector('input[name="regCat"][value="2"]') as HTMLInputElement).checked).toBe(true);
    // '미분리등록 문서' 선택 시 '분리등록 문서'는 체크되지 않아야 한다.
    expect((document.querySelector('input[name="sepType"][value="Y"]') as HTMLInputElement).checked).toBe(false);
    expect((document.querySelector('input[name="sepType"][value="N"]') as HTMLInputElement).checked).toBe(true);

    // 텍스트 & select 값
    expect((document.querySelector('input[name="title"]') as HTMLInputElement).value).toBe('정부합동감사 & 자료');
    expect((document.querySelector('input[name="senderNm"]') as HTMLInputElement).value).toBe('부산광역시 북구 기획감사실');
    expect((document.querySelector('select[name="routeRole"]') as HTMLSelectElement).value).toBe('REP');
    expect((document.querySelector('input[name="routeUser"]') as HTMLInputElement).value).toBe('박경범');
    expect((document.querySelector('select[name="openType"]') as HTMLSelectElement).value).toBe('3');
    expect((document.querySelector('input[name="imgSrch"]') as HTMLInputElement).checked).toBe(true);

    // 기간 미지정 시 화면 기본 기간 보존 + 반환
    expect(res.effectiveDateRange).toEqual({
      from: '2026.11.03',
      to: '2026.12.03',
      isDefault: true,
    });
  });

  it('보고일자 지정 시 기존 포맷(YYYY.MM.DD)에 맞춰 readonly 입력칸에도 반영하고, 팝업 전용 단위과제카드는 unsupported로 보고한다', async () => {
    mountOnnaraFixture(true);

    const res = await executeAdvancedSearchInDom({
      dateFrom: '2026-09-01',
      dateTo: '2026-10-31',
      taskCard: '자체감사 운영',
    });

    expect(res.submitted).toBe(true);
    expect((document.querySelector('input[name="startDt"]') as HTMLInputElement).value).toBe('2026.09.01');
    expect((document.querySelector('input[name="endDt"]') as HTMLInputElement).value).toBe('2026.10.31');
    // 상단 기본 검색바 날짜 입력칸도 함께 동기화되어야 한다.
    expect((document.querySelector('input[name="basicFrom"]') as HTMLInputElement).value).toBe('2026.09.01');
    expect((document.querySelector('input[name="basicTo"]') as HTMLInputElement).value).toBe('2026.10.31');
    expect(res.effectiveDateRange).toEqual({
      from: '2026.09.01',
      to: '2026.10.31',
      isDefault: false,
    });
    expect(res.unsupported.length).toBe(1);
    expect(res.unsupported[0]).toContain('단위과제카드');
  });

  it('온나라 좌측·상단 메뉴에서 문서등록대장 / 문서대장 / 결재 메뉴를 단계별로 찾는다', () => {
    document.body.innerHTML = `
      <header class="gnb">
        <a href="#work">나의업무</a>
        <a href="#appr">결재</a>
        <a href="#memo">메모보고</a>
      </header>
      <aside class="lnb">
        <div class="menu-group">
          <a id="grpLedger" href="javascript:void(0)">문서대장</a>
          <ul id="subLedger" style="display:none">
            <li><a id="menuDocLedger" href="javascript:void(0)">문서등록대장</a></li>
          </ul>
        </div>
      </aside>
    `;

    // 접혀 있을 때는 ledger가 보이지 않고 group(문서대장)과 approval(결재)을 찾는다.
    expect(findLedgerMenuTarget('ledger')).toBeNull();
    expect(findLedgerMenuTarget('group')?.id).toBe('grpLedger');
    expect(findLedgerMenuTarget('approval')?.textContent?.trim()).toBe('결재');

    // 문서대장을 펼치면 문서등록대장 메뉴를 찾는다.
    (document.getElementById('subLedger') as HTMLElement).style.display = 'block';
    expect(findLedgerMenuTarget('ledger')?.id).toBe('menuDocLedger');
  });

  it('상세검색 버튼만 있어도 hasAdvancedSearchUi가 true를 반환한다', () => {
    mountOnnaraFixture(false);
    expect(hasAdvancedSearchUi()).toBe(true);
  });

  it('상단 헤더의 사용자 찾기 돋보기는 무시하고 상세검색 옆 돋보기 링크(<a href="#">)를 선택한다', async () => {
    let userSearched = false;
    let ledgerSearched = false;
    document.body.innerHTML = `
      <header id="header">
        <input type="text" placeholder="사용자 찾기">
        <button type="button" id="userSearchBtn" title="사용자 검색">검색</button>
      </header>
      <form id="ledgerForm">
        <div class="search-bar">
          <a href="#" id="refreshBtn" title="초기화">↻</a>
          <a href="#" id="ledgerSearchIcon" class="btn_search" title="검색"><img src="/img/ico_search.png" alt="검색"></a>
          <button type="button" id="btnDetail">상세검색</button>
        </div>
        <table id="advTable">
          <tr><th>제목</th><td><input type="text" name="title"></td></tr>
          <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
          <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
        </table>
      </form>
    `;
    document.getElementById('userSearchBtn')!.addEventListener('click', () => { userSearched = true; });
    document.getElementById('ledgerSearchIcon')!.addEventListener('click', () => { ledgerSearched = true; });

    const res = await executeAdvancedSearchInDom({ title: '인사발령 & 승진' });
    expect(res.submitted).toBe(true);
    expect(userSearched).toBe(false);
    expect(ledgerSearched).toBe(true);
  });
});
