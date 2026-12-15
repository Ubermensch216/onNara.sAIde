import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { clearInbox, listInboxDocs, saveInboxDocs } from './store';
import { addMyWorkKeywords, reclassifyInbox, useInbox } from './panel';
import { saveInboxFeedback } from './personalize';
import { db } from '@/lib/storage/db';
import type { InboxDoc } from './types';

const NOW = new Date('2026-09-29T09:00:00');

function doc(key: string, title: string, extra: Partial<InboxDoc> = {}): InboxDoc {
  return {
    key, group: 'g', title, reportDate: '2026-09-28', sender: '부산광역시', department: '총무과',
    hasAttachment: false, readState: 'unread', category: 'notice', reason: '규칙', dueDate: '',
    classifier: 'rule', firstSeenAt: 1, lastSeenAt: 1, ...extra,
  };
}

async function load(docs: InboxDoc[]) {
  await saveInboxDocs(docs);
  useInbox.setState({ docs });
}

afterEach(async () => {
  await clearInbox();
  await db.inboxFeedback.clear();
  useInbox.setState({ docs: [], focus: null });
  vi.unstubAllGlobals();
});

it('등록한 키워드가 없으면 저장돼 있던 내 업무 문서를 단순 공람으로 내리고 저장소에도 반영한다', async () => {
  await load([
    doc('a', '정보화 사업 안내', { category: 'mine', classifier: 'model', reason: '모델이 내 업무로 봄' }),
    doc('b', '예산 지침', { category: 'mine', classifier: 'rule', reason: '관심 키워드 "예산"' }),
  ]);
  await reclassifyInbox([], NOW);
  expect(useInbox.getState().docs.map(row => row.category)).toEqual(['notice', 'notice']);
  expect((await listInboxDocs()).every(row => row.category === 'notice' && row.classifier === 'rule')).toBe(true);
});

it('키워드를 등록하면 저장돼 있던 문서가 내 업무로 올라오고, 직접 고친 문서는 그대로 둔다', async () => {
  const kept = doc('k', '정보화 정산 보고', { category: 'notice', classifier: 'feedback', reason: '내 피드백으로 분류' });
  await db.inboxFeedback.put({ key: 'k', title: kept.title, sender: kept.sender, department: kept.department, category: 'notice', verdict: 'bad', at: 1 });
  await load([doc('a', '정보화 사업 수요조사'), doc('b', '직원 체육대회'), kept]);
  await reclassifyInbox(['정보화'], NOW);
  const byKey = new Map(useInbox.getState().docs.map(row => [row.key, row]));
  expect(byKey.get('a')).toMatchObject({ category: 'mine', reason: '내 업무 키워드 "정보화"' });
  expect(byKey.get('b')!.category).toBe('notice');
  // 사용자가 그 문서를 직접 단순 공람으로 고쳤다. 키워드가 걸려도 그 선택이 우선한다.
  expect(byKey.get('k')).toMatchObject({ category: 'notice', classifier: 'feedback' });
});

it('기한 임박·범위 밖 문서와 이미 넘긴 문서는 건드리지 않는다', async () => {
  await load([
    doc('d', '정보화 제출(9. 30.까지)', { category: 'deadline', dueDate: '2026-09-30' }),
    doc('f', '정보화 안내', { category: 'filtered' }),
    doc('x', '정보화 안내 2', { dismissedAt: 5 }),
  ]);
  await reclassifyInbox(['정보화'], NOW);
  expect(useInbox.getState().docs.map(row => row.category)).toEqual(['deadline', 'filtered', 'notice']);
});

it('saveInboxFeedback은 모델 서버 없이도 그 문서의 확인을 즉시 남긴다', async () => {
  await saveInboxFeedback(doc('s', '정보화 안내'), 'mine', 'good');
  expect(await db.inboxFeedback.get('s')).toMatchObject({ category: 'mine', verdict: 'good' });
});

it('addMyWorkKeywords는 선택한 키워드를 설정에 추가하고 일치하는 단순 공람을 내 업무로 올린다', async () => {
  let stored: Record<string, unknown> = { 'saide.settings': { briefingKeywords: ['기존업무'] } };
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async () => structuredClone(stored)),
        set: vi.fn(async (next: Record<string, unknown>) => { stored = structuredClone(next); }),
      },
    },
  });

  const target = doc('t1', '2027년 상반기 공석 전문직위 전문관 공모 계획 알림');
  const sibling = doc('t2', '전문관 선발 일정 안내');
  const other = doc('t3', '직원 동호회 모집 안내');
  await load([target, sibling, other]);

  const result = await addMyWorkKeywords(['전문직위', '전문관'], { doc: target, now: NOW });
  expect(result).toEqual({
    saved: ['기존업무', '전문직위', '전문관'],
    added: ['전문직위', '전문관'],
    feedbackCleared: false,
  });

  const byKey = new Map(useInbox.getState().docs.map(row => [row.key, row]));
  expect(byKey.get('t1')).toMatchObject({ category: 'mine', reason: '내 업무 키워드 "전문직위"' });
  expect(byKey.get('t2')).toMatchObject({ category: 'mine', reason: '내 업무 키워드 "전문관"' });
  expect(byKey.get('t3')!.category).toBe('notice');
  expect(useInbox.getState().focus?.key).toBe('t1');
});

it('단순 공람으로 피드백 교정해 둔 문서에서 키워드를 등록하면 충돌 피드백을 걷어내고 내 업무로 올린다', async () => {
  let stored: Record<string, unknown> = {};
  vi.stubGlobal('navigator', {});
  vi.stubGlobal('chrome', {
    storage: {
      local: {
        get: vi.fn(async () => structuredClone(stored)),
        set: vi.fn(async (next: Record<string, unknown>) => { stored = structuredClone(next); }),
      },
    },
  });

  const corrected = doc('c1', '2027년 점자발전시행계획 제출 요청', {
    category: 'notice', classifier: 'feedback', reason: '내 피드백으로 분류',
  });
  await saveInboxFeedback(corrected, 'notice', 'bad');
  await load([corrected]);

  const result = await addMyWorkKeywords(['점자발전시행계획'], { doc: corrected, now: NOW });
  expect(result.feedbackCleared).toBe(true);
  expect(await db.inboxFeedback.get('c1')).toBeUndefined();
  expect(useInbox.getState().docs[0]).toMatchObject({
    category: 'mine',
    classifier: 'rule',
    reason: '내 업무 키워드 "점자발전시행계획"',
  });
});
