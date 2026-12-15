/**
 * 공유/공람 '지금 확인'의 분류 과정을 보여 준다.
 *
 * ★ 분류는 규칙이라 순식간에 끝난다. 결과만 툭 바뀌면 사용자는 무엇이 왜 내 업무가 되었는지 모른다.
 *   그래서 방금 분류한 문서를 한 건씩 되짚으며, 등록한 키워드에 걸렸는지(내 업무) 아닌지(단순 공람)를 보인다.
 * ★ 보여 주는 것은 실제 판정 결과와 이유 그대로다. 애니메이션을 위해 지어낸 단계는 없다.
 * ★ 움직임 줄이기 설정(공공기관 PC에 흔하다)이어도 한 건씩 드러나는 진행은 보인다. 그것은 장식이 아니라
 *   처리 과정의 정보다. 대신 미끄러지고 튀는 효과는 CSS에서 끈다. 건너뛰기로 언제든 끝낼 수 있다.
 */

import { useEffect, useMemo, useState } from 'react';
import { useT } from '@/lib/i18n';
import type { InboxScan as InboxScanData } from '@/lib/inbox/panel';
import type { InboxCategory } from '@/lib/inbox/types';

interface Props {
  running: boolean;
  scan: InboxScanData | null;
  onDone: () => void;
}

const CATEGORY_KEY = {
  deadline: 'inbox.cat.deadline',
  mine: 'inbox.cat.mine',
  notice: 'inbox.cat.notice',
  filtered: 'inbox.cat.filtered',
} as const;

/** 재생 전체 길이의 상한. 문서가 많아도 이보다 길게 붙잡지 않는다. */
const TOTAL_MS = 3600;
/** 끝난 뒤 요약을 보여 두는 시간. */
const HOLD_MS = 2600;
/** 한 번에 보이는 줄 수. 최근에 판정한 것이 아래에 쌓인다. */
const WINDOW = 5;

export function InboxScan({ running, scan, onDone }: Props) {
  const t = useT();
  const total = scan?.items.length ?? 0;
  const [shown, setShown] = useState(0);

  useEffect(() => {
    if (!scan) return;
    if (!total) {
      setShown(total);
      return;
    }
    setShown(0);
    const ticks = Math.min(total, 120);
    const step = Math.ceil(total / ticks);
    const delay = Math.max(40, Math.min(260, Math.round(TOTAL_MS / ticks)));
    const timer = window.setInterval(() => {
      setShown(current => {
        const next = Math.min(total, current + step);
        if (next >= total) window.clearInterval(timer);
        return next;
      });
    }, delay);
    return () => window.clearInterval(timer);
  }, [scan?.id]);

  const finished = Boolean(scan) && shown >= total;
  useEffect(() => {
    if (!finished) return;
    const timer = window.setTimeout(onDone, HOLD_MS);
    return () => window.clearTimeout(timer);
  }, [finished, scan?.id]);

  const counts = useMemo(() => {
    const result: Record<InboxCategory, number> = { deadline: 0, mine: 0, notice: 0, filtered: 0 };
    scan?.items.slice(0, shown).forEach(item => { result[item.category]++; });
    return result;
  }, [scan, shown]);

  if (running) {
    return (
      <div className="inbox-scan" role="status" aria-live="polite">
        <div className="inbox-scan-head">
          <span className="inbox-check-dot" aria-hidden="true" />
          <span>{t('inbox.scan.reading')}</span>
        </div>
        <div className="inbox-scan-bar is-indeterminate" aria-hidden="true"><span /></div>
      </div>
    );
  }
  if (!scan) return null;

  const start = Math.max(0, shown - WINDOW);
  const visible = scan.items.slice(start, shown);
  const percent = total ? Math.round((shown / total) * 100) : 100;

  return (
    <div className={`inbox-scan${finished ? ' is-done' : ''}`} role="status" aria-live="polite">
      <div className="inbox-scan-head">
        {!finished && <span className="inbox-check-dot" aria-hidden="true" />}
        <span>
          {!total ? t('inbox.scan.none')
            : finished ? t('inbox.scan.done', { n: total })
            : t('inbox.scan.classifying', { done: shown, total })}
        </span>
        <span className="spacer" />
        {!finished && total > 0 && (
          <button type="button" className="inbox-link" onClick={() => setShown(total)}>{t('inbox.scan.skip')}</button>
        )}
      </div>

      <div className="inbox-scan-bar" aria-hidden="true"><span style={{ width: `${percent}%` }} /></div>

      {total > 0 && (
        <div className="inbox-scan-tally">
          {(['deadline', 'mine', 'notice'] as const).map(category => (
            <span key={category} className={`inbox-scan-count cat-${category}`}>
              {t(CATEGORY_KEY[category])} <b key={counts[category]}>{counts[category]}</b>
            </span>
          ))}
        </div>
      )}

      {!finished && visible.length > 0 && (
        <ul className="inbox-scan-rows">
          {visible.map((item, index) => (
            <li key={item.key} className={`inbox-scan-row cat-${item.category}${index === visible.length - 1 ? ' is-current' : ''}`}>
              <span className="inbox-scan-title">{item.title}</span>
              <span className={`inbox-scan-chip cat-${item.category}`}>{t(CATEGORY_KEY[item.category])}</span>
              <span className="inbox-scan-reason">{item.reason}</span>
            </li>
          ))}
        </ul>
      )}

      {finished && scan.filtered > 0 && (
        <p className="inbox-scan-note">{t('inbox.scan.outOfScope', { n: scan.filtered })}</p>
      )}
    </div>
  );
}
