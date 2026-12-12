import { trustedDraftContent, trustedDraftDrawer } from '@/lib/messaging/draft-protocol';
import { runBubbleRequest, cancelBubbleRequest, cancelBubbleRequestsForDocument } from '@/lib/llm/bubble-request';
import { readTemporaryReference } from '@/lib/onnara/temporary-reference';
import type { HwpInsertResult } from '@/lib/onnara/draft-editor';
import type { StyledInsertPayload } from '@/lib/template-format/apply';
import { readOpenReferenceFrame } from '@/lib/onnara/open-reference';
import { runReferenceProbe } from '@/lib/onnara/reference-diagnosis';
import { captureRelatedOpenRequest } from '@/lib/onnara/related-open-capture';
import { assertCurrent, captureTab, trustedPanel, validPanelRequest } from '@/lib/browser/guards';
import { committedSince, duplicateWorkTab, forgetWorkTab, panelTab, registerWorkTabListeners, tabsSpawnedBy, workTabs } from '@/lib/browser/work-tabs';
import { forgetPanelSpawn, isReportedPanelTab, notePanelSpawn, panelOpener, rememberPanelTab } from '@/lib/browser/panel-sync';
import type { AppError, AttachmentDownloadResult, AttachmentNaming, ExtractedPage, RequestControl, SWToContent } from '@/lib/messaging/protocol';
import { ATTACHMENT_MARK_ATTR, captureMarkedAttachmentRequest, isHtmlAttachmentName, withAttachedFileTexts, type ExtractedAttachmentText } from '@/lib/onnara/attachments';
import { sanitizeSegment } from '@/lib/downloads/naming';
import { originalDocTitle } from '@/lib/downloads/doc-title';
import { clearDownloadName, registerDownloadNaming, reserveDownloadName } from '@/lib/downloads/rename';
import { bodyMarkdown, markdownDataUrl } from '@/lib/nunchi/body-text';
import { documentReadState, isDocumentLedgerList, isReceivedDocumentList, normalizeForMatch, sameDocumentTitle, type StructuredDocumentList } from '@/lib/onnara/document-list';
import { loadDocLedgerLocation, saveDocLedgerLocation } from '@/lib/onnara/ledger-location';
import { ADVANCED_TOGGLE_MARK, clickMarkedElement, clickMarkedSearchButton, LEDGER_MENU_MARK, readSearchNetState, SEARCH_DATE_FROM_MARK, SEARCH_DATE_TO_MARK, SEARCH_INPUT_MARK, SEARCH_SUBMIT_MARK, type SearchNetState } from '@/lib/onnara/advanced-search-form';
import { chunksInRunOrder, countRowsOutsideRange, formatAppliedCriteriaLabels, formatSplitPassLabel, reportDateSortKey, rowTitleMatchesSearch, splitDateRangeByYear, titleSearchTerms, type AdvancedSearchCriteria, type DocumentSearchResult, type SearchResultRow } from '@/lib/onnara/search-intent';
import {
  clickMarkedReadButton, READ_BUTTON_MARK, READ_DIALOG_ATTR, READ_FAILURE_PATTERN, READ_SUCCESS_PATTERN, readMarkReadDialogs,
} from '@/lib/onnara/mark-read';
import { loadInboxLocation, saveInboxLocation } from '@/lib/inbox/location';
import { firstInboxPage } from '@/lib/onnara/inbox-pages';
import { isWorkTabBusy, runExclusive } from '@/lib/browser/sw-lock';
import { fitToBudget } from '@/lib/extract/budget';
import { generatePdfFromText, pdfText, withPdfSections } from '@/lib/extract/pdf-offscreen';
import { PDF_MAX_BYTES, PDF_MAX_PAGES } from '@/lib/extract/pdf-text';
import type { DocumentListLocation } from '@/lib/onnara/document-navigation';
/**
 * Service Worker — 계획서 §3 설계 결정 ①
 *
 * ★ LLM 호출은 여기서 하지 않는다. MV3 서비스 워커는 약 30초 유휴 시
 *   강제 종료되므로, 21초짜리 콜드 스타트와 수십 초짜리 생성이 중간에 끊긴다.
 *   LLM 호출 주체는 Side Panel 문서다. 여기서는 이벤트 라우팅과 스크립트
 *   주입만 담당한다.
 *
 * ★ 페이지 접근은 <all_urls> 상시 주입이 아니라 activeTab + executeScript
 *   온디맨드 방식이다. 사용자가 버튼을 누른 순간에만 주입한다.
 */

import { setLocale, t } from '@/lib/i18n';
import { registerTaskAlerts } from '@/lib/schedule/alerts';
import { registerInboxBriefing } from '@/lib/inbox/schedule';
import { loadSettings, onSettingsChanged } from '@/lib/storage/settings';
import {
  isRestrictedUrl,
  type ContentToSW,
  type PanelToSW,
  type SWToPanel,
  type TabSummary,
} from '@/lib/messaging/protocol';

import { isExactDraftPath } from '@/lib/onnara/draft-route';
import { parseReferenceDocument, parseReferencePdf } from '@/lib/onnara/related-info';
import { randomId } from '@/lib/random-id';

const INJECTED_SCRIPT = 'injected.js';
const DRAWER_SCRIPT = 'drawer.js';

const attachedDrawers = new Map<number, string>();

async function maybeAttachDraftDrawer(tabId: number, frameId: number, url?: string, documentId?: string): Promise<boolean> {
  if (frameId !== 0 || !url || !isExactDraftPath(url)) return false;
  const key = documentId || url;

  // 1. 이미 실제로 주입되어 정상 동작 중인지 핑 확인
  try {
    const status = await chrome.tabs.sendMessage(tabId, { type: 'GET_DRAWER_STATUS' }, { frameId: 0 }).catch(() => null);
    if (status?.injected) {
      attachedDrawers.set(tabId, key);
      return true;
    }
  } catch {}

  // 2. 미주입 상태이거나 응답이 없으면 주입 실행
  try {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: [DRAWER_SCRIPT],
    });
    attachedDrawers.set(tabId, key);
    return true;
  } catch (err) {
    console.warn('[sAIde] maybeAttachDraftDrawer 주입 실패:', tabId, url, err);
    return false;
  }
}

/**
 * 온나라 기안기 탭의 모든 프레임(allFrames: true)에서 메인 월드(world: 'MAIN')로
 * 한컴 웹기안기(HwpCtrl) 객체를 찾아 누름틀('본문') 또는 커서 위치에 초안을 삽입한다.
 * CSP의 인라인 스크립트 차단 정책을 완전히 우회한다.
 */
export async function handleMainWorldHwpInsert(
  tabId: number,
  text: string,
  styled?: StyledInsertPayload,
  /** true면 커서 위치를 믿지 않고 '본문' 누름틀로 캐럿을 옮긴 뒤 넣는다(클릭 없이 바로 삽입). 본문 칸을 못 찾으면 넣지 않는다. */
  atBody = false
): Promise<HwpInsertResult> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: async (draftText: string, styledPayload: StyledInsertPayload | null, toBody: boolean) => {
        try {
          function findHwp() {
            var w = window as any;
            if (!w) return null;
            // 1. 현재 프레임의 window 및 document 객체 우선 탐색 (allFrames: true이므로 로컬 우선)
            var localCandidates = [
              w.HwpCtrl,
              w.pHwpCtrl,
              w.tbContentElement,
              w.vHwpCtrl,
              w.hwpCtrl,
              w.hwp_ctrl,
              w.hwpDoc,
              w.WebHwpCtrl,
              w.HwpObject,
              w.document && w.document.getElementById('HwpCtrl'),
              w.document && w.document.getElementById('hwpCtrl'),
              w.document && w.document.getElementById('tbContentElement'),
            ];
            for (var i = 0; i < localCandidates.length; i++) {
              var c = localCandidates[i];
              if (
                c &&
                (typeof c.PutFieldText === 'function' ||
                  typeof c.InsertText === 'function' ||
                  typeof c.Run === 'function' ||
                  typeof c.CreateAction === 'function')
              ) {
                return c;
              }
            }
            return null;
          }

          var h = findHwp();
          if (!h) return { success: false, error: 'NO_HWP' };

          // 동일 컨트롤에 대한 1.5초 내 중복 실행 차단 (allFrames 다중 실행 방탄 가드)
          var now = Date.now();
          if (h.__saide_last_inserted && now - h.__saide_last_inserted < 1500) {
            return { success: true, method: 'Deduplicated' };
          }
          h.__saide_last_inserted = now;

          /*
           * 클릭 없이 삽입: 캐럿이 어디 있는지 모르므로(제목 칸일 수도 있다) '본문' 누름틀 끝으로 옮긴다.
           * - 이미 캐럿이 본문 누름틀 안이면 그대로 둔다(사용자가 잡아 둔 위치를 존중).
           * - 본문에 이미 글이 있으면 문단을 나눠 그 뒤에 이어 붙인다. 기존 내용은 지우지 않는다.
           * - 본문 칸을 못 찾으면 엉뚱한 곳에 넣지 않고 실패로 돌려준다.
           * ★ 온나라 누름틀 이름은 'NormalField72¡본문¡본문을 입력하십시오¡T¡T' 꼴이라 가운데 칸이 이름이다.
           */
          if (toBody) {
            var BODY_LABELS = ['본문', 'body', 'BODY', 'content', '기안문본문', '기안문_본문', '본문내용'];
            var PLACEHOLDER = /^(본문|제목|내용)을?\s*입력\s*하\s*(십시오|세요)\.?$/;
            var labelOf = function (name: string): string {
              var base = name.replace(/\{\{\d+\}\}$/, '');
              var parts = base.split('¡');
              return ((parts.length >= 2 ? parts[1] : base) || '').trim();
            };
            var callStr = async function (fnName: string, args: any[]): Promise<string> {
              var fn = h[fnName];
              if (typeof fn !== 'function') return '';
              var r: any;
              try { r = fn.apply(h, args); } catch (e) { return ''; }
              if (r && typeof r.then === 'function') { try { r = await r; } catch (e) { return ''; } }
              if (typeof r === 'string') return r;
              if (r && typeof r === 'object') {
                var o = r.data || r.result || r.text;
                if (typeof o === 'string') return o;
              }
              return await new Promise<string>(function (res) {
                var t = setTimeout(function () { res(''); }, 1200);
                try {
                  fn.apply(h, args.concat([function (v: any) {
                    clearTimeout(t);
                    res(typeof v === 'string' ? v : ((v && (v.data || v.result || v.text)) || ''));
                  }]));
                } catch (e) { clearTimeout(t); res(''); }
              });
            };
            var isBodyName = function (name: string): boolean { return BODY_LABELS.indexOf(labelOf(name)) >= 0; };

            var fieldNames: string[] = [];
            var listTries: any[][] = [[0, 0], [0, 1], [0, 2], [0, 3], []];
            for (var lt = 0; lt < listTries.length && !fieldNames.length; lt++) {
              var rawList = await callStr('GetFieldList', listTries[lt] || []);
              if (rawList && rawList.trim()) fieldNames = rawList.split(/[\x02\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
            }
            var bodyTargets = fieldNames.filter(isBodyName);
            if (!fieldNames.length) {
              for (var bi = 0; bi < BODY_LABELS.length; bi++) {
                try { if (typeof h.FieldExist === 'function' && h.FieldExist(BODY_LABELS[bi])) bodyTargets.push(BODY_LABELS[bi] || ''); } catch (e) {}
              }
            }
            if (!bodyTargets.length) {
              h.__saide_last_inserted = 0;
              return { success: false, error: 'NO_BODY_FIELD' };
            }

            var curField = await callStr('GetCurFieldName', [0]);
            var caretInBody = Boolean(curField) && isBodyName(curField);
            if (!caretInBody) {
              if (typeof h.MoveToField !== 'function') {
                h.__saide_last_inserted = 0;
                return { success: false, error: 'NO_MOVE_TO_FIELD' };
              }
              var bodyName = bodyTargets[0] || '';
              var existing = (await callStr('GetFieldText', [bodyName])).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, '\n').replace(/\r\n?/g, '\n').trim();
              try {
                var mv: any = h.MoveToField(bodyName, true, false, false); // 텍스트 안, 끝 위치, 선택 안 함
                if (mv && typeof mv.then === 'function') await mv;
              } catch (e) {
                h.__saide_last_inserted = 0;
                return { success: false, error: 'MOVE_TO_BODY_FAILED' };
              }
              if (existing && !PLACEHOLDER.test(existing)) {
                if (typeof h.Run === 'function') h.Run('BreakPara');
                else if (h.HAction && typeof h.HAction.Run === 'function') h.HAction.Run('BreakPara');
              }
            }
          }

          function insertLines(hwp: any, str: string) {
            var lines = str.split(/\r?\n/);
            if (lines.length <= 1) {
              if (typeof hwp.InsertText === 'function') {
                hwp.InsertText(str);
                return true;
              }
              if (typeof hwp.CreateAction === 'function') {
                var act = hwp.CreateAction('InsertText');
                if (act && typeof act.CreateSet === 'function') {
                  var st = act.CreateSet();
                  if (st && typeof st.SetItem === 'function') {
                    st.SetItem('Text', str);
                    act.Execute(st);
                    return true;
                  }
                }
              }
              return false;
            }

            var any = false;
            for (var j = 0; j < lines.length; j++) {
              var l = lines[j] || '';
              if (l.length > 0) {
                if (typeof hwp.InsertText === 'function') {
                  hwp.InsertText(l);
                  any = true;
                } else if (typeof hwp.CreateAction === 'function') {
                  var a = hwp.CreateAction('InsertText');
                  if (a && typeof a.CreateSet === 'function') {
                    var s = a.CreateSet();
                    if (s && typeof s.SetItem === 'function') {
                      s.SetItem('Text', l);
                      a.Execute(s);
                      any = true;
                    }
                  }
                }
              }
              if (j < lines.length - 1) {
                if (typeof hwp.Run === 'function') {
                  hwp.Run('BreakPara');
                  any = true;
                } else if (hwp.HAction && typeof hwp.HAction.Run === 'function') {
                  hwp.HAction.Run('BreakPara');
                  any = true;
                }
              }
            }
            return any;
          }

          /*
           * 서식 적용 삽입(서식관리에서 파일로 등록한 서식이 있을 때).
           * ★ 온나라 웹기안기가 어떤 명령을 지원하는지 확인되지 않았다. 그래서 되는 방식부터 차례로 시도하고,
           *   쓴 방식과 확인 결과(capabilities·styleCheck)를 돌려줘 실환경에서 판정할 수 있게 한다.
           *   1) 문단마다 ParaShape·CharShape 명령 → 첫 문단에서 글자 모양을 다시 읽어 적용됐는지 확인
           *   2) 서식 있는 HTML 끼워 넣기(SetTextFile 'insertfile')
           *   3) 글자만(기호·앞 칸은 서식대로 맞춘 글자)
           */
          if (styledPayload && styledPayload.paras && styledPayload.paras.length) {
            var capNames = ['CreateAction', 'HAction', 'HParameterSet', 'SetTextFile', 'GetTextFile', 'InsertText', 'Run', 'MoveToField', 'FieldExist', 'PutFieldText'];
            var capabilities = capNames.filter(function (n) { return h[n] !== undefined && h[n] !== null; });
            var FACES = ['Hangul', 'Latin', 'Hanja', 'Japanese', 'Other', 'Symbol', 'User'];

            var applyShapes = function (hwp: any, p: any): boolean {
              if (typeof hwp.CreateAction === 'function') {
                var pa = hwp.CreateAction('ParaShape');
                var ps = pa.CreateSet();
                pa.GetDefault(ps);
                ps.SetItem('LineSpacingType', 0);
                ps.SetItem('LineSpacing', p.lineSpacing);
                ps.SetItem('PrevSpacing', p.prev);
                ps.SetItem('NextSpacing', p.next);
                ps.SetItem('LeftMargin', p.left);
                ps.SetItem('Indentation', p.indent);
                ps.SetItem('AlignType', p.align);
                var okP = pa.Execute(ps) !== false;
                var ca = hwp.CreateAction('CharShape');
                var cs = ca.CreateSet();
                ca.GetDefault(cs);
                for (var k = 0; k < FACES.length; k++) {
                  if (p.font) { cs.SetItem('FaceName' + FACES[k], p.font); cs.SetItem('FontType' + FACES[k], 1); }
                  cs.SetItem('Spacing' + FACES[k], p.spacing);
                  cs.SetItem('Ratio' + FACES[k], p.ratio);
                }
                cs.SetItem('Height', p.height);
                cs.SetItem('Bold', p.bold ? 1 : 0);
                var okC = ca.Execute(cs) !== false;
                return okP || okC;
              }
              if (hwp.HAction && hwp.HParameterSet) {
                var HP = hwp.HParameterSet;
                hwp.HAction.GetDefault('ParaShape', HP.HParaShape.HSet);
                HP.HParaShape.LineSpacingType = 0;
                HP.HParaShape.LineSpacing = p.lineSpacing;
                HP.HParaShape.PrevSpacing = p.prev;
                HP.HParaShape.NextSpacing = p.next;
                HP.HParaShape.LeftMargin = p.left;
                HP.HParaShape.Indentation = p.indent;
                HP.HParaShape.AlignType = p.align;
                var okP2 = hwp.HAction.Execute('ParaShape', HP.HParaShape.HSet) !== false;
                hwp.HAction.GetDefault('CharShape', HP.HCharShape.HSet);
                for (var k2 = 0; k2 < FACES.length; k2++) {
                  if (p.font) { HP.HCharShape['FaceName' + FACES[k2]] = p.font; HP.HCharShape['FontType' + FACES[k2]] = 1; }
                  HP.HCharShape['Spacing' + FACES[k2]] = p.spacing;
                  HP.HCharShape['Ratio' + FACES[k2]] = p.ratio;
                }
                HP.HCharShape.Height = p.height;
                HP.HCharShape.Bold = p.bold ? 1 : 0;
                var okC2 = hwp.HAction.Execute('CharShape', HP.HCharShape.HSet) !== false;
                return okP2 || okC2;
              }
              return false;
            };

            /** 지금 커서의 글자 모양(크기·글꼴)을 읽는다. 명령이 실제로 먹었는지 확인하는 데 쓴다. */
            var readCharShape = function (hwp: any): { height: number; face: string } | null {
              try {
                if (typeof hwp.CreateAction === 'function') {
                  var a = hwp.CreateAction('CharShape');
                  var st = a.CreateSet();
                  a.GetDefault(st);
                  return { height: Number(st.Item('Height')), face: String(st.Item('FaceNameHangul') || '') };
                }
                if (hwp.HAction && hwp.HParameterSet) {
                  hwp.HAction.GetDefault('CharShape', hwp.HParameterSet.HCharShape.HSet);
                  return { height: Number(hwp.HParameterSet.HCharShape.Height), face: String(hwp.HParameterSet.HCharShape.FaceNameHangul || '') };
                }
              } catch (e) {}
              return null;
            };

            var insertOne = function (hwp: any, str: string): boolean {
              if (!str) return true;
              if (typeof hwp.InsertText === 'function') { hwp.InsertText(str); return true; }
              if (typeof hwp.CreateAction === 'function') {
                var ia = hwp.CreateAction('InsertText');
                var iset = ia.CreateSet();
                iset.SetItem('Text', str);
                ia.Execute(iset);
                return true;
              }
              return false;
            };

            var breakPara = function (hwp: any) {
              if (typeof hwp.Run === 'function') hwp.Run('BreakPara');
              else if (hwp.HAction && typeof hwp.HAction.Run === 'function') hwp.HAction.Run('BreakPara');
            };

            var paras = styledPayload.paras;
            // 1) 서식 명령: 글자를 넣기 전에 첫 문단 서식만 걸어 보고 다시 읽어 확인한다(실패해도 본문은 그대로).
            var styleCheck = 'none';
            try {
              if (applyShapes(h, paras[0])) {
                var back = readCharShape(h);
                var first = paras[0]!;
                if (back && back.height === first.height && (!first.font || back.face === first.font)) styleCheck = 'verified';
                else if (back) styleCheck = 'mismatch';
                else styleCheck = 'unverified';
              }
            } catch (e) { styleCheck = 'error:' + String(e).slice(0, 80); }

            if (styleCheck === 'verified' || styleCheck === 'unverified') {
              try {
                for (var pi = 0; pi < paras.length; pi++) {
                  if (pi > 0) { breakPara(h); applyShapes(h, paras[pi]); }
                  insertOne(h, paras[pi]!.text);
                }
                return { success: true, method: 'StyledShapeActions', styleCheck: styleCheck, capabilities: capabilities };
              } catch (e) { styleCheck = 'error:' + String(e).slice(0, 80); }
            }

            // 2) 서식 있는 HTML 끼워 넣기. 웹기안기는 콜백으로 끝을 알린다(설치형은 즉시 true/false).
            if (typeof h.SetTextFile === 'function' && styledPayload.html) {
              try {
                var htmlDoc = '<html><head><meta charset="utf-8"></head><body>' + styledPayload.html + '</body></html>';
                var htmlResult: any = await new Promise(function (resolve) {
                  var settled = false;
                  var done = function (v: any) { if (!settled) { settled = true; resolve(v); } };
                  try {
                    var ret = h.SetTextFile(htmlDoc, 'HTML', 'insertfile', function (r: any) { done(r === undefined ? true : r); });
                    if (ret === true || ret === false) done(ret);
                  } catch (e2) { done(false); }
                  setTimeout(function () { done('timeout'); }, 4000);
                });
                if (htmlResult && htmlResult !== 'timeout' && htmlResult !== 0) {
                  return { success: true, method: 'SetTextFileHtml', styleCheck: styleCheck, capabilities: capabilities };
                }
              } catch (e) {}
            }

            // 3) 글자만: 기호·앞 칸만 서식대로 맞춘 글자를 아래 기존 경로로 넣는다.
            draftText = styledPayload.text || draftText;
            h.__saide_style_note = { styleCheck: styleCheck, capabilities: capabilities };
          }

          // 1. 현재 커서 위치 직접 입력 (줄바꿈 보존 BreakPara 적용)
          if (typeof h.InsertText === 'function' || typeof h.CreateAction === 'function') {
            try {
              if (insertLines(h, draftText)) {
                var note = h.__saide_style_note;
                h.__saide_style_note = undefined;
                return note
                  ? { success: true, method: 'InsertLinesWithBreakPara', styleCheck: 'text-only', styleDetail: note.styleCheck, capabilities: note.capabilities }
                  : { success: true, method: 'InsertLinesWithBreakPara' };
              }
            } catch (e) {}
          }

          // 2. 누름틀(Field) 방식 시도: 기존 내용을 덮어쓰지 않고 필드 끝으로 이동(select=false)하여 삽입
          var fields = ['본문', 'body', 'BODY', 'content', '기안문본문', '기안문_본문', '내용', '본문내용'];
          for (var f = 0; f < fields.length; f++) {
            var fn = fields[f];
            try {
              var exist = typeof h.FieldExist === 'function' ? Boolean(h.FieldExist(fn)) : false;
              if (exist && typeof h.MoveToField === 'function') {
                h.MoveToField(fn, true, false, false);
                if (insertLines(h, draftText)) {
                  return { success: true, method: 'MoveToFieldEnd+InsertLines', fieldName: fn };
                }
                if (typeof h.Run === 'function') {
                  h.Run('Paste');
                  return { success: true, method: 'MoveToFieldEnd+RunPaste', fieldName: fn };
                }
              }
            } catch (e) {}
          }

          // 3. Run('Paste') 방식 (현재 커서 위치)
          if (typeof h.Run === 'function') {
            try {
              h.Run('Paste');
              return { success: true, method: 'RunPaste' };
            } catch (e) {}
          }

          return { success: false, error: 'NO_VALID_HWP_METHOD' };
        } catch (err) {
          return { success: false, error: String(err) };
        }
      },
      args: [text, styled ?? null, atBody],
    });

    for (const r of results ?? []) {
      if (r?.result?.success) {
        return r.result as HwpInsertResult;
      }
    }
    // 한글 기안기가 있는 프레임이 본문 칸을 못 찾았다면 그 사유를 그대로 알린다.
    const reason = (results ?? []).map(r => r?.result?.error as string | undefined).find(e => e && e !== 'NO_HWP');
    return { success: false, error: reason || 'NO_FRAME_SUCCESS' };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

/**
 * 온나라 기안기 탭의 모든 프레임(allFrames: true)에서 메인 월드(world: 'MAIN')로
 * 한컴 웹기안기(HwpCtrl) 누름틀('제목') 또는 HTML DOM '제목' 필드를 찾아 추천 제목을 반영한다.
 */
async function handleMainWorldHwpTitle(
  tabId: number,
  title: string
): Promise<{ success: boolean; method?: string; fieldName?: string; error?: string }> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: (titleText: string) => {
        try {
          function findHwp() {
            var w = window as any;
            if (!w) return null;
            var localCandidates = [
              w.HwpCtrl,
              w.pHwpCtrl,
              w.tbContentElement,
              w.vHwpCtrl,
              w.hwpCtrl,
              w.hwp_ctrl,
              w.hwpDoc,
              w.WebHwpCtrl,
              w.HwpObject,
              w.document && w.document.getElementById('HwpCtrl'),
              w.document && w.document.getElementById('hwpCtrl'),
              w.document && w.document.getElementById('tbContentElement'),
            ];
            for (var i = 0; i < localCandidates.length; i++) {
              var c = localCandidates[i];
              if (
                c &&
                (typeof c.PutFieldText === 'function' ||
                  typeof c.SetFieldText === 'function' ||
                  typeof c.MoveToField === 'function' ||
                  typeof c.InsertText === 'function')
              ) {
                return c;
              }
            }
            return null;
          }

          var h = findHwp();
          if (h) {
            var titleFields = [
              '제목',
              'title',
              'TITLE',
              '기안제목',
              'docTitle',
              '기안문_제목',
              '기안문제목',
              '문서제목',
              'SUBJECT',
              'subject',
              'titleText',
            ];

            // 1. PutFieldText (한컴 웹기안기 표준)
            if (typeof h.PutFieldText === 'function') {
              for (var f = 0; f < titleFields.length; f++) {
                var fn = titleFields[f];
                try {
                  var exist = typeof h.FieldExist === 'function' ? Boolean(h.FieldExist(fn)) : true;
                  if (exist) {
                    h.PutFieldText(fn, titleText);
                    return { success: true, method: 'HwpCtrl_PutFieldText', fieldName: fn };
                  }
                } catch (e) {}
              }
            }

            // 2. SetFieldText
            if (typeof h.SetFieldText === 'function') {
              for (var f2 = 0; f2 < titleFields.length; f2++) {
                var fn2 = titleFields[f2];
                try {
                  var exist2 = typeof h.FieldExist === 'function' ? Boolean(h.FieldExist(fn2)) : true;
                  if (exist2) {
                    h.SetFieldText(fn2, titleText);
                    return { success: true, method: 'HwpCtrl_SetFieldText', fieldName: fn2 };
                  }
                } catch (e) {}
              }
            }

            // 3. MoveToField + InsertText
            if (typeof h.MoveToField === 'function') {
              for (var f3 = 0; f3 < titleFields.length; f3++) {
                var fn3 = titleFields[f3];
                try {
                  var exist3 = typeof h.FieldExist === 'function' ? Boolean(h.FieldExist(fn3)) : true;
                  if (exist3) {
                    h.MoveToField(fn3, true, true, true);
                    if (typeof h.InsertText === 'function') {
                      h.InsertText(titleText);
                      return { success: true, method: 'HwpCtrl_MoveToField_InsertText', fieldName: fn3 };
                    }
                  }
                } catch (e) {}
              }
            }
          }

          // 2. DOM 탐색 (선택자 매칭)
          var doc = document;
          var selectors = [
            'input[name="docTitle"]',
            'input#docTitle',
            'input[name="title"]',
            'input#title',
            'input[name="reportTitle"]',
            'input#reportTitle',
            'input[name="subject"]',
            'input#subject',
            'input[name="txtTitle"]',
            'input#txtTitle',
            'input[name="txtDocTitle"]',
            'input#txtDocTitle',
            'input[name="doc_title"]',
            'input#doc_title',
            'input[name="bmsTitle"]',
            'input#bmsTitle',
            'input[title="제목"]',
            'input[placeholder*="제목"]',
            'input[aria-label*="제목"]',
            'textarea[name="docTitle"]',
            'textarea#docTitle',
            'textarea[name="title"]',
            'textarea#title',
          ];

          for (var s = 0; s < selectors.length; s++) {
            var sel = selectors[s];
            if (!sel) continue;
            var el = doc.querySelector(sel) as HTMLInputElement | null;
            if (el && el.type !== 'hidden' && !el.disabled && !el.readOnly) {
              el.focus();
              el.value = titleText;
              el.dispatchEvent(new Event('input', { bubbles: true }));
              el.dispatchEvent(new Event('change', { bubbles: true }));
              return { success: true, method: 'DOM_SELECTOR', fieldName: sel };
            }
          }

          // 3. DOM 레이블/테이블 셀 '제목' 탐색 (공문 서식 구조)
          var cells = doc.querySelectorAll('th, td, label, span, div, dt');
          for (var c = 0; c < cells.length; c++) {
            var cell = cells[c];
            if (!cell) continue;
            var txt = (cell.textContent || '').trim().replace(/\s+/g, '');
            if (txt === '제목' || txt === '제목:' || txt === '[제목]' || txt === '제 목') {
              if ((cell as HTMLLabelElement).htmlFor) {
                var target = doc.getElementById((cell as HTMLLabelElement).htmlFor) as HTMLInputElement | null;
                if (target && !target.disabled && !target.readOnly) {
                  target.focus();
                  target.value = titleText;
                  target.dispatchEvent(new Event('input', { bubbles: true }));
                  target.dispatchEvent(new Event('change', { bubbles: true }));
                  return { success: true, method: 'DOM_LABEL_FOR' };
                }
              }
              var tr = cell.closest('tr');
              if (tr) {
                var rowInp = tr.querySelector('input[type="text"], input:not([type]), textarea') as HTMLInputElement | null;
                if (rowInp && !rowInp.disabled && !rowInp.readOnly && rowInp.type !== 'hidden') {
                  rowInp.focus();
                  rowInp.value = titleText;
                  rowInp.dispatchEvent(new Event('input', { bubbles: true }));
                  rowInp.dispatchEvent(new Event('change', { bubbles: true }));
                  return { success: true, method: 'DOM_TABLE_ROW' };
                }
              }
              var sibling = cell.nextElementSibling;
              if (sibling) {
                var sibInp = (sibling.tagName === 'INPUT' || sibling.tagName === 'TEXTAREA'
                  ? sibling
                  : sibling.querySelector('input[type="text"], input:not([type]), textarea')) as HTMLInputElement | null;
                if (sibInp && !sibInp.disabled && !sibInp.readOnly && sibInp.type !== 'hidden') {
                  sibInp.focus();
                  sibInp.value = titleText;
                  sibInp.dispatchEvent(new Event('input', { bubbles: true }));
                  sibInp.dispatchEvent(new Event('change', { bubbles: true }));
                  return { success: true, method: 'DOM_SIBLING' };
                }
              }
            }
          }

          return { success: false, error: 'NO_TITLE_FIELD' };
        } catch (err) {
          return { success: false, error: String(err) };
        }
      },
      args: [title],
    });

    for (const r of results ?? []) {
      if (r?.result?.success) {
        return r.result;
      }
    }
    return { success: false, error: 'NO_FRAME_TITLE_SUCCESS' };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

