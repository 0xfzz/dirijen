/**
 * Recall policy defaults, cwd normalization, scope matching, and option
 * resolution.
 */
import type { PromptRecallOption, RecallConfig, RecallScope } from '@dirijen/protocol';
import { RUNTIME_DEFAULTS } from '../defaults.ts';
import type { RecallInstructions } from './instructions.ts';

export type {
  RecallInstructionNotes,
  RecallInstructions,
  ResolvedRecallInstructions,
} from './instructions.ts';
export { resolveRecallInstructions } from './instructions.ts';

type RecallDefaultNumbers = {
  -readonly [K in Exclude<
    keyof typeof RUNTIME_DEFAULTS.recall,
    'defaultScope'
  >]: (typeof RUNTIME_DEFAULTS.recall)[K] extends number ? number : (typeof RUNTIME_DEFAULTS.recall)[K];
};

/**
 * Complete recall policy: ranking weights, budgets, search limits, and
 * injectable guidance/clock defaults. Hosts may override any field via
 * `createDirijen({ recallPolicy })`; omitted fields inherit the defaults.
 */
export type RecallPolicy = Readonly<
  RecallDefaultNumbers & {
    readonly defaultScope: RecallScope;
    /** Deterministic clock used by gather/rank/search when supplied. */
    readonly now?: () => number;
    /** Host-configurable recall prompt wording and tool/skill names. */
    readonly instructions?: RecallInstructions;
  }
>;

/** Named policy defaults (values match {@link RUNTIME_DEFAULTS.recall}). */
export const DEFAULT_RECALL_POLICY: RecallPolicy = Object.freeze({
  ...RUNTIME_DEFAULTS.recall,
});

export function resolveRecallPolicy(overrides: Partial<RecallPolicy> = {}): RecallPolicy {
  return { ...DEFAULT_RECALL_POLICY, ...overrides };
}

export const DEFAULT_RECALL: Required<
  Pick<RecallConfig, 'scope' | 'maxSessions' | 'maxTokens' | 'timeoutMs' | 'redact'>
> = {
  scope: DEFAULT_RECALL_POLICY.defaultScope,
  maxSessions: DEFAULT_RECALL_POLICY.defaultMaxSessions,
  maxTokens: DEFAULT_RECALL_POLICY.defaultMaxTokens,
  timeoutMs: DEFAULT_RECALL_POLICY.defaultTimeoutMs,
  redact: true,
};

export function normalizeCwd(cwd: string): string {
  const trimmed = cwd.trim().replace(/\\/g, '/');
  if (trimmed === '' || trimmed === '/') return trimmed || '/';
  return trimmed.replace(/\/+$/g, '');
}

export function siblingOrChild(a: string, b: string): boolean {
  const left = normalizeCwd(a);
  const right = normalizeCwd(b);
  return left === right || right.startsWith(`${left}/`) || left.startsWith(`${right}/`);
}

export function inScope(candidateCwd: string, currentCwd: string, scope: RecallScope): boolean {
  if (scope === 'all') return true;
  if (scope === 'cwd') return normalizeCwd(candidateCwd) === normalizeCwd(currentCwd);
  return siblingOrChild(candidateCwd, currentCwd);
}

export function resolveRecallConfig(
  defaults: RecallConfig | undefined,
  override: PromptRecallOption | undefined,
): RecallConfig {
  const base: RecallConfig = { ...DEFAULT_RECALL, ...(defaults ?? {}) };
  return override !== undefined ? { ...base, ...override } : base;
}
