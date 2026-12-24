/**
 * Pure Git-context labels and cache policy helpers for the session git chip.
 *
 * Extracted from `hooks/use-git-context.ts`; the hook keeps the request cache
 * and effects while delegating label formatting and freshness/eviction rules.
 */
import type { SessionGitContext } from '@dirijen/web-sdk';

export const MAX_CWD_CACHE = 32;
export const FRESH_TTL_MS = 10_000;

/** Primary branch label (`main`, `HEAD @ 6fa21f8`, `unborn`, or `null` when not a git repo). */
export function formatGitBranchLabel(ctx: SessionGitContext | undefined): string | null {
  if (ctx === undefined || !ctx.isGitRepo) return null;
  if (ctx.branch) return ctx.branch;
  if (ctx.detached) {
    return ctx.headShortSha ? `HEAD @ ${ctx.headShortSha}` : 'detached HEAD';
  }
  if (ctx.unborn) return 'unborn';
  return ctx.headShortSha ?? null;
}

/** Compact secondary git status summary (`@6fa21f8 · ↑2 ↓1 · 3* · worktree`). */
export function formatGitStatusTokens(ctx: SessionGitContext | undefined): string[] {
  if (ctx === undefined || !ctx.isGitRepo) return [];
  const tokens: string[] = [];
  if (ctx.headShortSha && !ctx.detached) {
    tokens.push(`@${ctx.headShortSha}`);
  }
  if ((ctx.ahead ?? 0) > 0 || (ctx.behind ?? 0) > 0) {
    const parts: string[] = [];
    if ((ctx.ahead ?? 0) > 0) parts.push(`↑${ctx.ahead}`);
    if ((ctx.behind ?? 0) > 0) parts.push(`↓${ctx.behind}`);
    tokens.push(parts.join(''));
  }
  if ((ctx.changedCount ?? 0) > 0) {
    tokens.push(`${ctx.changedCount}*`);
  }
  if (ctx.isLinkedWorktree) {
    tokens.push('worktree');
  }
  return tokens;
}

/** Cached value is fresh while it exists and is younger than the TTL; forced reads always refetch. */
export function gitContextIsFresh(fetchedAt: number, hasValue: boolean, now: number, force = false): boolean {
  return !force && hasValue && now - fetchedAt < FRESH_TTL_MS;
}

/** LRU eviction may only drop entries with no mounted listeners. */
export function canEvictGitContextEntry(listenerCount: number): boolean {
  return listenerCount === 0;
}
