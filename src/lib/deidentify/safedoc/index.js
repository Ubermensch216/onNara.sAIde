// safeDoc 엔진 진입점 — onNara.sAIde가 쓰는 것만 다시 내보낸다. 형식 선언은 index.d.ts.
// 원본: D:\Dev\safeDoc (v1.1.0, a342d61). 원본 파일은 고치지 않았다. 출처와 갱신 방법은 SOURCE.md.

export { PII_TYPES, ACTION_LABELS, confidenceLabel } from './detect/types.js';
export { detectAll, resetIdCounter, STRUCTURED_TYPES, RULE_VERSION } from './detect/engine.js';
export { getContext } from './detect/rules/helpers.js';
export { applyToText, previewReplacement, maskPartial, maskAll, DELETE_TOKEN } from './core/deidentify.js';
export { REVIEW_STATES, REVIEW_STATE_LABELS, setReviewState, ensureReviewStates, reviewCounts } from './core/reviewState.js';
export { isCertain, certainCandidates } from './core/triage.js';
export { findUncoveredOccurrences, countBodyResidue } from './core/residue.js';
export { PRESETS, DEFAULT_PRESET, LEGAL_BASES, presetPolicies } from './core/presets.js';
export { WorkSession } from './core/session.js';
export { runAiDetection, describeIncomplete, estimateChunks } from './ai/aiDetect.js';
export { checkAvailability, AiError } from './ai/ollamaClient.js';
export { PROMPT_VERSION } from './ai/prompt.js';
export { setAiTransport } from './platform/desktop.js';
