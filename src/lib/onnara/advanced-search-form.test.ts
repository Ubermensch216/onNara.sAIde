// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  ADVANCED_TOGGLE_MARK,
  clickMarkedElement,
  executeAdvancedSearchInDom,
  findLedgerMenuTarget,
  hasAdvancedSearchUi,
  isAdvancedSearchOpen,
  LEDGER_MENU_MARK,
  markAdvancedSearchToggle,
  markLedgerMenuTarget,
  prepareAdvancedSearchInDom,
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

  it('온나라 BMS의 *_disp/*_value 쌍과 reportsday/reporteday·미러 hidden 날짜 필드를 8자리 YYYYMMDD로 동기화하고 무관한 필드는 건드리지 않는다', async () => {
    let submittedFrom = '';
    let submittedTo = '';
    document.body.innerHTML = `
      <form id="mainFrm">
        <input type="hidden" name="istotal" value="">
        <input type="hidden" name="isAutoInfo" value="N">
        <input type="hidden" name="today" value="20261203">
        <input type="hidden" name="reportsday" value="">
        <input type="hidden" name="reporteday" value="">
        <input type="hidden" name="searchsday_value" value="20250101">
        <input type="hidden" name="searcheday_value" value="20251231">
        <input type="hidden" name="opaque_fr" value="20250101">
        <input type="hidden" name="opaque_to" value="20251231">
        <div class="search-bar">
          <select name="regYear">
            <option value="2026">2026년</option>
            <option value="2025" selected>2025년</option>
            <option value="2024">2024년</option>
          </select>
          <a href="javascript:void(0);" id="btnSrch" class="btnSrch" title="검색">검색</a>
          <button type="button" id="btnDetail">상세검색</button>
        </div>
        <table id="advTable">
          <tr><th>제목</th><td><input type="text" name="title" value=""></td></tr>
          <tr>
            <th>보고일자</th>
            <td>
              <input type="text" name="searchsday_disp" value="2025.01.01" readonly> ~
              <input type="text" name="searcheday_disp" value="2025.12.31" readonly>
              <select name="periodPreset">
                <option value="1Y" selected>1년</option>
                <option value="CUSTOM">직접입력</option>
              </select>
            </td>
          </tr>
          <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
          <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
        </table>
      </form>
    `;
    document.getElementById('btnSrch')!.addEventListener('click', () => {
      submittedFrom = (document.querySelector('input[name="searchsday_value"]') as HTMLInputElement).value;
      submittedTo = (document.querySelector('input[name="searcheday_value"]') as HTMLInputElement).value;
    });

    const res = await executeAdvancedSearchInDom({
      title: '인사발령 & 승진',
      dateFrom: '2026-01-01',
      dateTo: '2026-12-03',
    });

    expect(res.submitted).toBe(true);
    expect((document.querySelector('input[name="searchsday_disp"]') as HTMLInputElement).value).toBe('2026.01.01');
    expect((document.querySelector('input[name="searcheday_disp"]') as HTMLInputElement).value).toBe('2026.12.03');
    expect(submittedFrom).toBe('20260101');
    expect(submittedTo).toBe('20261203');
    expect((document.querySelector('input[name="reportsday"]') as HTMLInputElement).value).toBe('20260101');
    expect((document.querySelector('input[name="reporteday"]') as HTMLInputElement).value).toBe('20261203');
    expect((document.querySelector('input[name="opaque_fr"]') as HTMLInputElement).value).toBe('20260101');
    expect((document.querySelector('input[name="opaque_to"]') as HTMLInputElement).value).toBe('20261203');
    expect((document.querySelector('select[name="periodPreset"]') as HTMLSelectElement).value).toBe('CUSTOM');
    expect((document.querySelector('select[name="regYear"]') as HTMLSelectElement).value).toBe('2026');
    // 날짜와 무관하거나 기준일(today)인 hidden 필드는 절대 건드리지 않아야 한다.
    expect((document.querySelector('input[name="istotal"]') as HTMLInputElement).value).toBe('');
    expect((document.querySelector('input[name="isAutoInfo"]') as HTMLInputElement).value).toBe('N');
    expect((document.querySelector('input[name="today"]') as HTMLInputElement).value).toBe('20261203');
  });

  it('보고일자 행의 -1년/+1년·▲▼·달력 버튼(onclick에 searchsday 포함)을 검색 버튼으로 오인하지 않고 돋보기를 누른다', async () => {
    const clicks: string[] = [];
    document.body.innerHTML = `
      <form id="mainFrm">
        <input type="hidden" name="searchsday_value" value="20261103">
        <input type="hidden" name="searcheday_value" value="20261203">
        <div class="search-bar">
          <a href="#" id="yearPrevTop" onclick="fn_moveYear('searchsday','searcheday',-1);return false;">-1년</a>
          <a href="#" id="refreshBtn" title="초기화">↻</a>
          <a href="#" id="btnSearch" class="btn_search"><img src="/img/ico_search.png" alt="검색"></a>
          <button type="button" id="btnDetail">상세검색</button>
        </div>
        <table id="advTable">
          <tr><th>제목</th><td colspan="3"><input type="text" name="title" value=""></td></tr>
          <tr>
            <th>보고일자</th>
            <td colspan="3">
              <input type="text" name="searchsday_disp" value="2026.11.03" readonly>
              <img id="cal1" src="/img/ico_cal.gif" onclick="showCalendar(document.mainFrm.searchsday_disp)">
              <a href="#" id="downFrom" onclick="fn_searchMonth('searchsday',-6);return false;">▼</a>
              <a href="#" id="upFrom" onclick="fn_searchMonth('searchsday',6);return false;">▲</a>
              ~
              <input type="text" name="searcheday_disp" value="2026.12.03" readonly>
              <a href="#" id="yearPrev" onclick="fn_searchYear('searchsday','searcheday',-1);return false;">-1년</a>
              <a href="#" id="yearNext" onclick="fn_searchYear('searchsday','searcheday',1);return false;">+1년</a>
            </td>
          </tr>
          <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
          <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
        </table>
      </form>
    `;
    for (const id of ['yearPrevTop', 'btnSearch', 'cal1', 'downFrom', 'upFrom', 'yearPrev', 'yearNext']) {
      document.getElementById(id)!.addEventListener('click', () => { clicks.push(id); });
    }

    const res = await executeAdvancedSearchInDom({
      title: '인사발령 & 승진',
      dateFrom: '2026-01-01',
      dateTo: '2026-12-03',
    });

    expect(res.submitted).toBe(true);
    expect(clicks).toEqual(['btnSearch']);
    expect((document.querySelector('input[name="searchsday_disp"]') as HTMLInputElement).value).toBe('2026.01.01');
    expect((document.querySelector('input[name="searcheday_disp"]') as HTMLInputElement).value).toBe('2026.12.03');
  });

  it('문구 없는 돋보기 아이콘이 별도 칸에 있어도 상세검색 바로 앞 버튼으로 찾고, 목록의 "…의견조회" 제목 링크는 절대 누르지 않는다', async () => {
    const clicks: string[] = [];
    document.body.innerHTML = `
      <form id="mainFrm">
        <table class="search_bar"><tr>
          <td><input type="text" name="sdate" value="2026.11.03"> ~ <input type="text" name="edate" value="2026.12.03"></td>
          <td><select name="period"><option>1개월</option></select></td>
          <td><a href="javascript:void(0);" id="topPrev" onclick="fn_moveYear(-1)">-1년</a></td>
          <td><a href="javascript:void(0);" id="topNext" onclick="fn_moveYear(1)">+1년</a></td>
          <td><a href="javascript:void(0);" id="refresh" onclick="fn_reload()"><img src="/img/btn_refresh.gif"></a></td>
          <td><a href="javascript:void(0);" id="magnifier" onclick="goList()"><img src="/img/btn_s_go.gif"></a></td>
          <td><a href="javascript:void(0);" id="btnDetail">상세검색</a></td>
        </tr></table>
        <table id="advTable">
          <tr><th>제목</th><td colspan="3"><input type="text" name="title" value=""></td></tr>
          <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
          <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
        </table>
      </form>
      <table id="list">
        <tr><th><input type="checkbox"></th><th>번호</th><th>보고일자</th><th>제목</th><th>수(발)신자</th></tr>
        <tr><td><input type="checkbox"></td><td>14363</td><td>2026.12.03</td>
          <td><a href="javascript:void(0);" id="docLink" onclick="fn_view('A1')">유료도로법 일부개정법률안 의견조회</a></td><td>부산광역시</td></tr>
        <tr><td><input type="checkbox"></td><td>14362</td><td>2026.12.03</td>
          <td><a href="javascript:void(0);" id="docLink2" onclick="fn_view('A2')">조회</a></td><td>부산광역시</td></tr>
      </table>
    `;
    for (const id of ['topPrev', 'topNext', 'refresh', 'magnifier', 'docLink', 'docLink2']) {
      // onclick 속성(goList() 등)은 버튼 판별 근거로 남기되, jsdom에 없는 온나라 전역 함수 호출(ReferenceError)은 막는다.
      document.getElementById(id)!.onclick = null;
      document.getElementById(id)!.addEventListener('click', () => { clicks.push(id); });
    }

    const res = await executeAdvancedSearchInDom({ title: '인사발령 & 승진', dateFrom: '2026-01-01', dateTo: '2026-12-03' });
    expect(res.submitted).toBe(true);
    expect(clicks).toEqual(['magnifier']);
  });

  it('검색 버튼을 확실히 찾지 못하면 목록 링크를 누르지 않고 제목 입력칸에서 Enter(keyCode 13)로 검색한다', async () => {
    let opened = false;
    let enterSearched = false;
    document.body.innerHTML = `
      <div><button type="button" id="btnDetail">상세검색</button></div>
      <table id="advTable">
        <tr><th>제목</th><td colspan="3"><input type="text" name="title" value=""></td></tr>
        <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
        <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
      </table>
      <table id="list">
        <tr><td><input type="checkbox"></td><td>14363</td><td>2026.12.03</td>
          <td><a href="#" id="docLink">유료도로법 의견조회</a></td><td>부산광역시</td></tr>
      </table>
    `;
    document.getElementById('docLink')!.addEventListener('click', () => { opened = true; });
    // 온나라식 인라인 핸들러: if (event.keyCode == 13) fn_search();
    document.querySelector('input[name="title"]')!.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).keyCode === 13) enterSearched = true;
    });
    const res = await executeAdvancedSearchInDom({ title: '인사발령' });
    expect(res.submitted).toBe(true);
    expect(res.buttonDescription).toContain('Enter');
    expect(enterSearched).toBe(true);
    expect((document.querySelector('input[name="title"]') as HTMLInputElement).value).toBe('인사발령');
    expect(opened).toBe(false);
  });

  it('이미지 버튼 검색바(상세검색 = <img alt>, 돋보기 onclick에 detail 포함, -1년도 이미지)에서 돋보기를 누른다', async () => {
    const clicks: string[] = [];
    document.body.innerHTML = `
      <div class="list_search">
        <span><input type="text" name="sdate" value="2026.01.01"> ~ <input type="text" name="edate" value="2026.12.03"></span>
        <select name="year"><option>2026년</option></select>
        <a href="javascript:fn_year(-1);" id="prevYear"><img src="/img/btn_year_prev.gif" alt="-1년"></a>
        <a href="javascript:fn_year(1);" id="nextYear"><img src="/img/btn_year_next.gif" alt="+1년"></a>
        <a href="javascript:fn_listReload();" id="reload"><img src="/img/btn_reload.gif" alt=""></a>
        <a href="javascript:fn_detailSearch();" id="magnifier"><img src="/img/btn_magnifier.gif" alt=""></a>
        <a href="javascript:fn_toggleDetail();" id="toggle"><img src="/img/btn_detail.gif" alt="상세검색"></a>
      </div>
      <table id="advTable">
        <tr><th>제목</th><td colspan="3"><input type="text" name="title" value=""></td></tr>
        <tr><th>공개여부</th><td><select name="open"><option value="">전체</option></select></td></tr>
        <tr><th>시행구분</th><td><input type="checkbox"> 대내</td></tr>
      </table>
    `;
    for (const id of ['prevYear', 'nextYear', 'reload', 'magnifier', 'toggle']) {
      document.getElementById(id)!.addEventListener('click', (ev) => { ev.preventDefault(); clicks.push(id); });
    }
    const res = await executeAdvancedSearchInDom({ title: '인사발령 & 승진' });
    expect(res.submitted).toBe(true);
    expect(clicks).toEqual(['magnifier']);
  });

  it('MV3 CSP 차단을 피하기 위해 메뉴·상세검색 토글에 표지를 붙여 MAIN world 헬퍼(clickMarkedElement)로 클릭한다', async () => {
    mountOnnaraFixture(false);
    // allowToggleClick: false일 때는 ISOLATED world에서 토글을 직접 클릭하지 않는다.
    const blocked = await prepareAdvancedSearchInDom({ sender: '상수도' }, document, { allowToggleClick: false });
    expect(blocked.submitButton).toBeNull();
    expect(isAdvancedSearchOpen()).toBe(false);

    // 토글 표지 → MAIN world 헬퍼 클릭 → 패널 열림 확인
    expect(markAdvancedSearchToggle()).toBe('marked');
    expect(document.querySelector(`[${ADVANCED_TOGGLE_MARK}]`)?.id).toBe('btnDetail');
    expect(clickMarkedElement(ADVANCED_TOGGLE_MARK)).toBe(true);
    expect(document.querySelector(`[${ADVANCED_TOGGLE_MARK}]`)).toBeNull();
    expect(markAdvancedSearchToggle()).toBe('open');

    // 메뉴 표지 → MAIN world 헬퍼 클릭 확인
    let menuClicked = false;
    const nav = document.createElement('nav');
    nav.innerHTML = `<a id="ledgerLink" href="javascript:void(0)">문서등록대장</a>`;
    document.body.appendChild(nav);
    document.getElementById('ledgerLink')!.addEventListener('click', () => { menuClicked = true; });
    expect(markLedgerMenuTarget('ledger')).toEqual({ marked: true, label: '문서등록대장' });
    expect(document.querySelector(`[${LEDGER_MENU_MARK}]`)?.id).toBe('ledgerLink');
    expect(clickMarkedElement(LEDGER_MENU_MARK)).toBe(true);
    expect(menuClicked).toBe(true);
    expect(document.querySelector(`[${LEDGER_MENU_MARK}]`)).toBeNull();
  });
});

