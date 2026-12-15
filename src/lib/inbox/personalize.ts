/**
 * 사용자가 직접 확인한 공유/공람 분류를 보관한다.
 *
 * ★ 이 기록은 **그 문서 한 건**에만 적용한다. 비슷한 제목의 다른 문서를 자동으로 "내 업무"로
 *   올리는 데 쓰지 않는다 — 내 업무는 설정에 등록한 키워드로만 정한다(classify-rules.ts).
 */
import { db } from '@/lib/storage/db';
import type { InboxDoc } from './types';
import { classifyByRules, findMyWorkKeyword, myWorkReason, NO_KEYWORD_REASON } from './classify-rules';

export type LearnedCategory = 'mine' | 'notice';
const MAX_EXAMPLES = 500;

export interface InboxFeedbackExample {
  key: string;
  title: string;
  sender: string;
  department: string;
  /** 사용자가 확인한 갈래. 틀림을 누른 경우 사용자가 고른 갈래다. */
  category: LearnedCategory;
  verdict: 'good' | 'bad';
  at: number;
  /** 예전 판본이 유사 검색용으로 저장한 값. 지금은 읽지 않는다. */
  vector?: Float32Array;
  embedModel?: string;
}

export async function loadInboxFeedbackMap(): Promise<Map<string, InboxFeedbackExample>> {
  try {
    const result = new Map((await db.inboxFeedback.toArray()).map(row => [row.key, row]));
    // 이전 판본의 '맞음'에는 제목이 없었다. 원장에 문서가 남아 있으면 사례로 옮긴다.
    const old = (await db.feedback.where('kind').equals('inbox-relevance')
      .filter(row => row.verdict === 'good' && Boolean(row.targetKey) && !result.has(row.targetKey)).toArray())
      .sort((a, b) => b.at - a.at).slice(0, Math.max(0, MAX_EXAMPLES - result.size));
    if (old.length) {
      const docs = await db.inboxDocs.bulkGet(old.map(row => row.targetKey));
      const recovered: InboxFeedbackExample[] = [];
      old.forEach((row, index) => {
        const doc = docs[index];
        if (!doc || (doc.category !== 'mine' && doc.category !== 'notice')) return;
        recovered.push({
          key: doc.key, title: doc.title, sender: doc.sender, department: doc.department,
          category: doc.category, verdict: 'good', at: row.at,
        });
      });
      if (recovered.length) {
        await db.inboxFeedback.bulkPut(recovered);
        recovered.forEach(example => result.set(example.key, example));
      }
    }
    return result;
  }
  catch { return new Map(); }
}

/** 기록은 즉시 남긴다. 이 문서 한 건에 대한 사용자의 확인이다. */
export async function saveInboxFeedback(
  doc: InboxDoc,
  category: LearnedCategory,
  verdict: 'good' | 'bad',
): Promise<void> {
  const example: InboxFeedbackExample = {
    key: doc.key, title: doc.title, sender: doc.sender, department: doc.department,
    category, verdict, at: Date.now(),
  };
  await db.inboxFeedback.put(example);
  const oldKeys = await db.inboxFeedback.orderBy('at').reverse().offset(MAX_EXAMPLES).primaryKeys();
  if (oldKeys.length) await db.inboxFeedback.bulkDelete(oldKeys as string[]);
}

export async function deleteInboxFeedback(key: string): Promise<void> {
  await db.transaction('rw', db.inboxFeedback, db.feedback, async () => {
    await db.inboxFeedback.delete(key);
    await db.feedback.where('kind').equals('inbox-relevance').filter(row => row.targetKey === key).delete();
  });
}

/**
 * 등록한 내 업무 키워드로 `내 업무로 보임`/`단순 공람`을 다시 정한다. 기한 임박·범위 밖은 건드리지 않는다.
 *
 * ★ 이미 저장된 문서에도 적용된다. 키워드를 새로 등록하거나 지우면 지난 문서의 갈래가 따라 바뀌어야 하고,
 *   예전 판본이 AI 짐작이나 유사 제목으로 `내 업무`에 올려 둔 문서는 키워드에 걸리지 않으면 내려온다.
 */
export function applyMyWorkKeywords(doc: InboxDoc, keywords: readonly string[]): InboxDoc {
  if (doc.category !== 'mine' && doc.category !== 'notice') return doc;
  const hit = findMyWorkKeyword(doc, keywords);
  const category = hit ? 'mine' as const : 'notice' as const;
  const reason = hit ? myWorkReason(doc, hit) : NO_KEYWORD_REASON;
  // 이미 같은 근거로 분류된 문서의 이유(범위 키워드 설명이 붙어 있을 수 있다)는 그대로 둔다.
  if (doc.classifier === 'rule' && doc.category === category && doc.reason.startsWith(reason)) return doc;
  return { ...doc, category, reason, classifier: 'rule' };
}

/**
 * 같은 문서에 대한 사용자의 명시적 교정은 키워드보다 우선한다. 그 밖에는 등록한 키워드로만 정한다.
 *
 * ★ 교정은 문서 한 건에만 적용한다. 비슷해 보이는 다른 문서를 따라 올리지 않는다.
 */
export async function applyInboxFeedback(docs: InboxDoc[], keywords: readonly string[], now: Date): Promise<InboxDoc[]> {
  const examples = await loadInboxFeedbackMap();
  return docs.map(doc => {
    if (doc.category === 'filtered') return doc;
    const example = examples.get(doc.key);
    if (example) {
      return doc.category === example.category && doc.classifier === 'feedback' ? doc
        : { ...doc, category: example.category, reason: '내 피드백으로 분류', classifier: 'feedback' as const };
    }
    // 예전 판본이 모델·유사 사례·지워진 피드백으로 정한 갈래는 규칙으로 처음부터 다시 정한다.
    if (doc.classifier !== 'rule') {
      const rule = classifyByRules(doc, { now, interests: [...keywords] });
      return { ...doc, category: rule.category, reason: rule.reason, classifier: 'rule' as const };
    }
    return applyMyWorkKeywords(doc, keywords);
  });
}