/**
 * 온나라 기안기 탭의 모든 프레임에서 메인 월드(world: 'MAIN')로
 * 한컴 웹기안기(HwpCtrl) 또는 에디터의 선택된 텍스트를 조회한다.
 */
async function handleMainWorldHwpGetSelection(tabId: number): Promise<{ text: string }> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: async () => {
        return new Promise<string>((resolve) => {
          try {
            function findHwpInWindow(w: any): any {
              if (!w) return null;
              try {
                var candidates = [
                  w.HwpCtrl,
                  w.pHwpCtrl,
                  w.vHwpCtrl,
                  w.hwpCtrl,
                  w.hwp_ctrl,
                  w.hwpDoc,
                  w.WebHwpCtrl,
                  w.HwpObject,
                ];
                for (var i = 0; i < candidates.length; i++) {
                  var c = candidates[i];
                  if (c && (typeof c.GetTextFile === 'function' || typeof c.GetSelectedText === 'function' || typeof c.Run === 'function' || typeof c.PutFieldText === 'function' || typeof c.InsertText === 'function')) {
                    return c;
                  }
                }
                var doc = w.document;
                if (doc) {
                  var elIds = ['HwpCtrl', 'hwpCtrl', 'tbContentElement', 'hwp_ctrl'];
                  for (var j = 0; j < elIds.length; j++) {
                    var el = doc.getElementById(elIds[j]);
                    if (el) {
                      if (typeof el.GetTextFile === 'function' || typeof el.GetSelectedText === 'function' || typeof el.Run === 'function' || typeof el.PutFieldText === 'function') {
                        return el;
                      }
                      if (el.contentWindow) {
                        try {
                          var cwHwp = findHwpInWindow(el.contentWindow);
                          if (cwHwp) return cwHwp;
                        } catch (e) {}
                      }
                      if (el.HwpCtrl && (typeof el.HwpCtrl.GetTextFile === 'function' || typeof el.HwpCtrl.GetSelectedText === 'function')) {
                        return el.HwpCtrl;
                      }
                    }
                  }
                  var plugins = doc.querySelectorAll('object, embed');
                  for (var p = 0; p < plugins.length; p++) {
                    var plug = plugins[p];
                    if (plug && (typeof plug.GetTextFile === 'function' || typeof plug.GetSelectedText === 'function' || typeof plug.Run === 'function')) {
                      return plug;
                    }
                  }
                }
              } catch (err) {}
              return null;
            }

            function findHwp() {
              var w = window as any;
              if (!w) return null;
              var direct = findHwpInWindow(w);
              if (direct) return direct;
              if (w.frames) {
                for (var f = 0; f < w.frames.length; f++) {
                  try {
                    var fw = w.frames[f];
                    var fHwp = findHwpInWindow(fw);
                    if (fHwp) return fHwp;
                  } catch (e) {}
                }
              }
              try {
                if (w.parent && w.parent !== w) {
                  var pHwp = findHwpInWindow(w.parent);
                  if (pHwp) return pHwp;
                }
              } catch (e) {}
              return null;
            }

            var h = findHwp();
            if (h) {
              // 1. 한컴 웹기안기 표준 선택 텍스트 추출: GetTextFile("TEXT", "saveblock")
              if (typeof h.GetTextFile === 'function') {
                var isDone = false;
                var timer = setTimeout(function() {
                  if (!isDone) {
                    isDone = true;
                    checkGetSelectedText();
                  }
                }, 800);

                function finish(val: any) {
                  if (!isDone) {
                    isDone = true;
                    clearTimeout(timer);
                    var s = (typeof val === 'string' ? val : (val?.data || val?.result || val?.text || '')).trim();
                    if (s) {
                      resolve(s);
                    } else {
                      checkGetSelectedText();
                    }
                  }
                }

                function checkGetSelectedText() {
                  if (typeof h.GetSelectedText === 'function') {
                    try {
                      var s = h.GetSelectedText();
                      if (typeof s === 'string' && s.trim()) {
                        resolve(s.trim());
                        return;
                      }
                    } catch (e) {}
                  }
                  resolve('');
                }

                try {
                  var r = h.GetTextFile('TEXT', 'saveblock', function(textResult: any) {
                    finish(textResult);
                  });
                  if (typeof r === 'string' && r.trim()) {
                    finish(r);
                    return;
                  }
                  if (r && typeof r.then === 'function') {
                    r.then(function(val: any) { finish(val); }).catch(function() { finish(''); });
                    return;
                  }
                } catch (err) {
                  finish('');
                }
                return;
              }

              // 2. GetSelectedText 레거시 메서드 대응
              if (typeof h.GetSelectedText === 'function') {
                try {
                  var s = h.GetSelectedText();
                  if (typeof s === 'string' && s.trim()) {
                    resolve(s.trim());
                    return;
                  }
                } catch (e) {}
              }
            }

            // 3. 메인 월드의 window.getSelection() 탐색
            var sel = window.getSelection();
            if (sel && !sel.isCollapsed) {
              var t = sel.toString().trim();
              if (t.length >= 2) {
                resolve(t);
                return;
              }
            }

            resolve('');
          } catch {
            resolve('');
          }
        });
      },
    });

    for (const r of results ?? []) {
      if (r?.result && typeof r.result === 'string' && r.result.trim()) {
        return { text: r.result.trim() };
      }
    }
    return { text: '' };
  } catch {
    return { text: '' };
  }
}

/**
 * 온나라 기안기 탭의 모든 프레임에서 메인 월드(world: 'MAIN')로
 * 맞춤법 검사 대상인 '제목'과 '본문'만 읽는다.
 *
 * ★ 서식(프레임)의 수신·경유·기관명 같은 고정 글자와 화면 버튼 글자는 검사 대상이 아니다.
 *   문서 전체를 읽는 GetTextFile('TEXT')나 페이지 전체 텍스트를 쓰지 않고,
 *   누름틀(필드) '제목'·'본문'의 값만 읽는다. 필드를 못 찾으면 빈 값을 돌려준다.
 *   온나라 누름틀 이름은 'NormalField72¡본문¡…' 꼴이라 필드 목록에서 이름 가운데 칸으로 찾는다.
 *   debug에는 어떤 필드가 보였는지 남긴다(현장 확인용).
 */
async function handleMainWorldHwpGetBody(
  tabId: number,
  write: { title?: string; body?: string } | null = null
): Promise<{ text: string; title: string; debug: string; written?: { title: boolean; body: boolean } }> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      args: [write],
      func: async (writeOp: { title?: string; body?: string } | null) => {
        return new Promise<{ title: string; body: string; debug: string; written?: { title: boolean; body: boolean } }>((resolve) => {
          try {
            function findHwpInWindow(w: any): any {
              if (!w) return null;
              try {
                var candidates = [
                  w.HwpCtrl,
                  w.pHwpCtrl,
                  w.vHwpCtrl,
                  w.hwpCtrl,
                  w.hwp_ctrl,
                  w.hwpDoc,
                  w.WebHwpCtrl,
                  w.HwpObject,
                ];
                for (var i = 0; i < candidates.length; i++) {
                  var c = candidates[i];
                  if (c && (typeof c.GetTextFile === 'function' || typeof c.Run === 'function' || typeof c.PutFieldText === 'function' || typeof c.InsertText === 'function')) {
                    return c;
                  }
                }
                var doc = w.document;
                if (doc) {
                  var elIds = ['HwpCtrl', 'hwpCtrl', 'tbContentElement', 'hwp_ctrl'];
                  for (var j = 0; j < elIds.length; j++) {
                    var el = doc.getElementById(elIds[j]);
                    if (el) {
                      if (typeof el.GetTextFile === 'function' || typeof el.Run === 'function' || typeof el.PutFieldText === 'function') {
                        return el;
                      }
                      if (el.contentWindow) {
                        try {
                          var cwHwp = findHwpInWindow(el.contentWindow);
                          if (cwHwp) return cwHwp;
                        } catch (e) {}
                      }
                      if (el.HwpCtrl && (typeof el.HwpCtrl.GetTextFile === 'function')) {
                        return el.HwpCtrl;
                      }
                    }
                  }
                  var plugins = doc.querySelectorAll('object, embed');
                  for (var p = 0; p < plugins.length; p++) {
                    var plug = plugins[p];
                    if (plug && typeof plug.GetTextFile === 'function') {
                      return plug;
                    }
                  }
                }
              } catch (err) {}
              return null;
            }

            function findHwp() {
              var w = window as any;
              if (!w) return null;
              var direct = findHwpInWindow(w);
              if (direct) return direct;
              if (w.frames) {
                for (var f = 0; f < w.frames.length; f++) {
                  try {
                    var fw = w.frames[f];
                    var fHwp = findHwpInWindow(fw);
                    if (fHwp) return fHwp;
                  } catch (e) {}
                }
              }
              try {
                if (w.parent && w.parent !== w) {
                  var pHwp = findHwpInWindow(w.parent);
                  if (pHwp) return pHwp;
                }
              } catch (e) {}
              return null;
            }

            var PLACEHOLDER = /^(본문|제목|내용)을?\s*입력\s*하\s*(십시오|세요)\.?$/;
            var TITLE_LABELS = ['제목', 'title', 'TITLE', '기안제목', 'docTitle', '기안문_제목', '기안문제목', '문서제목', 'SUBJECT', 'subject', 'titleText'];
            var BODY_LABELS = ['본문', 'body', 'BODY', 'content', '기안문본문', '기안문_본문', '본문내용'];

            function clean(v: any): string {
              if (typeof v !== 'string') return '';
              // 같은 이름의 누름틀이 여럿이면 제어문자(\x02)로 이어서 돌려준다. 줄바꿈으로 바꾼다.
              var s = v.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]+/g, '\n').replace(/\r\n?/g, '\n').trim();
              return PLACEHOLDER.test(s) ? '' : s;
            }

            // 동기·Promise·콜백 어느 방식으로 답하든 문자열 하나로 받는다.
            async function callStr(h: any, fnName: string, args: any[]): Promise<string> {
              var fn = h[fnName];
              if (typeof fn !== 'function') return '';
              var r: any;
              try { r = fn.apply(h, args); } catch (e) { return ''; }
              if (r && typeof r.then === 'function') {
                try { r = await r; } catch (e) { return ''; }
              }
              if (typeof r === 'string') return r;
              if (r && typeof r === 'object') {
                var o = r.data || r.result || r.text;
                if (typeof o === 'string') return o;
              }
              return await new Promise<string>(function (res) {
                var t = setTimeout(function () { res(''); }, 1200);
                try {
                  fn.apply(h, args.concat([function (v: any) {
                    clearTimeout(t);
                    res(typeof v === 'string' ? v : ((v && (v.data || v.result || v.text)) || ''));
                  }]));
                } catch (e) { clearTimeout(t); res(''); }
              });
            }

            // 온나라 누름틀 이름은 'NormalField72¡본문¡본문을 입력하십시오¡T¡T', 'CellField2¡제목¡F' 꼴이다.
            // 이름 가운데 칸이 실제 필드 이름이다. 단순한 이름('본문')도 그대로 인정한다.
            function labelOf(name: string): string {
              var base = name.replace(/\{\{\d+\}\}$/, '');
              var parts = base.split('¡');
              return ((parts.length >= 2 ? parts[1] : base) || '').trim();
            }

            async function listFields(h: any): Promise<string[]> {
              var tries: any[][] = [[0, 0], [0, 1], [0, 2], [0, 3], []];
              for (var i = 0; i < tries.length; i++) {
                var raw = await callStr(h, 'GetFieldList', tries[i] || []);
                if (raw && raw.trim()) {
                  return raw.split(/[\x02\n]+/).map(function (s) { return s.trim(); }).filter(Boolean);
                }
              }
              return [];
            }

            async function readByLabels(h: any, names: string[], labels: string[]): Promise<string> {
              // 1) 목록에서 이름 가운데 칸이 '제목'·'본문'인 필드
              for (var li = 0; li < labels.length; li++) {
                for (var ni = 0; ni < names.length; ni++) {
                  var fname = names[ni] || '';
                  if (labelOf(fname) !== labels[li]) continue;
                  var v = clean(await callStr(h, 'GetFieldText', [fname]));
                  if (v) return v;
                }
              }
              // 2) 목록을 못 받았을 때: 단순 이름으로 직접 조회
              if (!names.length) {
                for (var di = 0; di < labels.length; di++) {
                  try {
                    if (typeof h.FieldExist === 'function' && !h.FieldExist(labels[di])) continue;
                  } catch (e) { continue; }
                  var d = clean(await callStr(h, 'GetFieldText', [labels[di]]));
                  if (d) return d;
                }
              }
              return '';
            }

            // HWP가 아닌 화면의 본문 입력란. 이름이 body·content인 입력란만 본다(서식 전체가 섞이는 편집 영역은 읽지 않는다).
            function readDomBody(): string {
              try {
                var ta = window.document.querySelector('textarea[name*="body" i], textarea[name*="content" i], textarea#body, textarea#content');
                var v = ta && (ta as any).value ? String((ta as any).value).trim() : '';
                return v;
              } catch (e) {}
              return '';
            }

            function norm(s: string): string { return s.replace(/\s+/g, ''); }

            // 필드 값을 교체하고 다시 읽어 확인한다. 이름 가운데 칸이 labels에 있는 첫 필드가 대상이다.
            async function writeByLabels(h: any, names: string[], labels: string[], text: string): Promise<boolean> {
              var targets: string[] = [];
              for (var li = 0; li < labels.length; li++) {
                for (var ni = 0; ni < names.length; ni++) {
                  var nm = names[ni] || '';
                  if (labelOf(nm) === labels[li] && targets.indexOf(nm) < 0) targets.push(nm);
                }
              }
              if (!names.length) {
                for (var di = 0; di < labels.length; di++) {
                  try { if (typeof h.FieldExist === 'function' && h.FieldExist(labels[di])) targets.push(labels[di] || ''); } catch (e) {}
                }
              }
              // 줄바꿈은 한글 문단 나누기(\r\n)로 넣는다.
              var payload = text.replace(/\r\n?|\n/g, '\r\n');
              for (var ti = 0; ti < targets.length; ti++) {
                var target = targets[ti] || '';
                try {
                  if (typeof h.PutFieldText === 'function') {
                    var pr: any = h.PutFieldText(target, payload);
                    if (pr && typeof pr.then === 'function') await pr;
                  } else if (typeof h.SetFieldText === 'function') {
                    var sr: any = h.SetFieldText(target, payload);
                    if (sr && typeof sr.then === 'function') await sr;
                  } else {
                    continue;
                  }
                  var back = norm(clean(await callStr(h, 'GetFieldText', [target])));
                  var want = norm(text);
                  // 한글이 글자를 다듬어 저장할 수 있어 앞부분 일치와 길이 근사로 확인한다.
                  if (back.length > 0 && back.indexOf(want.slice(0, 30)) === 0 && Math.abs(back.length - want.length) <= Math.max(5, want.length * 0.1)) return true;
                } catch (e) {}
              }
              return false;
            }

            (async function () {
              var h = findHwp();
              if (writeOp) {
                if (!h) { resolve({ title: '', body: '', debug: 'HwpCtrl 없음', written: { title: false, body: false } }); return; }
                var wnames = await listFields(h);
                var wTitle = typeof writeOp.title === 'string' && writeOp.title.trim() ? await writeByLabels(h, wnames, TITLE_LABELS, writeOp.title.trim()) : false;
                var wBody = typeof writeOp.body === 'string' && writeOp.body.trim() ? await writeByLabels(h, wnames, BODY_LABELS, writeOp.body.trim()) : false;
                resolve({ title: '', body: '', debug: '필드 ' + wnames.length + '개: ' + wnames.slice(0, 12).join(' | '), written: { title: wTitle, body: wBody } });
                return;
              }
              if (!h) {
                resolve({ title: '', body: readDomBody(), debug: 'HwpCtrl 없음' });
                return;
              }
              var names = await listFields(h);
              var title = await readByLabels(h, names, TITLE_LABELS);
              var body = await readByLabels(h, names, BODY_LABELS);
              resolve({ title: title, body: body, debug: 'HwpCtrl 있음; 필드 ' + names.length + '개: ' + names.slice(0, 12).join(' | ') });
            })().catch(function () { resolve({ title: '', body: '', debug: '읽기 오류' }); });
          } catch {
            resolve({ title: '', body: '', debug: '예외' });
          }
        });
      },
    });

    let title = '';
    let text = '';
    const debug: string[] = [];
    const written = { title: false, body: false };
    for (const r of results ?? []) {
      const v = r?.result as { title?: string; body?: string; debug?: string; written?: { title: boolean; body: boolean } } | undefined;
      if (!title && v?.title) title = v.title;
      if (!text && v?.body) text = v.body;
      if (v?.debug) debug.push(v.debug);
      if (v?.written?.title) written.title = true;
      if (v?.written?.body) written.body = true;
    }
    return { text, title, debug: [...new Set(debug)].join(' // '), ...(write ? { written } : {}) };
  } catch (e) {
    return { text: '', title: '', debug: String(e) };
  }
}

/**
 * 온나라 기안기 탭의 모든 프레임에서 메인 월드(world: 'MAIN')로
 * 한컴 웹기안기(HwpCtrl)의 선택 영역을 새로운 텍스트로 치환(삭제 후 줄바꿈 보존 삽입)한다.
 */
async function handleMainWorldHwpReplaceSelection(
  tabId: number,
  newText: string,
  expectedSelectionText: string
): Promise<{ success: boolean; method?: string; error?: string }> {
  try {
    const results = await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      world: 'MAIN',
      func: async (replaceText: string, expectedText: string) => {
        try {
          function findHwpInWindow(w: any): any {
            if (!w) return null;
            try {
              var candidates = [
                w.HwpCtrl,
                w.pHwpCtrl,
                w.vHwpCtrl,
                w.hwpCtrl,
                w.hwp_ctrl,
                w.hwpDoc,
                w.WebHwpCtrl,
                w.HwpObject,
              ];
              for (var i = 0; i < candidates.length; i++) {
                var c = candidates[i];
                if (c && (typeof c.InsertText === 'function' || typeof c.Run === 'function' || typeof c.CreateAction === 'function')) {
                  return c;
                }
              }
              var doc = w.document;
              if (doc) {
                var elIds = ['HwpCtrl', 'hwpCtrl', 'tbContentElement', 'hwp_ctrl'];
                for (var j = 0; j < elIds.length; j++) {
                  var el = doc.getElementById(elIds[j]);
                  if (el) {
                    if (typeof el.InsertText === 'function' || typeof el.Run === 'function' || typeof el.CreateAction === 'function') {
                      return el;
                    }
                  }
                }
              }
            } catch (err) {}
            return null;
          }

          var w = window as any;
          if (!w) return { success: false, error: 'NO_WINDOW' };
          // allFrames: true 이므로 다른 프레임의 HwpCtrl을 교차 탐색하지 않고, 오직 현재 프레임의 HwpCtrl만 직접 제어한다.
          var h = findHwpInWindow(w);
          if (!h) return { success: false, error: 'NO_LOCAL_HWP' };

          // 포커스가 버블로 이동해 선택이 풀렸다면 현재 커서에 쓰지 않는다.
          async function readSelectedText(ctrl: any): Promise<string> {
            if (typeof ctrl.GetTextFile === 'function') {
              const value = await new Promise<string>((resolve) => {
                let done = false;
                const finish = (result: any) => {
                  if (done) return;
                  done = true;
                  clearTimeout(timer);
                  resolve(typeof result === 'string' ? result : (result?.data || result?.result || result?.text || ''));
                };
                const timer = setTimeout(() => finish(''), 800);
                try {
                  const result = ctrl.GetTextFile('TEXT', 'saveblock', finish);
                  if (typeof result === 'string') finish(result);
                  else if (result && typeof result.then === 'function') result.then(finish).catch(() => finish(''));
                } catch { finish(''); }
              });
              if (value.trim()) return value;
            }
            if (typeof ctrl.GetSelectedText === 'function') {
              try { return String(ctrl.GetSelectedText() || ''); } catch {}
            }
            return '';
          }
          const normalize = (value: string) => value.replace(/\r\n?/g, '\n').trim();
          if (!expectedText || normalize(await readSelectedText(h)) !== normalize(expectedText)) {
            return { success: false, error: 'SELECTION_CHANGED' };
          }

          // 동일 컨트롤에 대한 1.5초 내 중복 치환 차단 (다중 프레임 및 중복 이벤트 원천 차단)
          var now = Date.now();
          if (h.__saide_last_replaced && now - h.__saide_last_replaced < 1500) {
            return { success: false, error: 'DUPLICATE_REPLACE' };
          }
          h.__saide_last_replaced = now;

          // 1. 선택 블록 삭제 (Delete 액션)
          var deleted = false;
          if (typeof h.Run === 'function') {
            try { deleted = h.Run('Delete') !== false; } catch (e) {}
          } else if (h.HAction && typeof h.HAction.Run === 'function') {
            try { deleted = h.HAction.Run('Delete') !== false; } catch (e) {}
          }
          if (!deleted) return { success: false, error: 'DELETE_FAILED' };

          // 2. 다중 행 줄바꿈(BreakPara) 보존 삽입
          function insertLines(hwp: any, str: string) {
            var lines = str.split(/\r?\n/);
            if (lines.length <= 1) {
              if (typeof hwp.InsertText === 'function') {
                hwp.InsertText(str);
                return true;
              }
              if (typeof hwp.CreateAction === 'function') {
                var act = hwp.CreateAction('InsertText');
                if (act && typeof act.CreateSet === 'function') {
                  var st = act.CreateSet();
                  if (st && typeof st.SetItem === 'function') {
                    st.SetItem('Text', str);
                    act.Execute(st);
                    return true;
                  }
                }
              }
              return false;
            }

            var any = false;
            for (var j = 0; j < lines.length; j++) {
              var l = lines[j] || '';
              if (l.length > 0) {
                if (typeof hwp.InsertText === 'function') {
                  hwp.InsertText(l);
                  any = true;
                } else if (typeof hwp.CreateAction === 'function') {
                  var a = hwp.CreateAction('InsertText');
                  if (a && typeof a.CreateSet === 'function') {
                    var s = a.CreateSet();
                    if (s && typeof s.SetItem === 'function') {
                      s.SetItem('Text', l);
                      a.Execute(s);
                      any = true;
                    }
                  }
                }
              }
              if (j < lines.length - 1) {
                if (typeof hwp.Run === 'function') {
                  hwp.Run('BreakPara');
                  any = true;
                } else if (hwp.HAction && typeof hwp.HAction.Run === 'function') {
                  hwp.HAction.Run('BreakPara');
                  any = true;
                }
              }
            }
            return any;
          }

          if (insertLines(h, replaceText)) {
            return { success: true, method: 'DeleteAndInsertLines' };
          }

          return { success: false, error: 'NO_VALID_INSERT' };
        } catch (err) {
          return { success: false, error: String(err) };
        }
      },
      args: [newText, expectedSelectionText],
    });

    for (const r of results ?? []) {
      if (r?.result?.success) {
        return r.result;
      }
    }
    return { success: false, error: 'NO_FRAME_SUCCESS' };
  } catch (err) {
    return { success: false, error: String(err) };
  }
}

type ReferenceContent = { content: string; title?: string; attachments?: string[]; error?: string };

/** executeScript(MAIN)에 그대로 넘긴다. 원문 창과 같은 출처·로그인으로 PDF를 받아 base64로 돌려준다. */
async function fetchSameOriginPdf(url: string, maxBytes: number): Promise<{ base64: string; bytes: number } | null> {
  if (new URL(url, location.href).origin !== location.origin) return null;
  const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) return null;
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length > maxBytes || !String.fromCharCode(...bytes.subarray(0, 1024)).includes('%PDF-')) return null;
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return { base64: btoa(binary), bytes: bytes.length };
}

/** 열린 원문 창의 같은 출처 PDF 프레임(변환 본문)을 읽는다. 제목 행이 요청한 문서와 맞아야 한다. */
async function readOpenPdfFrame(tabId: number, title: string, originUrl: string, control: RequestControl): Promise<ReferenceContent | null> {
  const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
  const urls = [...new Set((frames ?? []).map(frame => frame.url).filter(url => {
    try { return sameOrigin(url, originUrl) && /\.pdf$/i.test(new URL(url).pathname); } catch { return false; }
  }))];
  for (const url of urls.slice(0, 3)) {
    const fetched = await frameTimeout(chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] }, world: 'MAIN', func: fetchSameOriginPdf, args: [url, PDF_MAX_BYTES],
    }), control).catch(() => []);
    const source = fetched?.[0]?.result;
    if (!source?.base64) continue;
    const pdf = await pdfText({ url: `reference:${control.id}:${url}`, base64: source.base64, bytes: source.bytes });
    if (pdf.error || pdf.pages > PDF_MAX_PAGES || !pdf.text.trim()) continue;
    const parsed = parseReferencePdf(pdf.text, title);
    if (parsed) return { content: parsed.body, title: parsed.title, attachments: parsed.attachments };
  }
  return null;
}

/** 이미 열린 같은 온나라 출처의 상세 문서만 읽는다. 창/탭/포커스를 바꾸지 않는다. */
async function readAlreadyOpenReference(info: { title: string; id?: string }, callerTabId: number, originUrl: string, onlyTabId?: number, readDeadline?: number): Promise<ReferenceContent | null> {
  const tabs = onlyTabId === undefined ? (await chrome.tabs.query({}).catch(() => []) ?? []) : [await chrome.tabs.get(onlyTabId)].filter(Boolean);
  // 기관별 원문 팝업 주소는 일정하지 않다. 주소 이름으로 제외하지 말고,
  // 같은 출처의 탭에서 실제 제목·문서 ID·본문을 읽어 검증한다.
  const candidates = tabs.filter(tab => tab.id !== undefined &&
    !workTabs.has(tab.id) && sameOrigin(tab.url, originUrl) &&
    (tab.id === callerTabId || !/\/(?:add|modify|draft|list|main|index|home)[^/]*\.do/i.test(new URL(tab.url!).pathname)));
  candidates.sort((a, b) => Number(Boolean(info.id && b.url?.includes(info.id))) - Number(Boolean(info.id && a.url?.includes(info.id))));
  const deadline = readDeadline ?? Date.now() + 20_000;
  const matches: ReferenceContent[] = [];
  for (const tab of candidates.slice(0, 8)) {
    if (Date.now() >= deadline) break;
    const urlId = [...new URL(tab.url!).searchParams].find(([key]) => /^(?:docid|documentid|reportid)$/i.test(key))?.[1];
    if (info.id && urlId && urlId !== info.id) continue;
    const control: RequestControl = { id: randomId(), deadline, expectedUrl: tab.url };
    let content: ReferenceContent | null = null;
    try {
      // 접수문서 카드는 본문을 변환 PDF 프레임으로 보여 준다. 브라우저 PDF 뷰어 프레임은 스크립트로 읽을 수 없어
      // 같은 주소를 원문 창에서 다시 받아 pdf.js로 읽는다.
      if (tab.id !== callerTabId) {
        const pdf = await readOpenPdfFrame(tab.id!, info.title, originUrl, control).catch(() => null);
        if (pdf) {
          const current = await chrome.tabs.get(tab.id!).catch(() => null);
          if (current?.url === tab.url) matches.push(pdf);
          continue;
        }
      }
      const frames = await frameTimeout(chrome.scripting.executeScript({
        target: { tabId: tab.id!, allFrames: true }, world: 'MAIN', func: readOpenReferenceFrame,
      }), control).catch(() => []);
      const sourceFrames = tab.id === callerTabId ? frames?.filter(frame => frame.frameId !== 0) : frames;
      const topId = tab.id === callerTabId ? undefined : sourceFrames?.find(frame => frame.frameId === 0)?.result?.id;
      if (info.id && topId && info.id !== topId) continue;
      const verifiedTitle = sourceFrames?.map(frame => frame.result?.title || '').find(title => compactText(title) === compactText(info.title)) || '';
      for (const frame of sourceFrames ?? []) {
        const value = frame.result;
        if (!value?.text || value.text.length > 200_000 || (info.id && value.id && value.id !== info.id)) continue;
        // 제목은 요청값으로 만들지 않는다. 원문 또는 실제 문서 제목 필드와 일치해야 한다.
        const parsed = parseReferenceDocument(value.text, info.title) ||
          (verifiedTitle && !/^\s*제\s*목\s*[:：]?/m.test(value.text) &&
            (value.bodyOnly || compactText(value.title || '') === compactText(info.title))
            ? parseReferenceDocument('제목 ' + verifiedTitle + '\n' + value.text, info.title) : null);
        if (parsed) { content = { content: parsed.body, title: parsed.title, attachments: parsed.attachments }; break; }
      }
      if (!content && tab.id !== callerTabId) {
        const extracted = await dispatchContent(tab.id!, { type: 'EXTRACT', purpose: 'document-detail', targetTitle: info.title, budgetTokens: 100_000, control });
        if (extracted.type === 'EXTRACTED' && !extracted.payload.truncated && !extracted.payload.structuredData &&
          !extracted.payload.text.includes('앞 ' + PDF_MAX_PAGES + '쪽만 읽음')) {
          const text = extracted.payload.text;
          // PDF 또는 제목 아래 공문 개조식 본문이 있는 응답만 허용한다. 목록·카드 메타정보는 제외한다.
          const parsed = parseReferenceDocument(text, info.title);
          if (parsed && (extracted.payload.method === 'pdf' || /^\s*(?:1[.．]|□|○)\s+/m.test(parsed.body)) &&
            !/^(?:결재경로|관련정보|문서관리카드|보고일자)\s*[:：]?/m.test(parsed.body)) {
            content = { content: parsed.body, title: parsed.title, attachments: parsed.attachments };
          }
        }
      }
      const current = await chrome.tabs.get(tab.id!).catch(() => null);
      if (content && current?.url === tab.url) matches.push(content);
    } catch { /* 접근 불가·닫힌 문서는 건너뛴다. */ }
  }
  if (matches.length > 1 && !info.id) return { content: '', error: '같은 제목의 원문이 여러 창에 있어 문서를 구분하지 못했습니다. 참고할 원문 하나만 남긴 뒤 다시 읽어 주세요.' };
  return matches[0] ?? null;
}

