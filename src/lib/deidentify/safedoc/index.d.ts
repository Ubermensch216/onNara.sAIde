// safeDoc 엔진(index.js)의 형식 선언. 원본은 JS라 onNara.sAIde의 tsc가 검사하지 않는다.
// 여기에는 onNara.sAIde가 실제로 쓰는 부분만 적는다.

export type PiiType =
  | 'PERSON_NAME' | 'RRN' | 'FOREIGNER_NO' | 'PHONE_MOBILE' | 'PHONE_LANDLINE' | 'EMAIL'
  | 'ADDRESS' | 'ACCOUNT_NO' | 'CARD_NO' | 'PASSPORT_NO' | 'BUSINESS_NO' | 'VEHICLE_NO'
  | 'IP_ADDRESS' | 'BIRTH_DATE' | 'CUSTOM';

export type PiiAction = 'REPLACE' | 'MASK_PART' | 'MASK_ALL' | 'DELETE';
export type ReviewState = 'PENDING' | 'PROCESS' | 'EXCLUDE';
export type DetectionMethod =
  | 'REGEX' | 'CONTEXT' | 'FIELD_HEADER' | 'DICTIONARY' | 'USER_RULE' | 'DENY_LIST'
  | 'AI' | 'MANUAL' | 'SEARCH' | string;

export interface PiiTypeDef {
  code: PiiType;
  label: string;
  token: string;
  defaultAction: PiiAction;
}

export interface PiiCandidate {
  id: string;
  documentPart: string;
  start: number;
  end: number;
  originalText: string;
  type: PiiType;
  confidence: number;
  detectionMethod: DetectionMethod;
  context: string;
  selected: boolean;
  action: PiiAction | null;
  replacementText: string | null;
  reviewState?: ReviewState;
  userModified?: boolean;
  userEdited?: boolean;
  aiConfirmed?: boolean;
  aiExpanded?: boolean;
  aiReopened?: boolean;
  aiOnly?: boolean;
  aiDisputed?: { reason?: string } | false;
  aiReason?: string;
  aiReportedType?: PiiType | null;
  carriedOver?: boolean;
}

export const PII_TYPES: Record<PiiType, PiiTypeDef>;
export const ACTION_LABELS: Record<PiiAction, string>;
export function confidenceLabel(confidence: number): '높음' | '보통' | '낮음';

export const RULE_VERSION: string;
export const STRUCTURED_TYPES: Set<PiiType>;
export function resetIdCounter(): void;
export function detectAll(
  text: string,
  documentPart?: string,
  userRules?: { name?: string; pattern: string; type?: PiiType }[],
): PiiCandidate[];
export function getContext(text: string, start: number, end: number, radius?: number): string;

export class WorkSession {
  typePolicies: Record<PiiType, PiiAction>;
  mapping: Map<string, string>;
  candidates: PiiCandidate[];
  reset(): void;
  defaultPolicies(): Record<PiiType, PiiAction>;
  ensureTokenNamespace(text: string): void;
  getReplacement(type: PiiType, originalText: string): string;
  dispose(): void;
}

export function applyToText(
  text: string,
  candidates: PiiCandidate[],
  session: WorkSession,
): { text: string; applied: (PiiCandidate & { replacementText: string })[] };
export function previewReplacement(type: PiiType, action: PiiAction, text: string): string;
export function maskPartial(type: PiiType, text: string): string;
export function maskAll(text: string, maskChar?: string): string;
export const DELETE_TOKEN: string;

export const REVIEW_STATES: Readonly<{ PENDING: 'PENDING'; PROCESS: 'PROCESS'; EXCLUDE: 'EXCLUDE' }>;
export const REVIEW_STATE_LABELS: Readonly<Record<ReviewState, string>>;
export function setReviewState(
  candidate: PiiCandidate,
  reviewState: ReviewState,
  options?: { userModified?: boolean },
): PiiCandidate;
export function ensureReviewStates(candidates: PiiCandidate[], defaultState?: ReviewState): PiiCandidate[];
export function reviewCounts(candidates: PiiCandidate[]): { total: number; pending: number; process: number; exclude: number };

export function isCertain(candidate: PiiCandidate): boolean;
export function certainCandidates(candidates: PiiCandidate[]): PiiCandidate[];

export interface UncoveredOccurrence { value: string; type: PiiType; start: number; end: number }
export function findUncoveredOccurrences(
  text: string,
  candidates: PiiCandidate[],
  options?: { minLength?: number },
): UncoveredOccurrence[];
export function countBodyResidue(afterText: string, applied: PiiCandidate[], options?: { minLength?: number }): number;

export type PresetKey = 'external' | 'publish' | 'internal';
export interface Preset {
  label: string;
  description: string;
  policies: PiiAction | null;
  legalBasis: keyof typeof LEGAL_BASES;
}
export const PRESETS: Record<PresetKey, Preset>;
export const DEFAULT_PRESET: PresetKey;
export const LEGAL_BASES: { PIPA_3: string; FOIA_9_1_6: string; PSEUDO: string; NONE: string };
export function presetPolicies(presetKey: PresetKey, basePolicies: Record<PiiType, PiiAction>): Record<PiiType, PiiAction>;

export interface AiRunStats {
  enabled: boolean;
  model: string;
  promptVersion: string;
  chunkCount: number;
  chunksPlanned: number;
  chunksCompleted: number;
  addedCount: number;
  confirmedCount: number;
  disputedCount: number;
  failedChunks: number;
  truncated: boolean;
  uncoveredRanges: { start: number; end: number; reason: string }[];
  uncoveredChars: number;
  elapsedMs: number;
  completed: boolean;
  stopReason: 'aborted' | 'offline' | null;
}
export interface AiChunkEvent {
  index: number;
  total: number;
  added: PiiCandidate[];
  reopened?: PiiCandidate[];
  stats: AiRunStats;
}
export function runAiDetection(
  parsed: { text: string },
  candidates: PiiCandidate[],
  options?: {
    endpoint?: string;
    model?: string;
    signal?: AbortSignal;
    onChunkMerged?: (event: AiChunkEvent) => void;
    maxChunks?: number;
  },
): Promise<AiRunStats>;
export function describeIncomplete(stats: AiRunStats | null | undefined): string;
export function estimateChunks(text: string): number;

export interface AiAvailability {
  available: boolean;
  reason?: 'offline' | 'model';
  message?: string;
  version?: string;
  models?: string[];
  model?: string;
}
export function checkAvailability(options?: { endpoint?: string; model?: string; signal?: AbortSignal }): Promise<AiAvailability>;
export class AiError extends Error {
  kind: 'offline' | 'model' | 'timeout' | 'aborted' | 'response' | 'overflow';
}
export const PROMPT_VERSION: string;

export function setAiTransport(fn: ((url: string, init?: RequestInit) => Promise<Response>) | null): void;
