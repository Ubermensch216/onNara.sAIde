/**
 * 토큰 예산 테스트. 계획서 §9
 *
 * 이 모듈이 틀리면 사용자가 2분을 기다리거나(예산 초과), 모델이 본문을 거의
 * 못 보게 된다(과도한 절단). 실측 비율을 기준선으로 고정한다.
 */

import { describe, expect, it } from 'vitest';
import {
  estimateCharsPerToken,
  estimateTokens,
  fitToBudget,
  truncationNotice,
} from './budget';

const KO = '로컬에서 동작하는 대규모 언어 모델은 사용자의 데이터를 외부로 보내지 않는다. ';
const EN = 'Local language models keep user data on the machine and never send it out. ';

describe('estimateCharsPerToken', () => {
  it('띄어쓴 한국어 문장은 1.4~1.9자/토큰이다 (gemma4:e2b 실측 1.75)', () => {
    const r = estimateCharsPerToken(KO.repeat(20));
    expect(r).toBeGreaterThan(1.4);
    expect(r).toBeLessThan(1.9);
  });

  it('영문은 4~6자/토큰이다 (실측 5.7, 안전 쪽으로 적게 잡는다)', () => {
    const r = estimateCharsPerToken(EN.repeat(20));
    expect(r).toBeGreaterThan(4.0);
    expect(r).toBeLessThan(6.0);
  });

  it('빈 문자열에서 터지지 않는다', () => {
    expect(estimateCharsPerToken('')).toBe(4.0);
    expect(estimateTokens('')).toBe(0);
  });

  // 2026-12-15 gemma4:e2b의 prompt_eval_count로 잰 표본. 적게 세면 본문이 예산을 넘어 들어가
  // 출력 자리가 모자란다(업무계획 JSON이 끊긴 원인). 실제의 0.9~1.3배 안에 있어야 한다.
  it.each([
    ['띄어쓴 공문 문장', '「아동학대범죄의 처벌 등에 관한 특례법」 제10조의2 및 「아동복지법」 제26조에 따라 아동학대 신고의무자는 매년 1시간 이상 신고의무자 교육을 이수하여야 하며, 소속 기관의 장은 교육 실시 결과를 관할 지방자치단체에 제출하여야 합니다. 교육 미이수자에 대해서는 12월 중 온라인 교육을 이수하도록 조치하여 주시고, 미이수 사유를 구체적으로 기재하여 주시기 바랍니다.'.repeat(6), 732],
    ['숫자', '2026. 12. 5. 051-888-0000 10117 12355 2026.10.26 300 '.repeat(20), 1060],
    ['기호', ' , . ( ) 「 」 · : ~ | □ - '.repeat(30), 390],
    ['숫자 섞인 표', '1 | 중구 | 사회복지과 | 사회복지전담공무원 20명 | 아동보호전담요원 2명 | 비고\n'.repeat(15), 570],
  ])('실측 표본과 맞는다: %s', (_label, text, real) => {
    const est = estimateTokens(text);
    expect(est).toBeGreaterThanOrEqual(real * 0.9);
    expect(est).toBeLessThanOrEqual(real * 1.3);
  });
});

describe('fitToBudget', () => {
  it('예산 안에 드는 본문은 건드리지 않는다', () => {
    const r = fitToBudget(KO, 2000);
    expect(r.truncated).toBe(false);
    expect(r.keptRatio).toBe(1);
    expect(r.text).toBe(KO.trim());
  });

  it('예산을 넘으면 자르고 절단을 표시한다', () => {
    const r = fitToBudget(KO.repeat(200), 2000);
    expect(r.truncated).toBe(true);
    expect(r.keptRatio).toBeLessThan(1);
    expect(r.estimatedTokens).toBeLessThanOrEqual(2000);
  });

  it('절단 결과가 실제로 예산을 지킨다', () => {
    // 예산을 못 지키면 사용자가 예고 없이 오래 기다리게 된다.
    for (const budget of [200, 500, 1000, 2000, 4000]) {
      const r = fitToBudget(KO.repeat(500), budget);
      expect(r.estimatedTokens).toBeLessThanOrEqual(budget);
    }
  });

  it('문장 경계에서 자른다', () => {
    const r = fitToBudget(KO.repeat(200), 500);
    // 한국어 문장은 '다.'로 끝난다. 중간에 뚝 끊기면 요약 품질이 나빠진다.
    expect(r.text.trimEnd().endsWith('다.')).toBe(true);
  });

  it('경계가 너무 앞이면 문자 단위로 자른다 (과도한 손실 방지)', () => {
    // 문장 부호가 전혀 없는 본문
    const noBoundary = '가'.repeat(10000);
    const r = fitToBudget(noBoundary, 100);
    expect(r.truncated).toBe(true);
    // 경계가 없다고 빈 문자열이 되면 안 된다
    expect(r.text.length).toBeGreaterThan(100);
  });

  it('빈 입력을 안전하게 처리한다', () => {
    const r = fitToBudget('   ', 2000);
    expect(r.text).toBe('');
    expect(r.truncated).toBe(false);
    expect(r.estimatedTokens).toBe(0);
  });
});

describe('truncationNotice', () => {
  it('절단되지 않았으면 아무것도 알리지 않는다', () => {
    expect(truncationNotice(fitToBudget(KO, 2000))).toBeNull();
  });

  it('절단되었으면 비율을 알린다', () => {
    // 계획서 §6 완료 기준: "절단 발생 시 사용자에게 항상 고지"
    const notice = truncationNotice(fitToBudget(KO.repeat(200), 500));
    expect(notice).toMatch(/앞부분 \d+%/);
  });
});