/** 직접 조회, 열린 원문, 임시 원문 탭 순으로 본문을 회수한다. */
export async function handleFetchRelatedDocContent(
  docInfo: { title?: string; id?: string; url?: string } | null,
  callerTabId?: number,
): Promise<ReferenceContent> {
  const title = docInfo?.title?.trim();
  if (!title) return { content: '', error: '문서 정보가 없습니다.' };
  if (callerTabId === undefined) return { content: '', error: '원문을 조회할 온나라 탭을 확인할 수 없습니다.' };
  const source = await chrome.tabs.get(callerTabId).catch(() => null);
  if (!source?.url || !/^https?:/.test(source.url)) return { content: '', error: '온나라 로그인 화면을 확인해 주세요.' };
  const control: RequestControl = { id: randomId(), deadline: Date.now() + 25_000, expectedUrl: source.url };
  // 관련정보 링크의 열기 함수가 보낼 조회 요청을 창 없이 기록해 그대로 fetch한다(주소·필드를 추측하지 않는다).
  const open = docInfo?.id ? await probeTimeout(chrome.scripting.executeScript({
    target: { tabId: callerTabId, frameIds: [0] }, world: 'MAIN', func: captureRelatedOpenRequest, args: [docInfo.id],
  }), 3000).then(results => {
    const value = Array.isArray(results) ? results[0]?.result : undefined;
    return value && 'url' in value ? value : undefined;
  }).catch(() => undefined) : undefined;
  const reply = await sendToFrame(callerTabId, 0, {
    type: 'FETCH_RELATED_DOCUMENT', doc: { title, id: docInfo?.id, url: docInfo?.url, ...(open ? { open } : {}) }, control,
  }, 25_000);
  let error = reply.type === 'FAILED' ? reply.error.message : '';
  let result: ReferenceContent | null = null;
  if (reply.type === 'RELATED_DOCUMENT_SOURCES') {
    error = reply.sources.error || '';
    const texts = [...reply.sources.texts];
    for (const pdfSource of reply.sources.pdf) {
      if (!pdfSource.base64) continue;
      const pdf = await pdfText({ ...pdfSource, url: 'reference:' + control.id + ':' + pdfSource.url });
      if (pdf.error || pdf.pages > PDF_MAX_PAGES || !pdf.text.trim()) {
        error = pdf.error || (pdf.pages > PDF_MAX_PAGES ? '원문 PDF가 ' + PDF_MAX_PAGES + '쪽을 넘어 전체 본문을 확인할 수 없습니다.' : 'PDF에서 글자를 찾지 못했습니다. 스캔 문서는 별도 문자 인식이 필요합니다.');
        continue;
      }
      texts.unshift(pdf.text);
    }
    for (const text of texts) {
      const parsed = parseReferencePdf(text, title);
      if (parsed) { result = { content: parsed.body, title: parsed.title, attachments: parsed.attachments }; break; }
    }
  }
  if (!result) result = await readAlreadyOpenReference({ title, id: docInfo?.id || (reply.type === 'RELATED_DOCUMENT_SOURCES' ? reply.sources.documentId : undefined) }, callerTabId, source.url);
  if (!result) {
    const resolvedId = docInfo?.id || (reply.type === 'RELATED_DOCUMENT_SOURCES' ? reply.sources.documentId : undefined);
    try {
      result = await readTemporaryReference({ title, id: resolvedId, url: docInfo?.url }, callerTabId, source.url,
        (tabId, deadline) => readAlreadyOpenReference({ title, id: resolvedId }, callerTabId, source.url!, tabId, deadline));
    } catch (failure) { error = failure instanceof Error ? failure.message : String(failure); }
  }
  const current = await chrome.tabs.get(callerTabId).catch(() => null);
  if (current?.url !== source.url) return { content: '', error: '조회 중 온나라 화면이 변경되었습니다. 다시 시도해 주세요.' };
  return result ?? { content: '', error: (error || '원문 본문을 확인하지 못했습니다.') + ' 원문 자동 열람으로도 본문을 확인하지 못했습니다. [다시 읽기]를 눌러 주세요.' };
}

/** 프레임 하나가 로딩 중이어도 진단 전체가 멈추지 않게 짧게 끊는다. */
function probeTimeout<T>(work: Promise<T>, ms = 8000): Promise<T | { timeout: true }> {
  return Promise.race([work, new Promise<{ timeout: true }>(resolve => setTimeout(() => resolve({ timeout: true }), ms))]);
}

/**
 * 관련정보 원문 진단 파일을 만든다. 읽기 전용이며 창·탭·포커스를 바꾸지 않는다.
 * 원문을 자동으로 읽지 못할 때 실제 온나라 원문 화면의 구조를 확인하기 위한 것이다.
 */
export async function diagnoseRelatedDocument(
  doc: { title?: string; id?: string; url?: string; type?: string } | null,
  callerTabId: number,
): Promise<{ filename?: string; error?: string }> {
  const caller = await chrome.tabs.get(callerTabId).catch(() => null);
  if (!caller?.url || !/^https?:/.test(caller.url)) return { error: '진단할 온나라 탭을 확인할 수 없습니다.' };
  const origin = new URL(caller.url).origin;
  const windowOf = async (windowId: number) => {
    const win = await chrome.windows?.get(windowId).catch(() => null);
    return win ? { type: win.type, state: win.state, focused: win.focused } : null;
  };
  const probeTab = async (tab: chrome.tabs.Tab) => {
    const frames = await chrome.webNavigation.getAllFrames({ tabId: tab.id! }).catch(() => null) ?? [];
    // 프레임마다 따로 짧게 끊는다. 한글 컨트롤·PDF 뷰어 프레임은 건드리지 않는다(경고창·응답 없음).
    const probes = await Promise.all(frames.map(async frame => {
      if (!/^https?:/.test(frame.url) || /hwpctrl|webhwp|\.pdf(?:$|[?#])/i.test(frame.url)) return { frameId: frame.frameId, skipped: true };
      const result = await probeTimeout(chrome.scripting.executeScript({
        target: { tabId: tab.id!, frameIds: [frame.frameId] }, world: 'MAIN', func: runReferenceProbe, args: ['frame'],
      }), 5000).catch(error => ({ error: String(error) }));
      return { frameId: frame.frameId, result: Array.isArray(result) ? result[0]?.result : result };
    }));
    return {
      tabId: tab.id, isCaller: tab.id === callerTabId, url: tab.url, title: tab.title, active: tab.active, status: tab.status,
      openerTabId: tab.openerTabId, window: await windowOf(tab.windowId),
      frames: frames.map(frame => ({ frameId: frame.frameId, parentFrameId: frame.parentFrameId, url: frame.url })),
      probes,
    };
  };

  const captured = doc?.id ? await probeTimeout(chrome.scripting.executeScript({
    target: { tabId: callerTabId, frameIds: [0] }, world: 'MAIN', func: captureRelatedOpenRequest, args: [doc.id],
  }), 3000).then(results => Array.isArray(results) ? results[0]?.result : results).catch(error => ({ error: String(error) })) : undefined;
  const open = captured && typeof captured === 'object' && 'url' in captured ? captured : undefined;
  const fetchProbe = await probeTimeout(chrome.scripting.executeScript({
    target: { tabId: callerTabId, frameIds: [0] }, world: 'MAIN', func: runReferenceProbe,
    args: ['fetch', doc?.id ?? '', doc?.url ?? '', ...(open ? [open] : [])] as ['fetch', string, string],
  }), 45_000).catch(error => ({ error: String(error) }));

  // 실제 읽기 경로(직접 조회 → PDF → 제목 검증)를 그대로 돌려 단계별 결과를 남긴다.
  const pipelineControl: RequestControl = { id: randomId(), deadline: Date.now() + 30_000, expectedUrl: caller.url };
  const reply = doc?.title ? await sendToFrame(callerTabId, 0, {
    type: 'FETCH_RELATED_DOCUMENT', doc: { title: doc.title, id: doc.id, url: doc.url, ...(open ? { open } : {}) }, control: pipelineControl,
  }, 30_000) : undefined;
  let pipeline: unknown = reply;
  if (reply?.type === 'RELATED_DOCUMENT_SOURCES') {
    const sources = reply.sources;
    const firstPdf = sources.pdf.find(item => item.base64);
    const pdf = firstPdf ? await pdfText({ ...firstPdf, url: `diagnosis:${pipelineControl.id}:${firstPdf.url}` }) : undefined;
    pipeline = {
      error: sources.error, trace: sources.trace,
      texts: sources.texts.map(text => ({ length: text.length, sample: text.slice(0, 200) })),
      pdf: sources.pdf.map(item => ({ url: item.url.slice(0, 300), bytes: item.bytes, error: item.error })),
      pdfText: pdf ? {
        pages: pdf.pages, error: pdf.error, length: pdf.text.length, sample: pdf.text.slice(0, 300),
        parsed: Boolean(doc?.title && parseReferencePdf(pdf.text, doc.title)),
      } : undefined,
    };
  }

  const tabs = (await chrome.tabs.query({}).catch(() => [])).filter(tab => typeof tab.id === 'number' && sameOrigin(tab.url, origin));
  const report = {
    kind: 'onnara-saide-reference-diagnosis', version: 1, createdAt: new Date().toISOString(),
    extensionVersion: chrome.runtime.getManifest?.().version, userAgent: navigator.userAgent,
    doc, origin,
    // 필드 값은 식별자류만 남긴다(나머지는 길이).
    capturedOpen: open ? { ...open, fields: open.fields.map(([name, value]) => [name, /(?:id|flag|type|gubun|gb|cmd|seq)$/i.test(name) ? value : `(${value.length}자)`]) } : captured,
    pipeline,
    fetch: Array.isArray(fetchProbe) ? fetchProbe[0]?.result : fetchProbe,
    tabs: await Promise.all(tabs.slice(0, 10).map(probeTab)),
  };
  const json = JSON.stringify(report, null, 2);
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  const filename = `onnara-reference-diagnosis-${stamp}.json`;
  try {
    await chrome.downloads.download({ url: 'data:application/json;charset=utf-8,' + encodeURIComponent(json), filename, saveAs: false });
  } catch (error) {
    return { error: `진단 파일을 저장하지 못했습니다: ${error instanceof Error ? error.message : String(error)}` };
  }
  return { filename };
}

// 탭별로 사이드카가 확장되기 전의 원래 창 크기 및 위치 저장
const originalWindowBounds = new Map<number, { width: number; left?: number }>();

async function expandWindowForDrawer(
  tabId: number,
  drawerWidth: number,
  drawerGap: number = 0,
  screenAvailWidth?: number,
  screenAvailLeft?: number
): Promise<{ success: boolean; expanded: boolean }> {
  try {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    if (!tab?.windowId) return { success: false, expanded: false };

    const win = await chrome.windows.get(tab.windowId).catch(() => null);
    if (!win || !win.id) return { success: false, expanded: false };

    // 최대화 또는 전체화면 상태면 창 크기 자체는 강제 변경하지 않음 (페이지 레이아웃 마진으로 분할)
    if (win.state === 'maximized' || win.state === 'fullscreen') {
      return { success: true, expanded: false };
    }

    const currentWidth = win.width ?? 1024;
    const currentLeft = win.left ?? 0;

    // 이미 확장된 상태가 아닐 때만 원래 크기 보존
    if (!originalWindowBounds.has(tab.windowId)) {
      originalWindowBounds.set(tab.windowId, { width: currentWidth, left: currentLeft });
    }

    const totalExpansion = drawerWidth + drawerGap;
    let newWidth = currentWidth + totalExpansion;
    let newLeft = currentLeft;

    // 모니터 오른쪽 바깥으로 창이 삐져나갈 경우 왼쪽으로 당김
    const availWidth = typeof screenAvailWidth === 'number' && screenAvailWidth > 0 ? screenAvailWidth : 1920;
    const availLeft = typeof screenAvailLeft === 'number' ? screenAvailLeft : 0;
    const maxRight = availLeft + availWidth;

    if (currentLeft + newWidth > maxRight) {
      const overflow = (currentLeft + newWidth) - maxRight;
      newLeft = Math.max(availLeft, currentLeft - overflow);
      if (newWidth > availWidth) {
        newWidth = availWidth;
        newLeft = availLeft;
      }
    }

    await chrome.windows.update(win.id, {
      width: Math.round(newWidth),
      left: Math.round(newLeft),
    });

    return { success: true, expanded: true };
  } catch {
    return { success: false, expanded: false };
  }
}

async function restoreWindowForDrawer(tabId: number): Promise<{ success: boolean }> {
  try {
    const tab = await chrome.tabs.get(tabId).catch(() => null);
    const windowId = tab?.windowId;
    if (!windowId) return { success: false };

    const saved = originalWindowBounds.get(windowId);
    if (saved) {
      originalWindowBounds.delete(windowId);
      const win = await chrome.windows.get(windowId).catch(() => null);
      if (win && win.state !== 'maximized' && win.state !== 'fullscreen') {
        await chrome.windows.update(windowId, {
          width: Math.round(saved.width),
          left: saved.left !== undefined ? Math.round(saved.left) : undefined,
        });
      }
    }
    return { success: true };
  } catch {
    return { success: false };
  }
}

export default defineBackground(() => {
  // ★ 워커에도 로케일을 물려준다.
  //   여기서 만든 오류 문구 중 일부는 UNKNOWN 코드로 패널에 그대로 뜬다 —
  //   describe.ts가 분류하지 못하는 것들이라 원문이 유일한 단서다. 그 원문이
  //   사용자의 언어여야 한다. 워커는 자체 모듈 인스턴스를 갖고 있으므로
  //   저장소에서 읽어 한 번 맞춰 두고, 이후 설정 변경도 따라간다.
  void loadSettings().then((s) => setLocale(s.locale));
  onSettingsChanged((s) => setLocale(s.locale));

  // 툴바 아이콘 클릭 → 사이드패널. 이 한 줄이 없으면 아이콘이 아무 반응도 없다.
  chrome.sidePanel
    .setPanelBehavior({ openPanelOnActionClick: true })
    .catch((e) => console.error('[sAIde] setPanelBehavior 실패', e));

  chrome.runtime.onInstalled.addListener(() => {
    registerContextMenus();
  });

  // 작업 탭이 새 창으로 띄운 문서 팝업을 추적한다. 서비스 워커가 깨어날 때마다 최상위에서 등록해야 한다.
  registerWorkTabListeners();
  // 사용자가 직접 연 문서 팝업도 같은 방식으로 출처를 기록해 둔다(새 창 팝업은 openerTabId가 비어 있다).
  registerPanelSyncListeners();

  // 기한 알림(S07). 패널이 닫혀 있어도 알람이 워커를 깨워 확인한다.
  registerTaskAlerts();
  // 공유/공람 브리핑(N1). 기본 꺼짐이며, 켠 사용자에게만 알람이 동작한다. 주기는 설정을 따른다.
  registerInboxBriefing(BRIEFING_DEPS);
  // 첨부 파일명 정규화(B5). 브라우저가 이름을 정하기 직전에 한 번 끼어든다.
  registerDownloadNaming();

  chrome.tabs.onRemoved.addListener((tabId) => {
    cancelBubbleRequestsForDocument(tabId);
    void restoreWindowForDrawer(tabId);
  });

  chrome.runtime.onMessage.addListener((msg: unknown, sender, sendResponse) => {
    const kind = msg && typeof msg === 'object' ? (msg as { type?: unknown }).type : null;
    if (typeof kind === 'string' && (kind.startsWith('DRAFT_MAIN_WORLD_') || ['DRAFT_FETCH_RELATED_DOC', 'BUBBLE_TRANSFORM_AI', 'BUBBLE_CANCEL_AI', 'EXPAND_WINDOW_FOR_DRAWER', 'RESTORE_WINDOW_FOR_DRAWER'].includes(kind))) {
      // AI 변환 요청은 콘텐츠 스크립트(문장 선택 버블)와 기안 탭 안의 드로어 페이지(퇴고 탭) 양쪽에서 온다.
      const fromDrawer = (kind === 'BUBBLE_TRANSFORM_AI' || kind === 'BUBBLE_CANCEL_AI') && trustedDraftDrawer(sender, isExactDraftPath);
      if (!fromDrawer && !trustedDraftContent(sender, isExactDraftPath)) {
        sendResponse({ success: false, error: '허용되지 않은 기안기 요청입니다.' });
        return false;
      }
      const raw = msg as Record<string, any>;
      if ((['DRAFT_MAIN_WORLD_HWP_INSERT', 'DRAFT_MAIN_WORLD_HWP_REPLACE_SELECTION'].includes(kind) && (typeof raw.text !== 'string' || raw.text.length > 200_000)) ||
          (kind === 'DRAFT_MAIN_WORLD_HWP_TITLE' && (typeof raw.title !== 'string' || !raw.title.trim() || raw.title.length > 500)) ||
          (kind === 'DRAFT_MAIN_WORLD_HWP_PUT_FIELDS' && (
            (raw.title !== undefined && (typeof raw.title !== 'string' || raw.title.length > 500)) ||
            (raw.body !== undefined && (typeof raw.body !== 'string' || raw.body.length > 200_000)) ||
            !((typeof raw.title === 'string' && raw.title.trim()) || (typeof raw.body === 'string' && raw.body.trim()))))) {
        sendResponse({ success: false, error: '기안기 입력 내용이 올바르지 않습니다.' });
        return false;
      }
    }
    if (kind === 'BUBBLE_CANCEL_AI') {
      cancelBubbleRequest(msg, sender);
      sendResponse({ ok: true });
      return false;
    }

    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_INSERT') {
      const tabId = sender.tab?.id;
      if (tabId) {
        handleMainWorldHwpInsert(tabId, String((msg as any).text || ''), (msg as any).styled || undefined, (msg as any).atBody === true)
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ success: false, error: String(err) }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_TITLE') {
      const tabId = sender.tab?.id;
      if (tabId) {
        handleMainWorldHwpTitle(tabId, String((msg as any).title || ''))
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ success: false, error: String(err) }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_GET_BODY') {
      const tabId = sender.tab?.id;
      if (tabId) {
        handleMainWorldHwpGetBody(tabId)
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ text: '', error: String(err) }));
        return true;
      }
    }
    // 퇴고 탭: 교정된 제목·본문으로 기안기의 제목·본문 필드 값을 교체한다.
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_PUT_FIELDS') {
      const tabId = sender.tab?.id;
      if (tabId) {
        const { title, body } = msg as { title?: string; body?: string };
        handleMainWorldHwpGetBody(tabId, { title, body })
          .then(res => sendResponse({ success: Boolean(res.written?.title || res.written?.body), written: res.written, debug: res.debug }))
          .catch(err => sendResponse({ success: false, error: String(err) }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_GET_SELECTION') {
      const tabId = sender.tab?.id;
      if (tabId) {
        handleMainWorldHwpGetSelection(tabId)
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ text: '', error: String(err) }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_MAIN_WORLD_HWP_REPLACE_SELECTION') {
      const tabId = sender.tab?.id;
      if (tabId) {
        handleMainWorldHwpReplaceSelection(tabId, String((msg as any).text || ''), String((msg as any).expectedSelectionText || ''))
          .then(res => sendResponse(res))
          .catch(err => sendResponse({ success: false, error: String(err) }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'DRAFT_FETCH_RELATED_DOC') {
      const docInfo = (msg as any).doc;
      handleFetchRelatedDocContent(docInfo, sender.tab?.id)
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ content: '', error: String(err) }));
      return true;
    }
    // 관련정보 원문 진단 파일 저장. 확장 페이지(드로어)에서 온 요청만 받는다.
    if (msg && typeof msg === 'object' && (msg as any).type === 'DIAGNOSE_RELATED_DOC') {
      const tabId = sender.tab?.id;
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('')) || tabId === undefined) {
        sendResponse({ error: '허용되지 않은 요청입니다' });
        return false;
      }
      diagnoseRelatedDocument((msg as any).doc ?? null, tabId)
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ error: String(err) }));
      return true;
    }
    // 기안 코파일럿이 사용자가 올린 PDF를 오프스크린 pdf.js로 읽는다.
    // ★ 확장 페이지(드로어)에서 온 요청만 받는다. 온나라 페이지의 콘텐츠 스크립트를 거치지 않는다.
    if (msg && typeof msg === 'object' && (msg as any).type === 'PARSE_UPLOADED_PDF') {
      const base64 = (msg as any).base64;
      if (sender.id !== chrome.runtime.id || !sender.url?.startsWith(chrome.runtime.getURL('')) || typeof base64 !== 'string') {
        sendResponse({ text: '', pages: 0, error: '허용되지 않은 요청입니다' });
        return false;
      }
      // pdfText는 주소#크기로 결과를 기억한다. 이름이 같은 다른 파일이 섞이지 않게 내용 지문을 주소로 쓴다.
      const key = String((msg as any).hash || `${Date.now()}`);
      pdfText({ url: `upload:${key}`, base64, bytes: Number((msg as any).bytes) || base64.length })
        .then(res => sendResponse(res))
        .catch(err => sendResponse({ text: '', pages: 0, error: String(err) }));
      return true;
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'EXPAND_WINDOW_FOR_DRAWER') {
      const tabId = sender.tab?.id;
      if (tabId) {
        expandWindowForDrawer(
          tabId,
          Number((msg as any).drawerWidth || 440),
          Number((msg as any).drawerGap || 0),
          (msg as any).screenAvailWidth,
          (msg as any).screenAvailLeft
        )
          .then(res => sendResponse(res))
          .catch(() => sendResponse({ success: false, expanded: false }));
        return true;
      }
    }
    if (msg && typeof msg === 'object' && (msg as any).type === 'RESTORE_WINDOW_FOR_DRAWER') {
      const tabId = sender.tab?.id;
      if (tabId) {
        restoreWindowForDrawer(tabId)
          .then(res => sendResponse(res))
          .catch(() => sendResponse({ success: false }));
        return true;
      }
    }
    // 블록 메뉴 AI 변환 — 콘텐츠 스크립트 대신 서비스 워커가 Ollama를 호출
    if (msg && typeof msg === 'object' && (msg as any).type === 'BUBBLE_TRANSFORM_AI') {
      runBubbleRequest(msg, sender).then(sendResponse).catch(error => sendResponse({ error: error instanceof Error ? error.message : String(error) }));
      return true; // 비동기 응답
    }
    if (!trustedPanel(sender)) return false;
    if (!validPanelRequest(msg)) {
      sendResponse({ type: 'ERROR', error: { code: 'ACTION_DENIED', message: '유효하지 않거나 만료된 요청입니다.' } });
      return false;
    }
    handlePanelMessage(msg)
      .then(sendResponse)
      .catch((e: unknown) =>
        sendResponse({
          type: 'ERROR',
          error: { code: 'UNKNOWN', message: String(e) },
        } satisfies SWToPanel),
      );
    return true; // 비동기 응답을 쓰겠다는 신호
  });

  // 탭 전환 → 패널이 세션을 갈아끼울 수 있도록 알린다 (계획서 Phase 2-5)
  chrome.tabs.onActivated.addListener(async ({ tabId }) => {
    const rawTab = await chrome.tabs.get(tabId).catch(() => null);
    if (rawTab?.url && isExactDraftPath(rawTab.url)) {
      void maybeAttachDraftDrawer(tabId, 0, rawTab.url);
    }
    const tab = await panelTab(tabId);
    if (tab) pushToPanel({ type: 'TAB_CHANGED', tab: toSummary(tab) });
  });

  /**
   * ★ status만 보면 안 된다.
   *
   *   `info.status === 'complete'`는 **전체 페이지 로드에서만** 발생한다.
   *   pushState로 화면을 갈아끼우는 SPA(요즘 뉴스 사이트 다수)에서는 끝내
   *   발생하지 않아, 패널이 이전 페이지를 그대로 물고 있게 된다 —
   *   기사 A를 요약한 뒤 기사 B로 넘어가도 A 기준으로 답하는 증상.
   *
   *   history API 이동은 `info.url`로 온다. 둘 다 받아야 한다.
   */
  chrome.tabs.onUpdated.addListener(async (_tabId, info, tab) => {
    if (tab.url && isExactDraftPath(tab.url)) {
      void maybeAttachDraftDrawer(_tabId, 0, tab.url);
    }
    if (!tab.active) return;
    if (info.url || info.status === 'complete') {
      const visible = await panelTab(_tabId);
      if (visible?.active) pushToPanel({ type: 'TAB_CHANGED', tab: toSummary(visible) });
    }
  });

  /**
   * ★ 탭 주소가 그대로여도 화면은 바뀐다.
   *
   *   온나라는 목록에서 문서를 고르면 iframe만 갈아끼우거나 같은 주소로 다시
   *   POST한다. onUpdated의 url은 오지 않고 와도 값이 같아, 패널은 앞 문서 본문을
   *   그대로 붙들고 답을 만든다 — 다른 문서를 근거로 한 그럴듯한 오답이다.
   *   프레임 단위 이동을 그대로 알려, 붙어 있던 본문을 떼어낼 수 있게 한다.
   */
  chrome.webNavigation.onCommitted.addListener(details => {
    cancelBubbleRequestsForDocument(details.tabId, details.frameId === 0 ? undefined : details.frameId);
    if (details.frameId === 0) {
      attachedDrawers.delete(details.tabId);
      if (details.url && isExactDraftPath(details.url)) {
        void maybeAttachDraftDrawer(details.tabId, details.frameId, details.url, (details as any).documentId);
      }
    }
    notifyScreenChange(details);
  });
  chrome.webNavigation.onHistoryStateUpdated?.addListener(details => notifyScreenChange(details));

  // 팝업을 닫으면 패널이 붙들던 탭이 사라진다. 알려 주지 않으면 없는 탭을 계속 읽으려 한다.
  chrome.tabs.onRemoved.addListener(tabId => {
    forgetPanelSpawn(tabId);
    pushToPanel({ type: 'TAB_CLOSED', tabId });
  });

  /**
   * 단축키(`focus-input`) → 입력창.
   *
   * ★ 패널을 먼저 연다. 닫혀 있는데 메시지만 보내면 받을 사람이 없다.
   *   `sidePanel.open()`은 사용자 제스처를 요구하는데, 단축키 실행이 그 제스처다.
   *   이미 열려 있으면 여는 쪽은 조용히 실패하고 메시지만 남는다.
   */
  chrome.commands?.onCommand.addListener(async (command, tab) => {
    const targetTab = tab ?? (await activeTab());
    const windowId = targetTab?.windowId ?? (await chrome.windows.getCurrent().then(w => w?.id).catch(() => undefined));

    if (targetTab?.id && targetTab.url && isExactDraftPath(targetTab.url)) {
      await maybeAttachDraftDrawer(targetTab.id, 0, targetTab.url);
      const sent = await chrome.tabs.sendMessage(targetTab.id, { type: 'TOGGLE_DRAWER' }).catch(() => null);
      if (sent) return;
    }

    if (command !== 'focus-input') return;
    await (targetTab?.id
      ? chrome.sidePanel.open({ tabId: targetTab.id })
      : windowId === undefined
        ? Promise.resolve()
        : chrome.sidePanel.open({ windowId })
    ).catch(async () => {
      if (targetTab?.id) {
        await maybeAttachDraftDrawer(targetTab.id, 0, targetTab.url);
        await chrome.tabs.sendMessage(targetTab.id, { type: 'TOGGLE_DRAWER' }).catch(() => undefined);
      }
    });
    pushToPanel({ type: 'FOCUS_COMPOSER' });
  });

  chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (!tab?.id) return;
    await chrome.sidePanel.open({ tabId: tab.id }).catch(() => undefined);
    pushToPanel({
      type: 'CONTEXT_MENU',
      preset: String(info.menuItemId).replace('saide.', ''),
      selectionText: info.selectionText ?? '',
      tab: toSummary(tab),
    });
  });
});

/* ── 컨텍스트 메뉴 (계획서 Phase 3-6) ───────────────────── */

/**
 * ★ 여기서만 chrome.i18n을 쓴다.
 *   컨텍스트 메뉴는 서비스 워커가 만들고 크롬이 그린다. 우리 i18n 스토어는
 *   사이드패널 문서에 있어서 워커에서 읽을 수 없다. 대신 브라우저 언어를
 *   따르게 되므로, 앱 안에서 언어를 바꿔도 메뉴 문구는 그대로다 —
 *   크롬이 확장 메뉴를 다시 그리게 할 방법이 없어 감수한다.
 */
const MENUS: Array<{ id: string; messageKey: string }> = [
  { id: 'saide.translate', messageKey: 'menuTranslate' },
  { id: 'saide.explain', messageKey: 'menuExplain' },
  { id: 'saide.polish', messageKey: 'menuPolish' },
  { id: 'saide.send', messageKey: 'menuSend' },
];

function registerContextMenus() {
  chrome.contextMenus.removeAll(() => {
    for (const m of MENUS) {
      chrome.contextMenus.create({
        id: m.id,
        title: chrome.i18n.getMessage(m.messageKey),
        contexts: ['selection'],
      });
    }
  });
}

/**
 * 브리핑이 서비스 워커에서 쓸 통로.
 *
 * ★ 스케줄러에 수집 함수를 **넘겨 준다**. 스케줄러가 background를 직접 가져오면 순환 참조가 되고,
 *   무엇보다 시험할 수 없게 된다 — 조건 판정(shouldBriefNow)은 브라우저 없이 돌아야 한다.
 */
const BRIEFING_DEPS = {
  collect: (budgetTokens: number, control: RequestControl) =>
    runExclusive(() => collectInbox(undefined, budgetTokens, control), control.deadline - Date.now()),
  panelOpen: panelIsOpen,
  notifyPanel: pushToPanel,
  busy: isWorkTabBusy,
};

