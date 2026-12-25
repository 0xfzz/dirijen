/**
 * Shared session predicates used by listing, search, and recall candidate
 * selection.
 */
import type {
  RecallConfig,
  RecallScope,
  Session,
  SessionFilter,
  SessionSearchQuery,
} from '@dirijen/protocol';
import { inScope, normalizeCwd } from './recall/config.ts';

/** Does a session match a `SessionFilter` (list/resumeLatest)? */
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

export interface SessionQueryFilterOptions {
  /** Apply cwd `scope` when both scope and cwd are present. */
  readonly useScope?: boolean;
  /** Compare cwds after trailing-slash/backslash normalization (default exact). */
  readonly normalizeCwd?: boolean;
}

/** Does a session match the adapter/cwd/scope/exclusion fields of a search query? */
export function matchesSessionSearchQuery(
  session: Session,
  query: Pick<SessionSearchQuery, 'adapterId' | 'cwd' | 'scope' | 'excludeSessionId'>,
  opts: SessionQueryFilterOptions = {},
): boolean {
  if (query.adapterId !== undefined && session.adapterId !== query.adapterId) return false;
  if (query.excludeSessionId !== undefined && session.id === query.excludeSessionId) return false;
  if (query.cwd === undefined) return true;
  if (opts.useScope === true && query.scope !== undefined)
    return inScope(session.cwd, query.cwd, query.scope);
  if (opts.normalizeCwd === true) return normalizeCwd(session.cwd) === normalizeCwd(query.cwd);
  return session.cwd === query.cwd;
}

export interface RecallCandidateFilterOptions {
  readonly currentCwd: string;
  readonly scope: RecallScope;
  readonly skipSessionId?: string;
}

/** Does a candidate session pass recall config include/exclude filters and scope? */
export function matchesRecallConfig(
  session: Session,
  config: RecallConfig,
  opts: RecallCandidateFilterOptions,
): boolean {
  if (opts.skipSessionId !== undefined && session.id === opts.skipSessionId) return false;
  if (config.exclude?.sessionIds?.includes(session.id) === true) return false;
  if (config.include?.adapterIds !== undefined && !config.include.adapterIds.includes(session.adapterId)) {
    return false;
  }
  if (config.include?.sessionIds !== undefined && !config.include.sessionIds.includes(session.id)) {
    return false;
  }
  return inScope(session.cwd, opts.currentCwd, opts.scope);
}
