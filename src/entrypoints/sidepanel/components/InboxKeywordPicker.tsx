/**
 * 단순 공람 카드에서 제목 키워드를 골라 "내 업무 키워드"에 등록하는 인라인 선택기.
 *
 * ★ 좁은 사이드패널에서 모달 대신 카드 안에 편다(InboxTaskDraft와 같은 규칙).
 *   복수 선택을 지원하고, 복합어가 길 때를 대비해 짧은 핵심어 직접 입력도 함께 둔다.
 */

import { useEffect, useMemo, useState, type KeyboardEvent } from 'react';
import { useT } from '@/lib/i18n';
import { normalizeForMatch } from '@/lib/onnara/document-list';
import { isUsableKeyword } from '@/lib/inbox/classify-rules';
import { addMyWorkKeywords } from '@/lib/inbox/panel';
import { extractTitleKeywords, mergeMyWorkKeywords } from '@/lib/inbox/title-keywords';
import type { InboxDoc } from '@/lib/inbox/types';

/** 태그 + 플러스 아이콘 — 단순 공람 카드에서 내 업무 키워드 추가를 연다. */
export function KeywordAddIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"
      aria-hidden="true" focusable="false">
      <path d="M9.8 2.5H4a1.5 1.5 0 0 0-1.5 1.5v5.8a1.5 1.5 0 0 0 .44 1.06l6.3 6.3a1.5 1.5 0 0 0 2.12 0l5.8-5.8a1.5 1.5 0 0 0 0-2.12l-6.3-6.3A1.5 1.5 0 0 0 9.8 2.5Z" />
      <circle cx="6.8" cy="6.8" r="1.15" fill="currentColor" stroke="none" />
      <path d="M18 14.75v6.5M14.75 18h6.5" />
    </svg>
  );
}

interface Props {
  doc: InboxDoc;
  existingKeywords: readonly string[];
  onApplied: (feedbackCleared: boolean) => Promise<void> | void;
  onClose: () => void;
}

export function InboxKeywordPicker({ doc, existingKeywords, onApplied, onClose }: Props) {
  const t = useT();
  const titleCandidates = useMemo(() => extractTitleKeywords(doc.title), [doc.title]);
  const existingSet = useMemo(
    () => new Set(existingKeywords.map(normalizeForMatch).filter(Boolean)),
    [existingKeywords],
  );

  const [customKeywords, setCustomKeywords] = useState<string[]>([]);
  const [selected, setSelected] = useState<string[]>([]);
  const [customInput, setCustomInput] = useState('');
  const [inputError, setInputError] = useState('');
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState(false);

  useEffect(() => {
    setCustomKeywords([]);
    setSelected([]);
    setCustomInput('');
    setInputError('');
    setSaving(false);
    setSaveError(false);
  }, [doc.key]);

  const chips = useMemo(
    () => mergeMyWorkKeywords(titleCandidates, customKeywords),
    [titleCandidates, customKeywords],
  );

  const selectedKeys = useMemo(
    () => new Set(selected.map(normalizeForMatch)),
    [selected],
  );

  const effectiveSelected = useMemo(() => {
    const trimmed = customInput.trim();
    return isUsableKeyword(trimmed) ? mergeMyWorkKeywords(selected, [trimmed]) : selected;
  }, [selected, customInput]);

  const toggleKeyword = (keyword: string) => {
    const key = normalizeForMatch(keyword);
    setSaveError(false);
    setSelected(prev => (
      prev.some(item => normalizeForMatch(item) === key)
        ? prev.filter(item => normalizeForMatch(item) !== key)
        : [...prev, keyword]
    ));
  };

  const addCustomKeyword = () => {
    const trimmed = customInput.trim();
    if (!trimmed) return;
    if (!isUsableKeyword(trimmed)) {
      setInputError(t('inbox.kw.tooShort'));
      return;
    }
    const key = normalizeForMatch(trimmed);
    const existingChip = chips.find(item => normalizeForMatch(item) === key);
    const target = existingChip ?? trimmed;
    if (!existingChip) setCustomKeywords(prev => [...prev, target]);
    setSelected(prev => (prev.some(item => normalizeForMatch(item) === key) ? prev : [...prev, target]));
    setCustomInput('');
    setInputError('');
    setSaveError(false);
  };

  const onInputKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      event.preventDefault();
      addCustomKeyword();
    } else if (event.key === 'Escape') {
      event.preventDefault();
      onClose();
    }
  };

  const submit = async () => {
    if (!effectiveSelected.length || saving) return;
    setSaving(true);
    setSaveError(false);
    try {
      const result = await addMyWorkKeywords(effectiveSelected, { doc });
      await onApplied(result.feedbackCleared);
      onClose();
    } catch {
      setSaveError(true);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div
      className="inbox-kw-picker"
      role="region"
      aria-label={t('inbox.kw.title')}
      onKeyDown={event => { if (event.key === 'Escape') onClose(); }}
    >
      <div className="inbox-kw-head">
        <strong className="inbox-kw-title">{t('inbox.kw.title')}</strong>
        <p className="inbox-kw-hint">{t('inbox.kw.hint')}</p>
      </div>

      {chips.length > 0 ? (
        <div className="inbox-kw-chips" role="group" aria-label={t('inbox.kw.title')}>
          {chips.map(keyword => {
            const key = normalizeForMatch(keyword);
            const isOn = selectedKeys.has(key);
            const isRegistered = existingSet.has(key);
            return (
              <button
                key={key}
                type="button"
                className={`inbox-kw-chip${isOn ? ' is-on' : ''}`}
                aria-pressed={isOn}
                disabled={saving}
                onClick={() => toggleKeyword(keyword)}
              >
                {isOn && <span className="inbox-kw-chip-check" aria-hidden="true">✓</span>}
                <span>{keyword}</span>
                {isRegistered && <span className="inbox-kw-chip-badge">{t('inbox.kw.registered')}</span>}
              </button>
            );
          })}
        </div>
      ) : (
        <p className="inbox-kw-hint">{t('inbox.kw.empty')}</p>
      )}

      <div className="inbox-kw-custom">
        <input
          type="text"
          className="inbox-kw-input"
          value={customInput}
          disabled={saving}
          placeholder={t('inbox.kw.customPlaceholder')}
          aria-label={t('inbox.kw.customPlaceholder')}
          onChange={event => {
            setCustomInput(event.target.value);
            if (inputError) setInputError('');
          }}
          onKeyDown={onInputKeyDown}
        />
        <button
          type="button"
          className="inbox-btn inbox-btn-sm"
          disabled={saving || !customInput.trim()}
          onClick={addCustomKeyword}
        >
          {t('inbox.kw.customAdd')}
        </button>
      </div>

      {inputError && <p className="inbox-kw-error" role="alert">{inputError}</p>}
      {saveError && <p className="inbox-kw-error" role="alert">{t('inbox.kw.saveError')}</p>}

      <div className="inbox-kw-actions">
        <button type="button" className="inbox-link" disabled={saving} onClick={onClose}>
          {t('inbox.notice.confirmCancel')}
        </button>
        <span className="spacer" />
        <button
          type="button"
          className="inbox-btn primary inbox-btn-sm"
          disabled={saving || effectiveSelected.length === 0}
          onClick={() => void submit()}
        >
          {saving
            ? t('inbox.kw.saving')
            : effectiveSelected.length > 0
              ? t('inbox.kw.saveCount', { n: effectiveSelected.length })
              : t('inbox.kw.save')}
        </button>
      </div>
    </div>
  );
}
