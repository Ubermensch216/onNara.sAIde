/**
 * `/검색` — 온나라 문서등록대장 상세검색 결과 테이블 카드.
 *
 * ★ 보고 항목: 번호 / 보고일자 / 제목 / 수(발)신자 / 상태(아이콘) + 개별·일괄 다운로드.
 * ★ 다운로드 기본 모드는 '공문만(body)'이며, '본문+첨부(all)' / '첨부만(attachments)'로 전환할 수 있다.
 * ★ 모든 다운로드는 기존 queueSearchResultDownloads(Automation 대기열)를 거쳐
 *   도구 탭의 진행·취소·파일 열기·이력과 일원화된다.
 */

import { useMemo, useRef, useState } from 'react';
import { useT } from '@/lib/i18n';
import type { AttachmentDownloadResult, DownloadTargetMode } from '@/lib/messaging/protocol';
import type { DocumentSearchResult, SearchResultRow } from '@/lib/onnara/search-intent';
import { queueSearchResultDownloads } from '@/lib/onnara/download';
import type { DownloadLinkAction } from '@/lib/downloads/links';
import type { PanelLink } from '@/lib/panel/links';

const INITIAL_VISIBLE = 20;

interface RowDownloadState {
  state: 'idle' | 'downloading' | 'done' | 'error';
  files?: AttachmentDownloadResult[];
  error?: string;
}

interface Props {
  result: DocumentSearchResult;
  activeTabId: number | null;
  onDownloadLink?: (action: DownloadLinkAction, downloadId: number) => void;
  onPanelLink?: (link: PanelLink) => void;
}

/** 검색 당시 온나라 출처와 일치하는 살아 있는 탭 ID를 찾는다. */
async function resolveDownloadTabId(originUrl: string, activeTabId: number | null): Promise<number | null> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.query) return activeTabId;
  let wantedOrigin = '';
  try { wantedOrigin = new URL(originUrl).origin; } catch { /* ignore */ }

  if (activeTabId !== null) {
    const active = await chrome.tabs.get(activeTabId).catch(() => null);
    if (active?.id !== undefined && (!wantedOrigin || active.url?.startsWith(wantedOrigin))) {
      return active.id;
    }
  }
  const tabs = await chrome.tabs.query({}).catch(() => [] as chrome.tabs.Tab[]);
  const matched = wantedOrigin
    ? tabs.find(t => typeof t.id === 'number' && t.url?.startsWith(wantedOrigin))
    : tabs.find(t => typeof t.id === 'number' && t.active);
  return matched?.id ?? activeTabId;
}

