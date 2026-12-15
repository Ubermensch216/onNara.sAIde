/**
 * 토큰 예산 관리. 계획서 §5 Phase 3-2
 *
 * ★ 이 파일이 v2 계획에서 가장 크게 바뀐 지점이다.
 *
 * v2는 "컨텍스트 128K이므로 16K로 자른다"였다. 그러나 실측 프리필이
 * 131–161 tok/s라서 16K는 첫 토큰까지 약 2분을 의미한다. 사용 불가능하다.
 *
 * 실측 역산:
 *    700 tok →  5초
 *  1,400 tok → 10초
 *  2,800 tok → 20초  ← 채택 상한
 *  8,000 tok → 60초  ← 거부
 *
 * 그래서 본문 예산을 2,000토큰(공문 기준 ≈2,500~3,000자)으로 잡고, 초과분은 자른다.
 * map-reduce 요약은 5청크 × 20초 = 100초라 MVP에서 제외했다.
 * 단, GPU 이전 시 되살릴 수 있도록 예산은 설정값으로 노출한다.
 */

/**
 * 글자 종류별 토큰 수(글자 하나당). 2026-12-15 gemma4:e2b·qwen3.5:4b 실측(Ollama prompt_eval_count)으로 맞췄다.
 *
 * ★ 예전에는 한글 비중으로 2.0(한글)~4.0(그 밖) 자/토큰을 보간했다. 그 식은 공백·숫자·기호를 영어처럼
 *   4자/토큰으로 쳐서, 숫자·표가 많은 공문을 **절반 가까이** 적게 셌다(추정 855 → 실제 1,713).
 *   그만큼 본문이 예산을 넘겨 들어가 4096 컨텍스트에서 출력 자리가 모자랐고, `/업무계획`의 JSON이
 *   중간에 끊겨 "업무계획 형식으로 읽지 못했습니다"가 났다.
 * 실측(gemma4:e2b, 자/토큰): 한글만 1.19, 띄어쓴 한국어 문장 1.75, 숫자 1.0(한 자리씩 토큰),
 *   기호 1개 ≈ 1토큰(앞 공백 포함), 영문 5.7. 숫자 섞인 표는 1.32.
 * 아래 가중치는 이 표본들에서 실제의 0.92~1.2배로, 표·숫자 쪽을 적게 세지 않도록 잡았다.
 * qwen3.5:4b는 한글을 더 적게 쓰므로(1.38) 같은 값이면 안전 쪽이다.
 */
const TOKENS_PER_CHAR = { hangul: 0.85, digit: 1.2, latin: 0.22, space: 0.1, other: 1.0 } as const;

/** 위 가중치로 센 영문 문장의 자/토큰. 빈 문자열의 기본값으로 쓴다. */
export const CHARS_PER_TOKEN_EN = 4.0;

function weightedTokens(text: string): number {
  let tokens = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0)!;
    if ((code >= 0xac00 && code <= 0xd7a3) || (code >= 0x1100 && code <= 0x11ff) || (code >= 0x3130 && code <= 0x318f)) tokens += TOKENS_PER_CHAR.hangul;
    else if (code >= 0x30 && code <= 0x39) tokens += TOKENS_PER_CHAR.digit;
    else if ((code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)) tokens += TOKENS_PER_CHAR.latin;
    else if (ch === ' ' || ch === '\n' || ch === '\t' || ch === '\r') tokens += TOKENS_PER_CHAR.space;
    else tokens += TOKENS_PER_CHAR.other;
  }
  return tokens;
}

/**
 * 글 전체의 평균 자/토큰. 정확한 토크나이저를 번들하는 비용(수 MB)에 비해 이 근사로 충분하다 —
 * 예산은 어차피 안전 마진을 둔 값이기 때문이다.
 */
export function estimateCharsPerToken(text: string): number {
  if (!text) return CHARS_PER_TOKEN_EN;
  return text.length / Math.max(weightedTokens(text), 1e-9);
}

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.ceil(weightedTokens(text));
}

export interface BudgetResult {
  text: string;
  truncated: boolean;
  /** 0~1. 원본 대비 남긴 비율. UI가 "앞부분 62%만 참조" 로 표시한다. */
  keptRatio: number;
  estimatedTokens: number;
}

/**
 * 본문을 예산 안으로 줄인다.
 *
 * 문장 중간에서 자르면 요약 품질이 눈에 띄게 나빠지므로 문단·문장 경계를
 * 찾아 자른다. 다만 경계가 너무 앞에 있으면(60% 미만) 버리는 양이 커지므로
 * 그때는 그냥 문자 단위로 자른다.
 */
export function fitToBudget(text: string, budgetTokens: number): BudgetResult {
  const clean = text.trim();
  if (!clean) {
    return { text: '', truncated: false, keptRatio: 1, estimatedTokens: 0 };
  }

  const ratio = estimateCharsPerToken(clean);
  const maxChars = Math.floor(budgetTokens * ratio);

  if (clean.length <= maxChars) {
    return {
      text: clean,
      truncated: false,
      keptRatio: 1,
      estimatedTokens: estimateTokens(clean),
    };
  }

  const cut = clean.slice(0, maxChars);
  const boundary = Math.max(
    cut.lastIndexOf('\n\n'),
    cut.lastIndexOf('다. '),
    cut.lastIndexOf('. '),
    cut.lastIndexOf('요. '),
  );
  const finalText = boundary > maxChars * 0.6 ? cut.slice(0, boundary + 1) : cut;

  return {
    text: finalText.trim(),
    truncated: true,
    keptRatio: finalText.length / clean.length,
    estimatedTokens: estimateTokens(finalText),
  };
}

/**
 * 절단 사실을 사용자에게 알리는 문구.
 *
 * ★ 계획서 §6 완료 기준: "절단 발생 시 사용자에게 항상 고지".
 *   조용한 절단은 신뢰를 깬다 — 모델이 못 본 내용을 사용자는 봤다고 믿게 된다.
 */
export function truncationNotice(r: BudgetResult): string | null {
  if (!r.truncated) return null;
  return `본문이 길어 앞부분 ${Math.round(r.keptRatio * 100)}%만 참조했습니다.`;
}