/**
 * 사이드패널 문서가 열려 있는가.
 *
 * ★ `sendMessage`의 성공 여부로 가리지 않는다. 오프스크린 문서처럼 다른 수신자가 있으면
 *   패널이 닫혀 있어도 성공하고, 그러면 브리핑이 아무도 받지 않는 요청을 보낸 채 끝난다.
 */
async function panelIsOpen(): Promise<boolean> {
  try {
    const contexts = await chrome.runtime.getContexts({ contextTypes: [chrome.runtime.ContextType.SIDE_PANEL] });
    return contexts.length > 0;
  } catch {
    return false;
  }
}

/* ── 패널 요청 처리 ────────────────────────────────────── */

const cancelled = new Map<string, number>();
const inFlight = new Map<string, { tabId: number; control: RequestControl }>();

export async function handlePanelMessage(msg: PanelToSW): Promise<SWToPanel> {
  for (const [id, until] of cancelled) if (until < Date.now()) cancelled.delete(id);
  if (msg.type === 'CANCEL_REQUEST') {
    if (cancelled.size >= 1000) cancelled.delete(cancelled.keys().next().value!);
    cancelled.set(msg.requestId, Date.now() + 60_000);
    const pending = inFlight.get(msg.requestId);
    if (pending) void chrome.tabs.sendMessage(pending.tabId, { type: 'CANCEL', control: pending.control } satisfies SWToContent, { frameId: 0 }).catch(() => undefined);
    return { type: 'ACTIVE_TAB', tab: null };
  }
  const control = msg.control!;
  const isCancelled = () => cancelled.has(control?.id);
  switch (msg.type) {
    case 'DOWNLOAD_ATTACHMENTS': {
      const mode = msg.mode ?? 'attachments';
      const perform = async (targetTabId: number, targetControl: RequestControl, payload?: ExtractedPage): Promise<SWToPanel> => {
        const bodyNaming = msg.naming ?? (msg.title ? { docTitle: msg.title, rename: false } : undefined);
        if (mode === 'body') {
          return downloadBodyInTab(targetTabId, targetControl, bodyNaming, payload);
        }
        if (mode === 'all') {
          const bodyOutcome = await downloadBodyInTab(targetTabId, targetControl, bodyNaming, payload);
          const attachOutcome = await downloadAttachmentsInTab(targetTabId, targetControl, msg.naming);
          const results: AttachmentDownloadResult[] = [];
          if (bodyOutcome.type === 'ATTACHMENTS_DOWNLOADED') results.push(...bodyOutcome.results);
          if (attachOutcome.type === 'ATTACHMENTS_DOWNLOADED') results.push(...attachOutcome.results);
          return { type: 'ATTACHMENTS_DOWNLOADED', results };
        }
        return downloadAttachmentsInTab(targetTabId, targetControl, msg.naming);
      };

      if (msg.title) {
        return runExclusive(() => readDocumentInBackground(msg.tabId, msg.title!, 1000, control,
          target => perform(target.tabId, target.control, target.payload), {
            keepWorkTab: msg.keepWorkTab,
            ...(msg.listLocation ? { listLocation: msg.listLocation } : {}),
          }));
      }
      const tab = await chrome.tabs.get(msg.tabId);
      assertCurrent(control, tab.url ?? '', isCancelled());
      return runExclusive(() => perform(msg.tabId, control));
    }

    case 'CAPTURE_INBOX_LOCATION': {
      /**
       * ★ 목록이 있는 **프레임을 먼저 찾는다.**
       *
       *   예전에는 `LOCATE_INBOX`를 곧바로 보냈는데, 추출(EXTRACT)이 아닌 메시지는
       *   `dispatchContent`가 최상위 프레임에만 보낸다. 온나라 목록은 하위 iframe에 있는
       *   경우가 대부분이라, 표가 없는 최상위에서 "받은문서 목록을 찾지 못했습니다"가 났다.
       *   문서 한 건을 여는 경로(`readDocumentInBackground`)가 이미 같은 이유로
       *   추출 결과의 `sourceFrameId`에 대고 `LOCATE_DOCUMENT`를 보낸다.
       */
      const found = await dispatchContent(msg.tabId, { type: 'EXTRACT', budgetTokens: LOCATE_BUDGET_TOKENS, purpose: 'page', control });
      if (found.type === 'FAILED') return { type: 'ERROR', error: found.error };
      // ★ 행이 없어도 받는다. 받은문서가 0건인 날에도 머리글은 그대로 있고,
      //   사용자는 그 화면을 보면서 지정하는 중이다.
      const list = found.type === 'EXTRACTED' ? found.payload.structuredData : undefined;
      if (!list) {
        return { type: 'ERROR', error: {
          code: 'UNKNOWN',
          message: '현재 화면에서 문서 목록을 찾지 못했습니다.',
          hint: '온나라 공유/공람 > 받은문서 목록이 화면에 보이는 상태에서 다시 지정하세요. 문서 상세 화면에서는 지정할 수 없습니다.',
        } };
      }
      const located = await sendToFrame(msg.tabId, found.type === 'EXTRACTED' ? found.payload.sourceFrameId ?? 0 : 0,
        { type: 'LOCATE_INBOX', control: { ...control, expectedUrl: undefined } });
      if (located.type === 'FAILED') return { type: 'ERROR', error: located.error };
      if (located.type !== 'INBOX_LOCATED') return { type: 'ERROR', error: { code: 'UNKNOWN', message: '받은문서 화면을 확인하지 못했습니다.' } };
      const saved = await saveInboxLocation(located.location, located.listName);
      return saved
        ? { type: 'INBOX_LOCATION_SAVED', listName: saved.listName }
        : { type: 'ERROR', error: { code: 'UNKNOWN', message: '브리핑 대상 위치를 저장하지 못했습니다.' } };
    }

    case 'COLLECT_INBOX':
      return runExclusive(() => collectInbox(msg.tabId, msg.budgetTokens, control), control.deadline - Date.now());
    case 'SEARCH_DOCUMENT_LEDGER':
      return runExclusive(() => searchDocumentLedger(msg.tabId, msg.query, msg.criteria, msg.maxRows ?? 100, control), control.deadline - Date.now());
    case 'MARK_DOCUMENTS_READ':
      return runExclusive(() => markDocumentsRead(msg.tabId, msg.titles, control), control.deadline - Date.now());
    case 'GET_ACTIVE_TAB': {
      const tab = await activeTab(msg.windowId);
      const summary = tab ? toSummary(tab) : null;
      // 패널이 보고 있는 탭을 기억해 둔다. 화면 변화 알림을 그 탭에만 보낸다.
      if (summary) rememberPanelTab(summary);
      return { type: 'ACTIVE_TAB', tab: summary };
    }

    case 'LIST_TABS': {
      const tabs = await chrome.tabs.query({ currentWindow: true });
      return { type: 'TABS', tabs: tabs.map(toSummary) };
    }

    case 'EXTRACT_PAGE': {
      const res = await withContentScript(msg.tabId, {
        type: 'EXTRACT',
        budgetTokens: msg.budgetTokens,
        control,
      });
      if (res.type === 'EXTRACTED') {
        let payload = res.payload;
        if (msg.includeAttachments && !payload.structuredData) {
          const extractedAttachments = await extractAttachmentsInTab(msg.tabId, control, payload);
          payload = withAttachedFileTexts(payload, extractedAttachments, msg.budgetTokens);
        }
        return { type: 'PAGE_EXTRACTED', payload };
      }
      if (res.type === 'FAILED') return { type: 'ERROR', error: res.error };
      return { type: 'ERROR', error: { code: 'UNKNOWN', message: t('sw.extractFailed') } };
    }

    case 'READ_DOCUMENT': {
      const title = msg.title;
      // 본문을 읽은 그 상세 화면에서 첨부까지 받는다. 문서를 두 번 열면 목록 복원 실패 위험도 두 배가 된다.
      const withAttachments = msg.withAttachments
        ? async (target: DetailTarget): Promise<SWToPanel> => {
            const downloaded = await downloadAttachmentsInTab(target.tabId, target.control);
            return {
              type: 'DOCUMENT_READ', requestedTitle: title, payload: target.payload,
              ...(downloaded.type === 'ATTACHMENTS_DOWNLOADED' ? { attachments: downloaded.results } : {}),
              ...(downloaded.type === 'ERROR' ? { attachmentError: downloaded.error } : {}),
            };
          }
        : undefined;
      return runExclusive(() => readDocumentInBackground(msg.tabId, title, msg.budgetTokens, control, withAttachments, {
        keepWorkTab: msg.keepWorkTab,
        includeAttachments: msg.includeAttachments,
      }));
    }

    case 'RELEASE_WORK_TAB':
      await releaseKeptWorkTab(msg.tabId);
      return { type: 'ACTIVE_TAB', tab: null };

    case 'PREPARE_ACTION': {
      const res = await withContentScript(msg.tabId, { type: 'PREPARE', action: msg.action, control });
      if (res.type === 'PREPARED') return { type: 'ACTION_PREPARED', token: res.token, label: res.label };
      return res.type === 'FAILED' ? { type: 'ERROR', error: res.error } : { type: 'ERROR', error: { code: 'ACTION_DENIED', message: '대상을 확인할 수 없습니다.' } };
    }
    case 'EXEC_ACTION': {
      const res = await withContentScript(msg.tabId, { type: 'ACT', action: msg.action, control });
      if (res.type === 'ACTED') return { type: 'ACTION_RESULT', result: res.result };
      if (res.type === 'FAILED') return { type: 'ERROR', error: res.error };
      return { type: 'ERROR', error: { code: 'UNKNOWN', message: t('sw.actionFailed') } };
    }

    case 'CAPTURE_SCREENSHOT': {
      try {
        const dataUrl = await captureTab(msg.tabId, control, isCancelled);
        return { type: 'SCREENSHOT', dataUrl };
      } catch (e) {
        const raw = String(e);
        // captureVisibleTab은 사이트별 권한을 인정하지 않는다 — <all_urls> 또는 activeTab만.
        const needsAll = /all_urls|activeTab/i.test(raw);
        return {
          type: 'ERROR',
          error: needsAll
            ? {
                code: 'HOST_PERMISSION_REQUIRED',
                message: '화면 캡처 권한이 없습니다.',
                hint: '캡처는 모든 사이트 접근 권한이 필요합니다. 설정에서 허용하거나, 대신 페이지 본문 읽기를 사용하세요.',
              }
            : { code: 'TAB_RESTRICTED', message: '이 페이지는 캡처할 수 없습니다.', hint: raw },
        };
      }
    }
  }
}

/**
 * content script를 온디맨드 주입한 뒤 메시지를 보낸다.
 * 이미 주입돼 있으면 재주입은 무해하다(WXT가 중복 실행을 막는다).
 */
async function withContentScript(
  tabId: number,
  msg: SWToContent,
): Promise<ContentToSW> {
  inFlight.set(msg.control.id, { tabId, control: msg.control });
  const expiry = setTimeout(() => inFlight.delete(msg.control.id), Math.max(0, msg.control.deadline - Date.now()));
  try { return await dispatchContent(tabId, msg); }
  finally { clearTimeout(expiry); inFlight.delete(msg.control.id); }
}

async function dispatchContent(tabId: number, msg: SWToContent): Promise<ContentToSW> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab) {
    // 닫힌 탭을 chrome:// 제한 페이지로 안내하면 사용자가 원인을 찾을 수 없다.
    return {
      type: 'FAILED',
      error: {
        code: 'UNKNOWN',
        message: '읽을 탭을 찾을 수 없습니다. 탭이 닫혔거나 다시 열렸을 수 있습니다.',
        hint: '읽을 페이지 탭에서 사이드패널을 열고 다시 요청하세요.',
      },
    };
  }
  if (isRestrictedUrl(tab.url)) {
    return {
      type: 'FAILED',
      error: {
        code: 'TAB_RESTRICTED',
        message: '이 페이지에서는 sAIde가 내용을 읽을 수 없습니다.',
        hint: 'chrome:// 페이지와 웹스토어에서는 확장 스크립트 실행이 금지되어 있습니다.',
      },
    };
  }

  // 온나라 업무 화면은 목록이 하위 iframe에 있는 경우가 많다. 추출 요청만
  // 접근 가능한 모든 프레임에서 실행하고, 구조화된 문서 목록을 최우선 선택한다.
  if (msg.type === 'EXTRACT') return dispatchExtractionAcrossFrames(tabId, msg, tab);

  try {
    assertCurrent(msg.control, tab.url ?? '', cancelled.has(msg.control.id));
    await chrome.scripting.executeScript({ target: { tabId }, files: [INJECTED_SCRIPT] });
  } catch (e) {
    // 대부분은 해당 사이트 권한이 아직 없는 경우다. 원문 오류만 보여주면
    // 사용자가 무엇을 해야 할지 알 수 없으므로 해결 방법으로 바꿔서 알린다.
    const raw = String(e);
    const needsPermission = /must request permission|Cannot access contents/i.test(raw);
    return {
      type: 'FAILED',
      error: needsPermission
        ? {
            code: 'HOST_PERMISSION_REQUIRED',
            message: '이 사이트의 내용을 읽을 권한이 없습니다.',
            hint: '권한 요청 대화상자에서 허용하거나, 설정에서 모든 사이트를 한 번에 허용하세요.',
          }
        : { code: 'UNKNOWN', message: '페이지에 접근할 수 없습니다.', hint: raw },
    };
  }

  try {
    const current = await chrome.tabs.get(tabId);
    assertCurrent(msg.control, current.url ?? '', cancelled.has(msg.control.id));
    return (await chrome.tabs.sendMessage(tabId, msg, { frameId: 0 })) as ContentToSW;
  } catch (e) {
    return { type: 'FAILED', error: { code: 'UNKNOWN', message: String(e) } };
  }
}

type ExtractRequest = SWToContent & { type: 'EXTRACT' };
type ExtractedCandidate = { frameId: number; frameUrl: string; response: ContentToSW };

export function chooseBestExtraction(
  candidates: ExtractedCandidate[],
  options: { purpose?: 'page' | 'document-detail'; preferredFrameId?: number; targetTitle?: string } = {},
): ExtractedCandidate | null {
  const extracted = candidates.filter(candidate => candidate.response.type === 'EXTRACTED');
  return extracted.sort((left, right) => extractionScore(right, options) - extractionScore(left, options))[0] ?? null;
}

function extractionScore(
  candidate: ExtractedCandidate,
  options: { purpose?: 'page' | 'document-detail'; preferredFrameId?: number; targetTitle?: string },
): number {
  const response = candidate.response;
  if (response.type !== 'EXTRACTED') return -1;
  const list = response.payload.structuredData;
  const rows = list?.rows.length ?? 0;
  if (options.purpose === 'document-detail') {
    // ★ 행 수가 아니라 목록인지로 가린다. 0건짜리 목록도 목록이지 상세 화면이 아니다.
    if (list) return -1;
    const titleKey = compactText(options.targetTitle ?? '');
    const contentKey = compactText(`${response.payload.title} ${response.payload.text}`);
    return response.payload.charCount +
      (candidate.frameId === options.preferredFrameId ? 10_000_000 : 0) +
      (titleKey && contentKey.includes(titleKey) ? 1_000_000 : 0);
  }
  const containsTarget = options.targetTitle && list?.rows.some(row => row.title && sameDocumentTitle(row.title, options.targetTitle!));
  // ★ 0건짜리 목록에도 자리를 준다. 그러지 않으면 문서가 없는 날 메뉴·머리말 프레임이 이겨,
  //   "목록 프레임이 어디인가"를 묻는 쪽(브리핑 대상 지정)이 엉뚱한 프레임을 받는다.
  return (containsTarget ? 100_000_000 : 0) + (list ? 500_000 : 0) +
    (rows ? 1_000_000 + rows * 10_000 : 0) + response.payload.charCount;
}

async function dispatchExtractionAcrossFrames(
  tabId: number,
  msg: ExtractRequest,
  tab: chrome.tabs.Tab,
): Promise<ContentToSW> {
  const topUrl = tab.url ?? '';
  assertCurrent(msg.control, topUrl, cancelled.has(msg.control.id));
  let frames: Array<{ frameId: number; parentFrameId: number; url: string }> = [{ frameId: 0, parentFrameId: -1, url: topUrl }];
  try {
    const discovered = await chrome.webNavigation.getAllFrames({ tabId });
    if (discovered?.length) frames = discovered.map(frame => ({ frameId: frame.frameId, parentFrameId: frame.parentFrameId ?? -1, url: frame.url || topUrl }));
  } catch {
    // webNavigation이 없는 개발 mock이나 구형 환경에서는 최상위 프레임만 읽는다.
  }

  const attempts = await Promise.all(frames.map(async frame => {
    const control = { ...msg.control, expectedUrl: frame.url || topUrl };
    try {
      // 로딩이 끝나지 않는 프레임 하나가 executeScript(document_idle 대기)를 붙잡으면
      // Promise.all 전체가 제한 시간을 다 써 버린다. 프레임마다 짧게 끊는다.
      const response = await frameTimeout((async () => {
        assertCurrent(msg.control, topUrl, cancelled.has(msg.control.id));
        await chrome.scripting.executeScript({ target: { tabId, frameIds: [frame.frameId] }, files: [INJECTED_SCRIPT] });
        assertCurrent(msg.control, topUrl, cancelled.has(msg.control.id));
        return await chrome.tabs.sendMessage(tabId, { ...msg, control }, { frameId: frame.frameId }) as ContentToSW;
      })(), msg.control);
      return { frameId: frame.frameId, frameUrl: frame.url, response } satisfies ExtractedCandidate;
    } catch (error) {
      return {
        frameId: frame.frameId,
        frameUrl: frame.url,
        response: { type: 'FAILED', error: accessError(error) },
      } satisfies ExtractedCandidate;
    }
  }));

  await attachPdfText(attempts, msg.budgetTokens);
  const current = await chrome.tabs.get(tabId);
  assertCurrent(msg.control, current.url ?? '', cancelled.has(msg.control.id));
  const best = chooseBestExtraction(attempts, msg);
  const blockedFrameUrls = [...new Set(attempts.flatMap(candidate => candidate.response.type === 'FAILED' &&
    candidate.response.error.code === 'HOST_PERMISSION_REQUIRED' && /^https?:/.test(candidate.frameUrl) ? [candidate.frameUrl] : []))];
  if (!best || best.response.type !== 'EXTRACTED') {
    if (blockedFrameUrls.length) return { type: 'FAILED', error: blockedFramesError(blockedFrameUrls) };
    return attempts.find(candidate => candidate.response.type === 'FAILED')?.response ?? {
      type: 'FAILED',
      error: { code: 'UNKNOWN', message: t('sw.extractFailed') },
    };
  }

  // 이미 연 상세 화면을 그대로 요약할 때(purpose 'page')도 본문이 PDF 프레임에 있으면
  // PDF 프레임 하나만 고르지 말고 바깥 화면(제목·첨부 목록)까지 최상위부터 합친다.
  const hasPdf = attempts.some(candidate => candidate.response.type === 'EXTRACTED' && candidate.response.payload.method === 'pdf');
  const top = attempts.find(candidate => candidate.frameId === 0 && candidate.response.type === 'EXTRACTED');
  const payload = best.response.payload.structuredData
    ? best.response.payload
    : msg.purpose === 'document-detail'
      ? mergeDetailFrames(best, attempts, frames, msg.budgetTokens)
      : hasPdf && top
        ? mergeDetailFrames(top, attempts, frames, msg.budgetTokens)
        : best.response.payload;
  return {
    type: 'EXTRACTED',
    payload: {
      ...payload,
      // 첨부물의 동일성 검사는 탭 URL 기준으로 유지한다. 실제 iframe 주소는 별도 기록한다.
      url: topUrl || payload.url,
      title: payload.structuredData?.listName
        ? `${payload.structuredData.listName} · ${tab.title || payload.title}`
        : payload.title,
      sourceFrameId: best.frameId,
      sourceFrameUrl: best.frameUrl,
      ...(blockedFrameUrls.length ? { blockedFrameUrls } : {}),
      attachments: payload.structuredData ? payload.attachments : {
        links: [...new Map(attempts.flatMap(candidate => candidate.response.type === 'EXTRACTED' && !candidate.response.payload.structuredData
          ? candidate.response.payload.attachments?.links ?? [] : []).map(link => [link.url, link])).values()],
        unsupported: attempts.reduce((sum, candidate) => sum + (candidate.response.type === 'EXTRACTED' && !candidate.response.payload.structuredData
          ? candidate.response.payload.attachments?.unsupported ?? 0 : 0), 0),
      },
    },
  };
}

/** 프레임이 넘긴 PDF 원본을 글자로 바꿔 그 프레임의 추출 결과에 합친다. */
async function attachPdfText(attempts: ExtractedCandidate[], budgetTokens: number): Promise<void> {
  await Promise.all(attempts.map(async candidate => {
    const response = candidate.response;
    if (response.type !== 'EXTRACTED' || !response.pdf?.length || response.payload.structuredData) return;
    // 같은 PDF를 바깥 문서의 embed와 PDF 프레임이 함께 알려 올 수 있다. 해석 결과는 주소별로 재사용된다.
    const results = await Promise.all(response.pdf.map(pdfText));
    candidate.response = { type: 'EXTRACTED', payload: withPdfSections(response.payload, results, budgetTokens) };
  }));
}

/**
 * 상세 화면은 제목·결재정보 프레임 안에 본문 프레임이 따로 있는 경우가 많다.
 * 고른 프레임 하나만 보내면 LLM이 제목과 버튼만 보고 요약하게 되므로,
 * 그 프레임과 하위 프레임의 본문을 모두 합쳐 예산 안에 담는다.
 */
export function mergeDetailFrames(
  best: ExtractedCandidate,
  attempts: ExtractedCandidate[],
  frames: Array<{ frameId: number; parentFrameId: number }>,
  budgetTokens: number,
): ExtractedPage {
  const base = (best.response as ContentToSW & { type: 'EXTRACTED' }).payload;
  const parents = new Map(frames.map(frame => [frame.frameId, frame.parentFrameId]));
  const isDescendant = (frameId: number) => {
    for (let parent = parents.get(frameId); parent !== undefined && parent >= 0; parent = parents.get(parent)) {
      if (parent === best.frameId) return true;
    }
    return false;
  };
  const segments = attempts
    .filter(candidate => candidate.frameId === best.frameId || isDescendant(candidate.frameId))
    .flatMap(candidate => candidate.response.type === 'EXTRACTED' && !candidate.response.payload.structuredData && candidate.response.payload.text.trim()
      ? [candidate.response.payload] : [])
    // 본문 프레임이 대개 가장 길다. 예산을 넘으면 뒤쪽이 잘리므로 긴 것부터 담는다.
    .sort((left, right) => right.charCount - left.charCount);
  const merged: ExtractedPage[] = [];
  let charCount = 0;
  for (const segment of segments) {
    // 부모 프레임이 같은 출처 하위 프레임 본문을 이미 포함했으면 중복해서 넣지 않는다.
    const probe = compactText(segment.text.slice(0, 200));
    if (probe && merged.some(kept => compactText(kept.text).includes(probe))) continue;
    merged.push(segment);
    charCount += segment.charCount;
  }
  // 글자가 하위 프레임(PDF 뷰어 등)에만 있으면 그 프레임 결과를 쓰되 화면 제목은 기준 프레임 것을 유지한다.
  if (merged.length === 1 && merged[0] !== base) return { ...merged[0]!, title: base.title || merged[0]!.title };
  if (merged.length <= 1) return base;
  const fitted = fitToBudget(merged.map(segment => segment.text).join('\n\n'), budgetTokens);
  const truncated = fitted.truncated || segments.some(segment => segment.truncated);
  // PDF 쪽 표식은 PDF를 품은 프레임이 하나일 때만 옮긴다. 둘이면 쪽 번호가 어느 PDF의 것인지 알 수 없다.
  const withPages = merged.filter(segment => segment.pdfPageAnchors);
  const { pdfPageAnchors: _baseAnchors, ...baseRest } = base;
  return {
    ...baseRest,
    ...(withPages.length === 1 ? { pdfPageAnchors: withPages[0]!.pdfPageAnchors } : {}),
    method: merged.some(segment => segment.method === 'pdf') ? 'pdf' : base.method,
    text: fitted.text,
    charCount,
    truncated,
    keptRatio: truncated ? Math.min(1, fitted.text.length / Math.max(1, charCount)) : 1,
    estimatedTokens: fitted.estimatedTokens,
  };
}

/**
 * 원본 탭을 보존하기 위해 복제 탭에서만 문서를 연다. 온나라가 상세 문서를
 * 같은 iframe, 같은 탭, 새 팝업 중 어디에 띄우든 모두 감시하고 작업 탭은 닫는다.
 */