export function SearchResultCard({ result, activeTabId, onDownloadLink, onPanelLink }: Props) {
  const t = useT();
  // 기본 모드는 사용자 결정에 따라 '공문만(body)'으로 둔다.
  const [mode, setMode] = useState<DownloadTargetMode>('body');
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [visibleCount, setVisibleCount] = useState(INITIAL_VISIBLE);
  const [rowStates, setRowStates] = useState<Record<string, RowDownloadState>>({});
  const [batchProgress, setBatchProgress] = useState<{ done: number; total: number } | null>(null);
  const [lastJobId, setLastJobId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  const visibleRows = useMemo(() => result.rows.slice(0, visibleCount), [result.rows, visibleCount]);
  const allSelected = result.rows.length > 0 && selected.size === result.rows.length;
  const busy = batchProgress !== null;

  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set());
    } else {
      setSelected(new Set(result.rows.map(r => r.id)));
    }
  };

  const toggleOne = (id: string) => {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const runDownload = async (rows: SearchResultRow[]) => {
    if (!rows.length || busy) return;
    setErrorMsg(null);
    const tabId = await resolveDownloadTabId(result.originUrl, activeTabId);
    if (tabId === null) {
      setErrorMsg('온나라 탭이 열려 있지 않아 다운로드할 수 없습니다. 온나라에 로그인된 탭을 연 뒤 다시 시도해 주세요.');
      return;
    }

    const ac = new AbortController();
    abortRef.current = ac;
    setBatchProgress({ done: 0, total: rows.length });
    setRowStates(prev => {
      const next = { ...prev };
      for (const row of rows) next[row.id] = { state: 'downloading' };
      return next;
    });

    try {
      await queueSearchResultDownloads({
        tabId,
        result,
        rows,
        mode,
        signal: ac.signal,
        onFinished: (job, row, index) => {
          setLastJobId(job.id);
          setBatchProgress({ done: index + 1, total: rows.length });
          setRowStates(prev => ({
            ...prev,
            [row.id]: job.error
              ? { state: 'error', error: job.error.message }
              : { state: 'done', files: job.files ?? [] },
          }));
        },
      });
    } catch (err) {
      if (!ac.signal.aborted) {
        setErrorMsg(err instanceof Error ? err.message : String(err));
      }
    } finally {
      abortRef.current = null;
      setBatchProgress(null);
    }
  };

  const cancelDownload = () => {
    abortRef.current?.abort();
  };

  const selectedRows = useMemo(
    () => result.rows.filter(row => selected.has(row.id)),
    [result.rows, selected],
  );

  return (
    <section className="srch-card" aria-label={t('search.title')}>
      {/* 1. 헤더 및 적용 조건 칩 */}
      <div className="srch-head">
        <div className="srch-title-row">
          <strong className="srch-title">{result.listName || t('search.title')}</strong>
          <span className="srch-count">{t('search.count', { n: result.totalCount })}</span>
          {result.truncated && (
            <span className="srch-trunc">{t('search.truncated', { shown: result.rows.length })}</span>
          )}
        </div>
        {result.appliedLabels.length > 0 && (
          <div className="srch-chips">
            {result.appliedLabels.map((label, idx) => (
              <span key={idx} className="srch-chip">{label}</span>
            ))}
          </div>
        )}
        {result.warnings?.length ? (
          <div className="srch-warn" role="note">
            {result.warnings.map((w, idx) => <div key={idx}>{w}</div>)}
          </div>
        ) : null}
      </div>

      {/* 2. 다운로드 모드 선택 및 일괄 다운로드 툴바 */}
      {result.rows.length > 0 && (
        <div className="srch-toolbar">
          <div className="srch-mode" role="radiogroup" aria-label={t('auto.targetMode.label')}>
            {(['body', 'all', 'attachments'] as const).map(item => (
              <button
                key={item}
                type="button"
                role="radio"
                aria-checked={mode === item}
                className={`srch-mode-btn ${mode === item ? 'active' : ''}`}
                disabled={busy}
                onClick={() => setMode(item)}
              >
                {t(`auto.targetMode.${item}`)}
              </button>
            ))}
          </div>
          <div className="srch-batch">
            {busy ? (
              <>
                <span className="srch-progress" role="status">
                  {t('search.downloading', { done: batchProgress.done, total: batchProgress.total })}
                </span>
                <button type="button" className="srch-btn danger" onClick={cancelDownload}>
                  {t('search.cancel')}
                </button>
              </>
            ) : (
              <>
                {selectedRows.length > 0 && (
                  <button
                    type="button"
                    className="srch-btn primary"
                    onClick={() => void runDownload(selectedRows)}
                  >
                    <DownloadSmallIcon />
                    {t('search.downloadSelected', { n: selectedRows.length })}
                  </button>
                )}
                <button
                  type="button"
                  className="srch-btn"
                  onClick={() => void runDownload(result.rows)}
                >
                  <DownloadSmallIcon />
                  {t('search.downloadAll')}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {errorMsg && <div className="srch-error" role="alert">{errorMsg}</div>}

      {/* 3. 검색 결과 테이블 (번호 / 보고일자 / 제목 / 수(발)신자 / 상태(아이콘) / 받기) */}
      {result.rows.length === 0 ? (
        <div className="srch-empty">
          <strong>{t('search.empty')}</strong>
          <span>{t('search.emptyHint')}</span>
        </div>
      ) : (
        <div className="srch-table-wrap">
          <table className="srch-table">
            <thead>
              <tr>
                <th className="srch-col-chk">
                  <input
                    type="checkbox"
                    checked={allSelected}
                    disabled={busy}
                    aria-label={t('search.selectAll')}
                    onChange={toggleAll}
                  />
                </th>
                <th className="srch-col-num">{t('search.col.number')}</th>
                <th className="srch-col-date">{t('search.col.date')}</th>
                <th className="srch-col-title">{t('search.col.title')}</th>
                <th className="srch-col-sender">{t('search.col.sender')}</th>
                <th className="srch-col-status">{t('search.col.status')}</th>
                <th className="srch-col-act">{t('search.col.download')}</th>
              </tr>
            </thead>
            <tbody>
              {visibleRows.map(row => {
                const st = rowStates[row.id];
                const completedFile = st?.files?.find(f => f.status === 'complete' && f.downloadId !== undefined);
                return (
                  <tr key={row.id} className={selected.has(row.id) ? 'selected' : ''}>
                    <td className="srch-col-chk">
                      <input
                        type="checkbox"
                        checked={selected.has(row.id)}
                        disabled={busy}
                        aria-label={`${row.title} 선택`}
                        onChange={() => toggleOne(row.id)}
                      />
                    </td>
                    <td className="srch-col-num" title={row.rowNumber}>{row.rowNumber}</td>
                    <td className="srch-col-date" title={row.reportDate}>{row.reportDate}</td>
                    <td className="srch-col-title" title={row.reporter ? `${row.title}\n보고자: ${row.reporter}` : row.title}>
                      <span className="srch-doc-title">
                        {row.hasAttachment && (
                          <span className="srch-clip" title="붙임 파일 있음" aria-label="붙임 있음">
                            <ClipIcon />
                          </span>
                        )}
                        <span>{row.title}</span>
                      </span>
                    </td>
                    <td className="srch-col-sender" title={row.sender}>{row.sender || '-'}</td>
                    <td className="srch-col-status">
                      <StatusIconBadge status={row.status} />
                    </td>
                    <td className="srch-col-act">
                      {st?.state === 'downloading' ? (
                        <span className="srch-spin" aria-label="다운로드 중" title="다운로드 중" />
                      ) : st?.state === 'done' && completedFile?.downloadId !== undefined && onDownloadLink ? (
                        <span className="srch-done-links">
                          <button
                            type="button"
                            className="srch-link-btn"
                            title="내려받은 파일 열기"
                            onClick={() => onDownloadLink('open', completedFile.downloadId!)}
                          >
                            {t('search.openFile')}
                          </button>
                          <button
                            type="button"
                            className="srch-link-btn"
                            title="저장 폴더 열기"
                            onClick={() => onDownloadLink('show', completedFile.downloadId!)}
                          >
                            {t('search.openFolder')}
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          className={`srch-row-dl ${st?.state === 'error' ? 'err' : ''}`}
                          disabled={busy}
                          title={st?.state === 'error' ? `실패: ${st.error} (다시 시도)` : `${row.title} ${t('search.downloadOne')}`}
                          aria-label={`${row.title} ${t('search.downloadOne')}`}
                          onClick={() => void runDownload([row])}
                        >
                          <DownloadSmallIcon />
                        </button>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {/* 4. 하단 더 보기 / 도구 탭 이동 */}
      {(result.rows.length > visibleCount || (lastJobId && onPanelLink)) && (
        <div className="srch-foot">
          {result.rows.length > visibleCount && (
            <button
              type="button"
              className="srch-link-btn"
              onClick={() => setVisibleCount(c => c + INITIAL_VISIBLE)}
            >
              {t('search.showMore', { n: result.rows.length - visibleCount })}
            </button>
          )}
          <div className="spacer" />
          {lastJobId && onPanelLink && (
            <button
              type="button"
              className="srch-link-btn"
              onClick={() => onPanelLink({ tab: 'automation', jobId: lastJobId })}
            >
              {t('search.viewInTools')}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/* ── 온나라 처리 상태 아이콘 ─────────────────────────────── */

type StatusTone = 'ok' | 'accent' | 'warn' | 'danger' | 'muted';

function statusMeta(status: string): { tone: StatusTone; kind: string; label: string } {
  const s = status.replace(/\s+/g, '');
  if (!s) return { tone: 'muted', kind: 'unknown', label: '상태 없음' };
  if (s.includes('반송')) return { tone: 'danger', kind: 'return', label: status };
  if (s.includes('발송대기')) return { tone: 'warn', kind: 'wait', label: status };
  if (s.includes('발송안함')) return { tone: 'muted', kind: 'nosend', label: status };
  if (s.includes('발송')) return { tone: 'accent', kind: 'send', label: status };
  if (s.includes('접수')) return { tone: 'ok', kind: 'recv', label: status };
  if (s.includes('담당확인')) return { tone: 'accent', kind: 'check', label: status };
  if (s.includes('이송')) return { tone: 'accent', kind: 'transfer', label: status };
  if (s.includes('경유')) return { tone: 'warn', kind: 'via', label: status };
  if (s.includes('종료') || s.includes('완료')) return { tone: 'muted', kind: 'done', label: status };
  return { tone: 'muted', kind: 'unknown', label: status };
}

export function StatusIconBadge({ status }: { status: string }) {
  const meta = statusMeta(status);
  return (
    <span
      className={`srch-status tone-${meta.tone}`}
      title={meta.label}
      aria-label={meta.label}
      data-status={meta.label}
    >
      <StatusSvg kind={meta.kind} />
    </span>
  );
}

function StatusSvg({ kind }: { kind: string }) {
  switch (kind) {
    case 'recv':
      // 접수: 들어오는 화살표
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M12 3v12m0 0l-4-4m4 4l4-4" />
          <path d="M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" />
        </svg>
      );
    case 'send':
      // 발송: 종이비행기/발신 화살표
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M22 2L11 13" />
          <path d="M22 2l-7 20-4-9-9-4 20-7z" />
        </svg>
      );
    case 'wait':
      // 발송대기: 시계
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 7v5l3 2" />
        </svg>
      );
    case 'return':
      // 반송: 되돌림 화살표
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M9 14L4 9l5-5" />
          <path d="M20 20v-7a4 4 0 0 0-4-4H4" />
        </svg>
      );
    case 'transfer':
      // 이송: 우측 전달 화살표
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M5 12h14m-5-5l5 5-5 5" />
        </svg>
      );
    case 'via':
      // 경유: 우회 화살표
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="6" cy="18" r="2.5" />
          <circle cx="18" cy="6" r="2.5" />
          <path d="M8.5 18H13a3 3 0 0 0 3-3V8.5" />
        </svg>
      );
    case 'nosend':
      // 발송안함: 금지 원
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M5.6 5.6l12.8 12.8" />
        </svg>
      );
    case 'check':
    case 'done':
      // 담당확인 / 종료: 체크 원
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M8.5 12.5l2.5 2.5 4.5-5" />
        </svg>
      );
    default:
      return (
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <circle cx="12" cy="12" r="9" />
          <path d="M12 8h.01M12 12v4" />
        </svg>
      );
  }
}

function DownloadSmallIcon() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
      <polyline points="7 10 12 15 17 10" />
      <line x1="12" y1="15" x2="12" y2="3" />
    </svg>
  );
}

function ClipIcon() {
  return (
    <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21.44 11.05l-9.19 9.19a6 6 0 0 1-8.49-8.49l9.19-9.19a4 4 0 0 1 5.66 5.66l-9.2 9.19a2 2 0 0 1-2.83-2.83l8.49-8.48" />
    </svg>
  );
}
