/**
 * 기안 코파일럿 · 비식별화 탭 — safeDoc 엔진으로 기안기 제목·본문의 개인정보를 찾아 가린다.
 *
 * 흐름(safeDoc의 열기 → 검토 → 저장을 기안기에 맞춤)
 *   1. 불러오기: 기안기 제목·본문을 읽는다(퇴고 탭과 같은 DRAFT_GET_BODY_TEXT).
 *   2. 검토: 규칙 탐지 결과를 후보마다 처리/제외로 정한다. 내 PC Ollama면 AI 추가 탐지를 이어 돌릴 수 있다.
 *   3. 반영: 미확인이 없을 때만 결과를 만든다. 반영 직전에 기안기를 다시 읽어 불러온 뒤 바뀌지 않았는지 확인하고,
 *      확인 팝업에서 승인해야 제목·본문을 교체한다(DRAFT_REPLACE_FIELDS · purpose 'deidentify').
 *
 * ★ 후보·원문은 이 탭의 메모리에만 둔다. 저장소·로그에 남기지 않고, 대응표도 만들지 않는다.
 * ★ 후보 객체는 safeDoc처럼 제자리에서 고친다(AI 병합이 같은 객체를 넓히거나 미확인으로 되돌린다).
 *   그래서 목록은 ref에 두고, 바뀔 때마다 rev를 올려 다시 그린다.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import type { Settings } from '@/lib/storage/settings';
import { messageOrigin, validatePostMessageEvent } from '@/lib/messaging/draft-protocol';
import { normalizeSpellText } from '@/lib/onnara/spell-guard';
import {
  ACTION_LABELS,
  PART_LABELS,
  PRESETS,
  DEFAULT_PRESET,
  LEGAL_BASES,
  REVIEW_STATES,
  SELECTABLE_TYPES,
  addValueCandidates,
  applyDraftDeidentify,
  canUseAiDetection,
  checkAiForDeidentify,
  confidenceLabel,
  describeIncomplete,
  detectDraftPii,
  effectiveAction,
  findResidue,
  isCertain,
  policiesFor,
  previewFor,
  residueToCandidates,
  reviewCounts,
  runDraftAiDetection,
  setReviewState,
  sortCandidates,
  typeLabel,
  type DraftCandidate,
  type DraftFields,
  type PiiAction,
  type PiiType,
  type PresetKey,
} from '@/lib/deidentify/draft';
import { MaterialIcon } from './MaterialIcon';

export interface DeidentifyTabProps {
  settings: Settings;
  needsOpenBody?: boolean;
  hasWriteBodyBtn?: boolean;
  onOpenBodyClick?: () => void;
  onShowToast?: (message: string) => void;
}

function parentOrigin(): string {
  if (window.parent === window) return messageOrigin(location.href) || location.origin;
  const p = new URLSearchParams(location.search).get('parentOrigin') || document.referrer;
  return messageOrigin(p) || location.origin;
}

const ACTIONS: PiiAction[] = ['REPLACE', 'MASK_PART', 'MASK_ALL', 'DELETE'];
const PRESET_KEYS: PresetKey[] = ['external', 'publish', 'internal'];

/** 문맥 줄에서 값 부분만 굵게 보인다. 문맥은 공백이 접혀 있어 값을 다시 찾는다. */
function ContextLine({ context, value }: { context: string; value: string }) {
  const at = context.indexOf(value);
  if (at < 0) return <span>{context}</span>;
  return (
    <span>
      {context.slice(0, at)}
      <mark className="bg-amber-100 text-amber-900 font-semibold rounded px-0.5">{value}</mark>
      {context.slice(at + value.length)}
    </span>
  );
}

