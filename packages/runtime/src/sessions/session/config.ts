/**
 * Session manager options and pure config/list helpers.
 */
import type {
  AdapterCtx,
  AgentAdapter,
  ConfigOption,
  McpServerSpec,
  RecallConfig,
  Session,
} from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { AttentionRouter } from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import type { PolicyEngine } from '../../policy.ts';
import type { Redactor } from '../../redact.ts';
import type { Registry } from '../../registry.ts';
import { matches } from '../../session-filter.ts';
import type { Store } from '../../store.ts';
import type { AgentGate } from '../gate/agent-gate.ts';
import type { DeclaredCapability, GatingCapability } from './guards.ts';
import type { SessionLaunchOverride } from './handles.ts';
import type { SessionSkillPreloadProvider } from './skill-preload.ts';

export interface SessionsOptions {
  ctx: AdapterCtx;
  store: Store;
  bus: Bus;
  router: AttentionRouter;
  registry: Registry;
  policy: PolicyEngine;
  /** Dev: illegal FSM transitions throw. Prod: they log. */
  strict: boolean;
  /** Is a human (or a policy) around to answer attention by default? */
  interactive: boolean;
  env?: Record<string, string>;
  defaultOnNoAnswer: 'deny' | 'cancel' | 'defer' | 'allow_once';
  defaultTimeoutMs?: number;
  /** Where waiting prompts are recorded; without one they are lost silently on a crash. */
  promptJournal?: import('./prompt-journal.ts').PromptQueueJournal;
  /** Overridable for tests; see `INTERRUPT_GRACE_MS`. */
  interruptGraceMs?: number;
  /** Maximum simultaneously open long-lived handles before LRU eviction. */
  maxOpenHandles?: number;
  /** Idle lifetime of an open long-lived handle before it is swept, in ms. */
  idleHandleTtlMs?: number;
  /** State root for private recall artifacts / native transcript reads. */
  stateDir?: string;
  /** Highest turn sequence restored from the persisted log (0/undefined = scan bus). */
  restoredTurnSequence?: number;
  /** Runtime media ingest/store port for canonical tool media refs. */
  mediaStore?: import('@dirijen/platform').MediaStorePort;
  /** Default automatic-recall configuration. */
  recall?: RecallConfig;
  /** Recall policy overrides (ranking/budgets/clock/instructions). */
  recallPolicy?: Partial<import('../../recall/config.ts').RecallPolicy>;
  /** Optional plugin recall provider/ranker hooks. */
  recallProviders?: import('@dirijen/protocol').RecallProvider[];
  recallRankers?: import('@dirijen/protocol').RecallRanker[];
  /** Injectable secret redactor for views, recall, and digests (defaults to baseline rules). */
  redactor?: Redactor;
  /** Media ingestion limits (inline binary thresholds / redaction depth). */
  mediaLimits?: Partial<import('../../config/limits.ts').MediaLimits>;
  /** Search index/cap overrides. */
  searchLimits?: Partial<import('../../config/limits.ts').SearchLimits>;
  /** View cache/truncation/pattern limits. */
  viewLimits?: Partial<import('../../config/limits.ts').ViewLimits>;
  /** Transcript projection caps (projector cache size, iterator cleanup timeout). */
  transcriptLimits?: Partial<import('../../config/limits.ts').TranscriptLimits>;
  /** Optional dynamic memory-only launch env/addDirs resolver per session. */
  launchOverrides?: (sessionId: string, session?: Session) => SessionLaunchOverride | undefined;
  /** Memory-only host MCP specs per session (capability-gated; never persisted). */
  sessionMcpServers?: (session: Session, adapter: AgentAdapter) => readonly McpServerSpec[] | undefined;
  /** Memory-only builtin/dynamic skill preload surface per session. */
  sessionSkillPreload?: SessionSkillPreloadProvider;
  /** One allow/deny checkpoint for every harness launch and prompt (host policy). */
  agentGate?: AgentGate;
  /** Host callback fired synchronously when a session is closed (or deleted). */
  onSessionClosed?: (sessionId: string) => void;
}

/** `null`, empty or blank means "clear it"; anything else is the trimmed value. */
export const normalise = (value: string | null): string | null =>
  value === null || value.trim() === '' ? null : value.trim();

/** Most recently updated first. */
export const byRecency = (a: Session, b: Session): number => b.updatedAt - a.updatedAt;

export { matches };

/** A configuration value must match its option: a choice, a flag, or text. */
export function assertConfigValue(option: ConfigOption, value: string | boolean): void {
  switch (option.type) {
    case 'boolean':
      if (typeof value !== 'boolean')
        throw new DirijenError('INVALID_STATE', `'${option.id}' takes true or false`);
      return;
    case 'text':
      if (typeof value !== 'string') throw new DirijenError('INVALID_STATE', `'${option.id}' takes text`);
      return;
    case 'select': {
      const choices = option.choices ?? [];
      if (typeof value !== 'string' || !choices.some((choice) => choice.value === value)) {
        const offered = choices.map((choice) => choice.value).join(', ');
        throw new DirijenError(
          'INVALID_STATE',
          `'${value}' is not a choice for '${option.id}'`,
          `Choices: ${offered}.`,
        );
      }
      return;
    }
    default: {
      const unhandled: never = option.type;
      throw new DirijenError('INVALID_STATE', `unsupported config option type '${String(unhandled)}'`);
    }
  }
}

export type CapabilityGate =
  | { kind: 'capability'; flag: GatingCapability; feature: string }
  | { kind: 'declared'; flag: DeclaredCapability; feature: string };