export async function readDocumentInBackground(
  sourceTabId: number,
  title: string,
  budgetTokens: number,
  control: RequestControl,
  /** 상세 화면을 찾은 뒤 작업 탭이 닫히기 전에 실행할 후속 작업(예: 첨부 다운로드). */
  onDetail?: (target: DetailTarget) => Promise<SWToPanel>,
  options: { keepWorkTab?: boolean; includeAttachments?: boolean; listLocation?: DocumentListLocation } = {},
): Promise<SWToPanel> {
  const temporary = new Set<number>();
  let keptWorkTabId: number | undefined;
  const source = await chrome.tabs.get(sourceTabId).catch(() => null);
  if (!source) {
    return { type: 'ERROR', error: { code: 'UNKNOWN', message: '온나라 탭을 찾을 수 없습니다. 탭이 닫혔거나 다시 열렸을 수 있습니다.', hint: '온나라 문서 목록 탭에서 사이드패널을 열고 다시 요청하세요.' } };
  }
  if (isRestrictedUrl(source.url)) {
    return { type: 'ERROR', error: { code: 'TAB_RESTRICTED', message: '현재 온나라 화면을 복제할 수 없습니다.' } };
  }

  const taskControl: RequestControl = { ...control, deadline: control.deadline - 5000, expectedUrl: undefined };
  // 사용자가 이 문서를 조회 창에 이미 띄워 두었으면 그 창에서 바로 읽는다. 목록에서 다시 열면
  // 온나라가 "이미 상세보기 창이 존재합니다"를 묻고, 작업 탭·팝업을 새로 만들 이유도 없다.
  // ★ try 밖에서 처리한다. finally가 다음 문서용으로 남겨 둔 작업 탭 기록을 지우지 않게 한다.
  const open = await alreadyOpenDetail(sourceTabId, source.url, title, budgetTokens, taskControl);
  if (cancelled.has(control.id)) return { type: 'ERROR', error: { code: 'ABORTED', message: '문서 읽기를 중단했습니다.' } };
  if (open) {
    let payload = { ...open.payload, url: source.url ?? open.payload.url, title: open.payload.title || title };
    if (options.includeAttachments) {
      const extractedAttachments = await extractAttachmentsInTab(open.tabId, taskControl, payload);
      payload = withAttachedFileTexts(payload, extractedAttachments, budgetTokens);
    }
    if (!onDetail) return { type: 'DOCUMENT_READ', requestedTitle: title, payload };
    try {
      return await onDetail({ tabId: open.tabId, payload, control: taskControl });
    } catch (error) {
      if (cancelled.has(control.id)) return { type: 'ERROR', error: { code: 'ABORTED', message: '문서 읽기를 중단했습니다.' } };
      if (error instanceof ReadFailure) return { type: 'ERROR', error: error.appError };
      return { type: 'ERROR', error: { code: 'UNKNOWN', message: `열려 있는 문서 창에서 작업하지 못했습니다. ${String(error)}` } };
    }
  }
  let stage: ReadStage = 'source';
  const observed: DetailObservation = { popup: false, frameChanged: false, state: 'none', chars: 0 };
  try {
    let targetLocation: DocumentListLocation;
    if (options.listLocation) {
      targetLocation = options.listLocation;
    } else {
      assertCurrent(control, source.url ?? '', cancelled.has(control.id));
      // duplicate()는 JS로 바뀐 iframe·검색·페이지 상태를 보장하지 않는다.
      // 복제 전에 실제 목록 프레임에서 읽기 전용으로 복원 정보를 확보한다.
      const originalList = await dispatchContent(sourceTabId, { type: 'EXTRACT', budgetTokens, purpose: 'page', targetTitle: title, control });
      if (originalList.type === 'FAILED') return { type: 'ERROR', error: originalList.error };
      if (originalList.type !== 'EXTRACTED' || !originalList.payload.structuredData?.rows.some(row => row.title && sameDocumentTitle(row.title, title))) {
        return { type: 'ERROR', error: { code: 'UNKNOWN', message: '현재 목록에서 요청한 문서를 찾을 수 없습니다. 목록을 다시 확인한 뒤 요청하세요.' } };
      }
      const located = await sendToFrame(sourceTabId, originalList.payload.sourceFrameId ?? 0, {
        type: 'LOCATE_DOCUMENT', title,
        control: { ...control, expectedUrl: originalList.payload.sourceFrameUrl ?? source.url },
      });
      if (located.type === 'FAILED') return { type: 'ERROR', error: located.error };
      if (located.type !== 'DOCUMENT_LOCATED') throw new Error('원본 문서 목록 위치를 확인하지 못했습니다.');
      targetLocation = located.location;
      assertCurrent(control, (await chrome.tabs.get(sourceTabId)).url ?? '', cancelled.has(control.id));
    }
    const before = new Set((await chrome.tabs.query({})).flatMap(tab => typeof tab.id === 'number' ? [tab.id] : []));
    stage = 'list';
    // 앞 문서에서 남겨 둔 작업 탭의 목록에 이 문서가 그대로 있으면 복제·복원 없이 이어서 쓴다.
    // 문서마다 복제하면 목록 복원을 매번 반복하게 되고, 한 번만 실패해도 그 문서를 읽지 못한다.
    let chosenTabId: number | undefined;
    let chosenList: ExtractedPage | undefined;
    const kept = await takeKeptWorkTab(sourceTabId, source.url);
    if (kept !== undefined) {
      temporary.add(kept);
      workTabs.add(kept);
      const current = await dispatchContent(kept, { type: 'EXTRACT', budgetTokens, purpose: 'page', targetTitle: title, control: taskControl });
      if (current.type === 'EXTRACTED' && current.payload.structuredData?.rows.some(row => row.title && sameDocumentTitle(row.title, title))) {
        chosenTabId = kept;
        chosenList = current.payload;
      }
    }
    if (chosenTabId === undefined || !chosenList) {
      if (kept !== undefined) {
        await chrome.tabs.remove(kept).catch(() => undefined);
        temporary.delete(kept);
        forgetWorkTab(kept);
      }
      const duplicate = await duplicateWorkTab(sourceTabId);
      if (!duplicate || typeof duplicate.id !== 'number') throw new Error('백그라운드 작업 탭을 만들지 못했습니다.');
      chosenTabId = duplicate.id;
      temporary.add(chosenTabId);
      await keepBackground(chosenTabId, source);
      try {
        chosenList = await waitForDocumentList(chosenTabId, documentTarget(title), budgetTokens, taskControl, targetLocation);
      } catch (listError) {
        if (cancelled.has(control.id)) throw listError;
        // 복제 탭에서 검색 조건이나 세션 상태를 복원하지 못했더라도,
        // 원본 탭 화면에는 요청한 문서가 이미 표시되어 있다.
        // 복제 탭을 닫고 원본 탭에서 직접 열기를 시도한다 (온나라는 새 창 팝업으로 열리므로 원본 목록이 유지된다).
        await chrome.tabs.remove([chosenTabId]).catch(() => undefined);
        temporary.delete(chosenTabId);
        forgetWorkTab(chosenTabId);

        const recheck = await dispatchContent(sourceTabId, { type: 'EXTRACT', budgetTokens, purpose: 'page', targetTitle: title, control: taskControl });
        if (recheck.type === 'EXTRACTED' && recheck.payload.structuredData?.rows.some(row => row.title && sameDocumentTitle(row.title, title))) {
          chosenTabId = sourceTabId;
          chosenList = recheck.payload;
        } else {
          throw listError;
        }
      }
    }
    // 목록을 확보한 작업 탭만 다음 문서에 넘긴다 (원본 탭은 재사용 보관 대상에서 제외).
    const workTabId: number = chosenTabId;
    const list: ExtractedPage = chosenList;
    if (options.keepWorkTab && workTabId !== sourceTabId) keptWorkTabId = workTabId;
    const openFrameId = list.sourceFrameId ?? 0;
    stage = 'open';
    await injectDialogInterceptor(workTabId, openFrameId, true);
    if (workTabId !== sourceTabId) {
      await injectDialogInterceptor(sourceTabId, openFrameId);
    }
    const framesBefore = await frameUrls(workTabId);
    const openedAt = Date.now();
    const opened = await sendToFrame(workTabId, openFrameId, {
      type: 'OPEN_DOCUMENT', title, control: taskControl,
    });
    if (opened.type === 'FAILED') return { type: 'ERROR', error: opened.error };
    if (opened.type !== 'OPENING_DOCUMENT') {
      return { type: 'ERROR', error: { code: 'UNKNOWN', message: '문서 열기 동작을 시작하지 못했습니다.' } };
    }
    observed.target = opened.target;

    stage = 'detail';
    const detailStarted = Date.now();
    const detailDeadline = Math.min(taskControl.deadline, detailStarted + DETAIL_WAIT_MS);
    let preBodyAttachments: ExtractedAttachmentText[] = [];
    const finish = async (detail: ExtractedPage, tabId: number): Promise<SWToPanel> => {
      let payload = { ...detail, url: source.url ?? detail.url, title: detail.title || title };
      if (options.includeAttachments) {
        const extractedAttachments = preBodyAttachments.length
          ? preBodyAttachments
          : await extractAttachmentsInTab(tabId, taskControl, payload);
        payload = withAttachedFileTexts(payload, extractedAttachments, budgetTokens);
      }

      if (onDetail) {
        stage = 'followUp';
        return await onDetail({ tabId, payload, control: taskControl });
      }
      return { type: 'DOCUMENT_READ', requestedTitle: title, payload };
    };
    let stableChars = -1;
    let stableSince = 0;
    let readableSince = 0;
    let readable: { payload: ExtractedPage; tabId: number } | undefined;
    let blockedStreak = 0;
    // undefined: 아직 확인 전, null: 카드에 '본문보기'가 없음, 객체: 눌렀고 본문을 기다리는 중.
    let bodyView: { card: ExtractedPage; tabId: number; at: number; target?: string } | null | undefined;
    while (Date.now() < detailDeadline) {
      assertCurrent(taskControl, '', cancelled.has(control.id));
      await delay(300);
      const tabs = new Map((await chrome.tabs.query({})).flatMap(tab => typeof tab.id === 'number' ? [[tab.id, tab] as const] : []));
      // 새 창(popup window) 팝업은 openerTabId가 비어 있으므로 window.open 이벤트로 기록한 체인을 먼저 본다.
      const children = [
        ...tabsSpawnedBy(workTabId),
        ...[...tabs.values()]
          .filter(tab => !before.has(tab.id!) && (tab.openerTabId === workTabId || (workTabId === sourceTabId && sameOrigin(tab.url, source.url))))
          .map(tab => tab.id!),
      ];
      for (const id of children) {
        if (id === workTabId || temporary.has(id)) continue;
        temporary.add(id);
        workTabs.add(id);
        await keepBackground(id, source);
      }

      // 로더 창이 스스로 닫히는 경우가 있어 살아 있는 가장 최근 팝업을 읽는다.
      const created = [...temporary].filter(id => id !== workTabId && tabs.has(id)).at(-1);
      // 복제 탭은 원본과 같은 브라우징 그룹이라, 같은 이름의 창이 이미 열려 있으면 새 창 대신 그 창이 이동한다.
      // 사용자가 연 창일 수 있으므로 읽기만 하고 닫지 않는다.
      const reused = created === undefined ? await reusedPopup(tabs, before, sourceTabId, source.url, openedAt) : undefined;
      const popup = created ?? reused;
      observed.popup = popup !== undefined;
      if (!observed.popup && !observed.frameChanged) observed.frameChanged = (await frameUrls(workTabId)) !== framesBefore;

      // 온나라 alert/confirm 팝업(과제 미지정 등)이 뜬 경우 대기시간을 소모하지 않고 즉시 실패 처리한다.
      const dialogMsg = (await checkDialogMessage(workTabId, openFrameId, taskControl)) ??
        (workTabId !== sourceTabId ? await checkDialogMessage(sourceTabId, openFrameId, taskControl) : undefined) ??
        (popup ? await checkDialogMessage(popup, 0, taskControl) : undefined);
      if (dialogMsg) {
        return {
          type: 'ERROR',
          error: {
            code: 'UNKNOWN',
            message: `문서 열람 불가: ${dialogMsg.trim()}`,
          },
        };
      }

      // 팝업 차단 등으로 클릭에 아무 반응이 없으면 2분을 기다리지 않는다.
      if (!observed.popup && !observed.frameChanged && Date.now() - detailStarted >= NO_REACTION_MS) break;
      const targetTabId = popup ?? workTabId;
      const preferredFrameId = popup ? 0 : openFrameId;
      const result = await dispatchContent(targetTabId, {
        type: 'EXTRACT',
        budgetTokens,
        purpose: 'document-detail',
        preferredFrameId,
        targetTitle: title,
        control: taskControl,
      });
      if (result.type !== 'EXTRACTED') {
        // 팝업이 권한 없는 주소(전용 뷰어 등)로 열리면 기다려도 읽을 수 없다.
        if (result.type === 'FAILED' && result.error.code === 'HOST_PERMISSION_REQUIRED') return { type: 'ERROR', error: result.error };
        Object.assign(observed, { state: 'failed', error: result.type === 'FAILED' ? result.error.hint ?? result.error.message : result.type });
        continue;
      }
      // 본문이 다른 호스트(전용 뷰어 등) 프레임에 있으면 그 주소 권한 없이는 끝내 읽을 수 없다.
      // 조용히 기다리지 말고 어떤 주소를 허용해야 하는지 바로 알린다. 로딩 중 순간값을 피하려고 두 번 연속 확인한다.
      const blocked = result.payload.blockedFrameUrls ?? [];
      blockedStreak = blocked.length ? blockedStreak + 1 : 0;
      if (blockedStreak >= 2) return { type: 'ERROR', error: blockedFramesError(blocked) };
      if (result.payload.structuredData) { Object.assign(observed, { state: 'list', chars: result.payload.charCount }); continue; }

      // '본문보기'를 누른 뒤에도 카드 화면 그대로면 본문이 아직 뜨지 않은 것이다. 카드를 본문으로 받아들이지 않는다.
      if (bodyView && targetTabId === bodyView.tabId && sameScreenText(result.payload, bodyView.card)) {
        if (Date.now() - bodyView.at >= BODY_VIEW_WAIT_MS) break;
        Object.assign(observed, { state: 'card', chars: result.payload.charCount });
        continue;
      }

      // 상세 화면에 접근 불가/권한 안내 문구 등이 뜬 경우 즉시 실패 처리한다.
      if (result.payload.charCount < 300 && ACCESS_DENIED_PATTERN.test(result.payload.text)) {
        return {
          type: 'ERROR',
          error: {
            code: 'UNKNOWN',
            message: `문서 열람 불가: ${result.payload.text.trim().replace(/\s+/g, ' ')}`,
          },
        };
      }

      if (result.payload.charCount < 120) { Object.assign(observed, { state: 'short', chars: result.payload.charCount }); continue; }
      // 재사용된 창은 이전 문서가 남아 있을 수 있어 제목이 보일 때만 받아들인다.
      const preferred = popup === undefined ? result.payload.sourceFrameId === openFrameId : popup === created;
      const mentionsTitle = compactText(`${result.payload.title} ${result.payload.text}`).includes(compactText(title));
      if (!preferred && !mentionsTitle) { Object.assign(observed, { state: 'mismatch', chars: result.payload.charCount }); continue; }
      // 본문 iframe은 제목 프레임보다 늦게 채워진다. 글자 수가 잠시 변하지 않을 때까지 기다리되,
      // 시계·남은 시간처럼 계속 바뀌는 화면 때문에 끝없이 기다리지 않도록 일정 시간이 지나면 읽은 내용으로 진행한다.
      const now = Date.now();
      readable = { payload: result.payload, tabId: targetTabId };
      readableSince ||= now;
      if (stableChars !== result.payload.charCount) { stableChars = result.payload.charCount; stableSince = now; }
      if (now - stableSince < DETAIL_STABLE_MS && now - readableSince < DETAIL_SETTLE_LIMIT_MS) continue;
      // 클라우드 온나라는 여기까지가 문서카드다. '본문보기'가 있으면 눌러 본문까지 따라간다.
      // 첨부 받기 등 후속 작업은 붙임 목록이 있는 카드 화면에서 하므로 건드리지 않는다.
      if (bodyView === undefined && !onDetail) {
        if (options.includeAttachments && !preBodyAttachments.length) {
          preBodyAttachments = await extractAttachmentsInTab(targetTabId, taskControl, result.payload);
        }
        const target = await openBodyView(targetTabId, taskControl);
        bodyView = target === undefined ? null : { card: result.payload, tabId: targetTabId, at: Date.now(), ...(target ? { target } : {}) };
        if (bodyView) {
          readable = undefined;
          stableChars = -1;
          readableSince = 0;
          continue;
        }
      }
      return await finish(bodyView ? withDocumentCard(result.payload, bodyView.card, budgetTokens) : result.payload, targetTabId);
    }

    if (readable) return await finish(bodyView ? withDocumentCard(readable.payload, bodyView.card, budgetTokens) : readable.payload, readable.tabId);

    keptWorkTabId = undefined;
    if (bodyView) {
      return { type: 'ERROR', error: {
        code: 'UNKNOWN',
        message: `문서카드의 '본문보기'를 눌렀지만 본문을 읽지 못했습니다: ${title}`,
        hint: `누른 요소: ${bodyView.target ?? '확인 불가'}, 마지막 화면 상태: ${observed.state}(${observed.chars}자)${observed.error ? `, ${observed.error}` : ''}. `
          + '본문이 한글 뷰어 등 글자를 읽을 수 없는 방식으로 표시되거나 팝업이 차단됐을 수 있습니다. 문서의 본문보기 창을 직접 띄운 뒤 다시 요청해 보세요.',
      } };
    }
    return { type: 'ERROR', error: readTimeoutError(stage, observed) };
  } catch (error) {
    keptWorkTabId = undefined;
    if (cancelled.has(control.id)) return { type: 'ERROR', error: { code: 'ABORTED', message: '문서 읽기를 중단했습니다.' } };
    if (error instanceof ReadFailure) return { type: 'ERROR', error: error.appError };
    // 마감이 루프 조건 검사와 프레임 추출 사이에 지나면 assertCurrent가 던진다.
    // 원문 그대로면 어느 단계에서 왜 멈췄는지 알 수 없으므로 단계별 시간 초과로 바꾼다.
    if (Date.now() >= taskControl.deadline) return { type: 'ERROR', error: readTimeoutError(stage, observed) };
    return { type: 'ERROR', error: { code: 'UNKNOWN', message: `문서 화면 읽기에 실패했습니다 (${STAGE_LABEL[stage]}). ${String(error)}`, hint: '복제한 탭에서 문서 목록과 상세 본문이 표시되는지 확인하세요.' } };
  } finally {
    // 원본 탭은 절대 닫히지 않도록 temporary에서 제외한다.
    temporary.delete(sourceTabId);
    for (const root of [...temporary]) for (const id of tabsSpawnedBy(root)) temporary.add(id);
    temporary.delete(sourceTabId);
    // 다음 문서에 재사용할 작업 탭은 남기고, 이 문서의 팝업만 닫는다.
    if (keptWorkTabId !== undefined && keptWorkTabId !== sourceTabId && !cancelled.has(control.id) && await chrome.tabs.get(keptWorkTabId).then(() => true, () => false)) {
      temporary.delete(keptWorkTabId);
      await saveKeptWorkTab(sourceTabId, keptWorkTabId, source.url);
    } else {
      await clearKeptWorkTab(sourceTabId);
    }
    if (temporary.size) {
      await chrome.tabs.remove([...temporary])
        .catch(() => Promise.all([...temporary].map(id => chrome.tabs.remove(id).catch(() => undefined))));
    }
    for (const id of temporary) forgetWorkTab(id);
  }
}

type DetailTarget = { tabId: number; payload: ExtractedPage; control: RequestControl };

/* ── 여러 문서 처리 중 작업 탭 재사용 ─────────────────────── */

// 문서 요약 사이에 CPU 생성이 몇 분씩 걸려 서비스 워커가 내려갈 수 있다. 메모리 대신 세션 저장소에 둔다.
const keptKey = (sourceTabId: number) => `saide.keptWorkTab.${sourceTabId}`;
type KeptWorkTab = { workTabId: number; origin: string };

function originOf(url: string | undefined): string {
  try { return new URL(url ?? '').origin; } catch { return ''; }
}

async function takeKeptWorkTab(sourceTabId: number, sourceUrl: string | undefined): Promise<number | undefined> {
  try {
    const key = keptKey(sourceTabId);
    const kept = (await chrome.storage.session.get(key))[key] as KeptWorkTab | undefined;
    if (!kept) return undefined;
    await chrome.storage.session.remove(key);
    const tab = await chrome.tabs.get(kept.workTabId).catch(() => null);
    if (!tab || kept.origin !== originOf(sourceUrl) || originOf(tab.url) !== kept.origin) {
      if (tab) await chrome.tabs.remove(kept.workTabId).catch(() => undefined);
      return undefined;
    }
    return kept.workTabId;
  } catch {
    return undefined;
  }
}

async function saveKeptWorkTab(sourceTabId: number, workTabId: number, sourceUrl: string | undefined): Promise<void> {
  try {
    await chrome.storage.session.set({ [keptKey(sourceTabId)]: { workTabId, origin: originOf(sourceUrl) } satisfies KeptWorkTab });
  } catch {
    // 저장할 수 없으면 재사용하지 않고 바로 닫는다.
    await chrome.tabs.remove(workTabId).catch(() => undefined);
    forgetWorkTab(workTabId);
  }
}

async function clearKeptWorkTab(sourceTabId: number): Promise<void> {
  try { await chrome.storage.session.remove(keptKey(sourceTabId)); } catch { /* 저장소 없음 */ }
}

/** 여러 문서 처리가 끝나면 남겨 둔 작업 탭을 닫는다. */
export async function releaseKeptWorkTab(sourceTabId: number): Promise<void> {
  const workTabId = await takeKeptWorkTab(sourceTabId, (await chrome.tabs.get(sourceTabId).catch(() => null))?.url);
  if (workTabId === undefined) return;
  await chrome.tabs.remove(workTabId).catch(() => undefined);
  forgetWorkTab(workTabId);
}

/* ── 공유/공람 목록 수집 (N1) ───────────────────────── */

/**
 * 목록 프레임을 찾을 때만 쓰는 예산.
 *
 * ★ 본문을 쓰려는 것이 아니라 "어느 프레임에 표가 있는가"만 가리므로 작게 둔다.
 *   구조화된 목록은 예산과 무관하게 행·열로 추출된다.
 */
const LOCATE_BUDGET_TOKENS = 1000;

/** `읽기처리`를 누른 뒤 목록이 결과를 보일 때까지 기다리는 한도. */
const MARK_READ_WAIT_MS = 12_000;
/** 한 번에 목록 프레임 하나와 알림 글만 읽으므로 짧게 돈다. */
const MARK_READ_POLL_MS = 400;
/** 완료 알림이 뜨지 않는 판본에서 처음 서버 목록에 묻기까지 기다리는 시간. 알림이 뜨면 바로 묻는다. */
const MARK_READ_FIRST_SERVER_CHECK_MS = 1_500;
/** 화면 목록이 스스로 다시 그려지지 않을 때, 서버 목록으로 결과를 다시 묻는 간격. */
const MARK_READ_SERVER_CHECK_MS = 3_000;

/**
 * 받은문서 목록에서 문서들을 체크하고 `읽기처리`를 눌러 열람으로 바꾼다.
 *
 * ★ 사용자가 보고 있는 목록 탭에서 그대로 한다. 온나라의 `읽기처리`는 목록 화면의 체크 상태를
 *   읽어 처리하므로, 복제 탭에 목록을 복원하는 위험을 질 이유가 없다.
 *
 * ★ **결과는 목록을 다시 읽어 코드가 확인한다.** 버튼을 눌렀다는 것만으로 열람이 됐다고 말하지
 *   않는다. 미열람 목록에서 행이 빠졌거나 열람 칸이 바뀐 문서만 `marked`에 넣는다.
 *
 * ★ 화면 목록만 보지 않는다. 온나라는 `읽기처리` 뒤 목록을 다시 그리지 않거나, 열람 칸 없이
 *   그리는 판본이 있어 화면만으로는 끝내 확인하지 못했다. 브리핑이 "미열람"이라고 읽은 바로 그
 *   **저장된 조회 요청**으로 서버 목록을 다시 받아 같은 기준으로 대조한다.
 *
 * ★ 페이지 스크립트를 부르는 모든 걸음에 제한 시간을 둔다. 페이지에 확인창이 떠 프레임이
 *   멈추면 `executeScript`가 돌아오지 않고, 그 한 건이 작업 잠금을 쥔 채 남는다.
 */
export async function markDocumentsRead(tabId: number, titles: string[], control: RequestControl, restored = false): Promise<SWToPanel> {
  const taskControl: RequestControl = { ...control, expectedUrl: undefined };
  const uniqueTitles = [...new Set(titles)];
  const saved = await loadInboxLocation();
  const serverTab = saved ? (await findOnnaraTab(tabId, saved.origin))?.id : undefined;
  const found = await dispatchContent(tabId, { type: 'EXTRACT', budgetTokens: LOCATE_BUDGET_TOKENS, purpose: 'page', targetTitle: uniqueTitles[0], control: taskControl });
  if (found.type === 'FAILED') return { type: 'ERROR', error: found.error };
  // 현재 화면에서 이미 열람(read) 상태인 문서는 온나라 버튼을 다시 누를 필요 없이 바로 완료로 본다.
  const pageRows = found.type === 'EXTRACTED' ? found.payload.structuredData?.rows : undefined;
  const alreadyRead: string[] = [];
  const onPageTitles: string[] = [];
  const offPageTitles: string[] = [];
  if (pageRows) {
    for (const title of uniqueTitles) {
      const row = pageRows.find(r => r.title && sameDocumentTitle(r.title, title));
      if (!row) offPageTitles.push(title);
      else if (documentReadState(row) === 'read') alreadyRead.push(title);
      else onPageTitles.push(title);
    }
    if (alreadyRead.length === uniqueTitles.length) {
      return { type: 'DOCUMENTS_MARKED_READ', marked: alreadyRead, unconfirmed: [], missing: [], dialogs: [] };
    }
  } else {
    offPageTitles.push(...uniqueTitles);
  }

  const canHandleOffPage = !restored && Boolean(saved) && serverTab !== undefined;

  // 브리핑은 서버 목록의 모든 페이지를 읽는다. 현재 화면 페이지에 없는 문서들은
  // 원본 화면을 바꾸지 않고 작업 탭에 해당 페이지를 복원해 같은 버튼을 누른다.
  if (!onPageTitles.length && offPageTitles.length > 0 && canHandleOffPage) {
    const off = await markOffPageDocuments(serverTab!, saved!, offPageTitles, control);
    if (off.type === 'DOCUMENTS_MARKED_READ') {
      return { ...off, marked: [...alreadyRead, ...off.marked] };
    }
    if (off.type === 'ERROR' && alreadyRead.length > 0) {
      return { type: 'DOCUMENTS_MARKED_READ', marked: alreadyRead, unconfirmed: offPageTitles, missing: [], dialogs: [off.error.message] };
    }
    return off;
  }
  if (found.type !== 'EXTRACTED' || !found.payload.structuredData) {
    return { type: 'ERROR', error: {
      code: 'UNKNOWN',
      message: '현재 화면에서 받은문서 목록을 찾지 못했습니다.',
      hint: '온나라 공유/공람 > 받은문서 목록이 화면에 보이는 탭에서 다시 시도하세요.',
    } };
  }
  const frameId = found.payload.sourceFrameId ?? 0;
  const remainingTitles = canHandleOffPage && onPageTitles.length > 0
    ? onPageTitles
    : [...onPageTitles, ...offPageTitles];

  const prepared = await sendToFrame(tabId, frameId, { type: 'PREPARE_MARK_READ', titles: remainingTitles, control: taskControl });
  if (prepared.type === 'FAILED') return { type: 'ERROR', error: prepared.error };
  if (prepared.type !== 'MARK_READ_PREPARED') return { type: 'ERROR', error: { code: 'UNKNOWN', message: '읽기처리할 문서를 체크하지 못했습니다.' } };

  let buttonFrameId = frameId;
  if (!prepared.buttonMarked) {
    const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
    const byId = new Map(frames?.map(frame => [frame.frameId, frame]) ?? []);
    let parentId = byId.get(frameId)?.parentFrameId ?? -1;
    let buttonFound = false;
    while (parentId >= 0) {
      const response = await sendToFrame(tabId, parentId, { type: 'MARK_READ_BUTTON', control: taskControl });
      if (response.type === 'READ_BUTTON_MARKED' && response.marked) {
        buttonFrameId = parentId;
        buttonFound = true;
        break;
      }
      parentId = byId.get(parentId)?.parentFrameId ?? -1;
    }
    if (!buttonFound) return { type: 'ERROR', error: {
      code: 'UNKNOWN', message: "'읽기처리' 버튼을 찾지 못했습니다.",
      hint: '온나라 공유/공람 > 받은문서 목록과 우측 상단의 읽기처리 버튼이 보이는 상태에서 다시 시도하세요.',
    } };
  }

  let clicked = false;
  try {
    const [result] = await frameTimeout(chrome.scripting.executeScript({
      target: { tabId, frameIds: [buttonFrameId] }, world: 'MAIN',
      func: clickMarkedReadButton, args: [READ_BUTTON_MARK, READ_DIALOG_ATTR],
    }), taskControl);
    clicked = Boolean((result?.result as { clicked?: boolean } | undefined)?.clicked);
  } catch (error) {
    const appError = accessError(error);
    if (appError.code === 'HOST_PERMISSION_REQUIRED') return { type: 'ERROR', error: appError };
    // 버튼은 눌렸는데 페이지의 창이 프레임을 붙잡아 돌아오지 못한 경우다. 눌렸는지는 아래에서
    // 목록으로 확인한다 — 여기서 실패로 끝내면 실제로 처리된 문서를 미열람이라고 말하게 된다.
    clicked = true;
  }
  if (!clicked) return { type: 'ERROR', error: { code: 'UNKNOWN', message: "'읽기처리' 버튼을 누르지 못했습니다. 목록 화면이 바뀌었을 수 있습니다." } };

  const pending = new Set(prepared.checked);
  const marked: string[] = [];
  let dialogs: string[] = [];
  const serverStillUnread = new Set<string>();
  /**
   * 판정할 수 없던 문서는 `pending`에 남긴다. 열람 칸이 없는 목록이면 행이 남아 있어도 열람인지 알 수 없다.
   *
   * ★ 서버 목록에서 찾은 행이 미열람이면 그것은 서버의 말이다 — 목록을 끝까지 읽지 않았어도 미열람이다.
   *   화면 행은 다시 그려지지 않은 옛 행일 수 있으므로 그렇게 보지 않는다.
   */
  const settle = (rows: StructuredDocumentList['rows'], from: 'screen' | 'server', complete: boolean) => {
    for (const title of [...pending]) {
      const row = rows.find(item => item.title && sameDocumentTitle(item.title, title));
      if (from === 'server' && row && documentReadState(row) === 'unread') serverStillUnread.add(title);
      // 미열람 목록에서 빠졌거나, 열람 여부가 명시적으로 열람으로 바뀌었다.
      // 일반 처리 상태('담당확인' 등)는 documentReadState가 열람으로 보지 않는다.
      // 행이 없다는 것은 목록 전체를 읽었을 때만 근거가 된다 — 화면 목록은 한 페이지뿐이다.
      if (row ? documentReadState(row) === 'read' : complete) {
        pending.delete(title);
        marked.push(title);
      }
    }
  };
  const canAskServer = Boolean(saved) && serverTab !== undefined;
  /**
   * 저장된 조회 요청으로 서버 목록을 다시 받아 대조한다.
   *
   * ★ 남은 문서의 행을 모두 찾으면 나머지 페이지는 받지 않는다. 행의 열람 칸이 곧 답이다.
   *   행이 없다는 것을 근거로 삼으려면 끝까지 읽어야 하므로 그때는 전부 받는다.
   */
  const askServer = async (): Promise<boolean> => {
    if (!saved || serverTab === undefined) return false;
    const server = await scanInboxList(serverTab, saved, taskControl, rows =>
      [...pending].every(title => rows.some(row => row.title && sameDocumentTitle(row.title, title))))
      .catch(() => null);
    if (!server) return false;
    // 앞서 미열람이라던 말은 서버가 처리하기 전에 들은 것일 수 있다. 가장 최근의 답만 남긴다.
    serverStillUnread.clear();
    settle(server.list.rows, 'server', server.complete);
    return true;
  };
  const succeeded = () => !dialogs.some(message => READ_FAILURE_PATTERN.test(message)) &&
    dialogs.some(message => READ_SUCCESS_PATTERN.test(message));

  const clickedAt = Date.now();
  const until = Math.min(clickedAt + MARK_READ_WAIT_MS, taskControl.deadline - 2000);
  let serverCheckedAt = 0;
  let askedAfterSuccess = false;
  while (pending.size && Date.now() < until && !cancelled.has(control.id)) {
    await delay(MARK_READ_POLL_MS);
    // 알림 글과 화면 목록은 서로 기다릴 이유가 없다. 화면은 목록 프레임 하나만 다시 읽는다 —
    // 모든 프레임을 읽는 추출은 한 번에 수백 ms~수 초가 들고, 느린 프레임 하나가 전체를 붙잡는다.
    const [nextDialogs, list] = await Promise.all([
      frameDialogs(tabId, buttonFrameId, dialogs, taskControl),
      sendToFrame(tabId, frameId, { type: 'EXTRACT', budgetTokens: LOCATE_BUDGET_TOKENS, purpose: 'page', control: taskControl }),
    ]);
    dialogs = nextDialogs;
    if (dialogs.some(message => READ_FAILURE_PATTERN.test(message))) break;
    const rows = list.type === 'EXTRACTED' ? list.payload.structuredData?.rows : undefined;
    if (rows) settle(rows, 'screen', false);
    if (!pending.size) break;
    // 온나라가 완료를 알렸는데 서버에 물을 길이 없으면, 더 기다려도 나올 근거가 없다.
    // 아래의 완료 알림 판정으로 바로 넘어간다(기다린 뒤에 하던 판정과 같다).
    if (succeeded() && !canAskServer) break;
    // 완료 알림은 서버 응답 뒤에 뜬다. 그 순간 바로 서버 목록에 묻고, 알림이 없는 판본이면
    // 조금 기다렸다가 묻는다. 서버 목록은 여러 페이지일 수 있어 매번 묻지는 않는다.
    const due = serverCheckedAt
      ? Date.now() - serverCheckedAt >= MARK_READ_SERVER_CHECK_MS
      : Date.now() - clickedAt >= MARK_READ_FIRST_SERVER_CHECK_MS;
    const justSucceeded = succeeded() && !askedAfterSuccess;
    if (due || justSucceeded) {
      askedAfterSuccess ||= succeeded();
      serverCheckedAt = Date.now();
      await askServer();
    }
  }
  // 마지막으로 한 번 더 서버 목록에 묻는다. 버튼을 누른 뒤 서버가 늦게 처리하는 경우가 있다.
  if (pending.size && canAskServer && !cancelled.has(control.id) && Date.now() < taskControl.deadline - 1000) {
    await askServer();
  }
  // 목록이 스스로 다시 그려지지 않는 판본이 있다. 온나라가 완료를 알렸다면 그 말을 믿는다.
  if (pending.size && succeeded()) {
    for (const title of [...pending]) {
      if (serverStillUnread.has(title)) continue;
      marked.push(title);
      pending.delete(title);
    }
  }
  const baseMarked = [...alreadyRead, ...marked];
  const baseUnconfirmed = [...pending];
  const baseMissing = [...prepared.missing];

  // 현재 페이지 문서를 마친 뒤 다른 페이지에 있는 나머지 문서도 이어서 처리한다.
  if (canHandleOffPage && offPageTitles.length > 0) {
    const failedDialog = dialogs.some(message => READ_FAILURE_PATTERN.test(message));
    if (failedDialog || cancelled.has(control.id) || Date.now() >= taskControl.deadline - 2000) {
      return { type: 'DOCUMENTS_MARKED_READ', marked: baseMarked, unconfirmed: [...baseUnconfirmed, ...offPageTitles], missing: baseMissing, dialogs };
    }
    const off = await markOffPageDocuments(serverTab!, saved!, offPageTitles, control);
    if (off.type === 'DOCUMENTS_MARKED_READ') {
      return {
        type: 'DOCUMENTS_MARKED_READ',
        marked: [...baseMarked, ...off.marked],
        unconfirmed: [...baseUnconfirmed, ...off.unconfirmed],
        missing: [...baseMissing, ...off.missing],
        dialogs: [...new Set([...dialogs, ...off.dialogs])],
      };
    }
    if (off.type === 'ERROR') {
      if (baseMarked.length > 0) {
        return {
          type: 'DOCUMENTS_MARKED_READ',
          marked: baseMarked,
          unconfirmed: [...baseUnconfirmed, ...offPageTitles],
          missing: baseMissing,
          dialogs: [...new Set([...dialogs, off.error.message])],
        };
      }
      return off;
    }
  }
  return { type: 'DOCUMENTS_MARKED_READ', marked: baseMarked, unconfirmed: baseUnconfirmed, missing: baseMissing, dialogs };
}