export function DeidentifyTab({ settings, needsOpenBody, hasWriteBodyBtn, onOpenBodyClick, onShowToast }: DeidentifyTabProps) {
  const showToast = (msg: string) => onShowToast?.(msg);

  // ── 1. 불러온 제목·본문 ──
  const [fields, setFields] = useState<DraftFields>({ title: '', body: '' });
  const [isFetching, setIsFetching] = useState(false);
  const fetchReqRef = useRef<string | null>(null);

  // ── 2. 후보 목록(제자리 수정) ──
  const listRef = useRef<DraftCandidate[]>([]);
  const [detected, setDetected] = useState(false);
  const [rev, setRev] = useState(0);
  const refresh = () => setRev((v) => v + 1);
  const [preset, setPreset] = useState<PresetKey>(DEFAULT_PRESET);
  /** 1번 칸 접기. 찾기를 마치면 검토 칸이 넓게 보이도록 접고, 초기화·새로 불러오기에서는 다시 편다. */
  const [step1Folded, setStep1Folded] = useState(false);
  const [filter, setFilter] = useState<'pending' | 'all'>('all');
  const [manualValue, setManualValue] = useState('');
  const [manualType, setManualType] = useState<PiiType>('PERSON_NAME');

  // ── AI 추가 탐지 ──
  const [aiRunning, setAiRunning] = useState(false);
  const [aiProgress, setAiProgress] = useState('');
  const [aiNote, setAiNote] = useState<{ level: 'ok' | 'warn' | 'error'; text: string } | null>(null);
  const aiAbortRef = useRef<AbortController | null>(null);
  const aiAllowed = canUseAiDetection(settings.endpoint);

  // ── 3. 반영 ──
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isApplying, setIsApplying] = useState(false);
  const verifyReqRef = useRef<string | null>(null);
  const applyReqRef = useRef<string | null>(null);
  const [appliedOnce, setAppliedOnce] = useState(false);

  const policies = useMemo(() => policiesFor(preset), [preset]);

  // eslint-disable-next-line react-hooks/exhaustive-deps
  const list = useMemo(() => sortCandidates(listRef.current), [rev]);
  const counts = useMemo(() => reviewCounts(list), [list]);
  const certain = useMemo(() => list.filter(isCertain), [list]);
  const residue = useMemo(() => (detected ? findResidue(fields, list) : []), [detected, fields, list]);
  const result = useMemo(
    () => (detected && counts.pending === 0 && counts.process > 0 ? applyDraftDeidentify(fields, list, policies) : null),
    [detected, counts.pending, counts.process, fields, list, policies],
  );
  const visible = filter === 'pending' ? list.filter((c) => c.reviewState === REVIEW_STATES.PENDING) : list;

  const resetCandidates = () => {
    aiAbortRef.current?.abort();
    listRef.current = [];
    setDetected(false);
    setStep1Folded(false);
    setAiNote(null);
    setAppliedOnce(false);
    refresh();
  };

  // 부모(기안기) 응답 수신
  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!validatePostMessageEvent(event, parentOrigin(), window.parent)) return;
      const data = event.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'DRAFT_BODY_TEXT_RESPONSE') {
        const title = typeof data.title === 'string' ? normalizeSpellText(data.title).trim() : '';
        const body = typeof data.text === 'string' ? normalizeSpellText(data.text).trim() : '';

        // 반영 직전 재확인 응답
        if (verifyReqRef.current && data.requestId === verifyReqRef.current) {
          verifyReqRef.current = null;
          finishVerify({ title, body });
          return;
        }
        if (!fetchReqRef.current || data.requestId !== fetchReqRef.current) return;
        fetchReqRef.current = null;
        setIsFetching(false);
        if (title || body) {
          setFields({ title, body });
          resetCandidates();
          showToast(`기안기 제목·본문을 불러왔습니다. (제목 ${title.length}자, 본문 ${body.length}자)`);
        } else {
          showToast('기안기에서 제목·본문을 찾지 못했습니다. 본문작성 창이 열려 있는지 확인해 주세요.');
        }
      } else if (data.type === 'DRAFT_REPLACE_FIELDS_RESULT') {
        if (!applyReqRef.current || data.requestId !== applyReqRef.current) return;
        applyReqRef.current = null;
        setIsApplying(false);
        if (data.success) setAppliedOnce(true);
        showToast(typeof data.message === 'string' && data.message ? data.message : data.success ? '기안기에 반영되었습니다.' : '반영하지 못했습니다.');
      }
    };
    window.addEventListener('message', handleMessage);
    return () => window.removeEventListener('message', handleMessage);
    // finishVerify는 최신 목록을 ref로 읽으므로 한 번만 등록해도 된다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 탭을 열면 한 번 불러온다. 탭을 떠나면 진행 중인 AI 탐지를 멈추고 후보를 비운다.
  useEffect(() => {
    requestFetch();
    return () => {
      aiAbortRef.current?.abort();
      listRef.current = [];
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const requestFetch = () => {
    const requestId = `deid_body_${Date.now()}`;
    fetchReqRef.current = requestId;
    setIsFetching(true);
    window.parent.postMessage({ type: 'DRAFT_GET_BODY_TEXT', requestId }, parentOrigin());
    setTimeout(() => {
      if (fetchReqRef.current !== requestId) return;
      fetchReqRef.current = null;
      setIsFetching(false);
      showToast('기안기에서 응답이 없습니다. 본문작성 창이 열려 있는지 확인해 주세요.');
    }, 4000);
  };

  // ── 탐지 ──
  const handleDetect = () => {
    if (!fields.title.trim() && !fields.body.trim()) {
      showToast('검사할 제목·본문이 없습니다. 먼저 기안기에서 불러오거나 입력해 주세요.');
      return;
    }
    aiAbortRef.current?.abort();
    listRef.current = detectDraftPii(fields);
    setDetected(true);
    setStep1Folded(true);
    setAiNote(null);
    setAppliedOnce(false);
    setFilter('all');
    refresh();
    const n = listRef.current.length;
    showToast(n ? `규칙 탐지로 개인정보 후보 ${n}건을 찾았습니다. 항목마다 처리/제외를 정해 주세요.` : '규칙 탐지로 찾은 개인정보가 없습니다.');
  };

  const handleRunAi = async () => {
    if (!detected || aiRunning) return;
    const abort = new AbortController();
    aiAbortRef.current = abort;
    setAiRunning(true);
    setAiNote(null);
    setAiProgress('AI 엔진 확인 중…');
    try {
      const health = await checkAiForDeidentify(settings.endpoint, settings.model);
      if (!health.available) {
        setAiNote({ level: 'error', text: health.message || 'AI 엔진을 쓸 수 없습니다.' });
        return;
      }
      let added = 0;
      let reopened = 0;
      const { stats } = await runDraftAiDetection(fields, listRef.current, {
        endpoint: settings.endpoint,
        model: settings.model,
        signal: abort.signal,
        onProgress: (e) => {
          added += e.added;
          reopened += e.reopened;
          setAiProgress(`${PART_LABELS[e.part]} 추가 탐지 ${e.index + 1}/${e.total} · ${added}건 발견`);
          refresh();
        },
      });
      refresh();
      const incomplete = Object.values(stats).map((s) => describeIncomplete(s)).filter(Boolean);
      const reopenText = reopened ? ` AI가 범위를 넓힌 ${reopened}건은 다시 미확인으로 돌아왔습니다.` : '';
      setAiNote(
        incomplete.length
          ? { level: 'warn', text: `AI 미완료: ${incomplete.join(' · ')}. 검사하지 못한 부분은 직접 읽고 누락된 값을 추가해 주세요.${reopenText}` }
          : { level: 'ok', text: `AI 추가 탐지를 마쳤습니다. 새로 찾은 후보 ${added}건.${reopenText}` },
      );
      if (added) setFilter('pending');
    } catch (err: any) {
      if (abort.signal.aborted) setAiNote({ level: 'warn', text: 'AI 추가 탐지를 중단했습니다. 규칙 결과와 지금까지 찾은 후보로 검토를 마칠 수 있습니다.' });
      else setAiNote({ level: 'error', text: err?.message || 'AI 추가 탐지 중 오류가 났습니다.' });
    } finally {
      setAiRunning(false);
      setAiProgress('');
      if (aiAbortRef.current === abort) aiAbortRef.current = null;
      refresh();
    }
  };

  // ── 검토 동작 ──
  const decide = (c: DraftCandidate, state: 'PROCESS' | 'EXCLUDE') => {
    setReviewState(c, c.reviewState === state ? REVIEW_STATES.PENDING : state);
    c.aiReopened = false;
    refresh();
  };
  const changeType = (c: DraftCandidate, type: PiiType) => {
    c.type = type;
    c.userEdited = true;
    c.userModified = true;
    refresh();
  };
  const changeAction = (c: DraftCandidate, action: PiiAction | '') => {
    c.action = action || null;
    c.userEdited = true;
    c.userModified = true;
    refresh();
  };
  const processCertain = () => {
    for (const c of certain) setReviewState(c, REVIEW_STATES.PROCESS);
    refresh();
    showToast(`형식이 확실한 ${certain.length}건을 처리로 정했습니다.`);
  };
  const handleAddManual = () => {
    const added = addValueCandidates(fields, listRef.current, manualValue, manualType);
    if (!added.length) {
      showToast(manualValue.trim().length < 2 ? '두 글자 이상 입력해 주세요.' : '제목·본문에서 그 값을 찾지 못했거나 이미 후보에 있습니다.');
      return;
    }
    listRef.current.push(...added);
    setManualValue('');
    refresh();
    showToast(`'${manualValue.trim()}' ${added.length}곳을 처리 후보로 추가했습니다.`);
  };
  const handleAddResidue = () => {
    const added = residueToCandidates(fields, residue);
    listRef.current.push(...added);
    refresh();
    showToast(`남아 있던 ${added.length}곳을 처리 후보로 추가했습니다.`);
  };

  // ── 반영: 기안기를 다시 읽어 바뀌지 않았는지 확인한 뒤 교체한다 ──
  const handleConfirmApply = () => {
    setConfirmOpen(false);
    if (!result) return;
    const requestId = `deid_verify_${Date.now()}`;
    verifyReqRef.current = requestId;
    setIsApplying(true);
    window.parent.postMessage({ type: 'DRAFT_GET_BODY_TEXT', requestId }, parentOrigin());
    setTimeout(() => {
      if (verifyReqRef.current !== requestId) return;
      verifyReqRef.current = null;
      setIsApplying(false);
      showToast('기안기에서 응답이 없어 반영하지 못했습니다. 본문작성 창이 열려 있는지 확인해 주세요.');
    }, 5000);
  };

  // 메시지 수신기에서 부른다. 최신 값은 ref로 읽는다.
  const latest = useRef({ fields, result });
  latest.current = { fields, result };
  const finishVerify = (now: DraftFields) => {
    const { fields: loaded, result: res } = latest.current;
    if (!res) { setIsApplying(false); return; }
    if (now.title !== loaded.title || now.body !== loaded.body) {
      setIsApplying(false);
      showToast('검토한 글이 지금 기안기 내용과 다릅니다(불러온 뒤 바뀌었거나 직접 고친 글). 기안기는 바꾸지 않았습니다. 다시 불러와 검토하거나 [복사]로 옮겨 주세요.');
      return;
    }
    const title = res.title !== loaded.title ? res.title.trim() : '';
    const body = res.body !== loaded.body ? res.body.trim() : '';
    if (!title && !body) {
      setIsApplying(false);
      showToast('바뀌는 내용이 없어 반영할 것이 없습니다.');
      return;
    }
    const requestId = `deid_apply_${Date.now()}`;
    applyReqRef.current = requestId;
    window.parent.postMessage(
      { type: 'DRAFT_REPLACE_FIELDS', requestId, purpose: 'deidentify', ...(title ? { title } : {}), ...(body ? { body } : {}) },
      parentOrigin(),
    );
    setTimeout(() => {
      if (applyReqRef.current !== requestId) return;
      applyReqRef.current = null;
      setIsApplying(false);
      showToast('기안기에서 응답이 없어 반영을 확인하지 못했습니다. 기안기 내용을 직접 확인해 주세요.');
    }, 15000);
  };

  const handleCopy = async () => {
    if (!result) return;
    const text = result.title ? `${result.title}\n\n${result.body}` : result.body;
    try {
      await navigator.clipboard.writeText(text);
      showToast('비식별본을 복사했습니다. (Ctrl+V로 붙여넣기)');
    } catch {
      showToast('복사하지 못했습니다.');
    }
  };

  const presetInfo = PRESETS[preset];
  const hasText = Boolean(fields.title.trim() || fields.body.trim());
  const byTypeText = result ? Object.entries(result.byType).map(([k, v]) => `${k} ${v}`).join(' · ') : '';

  return (
    <div className="flex flex-col flex-1 min-h-0 bg-slate-50 text-slate-800">
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {/* 안내 — 핵심만 */}
        <div className="px-3 py-2 bg-blue-50/70 border border-blue-200/80 rounded-lg flex items-center gap-2 text-xs text-blue-900">
          <span className="text-blue-600 shrink-0"><MaterialIcon name="security" size={15} /></span>
          <p className="leading-snug">
            <span className="font-semibold">이 PC에서만 탐지</span>
            <span className="text-blue-700"> · 처리/제외를 모두 정해야 반영</span>
          </p>
        </div>

        {needsOpenBody && (
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-lg flex items-start gap-2.5 text-xs text-amber-900">
            <span className="text-amber-600 shrink-0 mt-0.5"><MaterialIcon name="info" size={16} /></span>
            <div className="flex-1">
              <p className="font-semibold">기안기 본문작성 화면이 닫혀 있습니다.</p>
              <p className="text-[11px] text-amber-700 mt-0.5">본문을 읽고 비식별본을 반영하려면 [본문작성] 창을 열어 주세요.</p>
              {hasWriteBodyBtn && onOpenBodyClick && (
                <button type="button" onClick={onOpenBodyClick} className="mt-2 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded font-medium text-xs transition inline-flex items-center gap-1 shadow-xs cursor-pointer">
                  <MaterialIcon name="openInNew" size={13} />
                  <span>[본문작성] 창 열기</span>
                </button>
              )}
            </div>
          </div>
        )}

        {/* 1. 불러오기 */}
        <section className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs space-y-2.5" aria-labelledby="deid-step1">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              aria-expanded={!step1Folded}
              aria-controls="deid-step1-content"
              onClick={() => setStep1Folded((v) => !v)}
              className="flex items-center gap-1 min-w-0 rounded px-1 py-0.5 -ml-1 hover:bg-slate-50 cursor-pointer focus-visible:ring-2 focus-visible:ring-blue-500"
            >
              <h3 id="deid-step1" className="font-bold text-xs text-slate-700 shrink-0">1. 기안기 제목·본문</h3>
              <MaterialIcon name={step1Folded ? 'arrowDown' : 'arrowUp'} size={14} className="text-slate-500 shrink-0" />
              <span className="sr-only">{step1Folded ? '펼치기' : '접기'}</span>
              {step1Folded && (
                <span className="text-[11px] font-normal text-slate-500 truncate">
                  제목 {fields.title.length}자 · 본문 {fields.body.length.toLocaleString()}자
                </span>
              )}
            </button>
            <button
              type="button"
              onClick={requestFetch}
              disabled={isFetching || aiRunning}
              className="shrink-0 px-2 py-1 text-xs text-blue-700 hover:bg-blue-50 rounded-md font-medium transition inline-flex items-center gap-1 disabled:opacity-50 cursor-pointer"
            >
              <MaterialIcon name="refresh" size={14} className={isFetching ? 'animate-spin' : ''} />
              <span>{isFetching ? '불러오는 중...' : '다시 불러오기'}</span>
            </button>
          </div>
          <div id="deid-step1-content" hidden={step1Folded} className="space-y-2.5">
          <label className="block text-[11px] font-semibold text-slate-500" htmlFor="deid-title">제목</label>
          <input
            id="deid-title"
            type="text"
            value={fields.title}
            readOnly={detected}
            onChange={(e) => setFields((f) => ({ ...f, title: e.target.value }))}
            placeholder="기안기 제목"
            className="w-full text-xs px-2.5 py-1.5 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 bg-slate-50/50 read-only:text-slate-500"
          />
          <label className="block text-[11px] font-semibold text-slate-500" htmlFor="deid-body">본문</label>
          <textarea
            id="deid-body"
            value={fields.body}
            readOnly={detected}
            onChange={(e) => setFields((f) => ({ ...f, body: e.target.value }))}
            placeholder="기안기 본문을 불러오거나 검사할 글을 붙여 넣으세요."
            rows={detected ? 4 : 7}
            className="w-full text-xs p-2.5 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500 resize-y leading-relaxed bg-slate-50/50 read-only:text-slate-500"
          />

          <div className="space-y-1">
            <label className="block text-[11px] font-semibold text-slate-500" htmlFor="deid-preset">문서 용도</label>
            <select
              id="deid-preset"
              value={preset}
              onChange={(e) => setPreset(e.target.value as PresetKey)}
              className="w-full text-xs px-2 py-1.5 border border-slate-200 rounded-lg bg-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            >
              {PRESET_KEYS.map((k) => <option key={k} value={k}>{PRESETS[k].label}</option>)}
            </select>
            <p className="text-[11px] text-slate-500 leading-relaxed">
              {presetInfo.description} <span className="text-slate-400">가림 사유: {LEGAL_BASES[presetInfo.legalBasis]}</span>
            </p>
          </div>

          <div className="flex items-center justify-end gap-2 pt-1">
            {detected && (
              <button type="button" onClick={resetCandidates} disabled={aiRunning} className="px-3 py-1.5 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-semibold transition cursor-pointer disabled:opacity-50">
                검토 초기화
              </button>
            )}
            <button
              type="button"
              onClick={handleDetect}
              disabled={!hasText || aiRunning}
              className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold transition flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
            >
              <MaterialIcon name="search" size={15} />
              <span>{detected ? '다시 찾기' : '개인정보 찾기'}</span>
            </button>
          </div>
          </div>
        </section>

        {/* 2. 검토 */}
        {detected && (
          <section className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs space-y-3" aria-labelledby="deid-step2">
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <h3 id="deid-step2" className="font-bold text-xs text-slate-700">2. 후보 검토</h3>
              <div className="flex items-center gap-1.5 text-[11px]" aria-live="polite">
                <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">미확인 {counts.pending}</span>
                <span className="px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold">처리 {counts.process}</span>
                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">제외 {counts.exclude}</span>
              </div>
            </div>

            {/* AI 추가 탐지 */}
            {aiAllowed ? (
              <div className="p-2.5 bg-slate-50 border border-slate-200 rounded-lg space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] text-slate-600 leading-relaxed">
                    규칙이 놓치기 쉬운 문맥 속 성명·주소를 내 PC의 AI({settings.model})로 더 찾습니다. CPU만 쓰면 수 분 걸릴 수 있습니다.
                  </p>
                  {aiRunning ? (
                    <button type="button" onClick={() => aiAbortRef.current?.abort()} className="shrink-0 px-2.5 py-1 bg-rose-50 text-rose-700 hover:bg-rose-100 border border-rose-200 rounded-lg text-xs font-semibold cursor-pointer">
                      AI 탐지 중단
                    </button>
                  ) : (
                    <button type="button" onClick={handleRunAi} className="shrink-0 px-2.5 py-1 bg-white text-blue-700 hover:bg-blue-50 border border-blue-200 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
                      <MaterialIcon name="autoAwesome" size={13} />
                      <span>AI 추가 탐지</span>
                    </button>
                  )}
                </div>
                {aiRunning && (
                  <p className="text-[11px] text-blue-700 flex items-center gap-1.5" role="status">
                    <span className="w-3 h-3 border-2 border-blue-600 border-t-transparent rounded-full animate-spin inline-block" />
                    {aiProgress || 'AI 추가 탐지 중…'} — 기다리는 동안에도 처리/제외를 정할 수 있습니다.
                  </p>
                )}
              </div>
            ) : (
              <p className="text-[11px] text-slate-500 bg-slate-50 border border-slate-200 rounded-lg p-2.5 leading-relaxed">
                AI 서버가 원격 주소라 AI 추가 탐지는 쓰지 않습니다. 개인정보가 담긴 본문을 PC 밖으로 보내지 않기 위해서입니다. 규칙 탐지 결과와 직접 추가로 검토하세요.
              </p>
            )}
            {aiNote && (
              <p className={`text-[11px] rounded-lg p-2 leading-relaxed border ${
                aiNote.level === 'ok' ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : aiNote.level === 'warn' ? 'bg-amber-50 border-amber-200 text-amber-800'
                    : 'bg-rose-50 border-rose-200 text-rose-700'}`}
              >
                {aiNote.text}
              </p>
            )}

            {/* 확실한 후보 묶음 */}
            {certain.length > 0 && (
              <div className="flex items-center justify-between gap-2 p-2.5 bg-emerald-50/60 border border-emerald-200 rounded-lg">
                <p className="text-[11px] text-emerald-900">형식 검증을 통과한 확실한 후보 <strong>{certain.length}건</strong>(주민번호·전화번호·이메일 등)</p>
                <button type="button" onClick={processCertain} className="shrink-0 px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-semibold cursor-pointer">
                  한 번에 처리
                </button>
              </div>
            )}

            {/* 필터 */}
            {list.length > 0 && (
              <div className="flex gap-1 bg-slate-100 p-0.5 rounded-md border border-slate-200 w-fit" role="tablist" aria-label="후보 보기">
                {(['all', 'pending'] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    role="tab"
                    aria-selected={filter === f}
                    onClick={() => setFilter(f)}
                    className={`px-2 py-0.5 text-[11px] font-semibold rounded cursor-pointer ${filter === f ? 'bg-white text-blue-700 shadow-xs' : 'text-slate-600 hover:text-slate-900'}`}
                  >
                    {f === 'all' ? `전체 ${counts.total}` : `미확인 ${counts.pending}`}
                  </button>
                ))}
              </div>
            )}

            {/* 후보 목록 */}
            {list.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">찾은 후보가 없습니다. 누락된 값이 있으면 아래에서 직접 추가하세요.</p>
            ) : visible.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">미확인 후보가 없습니다.</p>
            ) : (
              <ul className="space-y-2" aria-label="개인정보 후보">
                {visible.map((c) => {
                  const state = c.reviewState;
                  const action = effectiveAction(c, policies);
                  return (
                    <li
                      key={c.id}
                      data-candidate={c.id}
                      className={`border rounded-lg p-2.5 space-y-1.5 ${
                        state === 'PROCESS' ? 'border-emerald-200 bg-emerald-50/40'
                          : state === 'EXCLUDE' ? 'border-slate-200 bg-slate-50 opacity-75'
                            : 'border-amber-200 bg-white'}`}
                    >
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-semibold">{PART_LABELS[c.documentPart]}</span>
                        <select
                          aria-label="유형"
                          value={c.type}
                          onChange={(e) => changeType(c, e.target.value as PiiType)}
                          className="text-[11px] font-semibold text-slate-800 border border-slate-200 rounded px-1 py-0.5 bg-white"
                        >
                          {SELECTABLE_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
                        </select>
                        <code className="text-xs font-mono text-slate-900 bg-slate-100 rounded px-1 break-all">{c.originalText}</code>
                        {c.aiOnly && <span className="text-[10px] px-1.5 py-0.5 rounded bg-violet-100 text-violet-800 font-semibold" title={c.aiReason || ''}>AI 발견</span>}
                        {!c.aiOnly && c.aiConfirmed && <span className="text-[10px] px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-medium">AI 확인</span>}
                        {c.aiDisputed && <span className="text-[10px] px-1.5 py-0.5 rounded bg-rose-100 text-rose-700 font-semibold" title={c.aiDisputed.reason || ''}>오탐 의심</span>}
                        {c.aiReopened && <span className="text-[10px] px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 font-semibold">범위 넓어짐</span>}
                        {['MANUAL', 'SEARCH'].includes(c.detectionMethod) && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">직접 추가</span>}
                        <span className="text-[10px] text-slate-400">신뢰도 {confidenceLabel(c.confidence)}</span>
                      </div>
                      <p className="text-[11px] text-slate-600 leading-relaxed break-all"><ContextLine context={c.context} value={c.originalText} /></p>
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <div className="flex items-center gap-1.5 text-[11px] text-slate-600 min-w-0">
                          <select
                            aria-label="처리방식"
                            value={c.action ?? ''}
                            onChange={(e) => changeAction(c, e.target.value as PiiAction | '')}
                            className="text-[11px] border border-slate-200 rounded px-1 py-0.5 bg-white"
                          >
                            <option value="">기본({ACTION_LABELS[policies[c.type] ?? 'REPLACE']})</option>
                            {ACTIONS.map((a) => <option key={a} value={a}>{ACTION_LABELS[a]}</option>)}
                          </select>
                          <span aria-hidden="true">→</span>
                          <code className="font-mono text-emerald-800 break-all" title={ACTION_LABELS[action]}>{previewFor(c, policies)}</code>
                        </div>
                        <div className="flex items-center gap-1" role="group" aria-label="처리 여부">
                          <button
                            type="button"
                            aria-pressed={state === 'PROCESS'}
                            onClick={() => decide(c, 'PROCESS')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold border cursor-pointer ${state === 'PROCESS' ? 'bg-emerald-600 text-white border-emerald-600' : 'bg-white text-emerald-700 border-emerald-300 hover:bg-emerald-50'}`}
                          >
                            처리
                          </button>
                          <button
                            type="button"
                            aria-pressed={state === 'EXCLUDE'}
                            onClick={() => decide(c, 'EXCLUDE')}
                            className={`px-2.5 py-1 rounded text-[11px] font-semibold border cursor-pointer ${state === 'EXCLUDE' ? 'bg-slate-600 text-white border-slate-600' : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'}`}
                          >
                            제외
                          </button>
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}

            {/* 직접 추가 */}
            <div className="pt-1 border-t border-slate-100 space-y-1.5">
              <p className="text-[11px] font-semibold text-slate-500">누락된 값 직접 추가 (제목·본문의 같은 값을 모두 찾아 처리 후보로 올립니다)</p>
              <div className="flex items-center gap-1.5">
                <select aria-label="추가할 유형" value={manualType} onChange={(e) => setManualType(e.target.value as PiiType)} className="text-[11px] border border-slate-200 rounded px-1 py-1 bg-white">
                  {SELECTABLE_TYPES.map((t) => <option key={t} value={t}>{typeLabel(t)}</option>)}
                </select>
                <input
                  type="text"
                  aria-label="추가할 값"
                  value={manualValue}
                  onChange={(e) => setManualValue(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); handleAddManual(); } }}
                  placeholder="예: 홍길동"
                  className="flex-1 min-w-0 text-xs px-2 py-1 border border-slate-200 rounded focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                <button type="button" onClick={handleAddManual} disabled={!manualValue.trim()} className="shrink-0 px-2.5 py-1 bg-white text-blue-700 border border-blue-200 hover:bg-blue-50 rounded text-xs font-semibold disabled:opacity-50 cursor-pointer inline-flex items-center gap-1">
                  <MaterialIcon name="add" size={13} />
                  <span>추가</span>
                </button>
              </div>
            </div>
          </section>
        )}

        {/* 3. 결과·반영 */}
        {detected && (
          <section className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-xs space-y-3" aria-labelledby="deid-step3">
            <h3 id="deid-step3" className="font-bold text-xs text-slate-700">3. 비식별본 확인·반영</h3>

            {residue.length > 0 && (
              <div className="p-2.5 bg-amber-50 border border-amber-200 rounded-lg flex items-start justify-between gap-2">
                <p className="text-[11px] text-amber-900 leading-relaxed">
                  처리하기로 한 값이 후보 목록에 없는 다른 자리에 <strong>{residue.length}곳</strong> 더 있습니다
                  ({[...new Set(residue.map((r) => `${PART_LABELS[r.part]} '${r.value}'`))].slice(0, 3).join(', ')}{residue.length > 3 ? ' 등' : ''}). 그대로 두면 결과에 남습니다.
                </p>
                <button type="button" onClick={handleAddResidue} className="shrink-0 px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-xs font-semibold cursor-pointer">
                  후보로 추가
                </button>
              </div>
            )}

            {counts.pending > 0 ? (
              <button
                type="button"
                onClick={() => setFilter('pending')}
                className="w-full px-3 py-2 bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100 rounded-lg text-xs font-semibold cursor-pointer"
              >
                미확인 {counts.pending}건 확인하기 — 모두 정해야 반영할 수 있습니다
              </button>
            ) : !result ? (
              <p className="text-xs text-slate-500">처리로 정한 후보가 없어 바뀌는 내용이 없습니다.</p>
            ) : (
              <>
                <p className="text-[11px] text-slate-600">
                  {result.appliedCount}건 처리{byTypeText && ` (${byTypeText})`}
                  {result.skipped > 0 && <span className="text-rose-600"> · 원문 위치가 맞지 않아 {result.skipped}건을 건너뜀</span>}
                </p>
                <div className="font-mono text-xs leading-relaxed p-3 bg-slate-900 text-slate-100 rounded-lg max-h-64 overflow-y-auto whitespace-pre-wrap select-text border border-slate-800" aria-label="비식별본 미리보기">
                  {result.title && <div className="font-bold text-sky-200 mb-2">{result.title}</div>}
                  {result.body}
                </div>
                <p className="text-[11px] text-slate-400">대응표(원문↔기호)는 만들지 않습니다. 원문은 이 탭을 닫으면 메모리에서 사라집니다.</p>
                <div className="flex items-center justify-end gap-2">
                  <button type="button" onClick={handleCopy} className="px-3 py-1.5 border border-slate-300 text-slate-700 hover:bg-slate-50 rounded-lg text-xs font-semibold inline-flex items-center gap-1 cursor-pointer">
                    <MaterialIcon name="contentCopy" size={14} />
                    <span>복사</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmOpen(true)}
                    disabled={isApplying || aiRunning}
                    className="px-3.5 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded-lg text-xs font-bold inline-flex items-center gap-1.5 shadow-sm disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer"
                  >
                    <MaterialIcon name="check" size={15} />
                    <span>{isApplying ? '반영 중...' : appliedOnce ? '다시 반영' : '기안기에 반영'}</span>
                  </button>
                </div>
                {aiRunning && <p className="text-[11px] text-slate-500 text-right">AI 추가 탐지가 끝나거나 중단한 뒤 반영할 수 있습니다.</p>}
              </>
            )}
          </section>
        )}
      </div>

      {confirmOpen && result && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="deid-confirm-title"
          className="fixed inset-0 bg-black/40 flex items-center justify-center p-3 z-50"
          onKeyDown={(e) => { if (e.key === 'Escape') setConfirmOpen(false); }}
        >
          <div className="bg-white rounded-xl p-4 max-w-sm w-full space-y-3.5 shadow-xl border border-slate-200">
            <h3 id="deid-confirm-title" className="font-bold text-slate-900 text-sm flex items-center gap-2">
              <MaterialIcon name="warning" size={18} className="text-amber-500" />
              <span>기안기 비식별본 반영 확인</span>
            </h3>
            <p className="text-slate-700 text-xs leading-relaxed">
              개인정보 {result.appliedCount}건을 가린 비식별본으로 기안기의
              {result.title !== fields.title && <strong className="text-blue-700"> 제목</strong>}
              {result.title !== fields.title && result.body !== fields.body && '과'}
              {result.body !== fields.body && <strong className="text-blue-700"> 본문</strong>}
              을 <strong>통째로 교체</strong>합니다.
            </p>
            <div className="p-2.5 bg-amber-50 border border-amber-200 text-amber-800 text-xs rounded-lg leading-relaxed space-y-1">
              <p>※ 반영 직전에 기안기를 다시 읽어, 불러온 뒤 내용이 바뀌었으면 반영하지 않습니다.</p>
              <p>※ 가린 원문은 되돌릴 대응표가 없습니다. 원본이 필요하면 반영 전에 따로 보관하세요.</p>
              <p>※ 자동 저장이나 결재는 진행되지 않습니다. 반영 후 내용을 확인하고 직접 저장하세요.</p>
            </div>
            <div className="flex gap-2 justify-end pt-1">
              <button type="button" autoFocus onClick={() => setConfirmOpen(false)} className="px-3.5 py-2 rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 font-semibold text-xs transition cursor-pointer">
                취소
              </button>
              <button type="button" onClick={handleConfirmApply} className="px-4 py-2 rounded-lg bg-emerald-600 text-white hover:bg-emerald-700 font-semibold text-xs transition cursor-pointer shadow-xs">
                교체하여 반영
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
