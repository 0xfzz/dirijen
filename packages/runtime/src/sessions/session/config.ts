/**
 * Session manager options and pure config/list helpers.
 */
import type { AdapterCtx, ConfigOption, RecallConfig, Session, SessionFilter } from '@dirijen/protocol';
import { DirijenError } from '@dirijen/protocol';
import type { AttentionRouter } from '../../attention.ts';
import type { Bus } from '../../bus.ts';
import type { PolicyEngine } from '../../policy.ts';
import type { Registry } from '../../registry.ts';
import type { Store } from '../../store.ts';
import type { DeclaredCapability, GatingCapability } from './guards.ts';
import type { SessionLaunchOverride } from './handles.ts';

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
  /** Overridable for tests; see `INTERRUPT_GRACE_MS`. */
  interruptGraceMs?: number;
  /** Maximum simultaneously open long-lived handles before LRU eviction. */
  maxOpenHandles?: number;
  /** Idle lifetime of an open long-lived handle before it is swept, in ms. */
  idleHandleTtlMs?: number;
  /** State root for private recall artifacts / native transcript reads. */
  stateDir?: string;
  /** Default automatic-recall configuration. */
  recall?: RecallConfig;
  /** Optional plugin recall provider/ranker hooks. */
  recallProviders?: import('@dirijen/protocol').RecallProvider[];
  recallRankers?: import('@dirijen/protocol').RecallRanker[];
  /** Optional dynamic memory-only launch env/addDirs resolver per session. */
  launchOverrides?: (sessionId: string) => SessionLaunchOverride | undefined;
}

/** `null`, empty or blank means "clear it"; anything else is the trimmed value. */
export const normalise = (value: string | null): string | null =>
  value === null || value.trim() === '' ? null : value.trim();

/** Most recently updated first. */
export const byRecency = (a: Session, b: Session): number => b.updatedAt - a.updatedAt;

export function matches(session: Session, filter: SessionFilter): boolean {
  if (filter.adapterId && session.adapterId !== filter.adapterId) return false;
  if (filter.parentSessionId !== undefined && session.parentSessionId !== filter.parentSessionId) {
    return false;
  }
  if (filter.state) {
    const states = Array.isArray(filter.state) ? filter.state : [filter.state];
    if (!states.includes(session.state)) return false;
  }
  if (filter.needingAttention && session.state !== 'blocked' && session.pendingAttention.length === 0) {
    return false;
  }
  return true;
}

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