async function frameDialogs(tabId: number, frameId: number, previous: string[], control: RequestControl): Promise<string[]> {
  try {
    const [result] = await frameTimeout(chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] }, world: 'MAIN', func: readMarkReadDialogs, args: [READ_DIALOG_ATTR],
    }), control);
    const messages = (result?.result as string[] | undefined) ?? [];
    // 목록 프레임이 다시 그려지면 기록이 사라진다. 앞서 모은 글을 잃지 않는다.
    return [...new Set([...previous, ...messages.filter(Boolean)])];
  } catch {
    return previous;
  }
}

/** 화면에 없는 카드들은 저장된 조회 조건에서 페이지별로 찾아 작업 탭에 복원해 일괄 읽기처리한다. */
async function markOffPageDocuments(
  sourceTabId: number,
  saved: NonNullable<Awaited<ReturnType<typeof loadInboxLocation>>>,
  titles: string[],
  control: RequestControl,
): Promise<SWToPanel> {
  const taskControl: RequestControl = { ...control, expectedUrl: undefined };
  let workTabId: number | undefined;
  const marked: string[] = [];
  const unconfirmed: string[] = [];
  const missing: string[] = [];
  const dialogs: string[] = [];
  const remaining = new Set(titles);
  try {
    // 미열람 목록에서 문서를 읽기처리하면 뒤 페이지가 당겨질 수 있으므로 매 페이지 처리 후 첫 페이지부터 다시 찾는다.
    let guard = 0;
    while (remaining.size > 0 && guard++ < 50) {
      let location: DocumentListLocation | null = firstInboxPage(saved.location);
      const visited = new Set<string>();
      let targetLocation: DocumentListLocation | null = null;
      let pageTargets: string[] = [];
      while (location && remaining.size > 0) {
        assertCurrent(taskControl, '', cancelled.has(control.id));
        const key = JSON.stringify(location);
        if (visited.has(key)) throw new Error('목록 페이지가 반복되어 문서를 찾지 못했습니다.');
        visited.add(key);
        const response = await sendToFrame(sourceTabId, 0, { type: 'FETCH_INBOX_PAGE', location, control: taskControl });
        if (response.type === 'FAILED') throw new InboxPageError(response.error);
        if (response.type !== 'INBOX_PAGE') throw new Error('받은문서 목록을 다시 조회하지 못했습니다.');
        const unreadHere: string[] = [];
        for (const title of [...remaining]) {
          const row = response.list.rows.find(item => item.title && sameDocumentTitle(item.title, title));
          if (!row) continue;
          if (documentReadState(row) === 'read') {
            remaining.delete(title);
            marked.push(title);
          } else {
            unreadHere.push(title);
          }
        }
        if (unreadHere.length > 0) {
          targetLocation = location;
          pageTargets = unreadHere;
          break;
        }
        location = response.next;
      }

      if (!targetLocation) {
        // 저장된 받은문서 목록(미열람 목록) 전체를 확인했으나 해당 문서를 찾지 못한 경우:
        // 사용자가 온나라 메인 화면에서 직접 읽었거나 '읽기처리'를 눌러 이미 '열람' 상태가 됨으로써
        // 미열람 목록에서 제외된 것이다(settle 함수의 complete 판정과 동일).
        for (const title of remaining) marked.push(title);
        remaining.clear();
        break;
      }

      if (workTabId === undefined) {
        const source = await chrome.tabs.get(sourceTabId);
        const work = await duplicateWorkTab(sourceTabId);
        workTabId = work.id;
        if (workTabId === undefined) throw new Error('받은문서 작업 탭을 만들지 못했습니다.');
        await keepBackground(workTabId, source);
      }

      await waitForDocumentList(workTabId, documentTarget(pageTargets[0]!), LOCATE_BUDGET_TOKENS, taskControl, targetLocation);
      const result = await markDocumentsRead(workTabId, pageTargets, control, true);
      if (result.type === 'ERROR') {
        if (marked.length > 0) {
          unconfirmed.push(...remaining);
          dialogs.push(result.error.message);
          remaining.clear();
          break;
        }
        return result;
      }
      if (result.type !== 'DOCUMENTS_MARKED_READ') {
        for (const title of pageTargets) {
          unconfirmed.push(title);
          remaining.delete(title);
        }
        continue;
      }
      const settled = new Set<string>();
      for (const title of result.marked) { marked.push(title); settled.add(title); remaining.delete(title); }
      for (const title of result.unconfirmed) { unconfirmed.push(title); settled.add(title); remaining.delete(title); }
      for (const title of result.missing) { missing.push(title); settled.add(title); remaining.delete(title); }
      for (const title of pageTargets) {
        if (!settled.has(title)) unconfirmed.push(title);
        remaining.delete(title);
      }
      dialogs.push(...result.dialogs);
      if (result.dialogs.some(message => READ_FAILURE_PATTERN.test(message))) {
        unconfirmed.push(...remaining);
        remaining.clear();
        break;
      }
    }
    if (remaining.size > 0) unconfirmed.push(...remaining);
    return { type: 'DOCUMENTS_MARKED_READ', marked, unconfirmed, missing, dialogs: [...new Set(dialogs)] };
  } catch (error) {
    if (marked.length > 0) {
      const msg = error instanceof InboxPageError ? error.appError.message
        : error instanceof ReadFailure ? error.appError.message
        : (error instanceof Error ? error.message : String(error));
      return {
        type: 'DOCUMENTS_MARKED_READ',
        marked,
        unconfirmed: [...unconfirmed, ...remaining],
        missing,
        dialogs: [...new Set([...dialogs, msg])],
      };
    }
    if (error instanceof InboxPageError) return { type: 'ERROR', error: error.appError };
    if (error instanceof ReadFailure) return { type: 'ERROR', error: error.appError };
    return { type: 'ERROR', error: { code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) } };
  } finally {
    if (workTabId !== undefined) {
      await chrome.tabs.remove(workTabId).catch(() => undefined);
      forgetWorkTab(workTabId);
    }
  }
}

/**
 * 저장해 둔 조회 요청으로 받은문서 목록을 첫 페이지부터 끝까지 받는다. 화면은 건드리지 않는다.
 *
 * ★ 브리핑([collectInbox])과 읽기처리 확인([markDocumentsRead])이 **같은 목록**을 본다.
 *   서로 다른 곳을 보면, 브리핑이 미열람이라 한 문서를 읽기처리 쪽은 끝내 확인하지 못한다.
 */
async function readInboxList(
  sourceTabId: number,
  saved: NonNullable<Awaited<ReturnType<typeof loadInboxLocation>>>,
  control: RequestControl,
): Promise<StructuredDocumentList> {
  return (await scanInboxList(sourceTabId, saved, control)).list;
}

/**
 * [readInboxList]와 같되, `stopWhen`이 참이 되면 남은 페이지를 받지 않고 멈춘다.
 *
 * ★ 멈췄으면 `complete`가 거짓이다. 그 목록에 행이 없다는 것은 아무 근거도 되지 않는다.
 */
async function scanInboxList(
  sourceTabId: number,
  saved: NonNullable<Awaited<ReturnType<typeof loadInboxLocation>>>,
  control: RequestControl,
  stopWhen?: (rows: StructuredDocumentList['rows']) => boolean,
): Promise<{ list: StructuredDocumentList; complete: boolean }> {
  let location: DocumentListLocation | null = firstInboxPage(saved.location);
  let list: StructuredDocumentList | undefined;
  const requests = new Set<string>();
  const pages = new Set<string>();
  while (location) {
    assertCurrent(control, '', cancelled.has(control.id));
    const key = JSON.stringify(location);
    if (requests.has(key)) throw new Error('같은 목록 페이지가 반복되어 전체 수집을 중단했습니다.');
    requests.add(key);
    const page: ContentToSW = await sendToFrame(sourceTabId, 0, { type: 'FETCH_INBOX_PAGE', location, control });
    if (page.type === 'FAILED') throw new InboxPageError(page.error);
    if (page.type !== 'INBOX_PAGE') throw new Error('공유/공람 목록 조회 응답을 확인할 수 없습니다.');
    const fingerprint = JSON.stringify(page.list.rows);
    if (page.list.rows.length && pages.has(fingerprint)) throw new Error('페이지를 바꿔도 같은 문서 목록이 반환되어 전체 수집을 중단했습니다.');
    pages.add(fingerprint);
    list ??= { ...page.list, listName: saved.listName, rows: [] };
    list.rows.push(...page.list.rows);
    location = page.next;
    if (location && stopWhen?.(list.rows)) return { list, complete: false };
  }
  if (!list) throw new Error('공유/공람 목록을 읽지 못했습니다.');
  return { list, complete: true };
}

/** 목록 프레임이 돌려준 오류를 그대로 전한다(권한 안내 등 해결 버튼이 달린 오류다). */
class InboxPageError extends Error {
  constructor(readonly appError: AppError) { super(appError.message); }
}

/** 목록 대신 로그인 화면이 왔는가. 세션이 끊긴 것과 화면을 못 읽은 것은 사용자가 할 일이 다르다. */
export function looksLikeLogin(text: string): boolean {
  return /로그인|인증서|세션이\s*만료|다시\s*로그인|sign\s*in|gpki/i.test(text.slice(0, 2000));
}

/**
 * 지정해 둔 받은문서 목록을 읽어 온다.
 *
 * ★ **본문을 열지 않는다.** 목록 표만 읽는다 — 그것이 열람 상태를 미열람으로 두는 유일한 방법이다.
 * ★ 로그인된 출처에서 저장한 조회 요청을 재전송하므로 현재 화면과 프레임 구조에 의존하지 않는다.
 *   첫 페이지부터 마지막 페이지까지 읽고, 전부 성공했을 때만 브리핑에 넘긴다.
 */
export async function collectInbox(
  hintTabId: number | undefined,
  _budgetTokens: number,
  control: RequestControl,
): Promise<SWToPanel> {
  const saved = await loadInboxLocation();
  if (!saved) {
    return { type: 'ERROR', error: {
      code: 'UNKNOWN',
      message: '브리핑할 화면이 지정되지 않았습니다.',
      hint: '온나라 공유/공람 > 받은문서 목록을 연 뒤 공유/공람 탭에서 "이 화면을 브리핑 대상으로 지정"을 누르세요.',
    } };
  }

  const source = await findOnnaraTab(hintTabId, saved.origin);
  if (!source || typeof source.id !== 'number') {
    return { type: 'ERROR', error: {
      code: 'UNKNOWN',
      message: '온나라 탭이 열려 있지 않습니다.',
      hint: `${saved.origin} 에 로그인한 탭을 연 뒤 다시 확인하세요. 확장은 브라우저가 열려 있고 온나라 세션이 살아 있을 때만 목록을 읽을 수 있습니다.`,
    } };
  }

  const taskControl = { ...control, expectedUrl: undefined };
  try {
    const list = await readInboxList(source.id, saved, taskControl);
    // 열람 정책은 기존처럼 실제 목록을 보고 있는 경우에만 허용한다.
    // 이 확인이 실패해도 백그라운드 목록 수집 결과는 그대로 사용할 수 있다.
    if (hintTabId === source.id && (await loadSettings()).briefingReadPolicy === 'mark-read') {
      const current = await dispatchContent(source.id, { type: 'EXTRACT', budgetTokens: LOCATE_BUDGET_TOKENS, purpose: 'page', control: taskControl });
      if (current.type === 'EXTRACTED' && isReceivedDocumentList(current.payload.structuredData)) {
        return { type: 'INBOX_COLLECTED', list, via: 'active-tab' };
      }
    }
    return { type: 'INBOX_COLLECTED', list, via: 'background-request' };
  } catch (error) {
    if (error instanceof InboxPageError) return { type: 'ERROR', error: error.appError };
    return { type: 'ERROR', error: { code: 'UNKNOWN', message: error instanceof Error ? error.message : String(error) } };
  }
}

/* ── 문서등록대장 상세검색 (`/검색`) ───────────────────── */

const SEARCH_RESULT_WAIT_MS = 22_000;
const SEARCH_IMAGE_WAIT_MS = 45_000;
const SEARCH_SETTLE_MS = 600;
const SEARCH_NO_TRIGGER_LIMIT_MS = 6_000;
const SEARCH_MAX_PAGES = 5;

function toSearchResultRows(
  rows: StructuredDocumentList['rows'],
  pageNumber: number,
  startIndex: number,
): SearchResultRow[] {
  return rows.flatMap((row, idx) => {
    const title = row.title?.trim();
    if (!title) return [];
    const rowNumber = row.rowNumber?.trim() || row.documentNumber?.trim() || String(startIndex + idx + 1);
    const id = row.sourceDocId?.trim() || `${rowNumber}_${row.reportDate ?? ''}_${title.slice(0, 40)}`;
    const hasAttachment = Boolean(row.attachment && !/^(?:0|n|no|없음|-)$/i.test(row.attachment.trim()));
    return [{
      id,
      rowNumber,
      reportDate: row.reportDate?.trim() ?? '',
      title,
      sender: row.sender?.trim() || row.department?.trim() || '',
      status: row.status?.trim() ?? '',
      ...(row.reporter?.trim() ? { reporter: row.reporter.trim() } : {}),
      ...(hasAttachment ? { hasAttachment: true } : {}),
      pageNumber,
    }];
  });
}

const SEARCH_MENU_NAV_WAIT_MS = 14_000;

/** 탭의 모든 프레임 중 문서등록대장(상세검색 UI 보유 또는 문서등록대장 제목)을 찾는다. */
async function probeLedgerInTab(
  tabId: number,
  control: RequestControl,
): Promise<{ frameId: number; listName: string; hasAdvancedSearch: boolean } | null> {
  const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
  const frameIds = [...new Set([0, ...(frames ?? []).map(f => f.frameId)])];

  for (const frameId of frameIds) {
    const probed = await sendToFrame(tabId, frameId, { type: 'PROBE_LEDGER_SCREEN', control }, 3000);
    if (probed.type === 'LEDGER_SCREEN_PROBED' && probed.hasAdvancedSearch) {
      return {
        frameId,
        listName: probed.listName || '문서등록대장',
        hasAdvancedSearch: true,
      };
    }
  }
  const current = await dispatchContent(tabId, {
    type: 'EXTRACT',
    budgetTokens: LOCATE_BUDGET_TOKENS,
    purpose: 'page',
    control,
  });
  if (current.type === 'EXTRACTED' && current.payload.structuredData && isDocumentLedgerList(current.payload.structuredData)) {
    return {
      frameId: current.payload.sourceFrameId ?? 0,
      listName: current.payload.structuredData.listName || '문서등록대장',
      hasAdvancedSearch: false,
    };
  }
  return null;
}

/** 탭의 모든 프레임에서 지정한 단계의 온나라 메뉴 항목을 찾아 MAIN world에서 클릭한다(MV3 CSP 차단 방지). */
async function clickLedgerMenuInTab(
  tabId: number,
  phase: 'ledger' | 'group' | 'approval',
  control: RequestControl,
): Promise<boolean> {
  const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
  const frameIds = [...new Set([0, ...(frames ?? []).map(f => f.frameId)])];
  for (const frameId of frameIds) {
    const reply = await sendToFrame(tabId, frameId, { type: 'CLICK_LEDGER_MENU', phase, control }, 3000);
    if (reply.type === 'LEDGER_MENU_CLICKED' && reply.clicked) {
      try {
        const [res] = await frameTimeout(chrome.scripting.executeScript({
          target: { tabId, frameIds: [frameId] },
          world: 'MAIN',
          func: clickMarkedElement,
          args: [LEDGER_MENU_MARK],
        }), control);
        if (res?.result) return true;
      } catch {
        // 클릭 직후 프레임 네비게이션으로 executeScript가 끊긴 경우는 정상 클릭으로 간주한다.
        return true;
      }
    }
  }
  return false;
}

/** 닫혀 있는 상세검색 패널을 MAIN world 클릭으로 펼친다(`href="javascript:..."` CSP 차단 방지). */
async function ensureAdvancedSearchOpenInFrame(
  tabId: number,
  frameId: number,
  control: RequestControl,
): Promise<boolean> {
  const prep = await sendToFrame(tabId, frameId, { type: 'PREPARE_ADVANCED_TOGGLE', control }, 3000);
  if (prep.type !== 'ADVANCED_TOGGLE_PREPARED') return false;
  if (prep.state === 'open') return true;
  if (prep.state !== 'marked') return false;

  try {
    await frameTimeout(chrome.scripting.executeScript({
      target: { tabId, frameIds: [frameId] },
      world: 'MAIN',
      func: clickMarkedElement,
      args: [ADVANCED_TOGGLE_MARK],
    }), control);
  } catch {
    return false;
  }

  const deadline = Math.min(control.deadline - 1000, Date.now() + 3000);
  while (Date.now() < deadline) {
    assertCurrent(control, '', cancelled.has(control.id));
    await delay(120);
    const check = await sendToFrame(tabId, frameId, { type: 'PREPARE_ADVANCED_TOGGLE', control }, 1500);
    if (check.type === 'ADVANCED_TOGGLE_PREPARED' && check.state === 'open') return true;
  }
  return false;
}

/**
 * 문서등록대장이 열려 있지 않은 온나라 작업 탭에서
 * `결재(전자문서)` → `문서대장` → `문서등록대장` 메뉴를 자동으로 눌러 이동하고 화면 로드를 기다린다.
 */
async function navigateWorkTabToDocLedger(
  workTabId: number,
  control: RequestControl,
): Promise<{ frameId: number; listName: string } | null> {
  const started = Date.now();
  const deadline = Math.min(control.deadline - 3000, started + SEARCH_MENU_NAV_WAIT_MS);

  // 복제 직후 탭의 초기 로딩을 짧게 기다린다.
  const initWaitUntil = Math.min(deadline, started + 4000);
  while (Date.now() < initWaitUntil) {
    assertCurrent(control, '', cancelled.has(control.id));
    const tab = await chrome.tabs.get(workTabId).catch(() => null);
    if (tab?.status === 'complete') break;
    await delay(250);
  }

  // 이미 문서등록대장이 열려 있으면 메뉴 이동이 필요 없다.
  const already = await probeLedgerInTab(workTabId, control);
  if (already) return { frameId: already.frameId, listName: already.listName };

  // 1단계: 바로 보이는 '문서등록대장' 클릭 시도
  let navigated = await clickLedgerMenuInTab(workTabId, 'ledger', control);

  // 2단계: 접혀 있는 '문서대장'을 먼저 펼친 뒤 '문서등록대장' 클릭
  if (!navigated) {
    const openedGroup = await clickLedgerMenuInTab(workTabId, 'group', control);
    if (openedGroup) {
      await delay(500);
      navigated = await clickLedgerMenuInTab(workTabId, 'ledger', control);
    }
  }

  // 3단계: 나의업무/메모보고 등 다른 최상위 탭이라면 '결재/전자문서'로 먼저 이동한 뒤 재시도
  if (!navigated) {
    const openedApproval = await clickLedgerMenuInTab(workTabId, 'approval', control);
    if (openedApproval) {
      await delay(1200);
      navigated = await clickLedgerMenuInTab(workTabId, 'ledger', control);
      if (!navigated) {
        const openedGroup = await clickLedgerMenuInTab(workTabId, 'group', control);
        if (openedGroup) {
          await delay(500);
          navigated = await clickLedgerMenuInTab(workTabId, 'ledger', control);
        }
      }
    }
  }

  if (!navigated) return null;

  // 메뉴 클릭 후 문서등록대장 프레임(상세검색 UI 또는 문서등록대장 표)이 뜰 때까지 대기
  while (Date.now() < deadline) {
    assertCurrent(control, '', cancelled.has(control.id));
    await delay(350);
    const found = await probeLedgerInTab(workTabId, control);
    if (found) {
      // 다음 `/검색`부터는 메뉴 클릭 없이 바로 복원할 수 있도록 위치를 기억한다.
      const located = await sendToFrame(workTabId, found.frameId, { type: 'LOCATE_INBOX', control }, 3000);
      if (located.type === 'INBOX_LOCATED') {
        await saveDocLedgerLocation(located.location, found.listName);
      }
      return { frameId: found.frameId, listName: found.listName };
    }
  }
  return null;
}

/** 열려 있는 온나라 탭 후보를 찾는다(현재 탭 우선 → 저장된 공유/공람 출처 → 제목/URL 패턴). */
async function findCandidateOnnaraTab(hintTabId: number | undefined): Promise<chrome.tabs.Tab | null> {
  if (hintTabId !== undefined) {
    const hinted = await chrome.tabs.get(hintTabId).catch(() => null);
    if (hinted && typeof hinted.id === 'number' && !workTabs.has(hinted.id) && !isRestrictedUrl(hinted.url)) {
      return hinted;
    }
  }
  const inbox = await loadInboxLocation();
  if (inbox) {
    const byInbox = await findOnnaraTab(hintTabId, inbox.origin);
    if (byInbox) return byInbox;
  }
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const onnara = tabs.find(tab =>
    typeof tab.id === 'number' &&
    !workTabs.has(tab.id) &&
    !isRestrictedUrl(tab.url) &&
    (/온나라|onnara|bms|dct/i.test(`${tab.title ?? ''} ${tab.url ?? ''}`)),
  );
  return onnara ?? null;
}

/**
 * 온나라 `문서대장 > 문서등록대장`에서 상세검색을 백그라운드 작업 탭으로 수행한다.
 *
 * ★ 원본 탭은 건드리지 않는다. 복제 탭에서 상세검색을 열고 조건을 입력·조회한 뒤
 *   검색 결과 목록과 페이지별 복원 위치(`pageLocations`)를 수집해 돌려준다.
 * ★ 문서등록대장 화면을 열어 두지 않은 상태에서도 열려 있는 온나라 탭을 복제해
 *   좌측 메뉴(`문서대장 > 문서등록대장`)로 자동 이동한 뒤 검색한다.
 */
