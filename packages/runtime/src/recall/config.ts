/**
 * Recall defaults, cwd normalization, scope matching, and option resolution.
 */
import type { PromptRecallOption, RecallConfig, RecallScope } from '@dirijen/protocol';

export const DEFAULT_RECALL: Required<
  Pick<RecallConfig, 'scope' | 'maxSessions' | 'maxTokens' | 'timeoutMs' | 'redact'>
> = {
  scope: 'cwd',
  maxSessions: 2,
  maxTokens: 1200,
  timeoutMs: 2000,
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
