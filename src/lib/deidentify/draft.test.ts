import { describe, expect, it, vi } from 'vitest';
import {
  addValueCandidates,
  applyDraftDeidentify,
  canUseAiDetection,
  detectDraftPii,
  findResidue,
  policiesFor,
  previewFor,
  residueToCandidates,
  runDraftAiDetection,
  setReviewState,
  REVIEW_STATES,
  type DraftCandidate,
} from './draft';

// 시험용 가상 정보다. 주민번호는 검증번호가 맞게 만든 값이다.
const fields = {
  title: '민원인 홍길동 처리 결과 회신',
  body: [
    '1. 관련: 민원 접수(2026. 11. 3.)',
    '2. 신청인 정보',
    '  가. 성명: 홍길동',
    '  나. 주민등록번호: 900101-1234568',
    '  다. 연락처: 010-1234-5678, gildong@example.com',
    '3. 위 민원인에게 결과를 통보하였음을 알려 드립니다.',
  ].join('\n'),
};

function processAll(list: DraftCandidate[]) {
  for (const c of list) setReviewState(c, REVIEW_STATES.PROCESS);
}

describe('기안 비식별화(safeDoc 엔진)', () => {
  it('제목·본문을 필드별로 탐지하고 모두 미확인으로 시작한다', () => {
    const found = detectDraftPii(fields);
    const types = found.map((c) => `${c.documentPart}:${c.type}:${c.originalText}`);
    expect(types).toContain('body:RRN:900101-1234568');
    expect(types).toContain('body:PHONE_MOBILE:010-1234-5678');
    expect(types).toContain('body:EMAIL:gildong@example.com');
    expect(types).toContain('body:PERSON_NAME:홍길동');
    expect(found.every((c) => c.reviewState === 'PENDING')).toBe(true);
    // 위치는 각 필드 기준이다.
    for (const c of found) {
      const text = c.documentPart === 'title' ? fields.title : fields.body;
      expect(text.slice(c.start, c.end)).toBe(c.originalText);
    }
  });

  it('처리로 정한 것만 적용하고, 같은 값은 제목·본문에서 같은 기호가 된다', () => {
    const found = detectDraftPii(fields);
    processAll(found);
    const extra = addValueCandidates(fields, found, '홍길동', 'PERSON_NAME');
    const all = [...found, ...extra];
    const result = applyDraftDeidentify(fields, all, policiesFor('internal'));
    expect(result.body).not.toContain('900101-1234568');
    expect(result.body).not.toContain('010-1234-5678');
    expect(result.body).not.toContain('홍길동');
    expect(result.title).not.toContain('홍길동');
    const token = result.body.match(/\[성명_\d{3}\]/)?.[0];
    expect(token).toBeTruthy();
    expect(result.title).toContain(token!);
    expect(result.skipped).toBe(0);
  });

  it('제외한 후보는 원문 그대로 남는다', () => {
    const found = detectDraftPii(fields);
    for (const c of found) setReviewState(c, c.type === 'EMAIL' ? REVIEW_STATES.EXCLUDE : REVIEW_STATES.PROCESS);
    const result = applyDraftDeidentify(fields, found, policiesFor('external'));
    expect(result.body).toContain('gildong@example.com');
    expect(result.body).toContain('010-****-5678');
  });

  it('호칭 앞 문구를 이름으로 통째로 잡지 않는다(safeDoc 성명 규칙 보정)', () => {
    const found = detectDraftPii({ title: '', body: '처리 결과를 홍길동 님께 통보하였음. 이후 응우옌 티 흐엉 씨가 방문함.' });
    const names = found.filter((c) => c.type === 'PERSON_NAME').map((c) => c.originalText);
    expect(names).toContain('홍길동');
    expect(names).toContain('응우옌 티 흐엉');
    expect(names.some((n) => n.includes('결과를'))).toBe(false);
  });

  it('게시용은 전체 마스킹으로 미리 보인다', () => {
    const found = detectDraftPii(fields);
    const rrn = found.find((c) => c.type === 'RRN')!;
    expect(previewFor(rrn, policiesFor('publish'))).toMatch(/^\*+$/);
  });

  it('처리한 값이 목록에 없는 다른 자리에 남으면 잔여로 알린다', () => {
    const found = detectDraftPii(fields).filter((c) => !(c.documentPart === 'title' && c.type === 'PERSON_NAME'));
    processAll(found);
    const spots = findResidue(fields, found);
    expect(spots.some((s) => s.part === 'title' && s.value === '홍길동')).toBe(true);
    const added = residueToCandidates(fields, spots);
    const result = applyDraftDeidentify(fields, [...found, ...added], policiesFor('internal'));
    expect(result.title).not.toContain('홍길동');
  });

  it('AI 추가 탐지는 내 PC 주소만 허용한다', async () => {
    expect(canUseAiDetection('http://localhost:11434')).toBe(true);
    expect(canUseAiDetection('http://127.0.0.1:11434')).toBe(true);
    expect(canUseAiDetection('https://ai.example.go.kr')).toBe(false);
    await expect(
      runDraftAiDetection(fields, [], { endpoint: 'https://ai.example.go.kr', model: 'gemma4:e2b' }),
    ).rejects.toThrow(/내 PC/);
  });

  it('AI가 찾은 후보는 미확인으로 목록에 더해진다', async () => {
    const body = '담당 직원 알렉산더 킴에게 전달 바랍니다.';
    const local = { title: '', body };
    // safeDoc ollamaClient가 부르는 /api/chat 응답을 흉내 낸다(정책 검사는 루프백이라 통과).
    vi.stubGlobal('chrome', { storage: { local: { get: async () => ({}) } } });
    const fetchMock = vi.fn(async (url: string, init: RequestInit) => {
      const req = JSON.parse(String(init.body));
      const isVerify = String(req.messages?.[0]?.content ?? '').includes('검증기');
      const content = isVerify
        ? JSON.stringify({ judgements: [] })
        : JSON.stringify({ items: [{ value: '알렉산더 킴', type: 'PERSON_NAME', reason: '사람 이름' }] });
      return new Response(JSON.stringify({ message: { content }, done_reason: 'stop' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      const list = detectDraftPii(local);
      await runDraftAiDetection(local, list, { endpoint: 'http://localhost:11434', model: 'gemma4:e2b' });
      const ai = list.find((c) => c.detectionMethod === 'AI');
      expect(ai?.originalText).toBe('알렉산더 킴');
      expect(ai?.documentPart).toBe('body');
      expect(ai?.reviewState).toBe('PENDING');
      expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://localhost:11434/api/chat');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
