import type { Session, SessionGitContext } from '@dirijen/web-sdk';
import type { GitApi } from '@dirijen/web-sdk/client';
import { useEffect, useRef, useState } from 'react';
import { sessionIsBusy } from '../sidebar/session-title.ts';
import { useGitApi } from './app-context.tsx';

const MAX_CWD_CACHE = 32;
const FRESH_TTL_MS = 10_000;

interface CwdCacheEntry {
  value?: SessionGitContext | undefined;
  fetchedAt: number;
  inFlight?: Promise<SessionGitContext | undefined> | undefined;
  readonly listeners: Set<(next: SessionGitContext | undefined) => void>;
}

const clientBuckets = new WeakMap<GitApi, Map<string, CwdCacheEntry>>();

function getBucket(api: GitApi): Map<string, CwdCacheEntry> {
  let bucket = clientBuckets.get(api);
  if (bucket === undefined) {
    bucket = new Map();
    clientBuckets.set(api, bucket);
  }
  return bucket;
}

function getOrCreateEntry(bucket: Map<string, CwdCacheEntry>, cwd: string): CwdCacheEntry {
  const existing = bucket.get(cwd);
  if (existing !== undefined) {
    bucket.delete(cwd);
    bucket.set(cwd, existing);
    return existing;
  }
  const created: CwdCacheEntry = { fetchedAt: 0, listeners: new Set() };
  bucket.set(cwd, created);
  while (bucket.size > MAX_CWD_CACHE) {
    const oldest = bucket.keys().next().value;
    if (oldest === undefined) break;
    const victim = bucket.get(oldest);
    if (victim && victim.listeners.size > 0) break;
    bucket.delete(oldest);
  }
  return created;
}

function fetchCwdContext(
  api: GitApi,
  sessionId: string,
  cwd: string,
  force = false,
): Promise<SessionGitContext | undefined> {
  if (typeof api.gitContext !== 'function') return Promise.resolve(undefined);
  const bucket = getBucket(api);
  const entry = getOrCreateEntry(bucket, cwd);
  const now = Date.now();

  if (!force && entry.value !== undefined && now - entry.fetchedAt < FRESH_TTL_MS) {
    return Promise.resolve(entry.value);
  }
  if (entry.inFlight !== undefined) return entry.inFlight;

  const pending = api
    .gitContext(sessionId)
    .then((ctx) => {
      entry.value = ctx;
      entry.fetchedAt = Date.now();
      entry.inFlight = undefined;
      for (const listener of entry.listeners) listener(ctx);
      return ctx;
    })
    .catch(() => {
      entry.inFlight = undefined;
      return entry.value;
    });

  entry.inFlight = pending;
  return pending;
}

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

/**
 * Loads and caches detailed `SessionGitContext` per `cwd`, deduplicating requests
 * across sibling panes and refreshing automatically when turns finish.
 */
export function useSessionGitContext(session: Session | undefined): {
  gitContext: SessionGitContext | undefined;
  refresh: () => void;
} {
  const gitApi = useGitApi();
  const sessionId = session?.id;
  const cwd = session?.cwd;
  const busy = session !== undefined && sessionIsBusy(session.state);

  const [gitContext, setGitContext] = useState<SessionGitContext | undefined>(() => {
    if (cwd === undefined) return undefined;
    return getBucket(gitApi).get(cwd)?.value;
  });

  useEffect(() => {
    if (sessionId === undefined || cwd === undefined) {
      setGitContext(undefined);
      return;
    }
    const bucket = getBucket(gitApi);
    const entry = getOrCreateEntry(bucket, cwd);
    setGitContext(entry.value);

    const onUpdate = (next: SessionGitContext | undefined) => {
      setGitContext(next);
    };
    entry.listeners.add(onUpdate);
    void fetchCwdContext(gitApi, sessionId, cwd, false);

    return () => {
      entry.listeners.delete(onUpdate);
    };
  }, [cwd, gitApi, sessionId]);

  // Re-validate git branch/status whenever an active turn finishes in this session.
  const prevBusyRef = useRef(busy);
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (wasBusy && !busy && sessionId !== undefined && cwd !== undefined) {
      void fetchCwdContext(gitApi, sessionId, cwd, true);
    }
  }, [busy, cwd, gitApi, sessionId]);

  const refresh = () => {
    if (sessionId !== undefined && cwd !== undefined) {
      void fetchCwdContext(gitApi, sessionId, cwd, true);
    }
  };

  return { gitContext, refresh };
}