export async function searchDocumentLedger(
  hintTabId: number | undefined,
  query: string,
  criteria: AdvancedSearchCriteria,
  maxRows: number,
  control: RequestControl,
): Promise<SWToPanel> {
  const taskControl: RequestControl = { ...control, expectedUrl: undefined };
  let sourceTabId: number | undefined;
  let sourceTab: chrome.tabs.Tab | null = null;
  let ledgerLocation: DocumentListLocation | null = null;
  let listName = '문서등록대장';

  // 1. 현재 탭이 이미 문서등록대장(상세검색 UI 포함)이면 위치를 확보·기억한다.
  if (hintTabId !== undefined) {
    const hinted = await chrome.tabs.get(hintTabId).catch(() => null);
    if (hinted && typeof hinted.id === 'number' && !isRestrictedUrl(hinted.url)) {
      const current = await dispatchContent(hinted.id, {
        type: 'EXTRACT',
        budgetTokens: LOCATE_BUDGET_TOKENS,
        purpose: 'page',
        control: taskControl,
      });
      if (current.type === 'FAILED' && current.error.code === 'HOST_PERMISSION_REQUIRED') {
        return { type: 'ERROR', error: current.error };
      }
      const probed = await probeLedgerInTab(hinted.id, taskControl);
      if (probed) {
        const located = await sendToFrame(hinted.id, probed.frameId, {
          type: 'LOCATE_INBOX',
          control: taskControl,
        });
        if (located.type === 'INBOX_LOCATED') {
          sourceTabId = hinted.id;
          sourceTab = hinted;
          ledgerLocation = located.location;
          listName = probed.listName || located.listName || '문서등록대장';
          await saveDocLedgerLocation(located.location, listName);
        }
      }
    }
  }

  // 2. 저장된 문서등록대장 위치가 있으면 재사용한다.
  if (!ledgerLocation || sourceTabId === undefined || !sourceTab) {
    const saved = await loadDocLedgerLocation();
    if (saved) {
      const foundTab = await findOnnaraTab(hintTabId, saved.origin);
      if (foundTab && typeof foundTab.id === 'number') {
        sourceTabId = foundTab.id;
        sourceTab = foundTab;
        ledgerLocation = saved.location;
        listName = saved.listName || '문서등록대장';
      }
    }
  }

  // 3. 저장된 위치가 없어도 온나라 탭이 열려 있으면 복제 탭에서 메뉴로 자동 이동한다.
  if (sourceTabId === undefined || !sourceTab) {
    const candidate = await findCandidateOnnaraTab(hintTabId);
    if (candidate && typeof candidate.id === 'number') {
      sourceTabId = candidate.id;
      sourceTab = candidate;
    }
  }

  if (sourceTabId === undefined || !sourceTab) {
    return {
      type: 'ERROR',
      error: {
        code: 'UNKNOWN',
        message: '열려 있는 온나라 탭을 찾지 못했습니다.',
        hint: '온나라 시스템에 로그인된 탭을 연 상태에서 /검색을 실행해 주세요.',
      },
    };
  }

  const targetTabId = sourceTabId;
  try {
    // 온나라 본 화면에서도 문서등록대장 상세검색 결과가 함께 표시되도록 대상 탭을 활성화한다.
    if (!sourceTab.active) {
      await chrome.tabs.update(targetTabId, { active: true }).catch(() => undefined);
    }

    // 실제 온나라 탭에서 문서등록대장 준비: 이미 문서등록대장이면 그대로, 아니면 메뉴 자동 이동 → 실패 시 저장 위치 복원
    let ledgerFrameId = 0;
    let ready = false;
    const alreadyProbed = await probeLedgerInTab(targetTabId, taskControl);
    if (alreadyProbed) {
      ledgerFrameId = alreadyProbed.frameId;
      listName = alreadyProbed.listName || listName;
      ready = true;
    }

    if (!ready) {
      const moved = await navigateWorkTabToDocLedger(targetTabId, taskControl);
      if (moved) {
        ledgerFrameId = moved.frameId;
        listName = moved.listName || listName;
        ready = true;
      }
    }

    if (!ready && ledgerLocation) {
      try {
        const restoredPage = await waitForDocumentList(
          targetTabId,
          inboxTarget(listName),
          LOCATE_BUDGET_TOKENS,
          taskControl,
          ledgerLocation,
        );
        ledgerFrameId = restoredPage.sourceFrameId ?? 0;
        if (restoredPage.structuredData?.listName) listName = restoredPage.structuredData.listName;
        ready = true;
      } catch (restoreError) {
        if (cancelled.has(control.id)) throw restoreError;
      }
    }

    if (!ready) {
      return {
        type: 'ERROR',
        error: {
          code: 'UNKNOWN',
          message: '문서등록대장 화면으로 자동 이동하지 못했습니다.',
          hint: '온나라에 로그인된 화면에서 "문서대장 > 문서등록대장" 메뉴가 보이는지 확인하거나, 문서등록대장을 연 뒤 다시 /검색을 실행해 주세요.',
        },
      };
    }

    // 3. 상세검색 실행 (1년 초과 다중 연도 구간은 온나라 1년 제한에 맞춰 연도별로 자동 분할 순차 검색)
    await injectDialogInterceptor(targetTabId, ledgerFrameId, false);
    const frameCandidates: number[] = [ledgerFrameId];
    const allFrames = await chrome.webNavigation?.getAllFrames({ tabId: targetTabId }).catch(() => null);
    const byId = new Map(allFrames?.map(f => [f.frameId, f]) ?? []);
    let parentId = byId.get(ledgerFrameId)?.parentFrameId ?? -1;
    while (parentId >= 0) {
      if (!frameCandidates.includes(parentId)) frameCandidates.push(parentId);
      parentId = byId.get(parentId)?.parentFrameId ?? -1;
    }

    const { chunks, truncatedChunks } = splitDateRangeByYear(criteria.dateFrom, criteria.dateTo);
    // ★ 오래된 연도부터 최신 연도 순으로 조회한다. 온나라 본 화면에는 마지막 구간 결과만 남으므로
    //   가장 최근 연도(사용자가 가장 먼저 확인할 결과)가 화면에 남도록 최신 연도를 마지막에 실행한다.
    const searchPasses: Array<{ criteria: AdvancedSearchCriteria; label?: string }> = chunks.length
      ? chunksInRunOrder(chunks).map(chunk => ({
          criteria: { ...criteria, dateFrom: chunk.from, dateTo: chunk.to },
          label: chunk.label,
        }))
      : [{ criteria }];

    const combinedRows: SearchResultRow[] = [];
    const seenRowIds = new Set<string>();
    const combinedPageLocations: Record<number, DocumentListLocation> = {};
    let nextPageSlot = 1;
    let combinedTotal = 0;
    let combinedTruncated = false;
    const warningsSet = new Set<string>();
    let finalListName = listName;
    let lastEffectiveDateRange: { from?: string; to?: string; isDefault: boolean } | undefined;
    // ★ 검색 버튼을 잘못 눌러 조건이 적용되지 않은 목록(기본 목록)을 결과로 내보내지 않기 위한 제목 검증용 검색어
    const titleTerms = titleSearchTerms(criteria.title);
    let droppedUnrelated = 0;
    // 분할 조회 구간별 수집 건수 (카드에 '2025년 0건·2026년 6건'처럼 표시해 누락 여부를 드러낸다)
    const passCounts: Array<{ label: string; count: number | null }> = [];

    if (truncatedChunks) {
      warningsSet.add('조회 기간이 10년을 초과하여 최근 10개 연도만 분할 검색했습니다.');
    }

    for (let passIdx = 0; passIdx < searchPasses.length; passIdx++) {
      assertCurrent(taskControl, '', cancelled.has(control.id));
      const pass = searchPasses[passIdx]!;
      const remainingRows = maxRows - combinedRows.length;
      if (remainingRows <= 0) {
        combinedTruncated = true;
        break;
      }

      let execReply: (ContentToSW & { type: 'ADVANCED_SEARCH_EXECUTED' }) | null = null;
      let execFrameId = ledgerFrameId;
      for (const fId of frameCandidates) {
        const opened = await ensureAdvancedSearchOpenInFrame(targetTabId, fId, taskControl);
        if (!opened) continue;
        const reply = await sendToFrame(targetTabId, fId, {
          type: 'EXECUTE_ADVANCED_SEARCH',
          criteria: pass.criteria,
          control: taskControl,
        });
        if (reply.type === 'ADVANCED_SEARCH_EXECUTED') {
          execReply = reply;
          execFrameId = fId;
          if (reply.submitted) break;
        }
      }

      if (!execReply || !execReply.submitted) {
        if (passIdx > 0 && combinedRows.length > 0) {
          warningsSet.add(`${pass.label ?? '일부 구간'} 검색을 건너뛰었습니다: ${execReply?.error || '상세검색 영역을 찾지 못함'}`);
          passCounts.push({ label: pass.label ?? '일부 구간', count: null });
          continue;
        }
        return {
          type: 'ERROR',
          error: {
            code: 'UNKNOWN',
            message: execReply?.error || '문서등록대장 상세검색을 실행하지 못했습니다.',
            hint: '온나라 문서등록대장 화면에 "상세검색" 버튼이 표시되어 있는지 확인해 주세요.',
          },
        };
      }

      lastEffectiveDateRange = execReply.effectiveDateRange;
      for (const item of execReply.unsupported) warningsSet.add(item);
      if (execReply.missing.length) {
        warningsSet.add(`일부 항목은 현재 온나라 화면에서 찾지 못해 제외되었습니다: ${execReply.missing.join(', ')}`);
      }

      // 4. MAIN world에서 날짜(datepicker·hidden) 최종 동기화 + 검색 버튼 클릭 + 네트워크 감시
      const clickedAt = Date.now();
      let clickedDesc = execReply.buttonDescription || '';
      try {
        const [clickRes] = await frameTimeout(chrome.scripting.executeScript({
          target: { tabId: targetTabId, frameIds: [execFrameId] },
          world: 'MAIN',
          func: clickMarkedSearchButton,
          args: [SEARCH_SUBMIT_MARK, SEARCH_INPUT_MARK, SEARCH_DATE_FROM_MARK, SEARCH_DATE_TO_MARK],
        }), taskControl);
        const outcome = clickRes?.result as { clicked?: boolean; desc?: string; actualFrom?: string; actualTo?: string } | undefined;
        if (outcome?.desc) clickedDesc = outcome.desc;
        if (outcome?.actualFrom || outcome?.actualTo) {
          lastEffectiveDateRange = {
            ...(outcome.actualFrom ? { from: outcome.actualFrom } : lastEffectiveDateRange?.from ? { from: lastEffectiveDateRange.from } : {}),
            ...(outcome.actualTo ? { to: outcome.actualTo } : lastEffectiveDateRange?.to ? { to: lastEffectiveDateRange.to } : {}),
            isDefault: Boolean(lastEffectiveDateRange?.isDefault),
          };
        }
        if (!outcome?.clicked) {
          if (passIdx > 0 && combinedRows.length > 0) {
            warningsSet.add(`${pass.label ?? '일부 구간'} 검색 버튼을 누르지 못해 건너뛰었습니다.`);
            passCounts.push({ label: pass.label ?? '일부 구간', count: null });
            continue;
          }
          return {
            type: 'ERROR',
            error: {
              code: 'UNKNOWN',
              message: '상세검색 조건을 채웠으나 검색 버튼을 누르지 못했습니다.',
              hint: '온나라 화면에서 검색 버튼(돋보기)이 보이는지 확인해 주세요.',
            },
          };
        }
      } catch (error) {
        const appError = accessError(error);
        if (appError.code === 'HOST_PERMISSION_REQUIRED') return { type: 'ERROR', error: appError };
        // 버튼 클릭 직후 프레임이 즉시 리로드되어 executeScript가 끊긴 경우는 정상 제출로 간주한다.
      }

      // 5. 검색 결과 갱신 대기 + 온나라 경고/타임아웃 alert 감지 + 실제 조회 발생 여부 검증
      const waitLimit = pass.criteria.imageSearch ? SEARCH_IMAGE_WAIT_MS : SEARCH_RESULT_WAIT_MS;
      const waitStarted = Date.now();
      const waitDeadline = Math.min(taskControl.deadline - 1500, waitStarted + waitLimit);
      let latestList: StructuredDocumentList | null = null;
      let changedFingerprint = false;
      let seenNet = false;
      let netDone = false;
      let reloaded = false;
      let lastFingerprint = '';
      let stableSince = 0;

      while (Date.now() < waitDeadline) {
        assertCurrent(taskControl, '', cancelled.has(control.id));
        await delay(350);

        const dialog = await checkDialogMessage(targetTabId, execFrameId, taskControl);
        if (dialog) {
          if (passIdx > 0 && combinedRows.length > 0) {
            warningsSet.add(`${pass.label ?? '일부 구간'} 조회 알림: ${dialog.trim()}`);
            latestList = null;
            break;
          }
          return {
            type: 'ERROR',
            error: {
              code: 'UNKNOWN',
              message: `온나라 검색 오류: ${dialog.trim()}`,
              hint: pass.criteria.imageSearch ? '이미지검색은 시간이 오래 걸려 타임아웃될 수 있습니다. 기간을 좁혀 다시 시도해 주세요.' : undefined,
            },
          };
        }

        if (committedSince(targetTabId, clickedAt)) reloaded = true;
        try {
          const [netRes] = await frameTimeout(chrome.scripting.executeScript({
            target: { tabId: targetTabId, frameIds: [execFrameId] },
            world: 'MAIN',
            func: readSearchNetState,
          }), taskControl);
          const net = netRes?.result as SearchNetState | null | undefined;
          if (net === null) {
            reloaded = true;
          } else if (net) {
            if (net.started > 0 || net.submitted) seenNet = true;
            if (net.submitted) reloaded = true;
            if (net.started > 0 && net.finished >= net.started) netDone = true;
          }
        } catch {
          reloaded = true;
        }

        const extracted = await sendToFrame(targetTabId, ledgerFrameId, {
          type: 'EXTRACT',
          budgetTokens: LOCATE_BUDGET_TOKENS,
          purpose: 'page',
          control: taskControl,
        });
        if (extracted.type !== 'EXTRACTED' || !extracted.payload.structuredData) {
          stableSince = 0;
          continue;
        }

        const list = extracted.payload.structuredData;
        const fp = JSON.stringify(list.rows.slice(0, 10));
        if (fp !== execReply.previousFingerprint) changedFingerprint = true;

        const now = Date.now();
        if (fp !== lastFingerprint) {
          lastFingerprint = fp;
          stableSince = now;
        }
        latestList = list;

        const elapsed = now - waitStarted;
        const settledFor = now - stableSince;
        if (changedFingerprint && settledFor >= SEARCH_SETTLE_MS) break;
        if ((reloaded || netDone) && elapsed >= 1200 && settledFor >= 700) break;
        if (!changedFingerprint && !reloaded && !seenNet && elapsed >= SEARCH_NO_TRIGGER_LIMIT_MS) {
          if (passIdx > 0 && combinedRows.length > 0) {
            warningsSet.add(`${pass.label ?? '일부 구간'} 조회가 트리거되지 않아 중단했습니다.`);
            latestList = null;
            break;
          }
          return {
            type: 'ERROR',
            error: {
              code: 'UNKNOWN',
              message: '상세검색 조건을 입력했으나 온나라 검색 조회가 실행되지 않았습니다.',
              hint: `누른 요소: ${clickedDesc || '확인 불가'}. 온나라 화면에 입력된 조건을 확인하신 뒤 검색 버튼(돋보기)을 직접 눌러 확인해 주세요.`,
            },
          };
        }
      }

      if (!latestList) {
        if (passIdx > 0 && combinedRows.length > 0) {
          warningsSet.add(`${pass.label ?? '일부 구간'} 조회 결과를 읽지 못해 제외했습니다.`);
          passCounts.push({ label: pass.label ?? '일부 구간', count: null });
          continue;
        }
        return {
          type: 'ERROR',
          error: {
            code: 'TIMEOUT',
            message: '검색 결과 목록을 제한 시간 안에 읽지 못했습니다.',
            hint: '온나라 응답이 느리거나 세션이 만료되었을 수 있습니다. 온나라 화면을 새로 고친 뒤 다시 시도해 주세요.',
          },
        };
      }

      if (latestList.listName) finalListName = latestList.listName;

      // 5-1. 제목 조건 검증: 목록 1페이지에 제목 검색어가 들어간 행이 하나도 없으면
      //      검색이 실제로 실행되지 않고 기본 목록이 남아 있는 것이므로 결과로 내보내지 않는다.
      if (titleTerms.length && latestList.rows.length > 0
        && !latestList.rows.some(row => rowTitleMatchesSearch(row.title ?? '', titleTerms))) {
        if (passIdx > 0 && combinedRows.length > 0) {
          warningsSet.add(`${pass.label ?? '일부 구간'} 조회 결과가 제목 조건(${criteria.title})과 맞지 않아 제외했습니다.`);
          passCounts.push({ label: pass.label ?? '일부 구간', count: null });
          continue;
        }
        return {
          type: 'ERROR',
          error: {
            code: 'UNKNOWN',
            message: `온나라 목록이 제목 조건(${criteria.title})과 맞지 않아 검색이 제대로 실행되지 않은 것으로 보입니다.`,
            hint: `누른 요소: ${clickedDesc || '확인 불가'}. 온나라 화면의 상세검색 조건을 확인하신 뒤 검색 버튼(돋보기)을 직접 눌러 주세요.`,
          },
        };
      }

      // 6. 이 구간의 1페이지 위치 캡처 + 다중 페이지 수집 (1페이지 일치 검증 포함)
      const locatedResult = await sendToFrame(targetTabId, ledgerFrameId, {
        type: 'LOCATE_INBOX',
        control: taskControl,
      });

      const passFirstSlot = nextPageSlot++;
      let passTotal: number | null = null;
      let passAdded = 0;
      let passDropped = 0;

      const pushRows = (rawRows: StructuredDocumentList['rows'], pageSlot: number): boolean => {
        const converted = toSearchResultRows(rawRows, pageSlot, combinedRows.length);
        for (const row of converted) {
          if (seenRowIds.has(row.id)) continue;
          if (!rowTitleMatchesSearch(row.title, titleTerms)) {
            droppedUnrelated++;
            passDropped++;
            continue;
          }
          if (combinedRows.length >= maxRows) {
            combinedTruncated = true;
            return false;
          }
          seenRowIds.add(row.id);
          combinedRows.push(row);
          passAdded++;
        }
        return true;
      };

      const canContinue = pushRows(latestList.rows, passFirstSlot);

      if (locatedResult.type === 'INBOX_LOCATED') {
        combinedPageLocations[passFirstSlot] = locatedResult.location;

        if (canContinue && combinedRows.length < maxRows && latestList.rows.length > 0) {
          try {
            const firstProbe = await sendToFrame(targetTabId, 0, {
              type: 'FETCH_INBOX_PAGE',
              location: locatedResult.location,
              control: taskControl,
            });
            const domFirstTitle = latestList.rows[0]?.title ?? '';
            const probeFirstTitle = firstProbe.type === 'INBOX_PAGE' ? (firstProbe.list.rows[0]?.title ?? '') : '';
            const probeMatchesDom = Boolean(domFirstTitle && probeFirstTitle && sameDocumentTitle(domFirstTitle, probeFirstTitle));

            let nextLocation: DocumentListLocation | null = null;
            if (firstProbe.type === 'INBOX_PAGE' && probeMatchesDom) {
              if (typeof firstProbe.total === 'number') passTotal = firstProbe.total;
              nextLocation = firstProbe.next;
            }
            let pageNum = 2;
            const seenPages = new Set<string>([JSON.stringify(latestList.rows)]);
            while (nextLocation && pageNum <= SEARCH_MAX_PAGES && combinedRows.length < maxRows && Date.now() < taskControl.deadline - 1500) {
              assertCurrent(taskControl, '', cancelled.has(control.id));
              const nextPage = await sendToFrame(targetTabId, 0, {
                type: 'FETCH_INBOX_PAGE',
                location: nextLocation,
                control: taskControl,
              });
              if (nextPage.type !== 'INBOX_PAGE') break;
              if (typeof nextPage.total === 'number') passTotal = nextPage.total;
              const pageFp = JSON.stringify(nextPage.list.rows);
              if (!nextPage.list.rows.length || seenPages.has(pageFp)) break;
              seenPages.add(pageFp);
              const pageSlot = nextPageSlot++;
              combinedPageLocations[pageSlot] = nextLocation;
              if (!pushRows(nextPage.list.rows, pageSlot)) break;
              nextLocation = nextPage.next;
              pageNum++;
            }
            if (nextLocation && (combinedRows.length >= maxRows || pageNum > SEARCH_MAX_PAGES)) {
              combinedTruncated = true;
            }
          } catch {
            // 1페이지 결과는 이미 확보되었으므로 추가 페이지 수집 실패는 무시한다.
          }
        }
      }

      combinedTotal += Math.max((passTotal ?? passAdded) - passDropped, passAdded);
      passCounts.push({ label: pass.label ?? `${passIdx + 1}번째 구간`, count: passAdded });
      if (searchPasses.length > 1 && passAdded === 0) {
        warningsSet.add(`${pass.label ?? '일부 구간'} 구간은 온나라 조회 결과가 없었습니다.`);
      }
      if (searchPasses.length > 1 && latestList.rows.length > 0) {
        const outside = countRowsOutsideRange(latestList.rows, pass.criteria.dateFrom, pass.criteria.dateTo);
        if (outside === latestList.rows.length) {
          warningsSet.add(`${pass.label ?? '일부 구간'} 결과의 보고일자가 조회 기간과 맞지 않습니다. 온나라 화면의 날짜 조건을 확인해 주세요.`);
        }
      }
    }

    // 오래된 연도부터 조회했으므로 카드에는 최신 보고일자 순으로 다시 정렬한다(같은 날짜는 온나라 목록 순서 유지).
    if (searchPasses.length > 1) {
      combinedRows.sort((a, b) => reportDateSortKey(b.reportDate).localeCompare(reportDateSortKey(a.reportDate)));
    }

    const effectiveCriteria: AdvancedSearchCriteria = chunks.length
      ? { ...criteria, dateFrom: chunks.at(-1)!.from, dateTo: chunks[0]!.to }
      : criteria;
    const appliedLabels = formatAppliedCriteriaLabels(effectiveCriteria, lastEffectiveDateRange);
    if (searchPasses.length > 1) {
      appliedLabels.push(formatSplitPassLabel(searchPasses.length, passCounts));
    }

    if (droppedUnrelated > 0) {
      warningsSet.add(`제목 조건(${criteria.title})과 무관한 ${droppedUnrelated}건은 결과에서 제외했습니다.`);
    }
    const warnings = [...warningsSet];
    const result: DocumentSearchResult = {
      query,
      criteria: effectiveCriteria,
      appliedLabels,
      ...(warnings.length ? { warnings } : {}),
      listName: finalListName,
      totalCount: Math.max(combinedTotal, combinedRows.length),
      truncated: combinedTruncated || combinedTotal > combinedRows.length,
      rows: combinedRows,
      pageLocations: combinedPageLocations,
      originUrl: sourceTab.url ?? ledgerLocation?.url ?? combinedPageLocations[1]?.url ?? '',
      searchedAt: Date.now(),
    };

    return { type: 'DOCUMENT_LEDGER_SEARCHED', result };
  } catch (error) {
    if (cancelled.has(control.id)) {
      return { type: 'ERROR', error: { code: 'ABORTED', message: '검색을 중단했습니다.' } };
    }
    if (error instanceof ReadFailure) return { type: 'ERROR', error: error.appError };
    return {
      type: 'ERROR',
      error: {
        code: 'UNKNOWN',
        message: error instanceof Error ? error.message : String(error),
      },
    };
  }
}

/** 저장해 둔 출처와 같은 온나라 탭. 작업 탭은 제외한다 — 그 탭은 우리가 만든 것이다. */
async function findOnnaraTab(hintTabId: number | undefined, origin: string): Promise<chrome.tabs.Tab | null> {
  if (hintTabId !== undefined) {
    const hinted = await chrome.tabs.get(hintTabId).catch(() => null);
    if (hinted && typeof hinted.id === 'number' && !workTabs.has(hinted.id) && originOf(hinted.url) === origin) return hinted;
  }
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const matched = tabs.filter(tab => typeof tab.id === 'number' && !workTabs.has(tab.id) && originOf(tab.url) === origin);
  return matched.find(tab => tab.active) ?? matched[0] ?? null;
}

type ReadStage = 'source' | 'list' | 'open' | 'detail' | 'followUp';
type DetailObservation = {
  popup: boolean;
  frameChanged: boolean;
  state: 'none' | 'failed' | 'list' | 'short' | 'mismatch' | 'card';
  chars: number;
  error?: string;
  /** 문서를 열려고 실제로 누른 요소. 반응이 없을 때 엉뚱한 요소를 눌렀는지 알 수 있다. */
  target?: string;
};

const DETAIL_WAIT_MS = 60_000;
const NO_REACTION_MS = 4_000;
const DETAIL_STABLE_MS = 1000;
const DETAIL_SETTLE_LIMIT_MS = 10_000;
/** '본문보기'를 누른 뒤 같은 창이 카드 그대로일 때 기다리는 시간. 새 창이 뜨면 그 창을 상세 대기 한도까지 읽는다. */
const BODY_VIEW_WAIT_MS = 15_000;
const BODY_VIEW_PROBE_MS = 3000;

/**
 * 문서카드의 '본문보기'를 누른다. 누른 요소 설명을 돌려주고, 버튼이 없으면 undefined다.
 * 카드가 프레임 안에 그려지는 판본이 있어 최상위부터 모든 프레임에 묻고, 처음 찾은 곳에서만 누른다.
 */
async function openBodyView(tabId: number, control: RequestControl): Promise<string | undefined> {
  const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
  const frameIds = [...new Set([0, ...(frames ?? []).map(frame => frame.frameId)])];
  for (const frameId of frameIds) {
    const reply = await sendToFrame(tabId, frameId, { type: 'OPEN_BODY_VIEW', control }, BODY_VIEW_PROBE_MS);
    if (reply.type === 'BODY_VIEW_OPENING' && reply.clicked) return reply.target ?? '';
  }
  return undefined;
}

/** 같은 화면을 다시 읽은 것인가. 시계처럼 조금씩 바뀌는 글자는 같은 화면으로 본다. */
function sameScreenText(current: ExtractedPage, card: ExtractedPage): boolean {
  if (current.method !== card.method) return false;
  return Math.abs(current.charCount - card.charCount) < 100 &&
    compactText(current.text.slice(0, 300)) === compactText(card.text.slice(0, 300));
}

/**
 * 본문 뒤에 문서카드(제목·보고경로·붙임 목록)를 붙인다. 본문이 먼저라 예산을 넘으면 카드 쪽이 잘린다.
 * 본문 화면이 카드 내용을 이미 품고 있으면 다시 붙이지 않는다.
 */
function withDocumentCard(body: ExtractedPage, card: ExtractedPage, budgetTokens: number): ExtractedPage {
  const probe = compactText(card.text.slice(0, 200));
  const base = { ...body, title: card.title || body.title, attachments: card.attachments ?? body.attachments };
  if (!probe || compactText(body.text).includes(probe)) return base;
  const fitted = fitToBudget(`${body.text}\n\n[문서카드]\n${card.text}`, budgetTokens);
  const charCount = body.charCount + card.charCount;
  const truncated = fitted.truncated || body.truncated;
  return {
    ...base,
    text: fitted.text,
    charCount,
    truncated,
    keptRatio: truncated ? Math.min(1, fitted.text.length / Math.max(1, charCount)) : 1,
    estimatedTokens: fitted.estimatedTokens,
  };
}

const ACCESS_DENIED_PATTERN = /과제\s*미지정|열람\s*권한|열람하실\s*수\s*없습니다|접근\s*권한|권한이\s*없습니다|존재하지\s*않는\s*문서|삭제된\s*문서|처리\s*권한|오류가\s*발생/i;

/**
 * @param acceptDetailReplace 온나라가 "이미 상세보기 창이 존재합니다. 새로운 문서를 보시겠습니까?"를 물으면
 *   확인한다. 거절하면 문서가 열리지 않아 사용자가 조회 창을 띄워 둔 동안에는 읽기·첨부 받기가 모두 실패한다.
 *   확인하면 온나라가 기존 조회 창에 요청한 문서를 띄우고, 그 창은 reusedPopup이 읽되 닫지 않는다.
 *   문서를 여는 탭에만 켠다. 원본 탭에서는 사용자가 직접 누른 문서에 대한 질문일 수 있다.
 */
async function injectDialogInterceptor(tabId: number, openFrameId = 0, acceptDetailReplace = false): Promise<void> {
  const frameIds = new Set<number>([0, openFrameId]);
  try {
    const all = await chrome.webNavigation.getAllFrames({ tabId });
    for (const f of all ?? []) {
      if (f.url && !f.url.startsWith('about:') && !f.url.startsWith('chrome:') && !f.url.startsWith('javascript:')) {
        frameIds.add(f.frameId);
      }
    }
  } catch {}

  for (const frameId of frameIds) {
    try {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: 'MAIN',
        injectImmediately: true,
        args: [acceptDetailReplace],
        func: (acceptReplace: boolean) => {
          type Hooked = { __saide_dialog_hooked?: boolean; __saide_accept_replace?: boolean };
          // "이미 상세보기 창이 존재합니다. 새로운 문서를 보시겠습니까?"
          const REPLACE_DETAIL = /이미\s*(?:상세\s*보기\s*)?창이?\s*(?:존재|열려)/;
          const saveDialog = (msg: unknown) => {
            try {
              const text = String(msg ?? '').trim();
              if (!text) return;
              document.documentElement.setAttribute('data-saide-dialog', text);
              (window as unknown as { __saide_dialog_message?: string }).__saide_dialog_message = text;
              if (window.top && window.top !== window) {
                try {
                  window.top.document.documentElement.setAttribute('data-saide-dialog', text);
                  (window.top as unknown as { __saide_dialog_message?: string }).__saide_dialog_message = text;
                } catch {}
              }
              if (window.parent && window.parent !== window) {
                try {
                  window.parent.document.documentElement.setAttribute('data-saide-dialog', text);
                  (window.parent as unknown as { __saide_dialog_message?: string }).__saide_dialog_message = text;
                } catch {}
              }
            } catch {}
            console.warn('[sAIde] Intercepted alert in MAIN world:', msg);
          };

          const hook = (w: Window | null | undefined) => {
            try {
              if (!w) return;
              try { w.document.documentElement.removeAttribute('data-saide-dialog'); } catch {}
              (w as unknown as { __saide_dialog_message?: string | null }).__saide_dialog_message = null;
              const state = w as unknown as Hooked;
              // 이미 설치된 창도 이번 요청의 설정을 따르게 가로채기 밖에서 매번 기록한다.
              state.__saide_accept_replace = acceptReplace;
              if (state.__saide_dialog_hooked) return;
              state.__saide_dialog_hooked = true;

              w.alert = function (msg) { saveDialog(msg); };
              w.confirm = function (msg) {
                if (state.__saide_accept_replace && REPLACE_DETAIL.test(String(msg ?? ''))) return true;
                saveDialog(msg);
                return false;
              };
              w.prompt = function (msg) { saveDialog(msg); return null; };
            } catch {}
          };

          hook(window);
          try { hook(window.parent); } catch {}
          try { hook(window.top); } catch {}
          try {
            if (window.top) {
              for (let i = 0; i < window.top.frames.length; i++) {
                hook(window.top.frames[i]);
              }
            }
          } catch {}
        },
      });
    } catch {}
  }
}

async function checkDialogMessage(tabId: number, frameId: number, control: RequestControl): Promise<string | undefined> {
  for (const fId of new Set([frameId, 0])) {
    try {
      const res = await sendToFrame(tabId, fId, { type: 'CHECK_DIALOG', control });
      if (res.type === 'DIALOG_CHECKED' && res.message) return res.message;
    } catch {}
  }
  for (const fId of new Set([frameId, 0])) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId, frameIds: [fId] },
        world: 'MAIN',
        func: () => {
          const domAttr = document.documentElement.getAttribute('data-saide-dialog');
          const winMsg = (window as unknown as { __saide_dialog_message?: string }).__saide_dialog_message;
          const topAttr = (() => {
            try { return window.top?.document.documentElement.getAttribute('data-saide-dialog'); } catch { return null; }
          })();
          const topMsg = (() => {
            try { return (window.top as unknown as { __saide_dialog_message?: string })?.__saide_dialog_message; } catch { return null; }
          })();
          return domAttr || winMsg || topAttr || topMsg || null;
        },
      });
      for (const r of results ?? []) {
        if (r?.result) return String(r.result);
      }
    } catch {}
  }
  return undefined;
}

/** 권한 없는 본문 프레임 주소를 사용자가 허용할 수 있는 형태로 알린다. */
export function blockedFramesError(urls: string[]): AppError {
  const origins = [...new Set(urls.flatMap(url => { try { return [new URL(url).origin]; } catch { return []; } }))];
  return {
    code: 'HOST_PERMISSION_REQUIRED',
    message: `문서 본문이 다른 주소(${origins.join(', ')})에 있어 읽을 권한이 없습니다.`,
    hint: '"권한 허용"을 눌러 이 주소를 허용한 뒤 다시 요청하세요.',
    origins,
  };
}

const STAGE_LABEL: Record<ReadStage, string> = {
  source: '원본 목록 확인 단계',
  list: '작업 탭 목록 준비 단계',
  open: '문서 열기 단계',
  detail: '상세 본문 읽기 단계',
  followUp: '첨부 다운로드 단계',
};

/** 마지막으로 관찰한 상세 화면 상태를 근거로 사용자가 확인할 지점을 알려 준다. */
export function readTimeoutError(stage: ReadStage, observed: DetailObservation): AppError {
  if (stage !== 'detail') {
    return {
      code: 'TIMEOUT',
      message: `문서 화면 읽기가 제한 시간을 초과했습니다 (${STAGE_LABEL[stage]}).`,
      hint: stage === 'source'
        ? '원본 온나라 화면이 응답하는지 확인한 뒤 다시 시도하세요.'
        : stage === 'followUp'
          ? '첨부 파일이 크거나 브라우저가 다운로드 확인을 기다리는지 다운로드 목록에서 확인하세요.'
          : '복제한 탭이 로그인 화면이나 첫 화면으로 열리지 않는지 확인하세요.',
    };
  }
  const where = observed.popup ? '새 창' : '작업 탭';
  const hint = !observed.popup && !observed.frameChanged && observed.state !== 'failed'
    ? `문서 제목을 눌렀지만 새 창도 화면 이동도 일어나지 않았습니다${observed.target ? `(누른 요소: ${observed.target})` : ''}. 브라우저 팝업 차단 설정에서 온나라 주소의 팝업을 허용했는지 확인하세요.`
    : observed.state === 'list'
      ? `${where}에 여전히 문서 목록만 표시됩니다. 문서가 레이어나 전용 뷰어로 열리는지 확인하세요.`
      : observed.state === 'short'
        ? `${where}의 상세 화면에서 읽은 글자가 ${observed.chars}자뿐입니다. 본문이 HWP·PDF 전용 뷰어로 표시되는지 확인하세요.`
        : observed.state === 'mismatch'
          ? `${where}에서 읽은 화면에 요청한 문서 제목이 보이지 않습니다.`
          : observed.state === 'failed'
            ? `${where}의 상세 화면에 접근하지 못했습니다: ${observed.error ?? '알 수 없는 오류'}`
            : '상세 화면을 한 번도 읽지 못했습니다. 온나라 화면의 응답이 매우 느린지 확인하세요.';
  return { code: 'TIMEOUT', message: '문서를 열었지만 제한 시간 안에 본문을 읽지 못했습니다.', hint };
}

/* ── 첨부 다운로드 ──────────────────────────────────────── */

const DOWNLOAD_START_TIMEOUT_MS = 15_000;
/** 꾸러미에 싣는 본문을 다시 읽을 때의 예산. 대화용 예산과 달리 본문 전체를 담는 것이 목적이다. */
const PACKAGE_BODY_BUDGET_TOKENS = 100_000;
const ATTACHMENT_SCAN_MS = 5000;

/**
 * 상세 화면의 모든 프레임에서 첨부 문서를 찾아 텍스트로 추출한다.
 * 직접 URL이 있는 첨부는 바로 fetch하고, 스크립트(onclick) 방식 첨부는 MAIN 월드에서
 * 다운로드 요청(GET/POST)을 가로채 바이트를 읽은 뒤 텍스트를 뽑는다.
 */
