/**
 * Recall 2.0 contract: VCC-style transcript views, stable pointers, and
 * on-demand cross-session recall through explicit session mentions.
 */
export type RecallScope = 'cwd' | 'workspace' | 'repo' | 'all';
export type SessionViewKind = 'full' | 'brief' | 'adaptive' | 'transposed';
export type RecallSource = 'dirijen-log' | `native:${string}`;

export interface ViewPointer {
  sessionId: string;
  view: 'full';
  startLine: number;
  endLine: number;
  projectionHeadSeq?: number;
  source?: RecallSource;
  seqRange?: { start: number; end: number };
  blockIds?: string[];
}

export interface SessionViewOptions {
  view?: SessionViewKind;
  grep?: string;
  query?: string;
  lines?: { start: number; end: number };
  maxTokens?: number;
  truncateAssistant?: number;
  truncateUser?: number;
  cursor?: string;
  redact?: boolean;
}

export interface SessionView {
  sessionId: string;
  view: SessionViewKind;
  source: RecallSource;
  projectionHeadSeq: number;
  markdown: string;
  lines: string[];
  pointers: ViewPointer[];
  totalLines: number;
  tokens: number;
  truncated: boolean;
  compactSummary?: boolean;
  redactionCount?: number;
}

export interface PointerResolution {
  sessionId: string;
  source: RecallSource;
  projectionHeadSeq: number;
  currentHeadSeq: number;
  startLine: number;
  endLine: number;
  lines: string[];
  markdown: string;
  stale: boolean;
  truncated: boolean;
  redactionCount?: number;
}

export interface RecallConfig {
  scope?: RecallScope;
  maxSessions?: number;
  maxTokens?: number;
  minScore?: number;
  timeoutMs?: number;
  include?: { adapterIds?: string[]; sessionIds?: string[] };
  exclude?: { sessionIds?: string[] };
  redact?: boolean;
}

export type PromptRecallOption = RecallConfig;

export interface PromptContextReference {
  sessionId: string;
  view?: SessionViewKind;
  grep?: string;
  query?: string;
  maxTokens?: number;
  title?: string;
  adapterId?: string;
}

export interface RecallReference {
  sessionId: string;
  title?: string;
  adapterId: string;
  updatedAt: number;
  view: SessionViewKind;
  pointers: ViewPointer[];
  tokens: number;
  digestHash: string;
  truncated: boolean;
  source: RecallSource;
}

export interface RecallAppliedEvent {
  type: 'recall.applied';
  sessionId: string;
  turnId: string;
  query: string;
  scope: RecallScope;
  references: RecallReference[];
  latencyMs: number;
  redactionCount: number;
  injected?: boolean;
  context?: string;
}

export interface RecallSkippedEvent {
  type: 'recall.skipped';
  sessionId: string;
  turnId: string;
  query?: string;
  reason: string;
  latencyMs?: number;
}

export interface MessageRecall {
  query: string;
  scope: RecallScope;
  references: RecallReference[];
  latencyMs?: number;
  redactionCount?: number;
}

export interface RecallPreviewCandidate {
  sessionId: string;
  title?: string;
  adapterId: string;
  cwd: string;
  updatedAt: number;
  score: number;
  reason: string;
  snippets: Array<{ seq: number; role: string; excerpt: string; pointer?: ViewPointer }>;
  view?: SessionView;
}

export interface RecallPreview {
  query: string;
  candidates: RecallPreviewCandidate[];
  totalTokens: number;
  scope?: RecallScope;
}

export interface RecallStats {
  sessions: number;
  chunks: number;
  dbBytes?: number;
  indexVersion?: number;
  sources?: Record<string, number>;
}

export interface RecallProviderContext {
  sessionId: string;
  cwd: string;
  scope: RecallScope;
  query: string;
}

export interface RecallCandidate {
  sessionId: string;
  score: number;
  reason?: string;
}

export interface RecallProvider {
  id: string;
  search?(ctx: RecallProviderContext): Promise<RecallCandidate[]> | RecallCandidate[];
}

export interface RecallRanker {
  id: string;
  rank?(
    candidates: RecallCandidate[],
    ctx: RecallProviderContext,
  ): Promise<RecallCandidate[]> | RecallCandidate[];
}
