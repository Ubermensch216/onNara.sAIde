/**
 * 공유/공람 탭 — 공유/공람 브리핑(N1 · 계획서 S09).
 *
 * ★ 이 탭은 **본문을 열지 않는다.** 온나라 `공유/공람 > 받은문서` 목록 표만 읽는다.
 *   그래서 확인해도 문서가 `미열람` 그대로 남는다. 그 사실을 머리말에 수치로 보인다 —
 *   모델의 주장이 아니라 코드가 목록의 열람 칸을 대조해 센 값이다.
 *
 * ★ 보여 주는 것은 "이번에 새로 들어온 것"이 아니라 **아직 처리하지 않은 것**이다.
 *   새 문서만 보이면 아침에 알림을 못 본 날 화면이 비어 있다.
 */

import { useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n';
import type { AppError, TabSummary } from '@/lib/messaging/protocol';
import type { Settings } from '@/lib/storage/settings';
import { isRestrictedUrl } from '@/lib/messaging/protocol';
import type { ErrorPresentation } from '@/lib/errors/describe';
import { requestAccessForError, requestAllUrls } from '@/lib/permissions';
import {
  clearInboxError, clearInboxFocus, clearInboxScan, closeTaskDraft, collectAndBrief, designateInbox, dismissDoc, dismissDocs,
  groupDocs, loadInbox, openTaskDraft, pendingDocs, reclassifyInbox, useInbox, type TaskDraftSession,
} from '@/lib/inbox/panel';
import type { InboxCategory, InboxDoc } from '@/lib/inbox/types';
import { ErrorBanner } from './ErrorBanner';
import { InboxTaskDraft } from './InboxTaskDraft';
import { InboxFeedback } from './InboxFeedback';
import { InboxKeywordPicker, KeywordAddIcon } from './InboxKeywordPicker';
import { InboxScan } from './InboxScan';
import { loadFeedbackMap, type FeedbackVerdict } from '@/lib/feedback/store';
import { hasMyWorkKeywords } from '@/lib/inbox/classify-rules';
import { loadInboxFeedbackMap, type InboxFeedbackExample } from '@/lib/inbox/personalize';

interface Props {
  tab: TabSummary | null;
  settings: Settings;
  /** 일정으로 등록한 뒤 "일정 탭에서 보기"를 눌렀을 때. */
  onOpenSchedule: (taskId: number) => void;
}

const CATEGORY_KEY: Record<InboxCategory, 'inbox.cat.deadline' | 'inbox.cat.mine' | 'inbox.cat.notice' | 'inbox.cat.filtered'> = {
  deadline: 'inbox.cat.deadline',
  mine: 'inbox.cat.mine',
  notice: 'inbox.cat.notice',
  filtered: 'inbox.cat.filtered',
};

function clock(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
}

export function InboxPanel({ tab, settings, onOpenSchedule }: Props) {
  const t = useT();
  const { docs, briefing, lastRun, location, loaded, running, error, focus, draft, dismissing, dismissingKeys, scan } = useInbox();
  const [spotlight, setSpotlight] = useState<string | null>(null);
  const [showFiltered, setShowFiltered] = useState(false);
  const [selectedNotice, setSelectedNotice] = useState<Set<string>>(() => new Set());
  const [confirmBulk, setConfirmBulk] = useState<'all' | 'selected' | null>(null);
  /** 제목 키워드 선택기가 열려 있는 단순 공람 문서 키. 한 번에 하나만 연다. */
  const [keywordPickerKey, setKeywordPickerKey] = useState<string | null>(null);
  /** 이미 눌러 둔 관심도 평가. 한 번에 읽어 카드에 나눠 준다(B4). */
  const [verdicts, setVerdicts] = useState<Map<string, FeedbackVerdict>>(new Map());
  const [examples, setExamples] = useState<Map<string, InboxFeedbackExample>>(new Map());
  const refreshFeedback = async () => {
    const [nextVerdicts, nextExamples] = await Promise.all([loadFeedbackMap('inbox-relevance'), loadInboxFeedbackMap()]);
    setVerdicts(nextVerdicts);
    setExamples(nextExamples);
  };

  /** 내 업무 키워드 목록. 바뀌면(등록·삭제) 저장된 문서도 다시 분류한다. */
  const keywordsKey = settings.briefingKeywords.join('\n');
  const hasKeywords = hasMyWorkKeywords(settings.briefingKeywords);

  // ★ 내 업무는 설정에 등록한 키워드로만 정한다. 패널을 열 때와 키워드가 바뀔 때 저장된 문서에 다시 적용한다.
  useEffect(() => { void loadInbox().then(() => reclassifyInbox(settings.briefingKeywords)); }, [keywordsKey]);
  useEffect(() => { void refreshFeedback(); }, []);

  useEffect(() => {
    if (!focus || !loaded) return;
    setSpotlight(focus.key);
    clearInboxFocus();
  }, [focus, loaded]);

  const pending = useMemo(() => pendingDocs(docs), [docs]);
  const groups = useMemo(() => groupDocs(pending), [pending]);
  const noticeDocs = useMemo(() => groups.find(group => group.category === 'notice')?.docs ?? [], [groups]);
  const noticeKeys = useMemo(() => new Set(noticeDocs.map(doc => doc.key)), [noticeDocs]);
  const selectedNoticeDocs = useMemo(
    () => noticeDocs.filter(doc => selectedNotice.has(doc.key)),
    [noticeDocs, selectedNotice],
  );
  const allNoticeSelected = noticeDocs.length > 0 && selectedNoticeDocs.length === noticeDocs.length;
  const someNoticeSelected = selectedNoticeDocs.length > 0 && !allNoticeSelected;
  const filtered = useMemo(() => docs.filter(doc => doc.category === 'filtered' && !doc.dismissedAt), [docs]);

  useEffect(() => {
    setSelectedNotice(prev => {
      if (!prev.size) return prev;
      let changed = false;
      const next = new Set<string>();
      for (const key of prev) {
        if (noticeKeys.has(key)) next.add(key);
        else changed = true;
      }
      return changed ? next : prev;
    });
  }, [noticeKeys]);

  useEffect(() => {
    if (confirmBulk === 'selected' && selectedNoticeDocs.length === 0) setConfirmBulk(null);
    if (confirmBulk === 'all' && noticeDocs.length === 0) setConfirmBulk(null);
  }, [confirmBulk, selectedNoticeDocs.length, noticeDocs.length]);

  useEffect(() => {
    if (keywordPickerKey && !noticeKeys.has(keywordPickerKey)) setKeywordPickerKey(null);
  }, [keywordPickerKey, noticeKeys]);

  const toggleNoticeSelect = (key: string) => {
    setConfirmBulk(null);
    setSelectedNotice(prev => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const toggleNoticeSelectAll = () => {
    setConfirmBulk(null);
    setSelectedNotice(allNoticeSelected ? new Set() : new Set(noticeDocs.map(doc => doc.key)));
  };

  const canDesignate = Boolean(tab && !isRestrictedUrl(tab.url));

  /** 오류 배너가 알려 온 동작을 실제로 실행한다. 실패한 일을 다시 해 주는 데까지가 한 벌이다. */
  const retryFailedWork = () => {
    clearInboxError();
    if (!location) { if (tab) void designateInbox(tab); return; }
    void collectAndBrief(tab, settings, 'manual');
  };

  /**
   * 오류 배너의 해결 버튼.
   *
   * ★ 권한 요청이 이 핸들러의 **첫 동작**이어야 한다. 앞에 await가 끼면 사용자 제스처가
   *   소실돼 크롬이 요청을 거부한다(permissions.ts).
   *
   * ★ 목록이 다른 주소의 iframe에 실려 오면 탭 주소만 허용해서는 풀리지 않는다.
   *   오류가 지목한 주소(`origins`)까지 함께 요청한다.
   */
  const handleErrorAction = (action: NonNullable<ErrorPresentation['action']>) => {
    switch (action) {
      case 'grant-host':
        void requestAccessForError(error, tab?.url).then(granted => { if (granted) retryFailedWork(); });
        break;
      case 'grant-all':
        void requestAllUrls().then(granted => { if (granted) retryFailedWork(); });
        break;
      case 'open-settings':
        chrome.runtime.openOptionsPage();
        break;
      case 'retry':
        retryFailedWork();
        break;
    }
  };

  return (
    <div className="inbox">
      {error && <ErrorBanner error={error} model={settings.model} onClose={clearInboxError} onAction={handleErrorAction} />}

      <section className="inbox-head" aria-busy={running}>
        <div className="inbox-head-row">
          <strong>{t('inbox.title')}</strong>
          <span className="spacer" />
          <button type="button" className={`inbox-btn primary inbox-check${running ? ' is-checking' : ''}`} disabled={running || !location}
            onClick={() => void collectAndBrief(tab, settings, 'manual')}>
            {running && <span className="inbox-check-dot" aria-hidden="true" />}
            <span>{running ? t('inbox.checking') : t('inbox.checkNow')}</span>
          </button>
        </div>

        {/* ★ 방금 한 분류를 한 건씩 되짚는다. 무엇이 왜 내 업무가 되었는지 눈으로 따라갈 수 있어야 한다. */}
        <InboxScan running={running} scan={scan} onDone={clearInboxScan} />

        {!location && (
          <div className="inbox-setup">
            <strong>{t('inbox.notSet')}</strong>
            <p>{t('inbox.notSetBody')}</p>
            <button type="button" className="inbox-btn primary" disabled={!canDesignate || running}
              onClick={() => { if (tab) void designateInbox(tab); }}>
              {t('inbox.designate')}
            </button>
          </div>
        )}

        {/* ★ 열람 상태는 바뀐 때만 말한다. 그대로인 것은 머리말을 차지할 이유가 없다. */}
        {briefing ? (
          <div className="inbox-stats">
            <span>{t('inbox.lastRun', { time: clock(briefing.at), n: briefing.scanned })}</span>
            <span className="inbox-new">{t('inbox.newCount', { n: briefing.groups.reduce((sum, group) => sum + group.docs.length, 0) })}</span>
            {Boolean(briefing.readState.changed) && (
              <span className="inbox-warn">{t('inbox.readChanged', { n: briefing.readState.changed })}</span>
            )}
            {Boolean(briefing.markedRead) && <span className="inbox-warn">{t('inbox.markedRead', { n: briefing.markedRead! })}</span>}
          </div>
        ) : (
          <div className="inbox-stats">
            <span>{lastRun ? t('inbox.lastRun', { time: clock(lastRun.at), n: lastRun.scanned }) : t('inbox.never')}</span>
            <span className="auto-muted">{t('inbox.readOnlyList')}</span>
          </div>
        )}

        {lastRun?.error && <p className="inbox-skipped">{t('inbox.skipped', { reason: lastRun.error })}</p>}
      </section>

      {/* ★ 키워드를 등록하지 않았으면 어떤 문서도 `내 업무로 보임`이 되지 않는다. 그 사실과 해결 길을 먼저 알린다. */}
      {!hasKeywords && (
        <section className="inbox-setup inbox-keywords-empty" role="note">
          <strong>{t('inbox.noKeywords')}</strong>
          <p>{t('inbox.noKeywordsBody')}</p>
          <button type="button" className="inbox-btn primary" onClick={() => chrome.runtime.openOptionsPage()}>
            {t('inbox.noKeywordsAction')}
          </button>
        </section>
      )}

      {loaded && !pending.length && (
        <section className="inbox-empty">
          <strong>{t('inbox.empty')}</strong>
          <p>{t('inbox.emptyHint')}</p>
        </section>
      )}

      {groups.map(group => {
        const isNotice = group.category === 'notice';
        const bulkTargets = confirmBulk === 'all' ? group.docs : selectedNoticeDocs;
        return (
          <section className="auto-section" key={group.category}>
            <div className="auto-section-head">
              <span className="auto-section-title">{t(CATEGORY_KEY[group.category])}</span>
              <span className="auto-section-count">{group.docs.length}</span>
            </div>
            {isNotice && (
              <>
                <div className="inbox-notice-bar">
                  <label className="inbox-select-all">
                    <input
                      type="checkbox"
                      checked={allNoticeSelected}
                      ref={node => { if (node) node.indeterminate = someNoticeSelected; }}
                      disabled={Boolean(dismissing)}
                      onChange={toggleNoticeSelectAll}
                    />
                    <span>
                      {selectedNoticeDocs.length > 0
                        ? t('inbox.notice.selectedCount', { n: selectedNoticeDocs.length })
                        : t('inbox.notice.selectAll')}
                    </span>
                  </label>
                  <span className="spacer" />
                  <button
                    type="button"
                    className="inbox-btn inbox-btn-sm"
                    disabled={Boolean(dismissing) || selectedNoticeDocs.length === 0}
                    title={t('inbox.notice.dismissSelectedHint')}
                    onClick={() => setConfirmBulk(current => current === 'selected' ? null : 'selected')}
                  >
                    {selectedNoticeDocs.length > 0
                      ? t('inbox.notice.dismissSelectedCount', { n: selectedNoticeDocs.length })
                      : t('inbox.notice.dismissSelected')}
                  </button>
                  <button
                    type="button"
                    className="inbox-btn inbox-btn-sm"
                    disabled={Boolean(dismissing)}
                    title={t('inbox.notice.dismissAllHint')}
                    onClick={() => setConfirmBulk(current => current === 'all' ? null : 'all')}
                  >
                    {t('inbox.notice.dismissAll', { n: group.docs.length })}
                  </button>
                </div>

                {confirmBulk && !dismissing && bulkTargets.length > 0 && (
                  <div className="inbox-bulk-confirm" role="region" aria-label={t('inbox.notice.confirmTitle')}>
                    <p className="inbox-bulk-confirm-text">
                      {confirmBulk === 'all'
                        ? t('inbox.notice.confirmAll', { n: bulkTargets.length })
                        : t('inbox.notice.confirmSelected', { n: bulkTargets.length })}
                    </p>
                    <div className="inbox-bulk-confirm-actions">
                      <button
                        type="button"
                        className="inbox-btn primary inbox-btn-sm"
                        onClick={() => {
                          setConfirmBulk(null);
                          void dismissDocs(bulkTargets, tab);
                        }}
                      >
                        {t('inbox.notice.confirmProceed', { n: bulkTargets.length })}
                      </button>
                      <button
                        type="button"
                        className="inbox-btn inbox-btn-sm"
                        onClick={() => setConfirmBulk(null)}
                      >
                        {t('inbox.notice.confirmCancel')}
                      </button>
                    </div>
                  </div>
                )}

                {dismissing === 'bulk' && (
                  <div className="inbox-bulk-progress" role="status" aria-live="polite">
                    <span className="inbox-check-dot" aria-hidden="true" />
                    <span>{t('inbox.notice.dismissingBulk', { n: dismissingKeys.length })}</span>
                  </div>
                )}
              </>
            )}
            <ul className="inbox-list">
              {group.docs.map(doc => (
                <InboxCard key={doc.key} doc={doc} lit={spotlight === doc.key}
                  selectable={isNotice}
                  selected={isNotice && selectedNotice.has(doc.key)}
                  onToggleSelect={isNotice ? () => toggleNoticeSelect(doc.key) : undefined}
                  keywordPickerOpen={isNotice && keywordPickerKey === doc.key}
                  onToggleKeywordPicker={isNotice ? () => {
                    if (draft?.key === doc.key) closeTaskDraft();
                    setKeywordPickerKey(current => current === doc.key ? null : doc.key);
                  } : undefined}
                  onCloseKeywordPicker={() => setKeywordPickerKey(current => current === doc.key ? null : current)}
                  verdict={verdicts.get(doc.key)} example={examples.get(doc.key)} onFeedbackSaved={refreshFeedback} onOpenSchedule={onOpenSchedule}
                  tab={tab} settings={settings} draft={draft?.key === doc.key ? draft : null} />
              ))}
            </ul>
          </section>
        );
      })}

      {filtered.length > 0 && (
        <section className="auto-section">
          <button type="button" className="inbox-fold" onClick={() => setShowFiltered(value => !value)}>
            {t('inbox.filtered', { n: filtered.length })}
          </button>
          {showFiltered && (
            <ul className="inbox-list">
              {filtered.slice(0, 50).map(doc => (
                <InboxCard key={doc.key} doc={doc} lit={false}
                  verdict={verdicts.get(doc.key)} example={examples.get(doc.key)} onFeedbackSaved={refreshFeedback} onOpenSchedule={onOpenSchedule}
                  tab={tab} settings={settings} draft={draft?.key === doc.key ? draft : null} />
              ))}
            </ul>
          )}
        </section>
      )}
    </div>
  );
}

interface CardProps {
  doc: InboxDoc;
  lit: boolean;
  selectable?: boolean;
  selected?: boolean;
  onToggleSelect?: () => void;
  keywordPickerOpen?: boolean;
  onToggleKeywordPicker?: () => void;
  onCloseKeywordPicker?: () => void;
  verdict?: FeedbackVerdict | undefined;
  example?: InboxFeedbackExample | undefined;
  onFeedbackSaved: () => Promise<void>;
  onOpenSchedule: (taskId: number) => void;
  /** 본문을 읽을 때 쓸 탭. 받은문서 목록을 보고 있어야 한다. */
  tab: TabSummary | null;
  settings: Settings;
  /** 이 문서를 일정으로 옮기는 중이면 그 진행 상태. */
  draft: TaskDraftSession | null;
}

function InboxCard({
  doc, lit, selectable = false, selected = false, onToggleSelect,
  keywordPickerOpen = false, onToggleKeywordPicker, onCloseKeywordPicker,
  verdict, example, onFeedbackSaved, onOpenSchedule, tab, settings, draft,
}: CardProps) {
  const t = useT();
  const dismissing = useInbox(state => state.dismissing);
  const dismissingKeys = useInbox(state => state.dismissingKeys);
  const isDismissingThis = dismissing === doc.key || dismissingKeys.includes(doc.key);
  const meta = [doc.department, doc.sender, doc.reportDate].filter(Boolean);
  return (
    <li className={`inbox-item ${doc.category} ${lit ? 'lit' : ''} ${selected ? 'is-selected' : ''}`}>
      <div className="inbox-item-head">
        {selectable && (
          <input
            type="checkbox"
            className="inbox-item-check"
            checked={selected}
            disabled={Boolean(dismissing)}
            aria-label={t('inbox.notice.selectItem', { title: doc.title })}
            onChange={onToggleSelect}
          />
        )}
        <span className="inbox-item-title">{doc.title}</span>
        {doc.dueDate && <span className="inbox-due">{doc.dueDate.slice(5)}</span>}
      </div>
      <div className="inbox-item-meta">
        {meta.map(value => <span key={value}>{value}</span>)}
        {doc.hasAttachment && <span>{t('inbox.attachment')}</span>}
        {doc.readState === 'unread' && <span className="inbox-unread">●</span>}
      </div>
      {/* ★ 왜 이 갈래인지 반드시 보인다. 이유를 모르는 분류는 아무도 믿지 않는다. */}
      <p className="inbox-reason">{doc.reason}</p>
      <div className="inbox-actions">
        {doc.taskId ? (
          <button type="button" className="inbox-link" onClick={() => onOpenSchedule(doc.taskId!)}>{t('inbox.registered')}</button>
        ) : (
          /* ★ 누르는 순간 등록되지 않는다. 본문을 열면 열람 기록이 남으므로 먼저 그 사실을 알린다. */
          <button type="button" className="inbox-btn" title={t('inbox.registerHint')}
            aria-expanded={Boolean(draft)} onClick={() => { onCloseKeywordPicker?.(); openTaskDraft(doc); }}>
            {t('inbox.register')}
          </button>
        )}
        {doc.category === 'notice' && onToggleKeywordPicker && (
          <button
            type="button"
            className={`inbox-icon-btn${keywordPickerOpen ? ' is-open' : ''}`}
            disabled={Boolean(dismissing)}
            aria-label={t('inbox.kw.open')}
            aria-expanded={keywordPickerOpen}
            title={t('inbox.kw.openHint')}
            onClick={onToggleKeywordPicker}
          >
            <KeywordAddIcon />
          </button>
        )}
        {/* ★ 분류가 맞았는지 한 번 누르는 것으로 받는다(B4). 이 수치가 관심도 학습의 표본이 된다. */}
        {doc.category !== 'filtered' && <InboxFeedback doc={doc} settings={settings} initial={verdict} example={example} onSaved={onFeedbackSaved} />}
        <span className="spacer" />
        {/* ★ 넘기면 목록에서 읽기처리를 누른다. 되돌릴 수 없으므로 제목 풍선에 적어 둔다. */}
        <button type="button" className="inbox-link" disabled={Boolean(dismissing)}
          title={t('inbox.dismissHint')}
          onClick={() => void dismissDoc(doc, tab)}>
          {isDismissingThis ? t('inbox.dismissing') : t('inbox.dismiss')}
        </button>
      </div>
      {keywordPickerOpen && onCloseKeywordPicker && (
        <InboxKeywordPicker
          doc={doc}
          existingKeywords={settings.briefingKeywords}
          onApplied={async feedbackCleared => { if (feedbackCleared) await onFeedbackSaved(); }}
          onClose={onCloseKeywordPicker}
        />
      )}
      {draft && <InboxTaskDraft doc={doc} session={draft} tab={tab} settings={settings} />}
    </li>
  );
}
