import { useId, useRef } from 'react';
import { useT } from '@/lib/i18n';
import { DEEP_MODES, type DeepAnalysisMode } from '@/lib/deep/deep-analysis';
import { findDocumentCommand, type DocumentCommandId } from '@/lib/onnara/commands';
import { useDialogFocus } from '@/lib/useDialogFocus';

export interface PendingDocumentAnalysis {
  typed: string;
  command: DocumentCommandId;
  args: string;
  includeAttachments: boolean;
  deepMode?: DeepAnalysisMode;
}

interface Props {
  pending: PendingDocumentAnalysis;
  onToggleIncludeAttachments: (checked: boolean) => void;
  onChangeDeepMode?: (mode: DeepAnalysisMode) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

/**
 * AI 탭에서 문서 분석 기능(/요약, /업무계획, /비교, /읽기)을 수행하기 전에
 * '첨부문서분석포함' 옵션을 제공하고 사용자에게 확인을 받는 카드.
 */
export function AnalysisConfirmCard({
  pending,
  onToggleIncludeAttachments,
  onChangeDeepMode,
  onConfirm,
  onCancel,
}: Props) {
  const t = useT();
  const titleId = useId();
  const descId = useId();
  const cardRef = useRef<HTMLDivElement>(null);
  useDialogFocus(cardRef, onCancel);

  const cmdMeta = findDocumentCommand(pending.command);
  const commandLabel = cmdMeta ? `${cmdMeta.label} (${ pending.typed })` : pending.typed;
  const isDeep = pending.command === 'deep';
  const activeDeepMode = pending.deepMode ?? 'report';

  return (
    <div
      ref={cardRef}
      className="approval analysis-confirm"
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descId}
    >
      <div className="approval-head">
        <span className="approval-dot" aria-hidden="true" />
        <strong id={titleId}>{t('page.analysis.confirmTitle')}</strong>
      </div>

      <div id={descId} className="approval-body">
        <p className="approval-desc">{t('page.analysis.confirmAsk')}</p>
        <div className="approval-row">
          <span className="k">{t('page.analysis.confirmTarget')}</span>
          <span className="v">{commandLabel}</span>
        </div>

        {isDeep && onChangeDeepMode && (
          <div className="approval-row" style={{ flexDirection: 'column', alignItems: 'stretch', gap: 6 }}>
            <span className="k">분석 용도 (Magnitude 엔진)</span>
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              {DEEP_MODES.map(m => (
                <button
                  key={m.id}
                  type="button"
                  className={`chipbtn${activeDeepMode === m.id ? ' active' : ''}`}
                  aria-pressed={activeDeepMode === m.id}
                  title={m.hint}
                  onClick={() => onChangeDeepMode(m.id)}
                >
                  {m.label}
                </button>
              ))}
            </div>
            <span className="analysis-confirm-option-hint">
              {DEEP_MODES.find(m => m.id === activeDeepMode)?.hint} · 시작 전 Ollama 모델을 잠시 내려 메모리를 확보하며, 완료까지 수 분 걸릴 수 있습니다.
            </span>
          </div>
        )}

        <label className="analysis-confirm-option">
          <input
            type="checkbox"
            checked={pending.includeAttachments}
            onChange={(e) => onToggleIncludeAttachments(e.target.checked)}
          />
          <span className="analysis-confirm-option-body">
            <span className="analysis-confirm-option-label">{t('page.analysis.includeAttachments')}</span>
            <span className="analysis-confirm-option-hint">{t('page.analysis.includeAttachmentsHint')}</span>
          </span>
        </label>
      </div>

      <div className="approval-actions">
        <button type="button" className="btn ghost" onClick={onCancel}>
          {t('page.analysis.confirmCancel')}
        </button>
        <button type="button" className="btn primary" onClick={onConfirm}>
          {t('page.analysis.confirmProceed')}
        </button>
      </div>
    </div>
  );
}