export async function extractAttachmentsInTab(
  tabId: number,
  control: RequestControl,
  payload?: ExtractedPage,
): Promise<ExtractedAttachmentText[]> {
  const frameControl: RequestControl = { ...control, expectedUrl: undefined };
  let frames: Array<{ frameId: number }> = [{ frameId: 0 }];
  try {
    const discovered = await chrome.webNavigation.getAllFrames({ tabId });
    if (discovered?.length) frames = discovered;
  } catch {
    // 최상위 프레임만 확인한다.
  }

  const found: Array<{ frameId: number; index: number; name: string; url?: string }> = [];
  const seen = new Set<string>();
  for (const frame of frames) {
    const reply = await sendToFrame(tabId, frame.frameId, { type: 'SCAN_ATTACHMENTS', control: frameControl });
    if (reply.type !== 'ATTACHMENTS_FOUND') continue;
    for (const item of reply.items) {
      const key = item.url ?? `name:${item.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ frameId: frame.frameId, ...item });
    }
  }
  if (!found.length && payload?.attachments?.links?.length) {
    for (const link of payload.attachments.links) {
      const key = link.url || `name:${link.name}`;
      if (seen.has(key)) continue;
      seen.add(key);
      found.push({ frameId: payload.sourceFrameId ?? 0, index: -1, name: link.name, url: link.url });
    }
  }
  if (!found.length) return [];

  const extracted: ExtractedAttachmentText[] = [];
  for (const item of found) {
    assertCurrent(frameControl, '', cancelled.has(control.id));
    let request: import('@/lib/onnara/related-open-capture').CapturedOpenRequest | undefined;
    if (!item.url && item.index >= 0) {
      const marked = await sendToFrame(tabId, item.frameId, {
        type: 'MARK_ATTACHMENT',
        index: item.index,
        name: item.name,
        control: frameControl,
      });
      if (marked.type === 'ATTACHMENT_MARKED' && marked.marked) {
        try {
          const results = await frameTimeout(chrome.scripting.executeScript({
            target: { tabId, frameIds: [item.frameId] },
            world: 'MAIN',
            func: captureMarkedAttachmentRequest,
            args: [ATTACHMENT_MARK_ATTR],
          }), frameControl);
          const captured = results?.[0]?.result;
          if (captured && typeof captured === 'object' && 'url' in captured) {
            request = captured as import('@/lib/onnara/related-open-capture').CapturedOpenRequest;
          }
        } catch {
          // MAIN 월드 캡처 실패 시 READ_ATTACHMENT가 경고 문구를 반환한다.
        }
      }
    }

    const readReply = await sendToFrame(tabId, item.frameId, {
      type: 'READ_ATTACHMENT',
      name: item.name,
      ...(item.url ? { url: item.url } : {}),
      ...(request ? { request } : {}),
      control: frameControl,
    });
    if (readReply.type !== 'ATTACHMENT_READ') continue;
    if (readReply.pdf?.base64) {
      const parsed = await pdfText({
        ...readReply.pdf,
        url: `attachment:${control.id}:${readReply.name}:${readReply.pdf.url}`,
      });
      if (parsed.text.trim()) {
        extracted.push({ name: readReply.name, text: parsed.text });
      } else {
        extracted.push({
          name: readReply.name,
          text: '',
          warning: parsed.error || 'PDF 첨부 문서에서 글자를 찾지 못했습니다(스캔본일 수 있음).',
        });
      }
    } else {
      extracted.push({
        name: readReply.name,
        text: readReply.text,
        ...(readReply.warning ? { warning: readReply.warning } : {}),
      });
    }
  }
  return extracted;
}

/**
 * 상세 화면의 모든 프레임에서 첨부를 찾아 한 파일씩 받는다.
 * 일반 링크는 downloads API로, 온나라의 스크립트 첨부는 화면 요소를 눌러 브라우저가
 * 만든 다운로드를 감지한다. 동시 다운로드를 피하려고 앞 파일이 끝나야 다음을 시작한다.
 */
export async function downloadAttachmentsInTab(tabId: number, control: RequestControl, naming?: AttachmentNaming): Promise<SWToPanel> {
  const frameControl: RequestControl = { ...control, expectedUrl: undefined };
  let frames: Array<{ frameId: number }> = [{ frameId: 0 }];
  try {
    const discovered = await chrome.webNavigation.getAllFrames({ tabId });
    if (discovered?.length) frames = discovered;
  } catch {
    // 최상위 프레임만 확인한다.
  }
  const found: Array<{ frameId: number; index: number; name: string; url?: string }> = [];
  // 본문보다 첨부 목록이 늦게 그려지는 화면이 있어 잠시 다시 찾는다.
  const scanUntil = Math.min(frameControl.deadline, Date.now() + ATTACHMENT_SCAN_MS);
  do {
    const seen = new Set<string>();
    for (const frame of frames) {
      const reply = await sendToFrame(tabId, frame.frameId, { type: 'SCAN_ATTACHMENTS', control: frameControl });
      if (reply.type !== 'ATTACHMENTS_FOUND') continue;
      for (const item of reply.items) {
        const key = item.url ?? `name:${item.name}`;
        if (seen.has(key)) continue;
        seen.add(key);
        found.push({ frameId: frame.frameId, ...item });
      }
    }
    if (found.length) break;
    await delay(500);
  } while (Date.now() < scanUntil && !cancelled.has(control.id));
  if (!found.length) {
    return {
      type: 'ATTACHMENTS_DOWNLOADED',
      results: [],
    };
  }

  const results: AttachmentDownloadResult[] = [];
  for (const item of found) {
    assertCurrent(frameControl, '', cancelled.has(control.id));
    let downloadId: number | undefined;
    try {
      // ★ 이름 예약은 두 경로(직접 URL·화면 클릭) 모두에서 onDeterminingFilename이 받아 간다.
      //   여기서 downloads.download에 filename을 직접 넘기면 같은 규칙이 두 번 적용된다.
      reserveDownloadName(item.name, naming ?? null);
      downloadId = item.url
        ? await chrome.downloads.download({ url: item.url, conflictAction: 'uniquify', saveAs: false })
        : await clickAndCatchDownload(tabId, item, frameControl);
      if (downloadId === undefined) {
        results.push({
          name: item.name, status: 'not_started',
          message: '첨부를 눌렀지만 다운로드가 시작되지 않았습니다. 브라우저가 여러 파일 다운로드 허용이나 팝업 허용을 묻고 있는지 확인하세요.',
        });
        continue;
      }
      const outcome = await waitForDownload(downloadId, frameControl, item.name);
      results.push({ name: item.name, ...outcome });
      if (outcome.status === 'in_progress') break;
    } catch (error) {
      if (cancelled.has(control.id)) {
        if (downloadId !== undefined) await chrome.downloads.cancel(downloadId).catch(() => undefined);
        throw error;
      }
      if (Date.now() >= control.deadline) {
        results.push({ name: item.name, status: 'in_progress', ...(downloadId !== undefined ? { downloadId } : {}), message: '제한 시간 안에 끝나지 않았습니다. 다운로드 목록에서 확인하세요.' });
        break;
      }
      results.push({ name: item.name, status: 'failed', message: String(error) });
    } finally {
      // 시작되지 않은 다운로드의 예약이 다음 파일에 잘못 붙지 않게 한다.
      clearDownloadName();
    }
  }
  return { type: 'ATTACHMENTS_DOWNLOADED', results };
}

const GENERIC_ONNARA_TITLE = /^(?:문서관리카드(?:\s*\[[^\]]*\])?(?:\s*온나라\s*시스템)?|온나라(?:\s*시스템)?|본문\s*보기|상세\s*보기|문서|공문서)$/i;

function pdfTitleFromUrl(url: string | undefined): string {
  if (!url) return '';
  try {
    const param = new URL(url).searchParams.get('docTitle')?.trim() ?? '';
    return param.replace(/\.pdf$/i, '').trim();
  } catch {
    return '';
  }
}

function titleFromBodyText(text: string | undefined): string {
  if (!text) return '';
  const match = /^\s*제\s*목\s*[:：]?\s*(.+)$/m.exec(text);
  return match?.[1]?.trim() ?? '';
}

export function resolveBodyDocTitle(
  namingTitle: string | undefined,
  pdfUrl: string | undefined,
  payload: ExtractedPage | undefined,
): string {
  const candidates = [
    namingTitle,
    pdfTitleFromUrl(pdfUrl),
    payload?.title,
    titleFromBodyText(payload?.text),
  ];
  for (const candidate of candidates) {
    const trimmed = candidate?.trim();
    if (trimmed && !GENERIC_ONNARA_TITLE.test(trimmed)) return originalDocTitle(trimmed);
  }
  return originalDocTitle((namingTitle || payload?.title || '공문서').trim());
}

/** 내려받은 본문 파일명의 접두. 첨부와 구분하는 표지다. */
const BODY_FILE_PREFIX = '[본문] ';

/**
 * 상세 화면에서 본문(PDF 원본 또는 텍스트 기반 생성 PDF)을 한 파일로 내려받는다.
 */
export async function downloadBodyInTab(
  tabId: number,
  control: RequestControl,
  naming?: AttachmentNaming,
  existingPayload?: ExtractedPage,
): Promise<SWToPanel> {
  const frameControl: RequestControl = { ...control, expectedUrl: undefined };
  let frames: Array<{ frameId: number }> = [{ frameId: 0 }];
  try {
    const discovered = await chrome.webNavigation.getAllFrames({ tabId });
    if (discovered?.length) frames = discovered;
  } catch {
    // 최상위 프레임만 확인
  }

  // 1. 프레임들에서 본문 PDF 소스 탐색
  let pdfSource: { url?: string; base64?: string } | null = null;
  for (const frame of frames) {
    const reply = await sendToFrame(tabId, frame.frameId, { type: 'GET_BODY_PDF', control: frameControl });
    if (reply.type === 'BODY_PDF' && reply.pdf && (reply.pdf.base64 || reply.pdf.url)) {
      pdfSource = reply.pdf;
      break;
    }
  }

  let rawTitle = resolveBodyDocTitle(naming?.docTitle, pdfSource?.url, existingPayload);
  let docTitle = sanitizeSegment(rawTitle.replace(/\.(?:pdf|md)$/i, ''), 140) || '공문서';
  // ★ 본문 파일은 이름 앞에 [본문]을 붙인다. 눈치코치가 본문과 첨부를 파일명만으로 가를 수 있게 한다.
  let defaultName = `${BODY_FILE_PREFIX}${docTitle}.pdf`;
  /** 결과에 덧붙일 표시. 원본 PDF면 비어 있다. */
  let origin: Pick<AttachmentDownloadResult, 'generated' | 'extractedText' | 'truncated'> = {};

  let downloadUrl: string | undefined;
  if (pdfSource?.base64) {
    downloadUrl = `data:application/pdf;base64,${pdfSource.base64}`;
  } else if (pdfSource?.url) {
    downloadUrl = pdfSource.url;
  } else if (naming?.root) {
    /**
     * 눈치코치 꾸러미: 원본 PDF가 없으면 글자로 PDF를 만들지 않고 읽은 글자를 그대로 싣는다.
     *
     * ★ 넘겨받은 본문(existingPayload)은 대화용 예산에서 잘려 있을 수 있다. 꾸러미는 사람이
     *   나중에 근거로 쓰는 자료라 여기서 넉넉한 예산으로 다시 읽고, 더 긴 쪽을 쓴다.
     *   그래도 잘렸으면 머리말과 결과에 그 사실을 남긴다.
     */
    const fresh = await dispatchContent(tabId, { type: 'EXTRACT', budgetTokens: PACKAGE_BODY_BUDGET_TOKENS, purpose: 'document-detail', control: frameControl })
      .catch(() => null);
    const reread = fresh?.type === 'EXTRACTED' && !fresh.payload.structuredData ? fresh.payload : undefined;
    const body = reread && reread.text.length >= (existingPayload?.text.length ?? 0) ? reread : existingPayload;
    if (body?.text.trim()) {
      if (GENERIC_ONNARA_TITLE.test(rawTitle)) {
        rawTitle = resolveBodyDocTitle(naming?.docTitle, pdfSource?.url, body);
        docTitle = sanitizeSegment(rawTitle.replace(/\.(?:pdf|md)$/i, ''), 140) || '공문서';
      }
      defaultName = `${BODY_FILE_PREFIX}${docTitle}.md`;
      origin = { extractedText: true, ...(body.truncated ? { truncated: true } : {}) };
      downloadUrl = markdownDataUrl(bodyMarkdown({
        title: docTitle, reportDate: naming.reportDate, sourceUrl: body.sourceFrameUrl ?? body.url,
        text: body.text, truncated: body.truncated, charCount: body.charCount,
      }));
    }
  }
  if (!downloadUrl) {
    // 2. PDF 소스가 없으면 HTML/텍스트 본문으로 PDF 생성
    let text = existingPayload?.text;
    if (!text) {
      const extracted = await dispatchContent(tabId, {
        type: 'EXTRACT',
        budgetTokens: 4000,
        purpose: 'document-detail',
        control: frameControl,
      });
      if (extracted.type === 'EXTRACTED') {
        text = extracted.payload.text;
        if (GENERIC_ONNARA_TITLE.test(rawTitle)) {
          rawTitle = resolveBodyDocTitle(naming?.docTitle, pdfSource?.url, extracted.payload);
          docTitle = sanitizeSegment(rawTitle.replace(/\.(?:pdf|md)$/i, ''), 140) || '공문서';
          defaultName = `${BODY_FILE_PREFIX}${docTitle}.pdf`;
        }
      }
    }
    try {
      const base64 = await generatePdfFromText({
        title: docTitle,
        text: text || '본문 내용이 없습니다.',
        ...(naming?.reportDate ? { reportDate: naming.reportDate } : {}),
      });
      downloadUrl = `data:application/pdf;base64,${base64}`;
      origin = { generated: true };
    } catch (err) {
      return {
        type: 'ATTACHMENTS_DOWNLOADED',
        results: [{ name: defaultName, status: 'failed', message: `본문 PDF 생성 실패: ${String(err)}` }],
      };
    }
  }

  const effectiveNaming: AttachmentNaming = naming
    ? { ...naming, docTitle }
    : { docTitle, rename: false };
  reserveDownloadName(defaultName, effectiveNaming, { preferFallback: true });
  let downloadId: number | undefined;
  try {
    downloadId = await chrome.downloads.download({ url: downloadUrl, conflictAction: 'uniquify', saveAs: false });
    if (downloadId === undefined) {
      return {
        type: 'ATTACHMENTS_DOWNLOADED',
        results: [{
          name: defaultName,
          status: 'not_started',
          message: '본문 다운로드가 시작되지 않았습니다. 브라우저 설정을 확인하세요.',
        }],
      };
    }
    const outcome = await waitForDownload(downloadId, frameControl, defaultName);
    return {
      type: 'ATTACHMENTS_DOWNLOADED',
      results: [{ name: defaultName, ...outcome, ...origin }],
    };
  } catch (error) {
    if (cancelled.has(control.id)) {
      if (downloadId !== undefined) await chrome.downloads.cancel(downloadId).catch(() => undefined);
      throw error;
    }
    return {
      type: 'ATTACHMENTS_DOWNLOADED',
      results: [{ name: defaultName, status: 'failed', message: String(error) }],
    };
  } finally {
    clearDownloadName();
  }
}

async function clickAndCatchDownload(
  tabId: number,
  item: { frameId: number; index: number; name: string },
  control: RequestControl,
): Promise<number | undefined> {
  const created: number[] = [];
  const onCreated = (download: chrome.downloads.DownloadItem) => { created.push(download.id); };
  chrome.downloads.onCreated.addListener(onCreated);
  try {
    const reply = await sendToFrame(tabId, item.frameId, { type: 'CLICK_ATTACHMENT', index: item.index, name: item.name, control });
    if (reply.type === 'FAILED') throw new Error(reply.error.hint ?? reply.error.message);
    if (reply.type !== 'ATTACHMENT_CLICKED' || !reply.clicked) throw new Error('화면이 바뀌어 첨부 항목을 다시 찾지 못했습니다.');
    const until = Math.min(control.deadline, Date.now() + DOWNLOAD_START_TIMEOUT_MS);
    while (!created.length && Date.now() < until) {
      assertCurrent(control, '', cancelled.has(control.id));
      await delay(250);
    }
    return created[0];
  } finally {
    chrome.downloads.onCreated.removeListener(onCreated);
  }
}

async function waitForDownload(downloadId: number, control: RequestControl, name: string): Promise<Omit<AttachmentDownloadResult, 'name'>> {
  while (Date.now() < control.deadline) {
    assertCurrent(control, '', cancelled.has(control.id));
    const [item] = await chrome.downloads.search({ id: downloadId });
    if (item?.state === 'complete') {
      // 링크 첨부는 내용이 HTML인 게 정상이라 오류로 보지 않는다.
      return item.mime === 'text/html' && !isHtmlAttachmentName(name)
        ? { status: 'failed', message: '파일 대신 HTML 페이지가 내려왔습니다. 로그인 상태나 다운로드 주소를 확인하세요.' }
        : { status: 'complete', downloadId, ...(item.filename ? { path: item.filename } : {}) };
    }
    if (item?.state === 'interrupted') return { status: 'failed', message: item.error || '다운로드가 중단되었습니다.' };
    await delay(500);
  }
  return { status: 'in_progress', downloadId, message: '제한 시간 안에 끝나지 않았습니다. 다운로드 목록에서 확인하세요.' };
}

async function frameUrls(tabId: number): Promise<string> {
  try {
    const frames = await chrome.webNavigation.getAllFrames({ tabId });
    return (frames ?? []).map(frame => `${frame.frameId}:${frame.url}`).sort().join('\n');
  } catch {
    return '';
  }
}

/**
 * 작업 탭에서 기다릴 목록.
 *
 * ★ 예전에는 "그 제목이 든 목록"만 기다렸다. 공유/공람 브리핑(N1)은 제목이 아니라
 *   **화면 자체**를 기다린다. 받아들이는 조건만 갈라 두고 복원·재시도 절차는 하나로 둔다 —
 *   목록 복원은 이 제품에서 가장 깨지기 쉬운 절차라, 두 벌로 갈라 두면 한쪽만 고쳐진다.
 */
interface ListTarget {
  /** 오류 문구에 쓸 이름. */
  label: string;
  /** 추출기에 함께 보낼 대상 제목(제목 칸을 고르는 데 쓴다). */
  title?: string;
  accepts(list: StructuredDocumentList | undefined): boolean;
}

function documentTarget(title: string): ListTarget {
  return {
    label: title,
    title,
    accepts: list => Boolean(list?.rows.some(row => row.title && sameDocumentTitle(row.title, title))),
  };
}

/**
 * 지정해 둔 공유/공람 목록.
 *
 * ★ `받은문서`라는 이름표를 요구하지 않는다. 온나라는 화면 제목을 목록과 **다른 프레임**에
 *   그리는 경우가 있어, 목록 프레임 안에서는 그 이름을 읽을 수 없다. 여기서 복원하는 것은
 *   **사용자가 직접 보고 지정한 그 화면**이므로, 그 자리에 표가 떴는지만 가린다.
 *   무엇을 지정했는지는 지정할 때 읽은 이름으로 화면에 계속 보여 준다.
 */
function inboxTarget(listName: string): ListTarget {
  return {
    label: listName || '받은문서',
    // 행이 없어도 목록이다. 받은문서가 0건인 날을 "읽지 못했다"로 기록하지 않는다.
    accepts: list => Boolean(list),
  };
}

async function waitForDocumentList(
  tabId: number,
  target: ListTarget,
  budgetTokens: number,
  control: RequestControl,
  location: DocumentListLocation,
): Promise<ExtractedPage> {
  const started = Date.now();
  const listDeadline = Math.min(control.deadline, started + LIST_WAIT_MS);
  let restores = 0;
  let lastRestore = 0;
  let accepted = false;
  let emptySince = 0;
  let seen = '화면을 한 번도 읽지 못함';
  while (Date.now() < listDeadline) {
    assertCurrent(control, '', cancelled.has(control.id));
    const result = await dispatchContent(tabId, { type: 'EXTRACT', budgetTokens, purpose: 'page', ...(target.title ? { targetTitle: target.title } : {}), control });
    if (result.type === 'EXTRACTED' && target.accepts(result.payload.structuredData)) {
      const found = result.payload.structuredData;
      /**
       * ★ 빈 목록은 조금 더 지켜본다.
       *
       *   머리글이 먼저 그려지고 행이 뒤따라 채워지는 화면이 있다. 그 순간을 그대로 받으면
       *   문서가 있는 날에도 "0건"으로 브리핑한다. 같은 화면이 잠시 그대로면 그때 받는다.
       */
      if (found && !found.rows.length) {
        emptySince ||= Date.now();
        if (Date.now() - emptySince < EMPTY_SETTLE_MS) { await delay(250); continue; }
      }
      return result.payload;
    }
    emptySince = 0;
    if (result.type === 'FAILED' && result.error.code === 'HOST_PERMISSION_REQUIRED') throw new ReadFailure(result.error);
    seen = result.type === 'EXTRACTED'
      ? result.payload.structuredData
        ? `${result.payload.structuredData.listName} 목록 ${result.payload.structuredData.rows.length}건에 요청 문서 없음`
        : `문서 목록 표 없음(${result.payload.charCount}자: "${result.payload.text.replace(/\s+/g, ' ').trim().slice(0, 80)}")`
      : result.type === 'FAILED' ? result.error.message : result.type;

    // 복제 탭은 스스로 이전 iframe 주소를 다시 불러온다. 그 이동이 끝나기 전에 조회 폼을
    // 보내면 뒤늦은 이동이 복원 결과를 덮어쓴다. 전송 성공만으로 복원을 끝내지 않고,
    // 목록이 끝내 나타나지 않으면 탭이 조용해진 뒤 다시 보낸다.
    const since = Date.now() - (lastRestore || started);
    const due = since >= (restores ? RESTORE_RETRY_MS : RESTORE_SETTLE_MS);
    if (due && restores < MAX_RESTORES) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab?.status !== 'loading' || since >= RESTORE_LOADING_LIMIT_MS) {
        restores++;
        lastRestore = Date.now();
        const frames = await chrome.webNavigation?.getAllFrames({ tabId }).catch(() => null);
        // 부모 경로가 맞는 프레임 하나만 실제로 전송한다. 느린 프레임이 다른 프레임을 막지 않게 동시에 묻는다.
        const replies = await Promise.all((frames?.length ? frames : [{ frameId: 0 }]).map(frame =>
          sendToFrame(tabId, frame.frameId, { type: 'RESTORE_DOCUMENT_LIST', location, control })));
        if (replies.some(reply => reply.type === 'DOCUMENT_LIST_RESTORED' && reply.restored)) accepted = true;
      }
    }
    // 최대 복원 횟수를 채우고 탭이 충분히 안정되었는데도 목록이 없으면 대기를 길게 끌지 않고 즉시 중단한다.
    if (restores >= MAX_RESTORES && since >= RESTORE_RETRY_MS) {
      break;
    }
    await delay(250);
  }
  assertCurrent(control, '', cancelled.has(control.id));
  throw new ReadFailure({
    code: 'UNKNOWN',
    message: `작업 탭에서 원본 문서 목록을 복원하지 못했습니다: ${target.label}`,
    hint: `복원 시도 ${restores}회(${accepted ? '목록 프레임에 조회 조건 전송' : '목록 프레임을 찾지 못함'}), 마지막 화면: ${seen}. `
      + '원본 목록을 새로 고쳐 문서가 그대로 있는지 확인한 뒤 다시 요청하거나, 원본에서 해당 문서를 직접 열고 요약을 요청하세요.',
  });
}

const LIST_WAIT_MS = 40_000;
/** 빈 목록을 "정말 비었다"로 받아들이기 전에 같은 화면을 지켜보는 시간. */
const EMPTY_SETTLE_MS = 1500;
const RESTORE_SETTLE_MS = 2000;
const RESTORE_RETRY_MS = 5000;
const RESTORE_LOADING_LIMIT_MS = 10_000;
const MAX_RESTORES = 3;

/** 사용자에게 그대로 보여 줄 수 있는 단계별 실패. 원문 Error 문자열로 감싸지 않는다. */
class ReadFailure extends Error {
  constructor(readonly appError: AppError) { super(appError.message); }
}

async function sendToFrame(tabId: number, frameId: number, msg: SWToContent, timeoutMs = FRAME_TIMEOUT_MS): Promise<ContentToSW> {
  try {
    return await frameTimeout((async () => {
      assertCurrent(msg.control, msg.control.expectedUrl ?? '', cancelled.has(msg.control.id));
      await chrome.scripting.executeScript({ target: { tabId, frameIds: [frameId] }, files: [INJECTED_SCRIPT] });
      assertCurrent(msg.control, msg.control.expectedUrl ?? '', cancelled.has(msg.control.id));
      return await chrome.tabs.sendMessage(tabId, msg, { frameId }) as ContentToSW;
    })(), msg.control, timeoutMs);
  } catch (error) {
    return { type: 'FAILED', error: accessError(error) };
  }
}

async function keepBackground(tabId: number, source: chrome.tabs.Tab): Promise<void> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab || typeof source.id !== 'number') return;
  // 새 창 팝업은 뒤로 보내지 않는다. 가려진 창은 문서가 hidden 상태가 되어
  // 화면에 보일 때만 본문을 그리는 뷰어가 끝내 내용을 채우지 않는다.
  if (tab.windowId !== source.windowId) return;
  if (tab.active && source.active) {
    await chrome.tabs.update(source.id, { active: true }).catch(() => undefined);
  }
}

/** 문서 열기 이후 최상위 이동이 확정된, 원본과 같은 출처의 기존 팝업 창. */
async function reusedPopup(
  tabs: Map<number, chrome.tabs.Tab>,
  before: Set<number>,
  sourceTabId: number,
  sourceUrl: string | undefined,
  openedAt: number,
): Promise<number | undefined> {
  for (const tab of tabs.values()) {
    if (!before.has(tab.id!) || tab.id === sourceTabId || !committedSince(tab.id!, openedAt) || !sameOrigin(tab.url, sourceUrl)) continue;
    const window = await chrome.windows?.get(tab.windowId).catch(() => null);
    if (window?.type === 'popup') return tab.id;
  }
  return undefined;
}

/**
 * 사용자가 이미 띄워 둔 같은 출처의 문서 조회 창 중 요청한 문서를 보여 주는 창.
 *
 * ★ 제목이 본문 어딘가에 들어 있는 것으로는 받아들이지 않는다. 관련문서·붙임에 이 제목을 적은
 *   다른 문서, "… 실시계획 변경"처럼 제목이 더 긴 문서의 첨부를 잘못 받게 된다.
 *   화면 제목이 같거나, 한 줄 전체가(앞의 "제목"을 빼고) 요청한 제목과 같을 때만 같은 문서로 본다.
 */
async function alreadyOpenDetail(
  sourceTabId: number,
  sourceUrl: string | undefined,
  title: string,
  budgetTokens: number,
  control: RequestControl,
): Promise<{ tabId: number; payload: ExtractedPage } | undefined> {
  const key = compactText(title);
  if (!key) return undefined;
  const tabs = (await chrome.tabs.query({}).catch(() => []) ?? [])
    .filter(tab => typeof tab.id === 'number' && tab.id !== sourceTabId && !workTabs.has(tab.id) && sameOrigin(tab.url, sourceUrl));
  // 온나라 탭을 여러 개 띄워 둔 사용자도 있다. 문서마다 모든 탭을 묻느라 늦어지지 않게 개수를 제한한다.
  for (const tab of tabs.slice(0, 6)) {
    if (typeof tab.id !== 'number') continue;
    if (cancelled.has(control.id) || Date.now() >= control.deadline) return undefined;
    // 사용자 창이므로 짧게 한 번만 묻는다. 대답이 없으면 평소처럼 목록에서 연다.
    const probe: RequestControl = { ...control, deadline: Math.min(control.deadline, Date.now() + OPEN_DETAIL_PROBE_MS) };
    const result = await dispatchContent(tab.id, { type: 'EXTRACT', budgetTokens, purpose: 'document-detail', targetTitle: title, control: probe })
      .catch(() => undefined);
    if (result?.type !== 'EXTRACTED' || result.payload.structuredData || result.payload.charCount < 120) continue;
    if (showsDocumentTitle(result.payload, key)) return { tabId: tab.id, payload: result.payload };
  }
  return undefined;
}

const OPEN_DETAIL_PROBE_MS = 4000;

function showsDocumentTitle(payload: ExtractedPage, key: string): boolean {
  if (compactText(payload.title) === key) return true;
  return payload.text.split('\n').some(line => compactText(line.replace(/^\s*제\s*목\s*[:：]?/, '')) === key);
}

function sameOrigin(left: string | undefined, right: string | undefined): boolean {
  try { return new URL(left ?? '').origin === new URL(right ?? '').origin; } catch { return false; }
}

function compactText(value: string): string {
  return value.toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const FRAME_TIMEOUT_MS = 8000;

/** 프레임 하나의 주입·응답 대기를 요청 마감과 프레임 한도 중 이른 쪽에서 끊는다. */
async function frameTimeout<T>(work: Promise<T>, control: RequestControl, timeoutMs = FRAME_TIMEOUT_MS): Promise<T> {
  work.catch(() => undefined);
  const ms = Math.max(0, Math.min(timeoutMs, control.deadline - Date.now()));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('프레임이 제한 시간 안에 응답하지 않았습니다.')), ms); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

function accessError(error: unknown): AppError {
  const raw = String(error);
  return /must request permission|Cannot access contents/i.test(raw)
    ? {
        code: 'HOST_PERMISSION_REQUIRED',
        message: '이 사이트의 내용을 읽을 권한이 없습니다.',
        hint: '온나라 본문과 iframe 주소에 대한 사이트 접근 권한을 허용하세요.',
      }
    : { code: 'UNKNOWN', message: '페이지 프레임에 접근할 수 없습니다.', hint: raw };
}

/* ── 유틸 ──────────────────────────────────────────────── */

/**
 * 패널이 보고 있는 창의 활성 탭.
 *
 * ★ 워커에는 창이 없다. currentWindow는 "마지막으로 초점을 받은 창"이라,
 *   문서 팝업이 떠 있으면 패널이 있는 창이 아니라 그 팝업을 돌려준다.
 *   패널이 알려 준 창을 우선한다.
 */
async function activeTab(windowId?: number): Promise<chrome.tabs.Tab | undefined> {
  if (typeof windowId === 'number') {
    const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => [] as chrome.tabs.Tab[]);
    if (tab) return tab;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

function registerPanelSyncListeners(): void {
  chrome.webNavigation.onCreatedNavigationTarget.addListener(details => {
    notePanelSpawn({ sourceTabId: details.sourceTabId, tabId: details.tabId });
  });
}

/** 작업 탭(백그라운드 읽기)의 이동은 패널과 무관하다. 사용자가 보는 탭의 화면 변화만 알린다. */
export function notifyScreenChange(details: { tabId: number; frameId: number; url?: string }): void {
  if (workTabs.has(details.tabId) || !isReportedPanelTab(details.tabId)) return;
  pushToPanel({ type: 'SCREEN_CHANGED', tabId: details.tabId, frameId: details.frameId, url: details.url ?? '' });
}

export function toSummary(tab: chrome.tabs.Tab): TabSummary {
  return {
    tabId: tab.id ?? -1,
    url: tab.url ?? '',
    title: tab.title ?? '',
    active: tab.active ?? false,
    ...(typeof tab.windowId === 'number' ? { windowId: tab.windowId } : {}),
    ...(typeof (tab.openerTabId ?? panelOpener(tab.id)) === 'number'
      ? { openedFrom: tab.openerTabId ?? panelOpener(tab.id)! }
      : {}),
  };
}

/** 패널이 닫혀 있으면 수신자가 없어 예외가 난다. 정상 상황이므로 삼킨다. */
function pushToPanel(msg: SWToPanel) {
  if (msg.type === 'TAB_CHANGED') rememberPanelTab(msg.tab);
  chrome.runtime.sendMessage(msg).catch(() => undefined);
}
