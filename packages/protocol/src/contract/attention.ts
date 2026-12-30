/**
 * Attention: ONE event, ONE operation, seven kinds (ch. 9 §9.1–§9.2).
 *
 * Modelling this as a boolean `needsPermission` is the most common mistake in
 * this space — it collapses "may I run `rm -rf`?" and "which design do you
 * prefer?" into one field, and then neither can be answered correctly.
 */

/** Ch. 9 §9.1. Seven observed reasons an agent stops for a human. */
export type AttentionKind = 'permission' | 'question' | 'form' | 'plan' | 'auth' | 'trust' | 'limit';

export const ATTENTION_KINDS = [
  'permission',
  'question',
  'form',
  'plan',
  'auth',
  'trust',
  'limit',
] as const satisfies readonly AttentionKind[];

/** What to do when nobody answers (ch. 9 §9.7); the rest resolve so core never hangs. */
export const ON_NO_ANSWER_VALUES = ['deny', 'cancel', 'defer', 'allow_once'] as const;
export type OnNoAnswer = (typeof ON_NO_ANSWER_VALUES)[number];

/** The protocol's option vocabulary (ch. 9 §9.2); wrappers map their harness's onto it. */
export type AttentionOptionKind =
  | 'allow_once'
  | 'allow_always'
  /**
   * Allow, and remember it for THIS session only. Core enforces it (a session-scoped
   * policy rule), so it works even for a harness that cannot remember anything.
   */
  | 'allow_session'
  | 'reject_once'
  | 'reject_always'
  | 'other';

/** Every option kind, in canonical order. */
export const ATTENTION_OPTION_KINDS = [
  'allow_once',
  'allow_always',
  'allow_session',
  'reject_once',
  'reject_always',
  'other',
] as const satisfies readonly AttentionOptionKind[];

const OPTION_KIND_SET: ReadonlySet<string> = new Set(ATTENTION_OPTION_KINDS);

/** Narrow a harness-supplied string to an option kind; anything unknown is `other`. */
export const toAttentionOptionKind = (value: unknown): AttentionOptionKind =>
  typeof value === 'string' && OPTION_KIND_SET.has(value) ? (value as AttentionOptionKind) : 'other';

export interface AttentionOption {
  /** Harness-native id, preserved so the adapter can round-trip it. */
  id: string;
  label: string;
  severity?: 'normal' | 'dangerous';
  kind: AttentionOptionKind;
  /** e.g. the diff, or the exact command. Untrusted: escape on display. */
  detail?: string;
}

/** One discrete choice the agent is asking. */
export interface Question {
  id: string;
  prompt: string;
  /** Present when the answer is a choice; absent means free text. */
  options?: Array<{ id: string; label: string; detail?: string }>;
  multi?: boolean;
  header?: string;
}

/** EMITTED — core, or an adapter, to a consumer (ch. 9 §9.2). */
export interface AttentionRequest {
  /** Core-assigned, unique across sessions. The dedupe key AND the answer key. */
  id: string;
  sessionId: string;
  /** Stale answers are rejected, never applied (ch. 9 §9.5 rule 2). */
  generation: number;
  kind: AttentionKind;
  title: string;
  /** Human text. Markdown allowed; MUST be escaped on display. */
  detail?: string;
  /** permission, plan, limit */
  options?: AttentionOption[];
  /** question */
  questions?: Question[];
  /** form — a JSON Schema */
  schema?: unknown;
  /** auth, or a url-mode elicitation */
  url?: string;
  createdAt: number;
  expiresAt?: number;
  /** May this go unanswered without cancelling the turn? */
  canDefer: boolean;
  /**
   * How the harness delivers the ask — this is a property of the HARNESS, not a
   * preference, and it changes the lifecycle:
   *
   * - `blocking`    the turn is waiting right now; the answer resumes it in place
   *                 (a permission request mid-turn).
   * - `turn-ending` the agent asks and FINISHES the turn; the answer is the next
   *                 turn, not a reply inside this one (a question tool that
   *                 ends the turn, or a question printed as plain text).
   *
   * Defaults to `blocking` when a harness does not say.
   */
  behaviour?: 'blocking' | 'turn-ending';
  /**
   * Structured fields for policy matching, filled by the adapter from whatever
   * the harness gave it. Kept generic on purpose — policy matches on values, not
   * on vendor payload shapes (ch. 9 §9.6).
   */
  meta?: { tool?: string; command?: string; path?: string };
  /** Raw provider payload. Core NEVER parses or trusts this. */
  native?: unknown;
}

/**
 * SUBMITTED — consumer → core → adapter (ch. 9 §9.2).
 *
 * `cancelled` MUST stay distinct from `rejected`: `decline` gets persisted by
 * some harnesses as a thread-wide denial, `cancel` leaves no saved decision
 * (ch. 9 §9.2.1). Collapsing them makes the tool silently persist denials the
 * user never chose.
 */
export type AttentionOutcome =
  | { type: 'selected'; optionId: string }
  | { type: 'answers'; values: Record<string, string | string[]> }
  | { type: 'submitted'; values: Record<string, unknown> }
  /** `input` is the tool input the user edited before approving, when they did (updatedInput). */
  | { type: 'approved'; input?: unknown }
  | { type: 'rejected' }
  | { type: 'cancelled' }
  | { type: 'timed_out' }
  | { type: 'deferred' };

export type AttentionOutcomeType = AttentionOutcome['type'];

export const ATTENTION_OUTCOMES = [
  'selected',
  'answers',
  'submitted',
  'approved',
  'rejected',
  'cancelled',
  'timed_out',
  'deferred',
] as const satisfies readonly AttentionOutcomeType[];

/**
 * The result of answering (ch. 9 §9.10).
 *
 * A *value*, never an exception — a caller in a `for await` loop must be able to
 * branch on "denied" without a try/catch (ch. 7 §8.6).
 */
export type Acceptance =
  | 'accepted'
  | 'already_answered'
  | 'stale_generation'
  | 'unknown_request'
  | 'expired'
  | 'not_supported'
  | 'not_permitted';

/** What an adapter can actually do about attention (ch. 9 §9.2.2). */
export interface AttentionCapabilities {
  /** Does a real request/response channel exist? If false: §9.3 applies. */
  structured: boolean;
  kinds: AttentionKind[];
  outcomes: AttentionOutcomeType[];
  /** Who remembers an "always allow" — always the harness, never us. */
  persistence: 'none' | 'session' | 'project' | 'global';
  /** A native allow/deny config exists, so we can pre-set it. */
  policyBinding: boolean;
  /** We can decide mid-flight. */
  policyIntercept: boolean;
}

/** What to do when nobody answers (ch. 9 §9.7). */
export interface AttentionPolicy {
  /** Default: 'deny'. Never hang (ch. 9 §9.3). */
  onNoAnswer: OnNoAnswer;
  timeoutMs?: number;
}

/** An attention request plus where it has got to, as core tracks it. */
export interface PendingAttention {
  request: AttentionRequest;
  phase: 'pending' | 'answered' | 'expired';
  outcome?: AttentionOutcome;
  answeredAt?: number;
  /** Who answered — an agent must never answer its own request (§9.5 rule 4). */
  answeredBy?: string;
}