describe('빠른검색 줄과 상세검색 표를 감싼 바깥 레이아웃 표 (/검색 2025년부터 2026년 회귀)', () => {
  function mountNestedLayout(): void {
    document.body.innerHTML = `
      <form id="listForm">
        <table id="layout"><tr><td>
          <table class="quick"><tr>
            <td><select name="srchGb"><option value="">구분</option></select></td>
            <td><input type="text" name="srchSdate" value="2026.11.12"> ~ <input type="text" name="srchEdate" value="2026.12.12"></td>
            <td><select name="srchTerm"><option>1개월</option></select></td>
            <td><a href="javascript:void(0);" id="magnifier"><img src="/img/btn_s_go.gif"></a></td>
            <td><a href="javascript:void(0);" id="btnDetail">상세검색</a></td>
          </tr></table>
          <table id="advTable">
            <tr><th>제목</th><td colspan="3"><input type="text" name="title" value=""></td></tr>
            <tr><th>문서번호</th><td><input type="text" name="docNo" value=""></td></tr>
            <tr><th>보고일자</th><td colspan="3">
              <input type="text" name="reportSdate" value="2026.01.01"> ~ <input type="text" name="reportEdate" value="2026.12.12">
            </td></tr>
            <tr><th>시행구분</th><td><input type="checkbox" name="enf" value="IN"> 대내</td></tr>
            <tr><th>등록구분</th><td><input type="checkbox" name="reg" value="1"> 일반문서</td></tr>
          </table>
        </td></tr></table>
      </form>
    `;
  }

  it('동점인 바깥 표 대신 안쪽 상세검색 표를 고르고, 빠른검색 줄 날짜도 분할 구간(2025년)으로 맞춘다', async () => {
    mountNestedLayout();
    const res = await prepareAdvancedSearchInDom(
      { title: 'AI & 우수사례', dateFrom: '2025-01-01', dateTo: '2025-12-31' },
      document,
      { allowToggleClick: false },
    );
    expect(res.error).toBeUndefined();
    expect((document.querySelector('input[name="reportSdate"]') as HTMLInputElement).value).toBe('2025.01.01');
    expect((document.querySelector('input[name="reportEdate"]') as HTMLInputElement).value).toBe('2025.12.31');
    // 이전에는 바깥 레이아웃 표가 상세검색 컨테이너로 잡혀 빠른검색 줄이 '2026.11.12 ~ 2026.12.12'로 남았다.
    expect((document.querySelector('input[name="srchSdate"]') as HTMLInputElement).value).toBe('2025.01.01');
    expect((document.querySelector('input[name="srchEdate"]') as HTMLInputElement).value).toBe('2025.12.31');
    expect((document.querySelector('input[name="title"]') as HTMLInputElement).value).toBe('AI & 우수사례');
  });
});
