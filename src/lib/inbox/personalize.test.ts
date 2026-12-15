import 'fake-indexeddb/auto';
import { beforeEach, expect, it } from 'vitest';
import { db } from '@/lib/storage/db';
import { clearAllFeedback } from '@/lib/feedback/store';
import {
  applyInboxFeedback, applyMyWorkKeywords, deleteInboxFeedback, loadInboxFeedbackMap, saveInboxFeedback,
  type InboxFeedbackExample,
} from './personalize';
import type { InboxDoc } from './types';

const NOW = new Date('2026-09-29');

function doc(key: string, title: string, category: InboxDoc['category'] = 'notice', extra: Partial<InboxDoc> = {}): InboxDoc {
  return {
    key, group: 'g', title, reportDate: '2026-09-29', sender: '총무과', department: '기획팀',
    hasAttachment: false, readState: 'unread', category, reason: '규칙', dueDate: '',
    classifier: 'rule', firstSeenAt: 1, lastSeenAt: 1, ...extra,
  };
}

beforeEach(async () => {
  await db.inboxFeedback.clear();
  await db.feedback.clear();
  await db.inboxDocs.clear();
});

it('사용자의 올바른 갈래를 저장하고 같은 문서에 우선 적용하며 취소 시 규칙으로 돌아간다', async () => {
  const original = doc('one', '예산 집행내역 안내', 'mine');
  await saveInboxFeedback(original, 'notice', 'bad');
  const corrected = (await applyInboxFeedback([original], [], NOW))[0]!;
  expect(corrected.category).toBe('notice');
  expect(corrected.classifier).toBe('feedback');
  await deleteInboxFeedback(original.key);
  const restored = (await applyInboxFeedback([corrected], ['예산'], NOW))[0]!;
  expect(restored.category).toBe('mine');
  expect(restored.classifier).toBe('rule');
  expect(restored.reason).toContain('"예산"');
});

it('확인한 분류는 그 문서 한 건에만 적용하고, 비슷한 제목의 다른 문서를 내 업무로 올리지 않는다', async () => {
  const confirmed = doc('past', '예산 정산 보고', 'mine');
  await saveInboxFeedback(confirmed, 'mine', 'good');
  const similar = doc('new', '예산 정산 보고');
  const [same, other] = await applyInboxFeedback([confirmed, similar], [], NOW);
  expect(same).toMatchObject({ category: 'mine', classifier: 'feedback' });
  // 제목이 같아도 키워드를 등록하지 않았다면 내 업무가 아니다.
  expect(other).toMatchObject({ category: 'notice', classifier: 'rule' });
});

it('등록한 키워드가 없으면 예전 판본이 AI·유사 사례로 올려 둔 내 업무도 단순 공람으로 내린다', async () => {
  const stale = [
    doc('a', '정보화 사업 안내', 'mine', { classifier: 'model', reason: '모델이 내 업무로 봄' }),
    doc('b', '예산 지침', 'mine', { classifier: 'personalized', reason: '유사 피드백 "예산" 참고' }),
    doc('c', '청렴 교육', 'mine', { classifier: 'rule', reason: '관심 키워드 "청렴"' }),
  ];
  const result = await applyInboxFeedback(stale, [], NOW);
  expect(result.map(row => row.category)).toEqual(['notice', 'notice', 'notice']);
  expect(result.every(row => row.classifier === 'rule')).toBe(true);
});

it('키워드를 새로 등록하면 이미 저장된 단순 공람 문서가 내 업무로 올라오고, 지우면 내려간다', async () => {
  const stored = doc('a', '정보화 사업 수요조사', 'notice');
  const added = (await applyInboxFeedback([stored], ['정보화'], NOW))[0]!;
  expect(added).toMatchObject({ category: 'mine', classifier: 'rule', reason: '내 업무 키워드 "정보화"' });
  const removed = (await applyInboxFeedback([added], [], NOW))[0]!;
  expect(removed.category).toBe('notice');
});

it('키워드 일치 판정은 기한 임박·범위 밖 갈래를 건드리지 않고, 같은 근거면 이유를 그대로 둔다', () => {
  const deadline = doc('d', '정보화 제출(9. 30.까지)', 'deadline');
  const filtered = doc('f', '정보화 안내', 'filtered');
  expect(applyMyWorkKeywords(deadline, ['정보화'])).toBe(deadline);
  expect(applyMyWorkKeywords(filtered, ['정보화'])).toBe(filtered);
  const scoped = doc('m', '정보화 안내', 'mine', { reason: '내 업무 키워드 "정보화" · 키워드 "정보화"' });
  expect(applyMyWorkKeywords(scoped, ['정보화'])).toBe(scoped);
  // 한 글자 키워드는 판정에 쓰이지 않는다.
  expect(applyMyWorkKeywords(doc('s', '정보 안내', 'mine'), ['정']).category).toBe('notice');
});

it('이전 판본의 맞음 기록은 원장에 문서가 남아 있을 때만 확인한 분류로 옮긴다', async () => {
  const previous = doc('old', '예산 집행내역 안내', 'mine');
  await db.inboxDocs.put(previous);
  await db.feedback.add({ kind: 'inbox-relevance', targetKey: 'old', verdict: 'good', model: 'rule', at: 12 } as never);
  await db.feedback.add({ kind: 'inbox-relevance', targetKey: 'missing', verdict: 'bad', model: 'rule', at: 13 } as never);
  const examples = await loadInboxFeedbackMap();
  expect(examples.get('old')).toMatchObject({ title: previous.title, category: 'mine', at: 12 });
  expect(examples.has('missing')).toBe(false);
  await deleteInboxFeedback('old');
  expect((await loadInboxFeedbackMap()).has('old')).toBe(false);
});

it('전체 평가 초기화는 확인한 분류도 함께 지운다', async () => {
  const example: InboxFeedbackExample = {
    key: 'past', title: '예산 집행내역 안내', sender: '총무과', department: '기획팀',
    category: 'mine', verdict: 'good', at: 1,
  };
  await db.inboxFeedback.put(example);
  await clearAllFeedback();
  expect((await loadInboxFeedbackMap()).size).toBe(0);
});
