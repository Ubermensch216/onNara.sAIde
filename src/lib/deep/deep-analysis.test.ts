import { describe, expect, it } from 'vitest';
import {
  buildDeepMessages,
  deepInputBudget,
  parseDeepArgs,
  verifyDeepReport,
} from './deep-analysis';

describe('deep-analysis', () => {
  it('parses mode keywords for report, draft, and timeline', () => {
    expect(parseDeepArgs('')).toEqual({ mode: 'report', instruction: '' });
    expect(parseDeepArgs('초안 예산 중심으로 작성')).toEqual({ mode: 'draft', instruction: '예산 중심으로 작성' });
    expect(parseDeepArgs('흐름 2025년 대비 변경점')).toEqual({ mode: 'timeline', instruction: '2025년 대비 변경점' });
    expect(parseDeepArgs('예산 영향 위주로')).toEqual({ mode: 'report', instruction: '예산 영향 위주로' });
  });

  it('allocates a larger input budget from deepNumCtx', () => {
    expect(deepInputBudget(16384, 'report')).toBeGreaterThan(10000);
    expect(deepInputBudget(4096, 'report')).toBeGreaterThanOrEqual(1500);
  });

  it('builds system and user messages for draft and timeline modes', () => {
    const draft = buildDeepMessages('draft', '2026. 10. 15.까지 제출 요청합니다.', ['예산안 제출 요청'], '간결하게', 16384);
    expect(draft.messages).toHaveLength(2);
    expect(draft.messages[1]?.content).toContain('항목 번호 체계');
    expect(draft.messages[1]?.content).toContain('간결하게');

    const timeline = buildDeepMessages('timeline', '문서 A\n문서 B', ['2025년 지침', '2026년 지침'], '', 16384);
    expect(timeline.messages[1]?.content).toContain('시계열 추진 흐름');
  });

  it('cross-checks quoted evidence and source deadlines against source text', () => {
    const source = '각 부서는 2026. 9. 30.(수)까지 자체 점검 결과를 행정지원과로 제출하시기 바랍니다.';
    const report = [
      '## 1. 핵심 쟁점',
      '- 점검 결과 제출이 필요합니다.',
      '## 5. 원문 근거 문장',
      '- "자체 점검 결과를 행정지원과로 제출하시기 바랍니다."',
      '- "원문에 전혀 없는 가짜 근거 문장입니다."',
    ].join('\n');

    const verified = verifyDeepReport(report, source);
    expect(verified).toContain('원문 대조 검증');
    expect(verified).toContain('원문 확인 1건');
    expect(verified).toContain('원문에서 정확 일치 미확인 1건');
    expect(verified).toContain('[본문 누락 기한 주의]');
  });
});
