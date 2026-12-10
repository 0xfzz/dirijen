import type { Session } from '@dirijen/web-sdk';
import { sessionListTitle } from '../sidebar/session-title.ts';

export interface SplitCandidate {
  readonly id: string;
  readonly title: string;
  readonly state: Session['state'];
  readonly adapterId: string;
  /** `dirijen` = created in Dirijen (prioritized); `native` = adopted from a harness's own history. */
  readonly origin?: 'dirijen' | 'native' | undefined;
}

/**
 * Orders sessions for the "open conversation" pickers (empty pane slots, add-pane menus).
 *
 * Priority is sessions created inside Dirijen over conversations adopted from a
 * harness's own history; within each origin, ones the user named in Dirijen come
 * first, then the most recently updated. Pure and stable so it is easy to swap.
 */
export function buildSplitCandidates(
  sessions: readonly Session[],
  openIds: ReadonlySet<string>,
): SplitCandidate[] {
  const ranked = sessions
    .filter((candidate) => !openIds.has(candidate.id) && candidate.archived !== true)
    .map((candidate) => ({
      candidate,
      native: candidate.adopted === true,
      named: candidate.titleSource === 'user' && (candidate.title ?? '').trim() !== '',
    }));

  ranked.sort((a, b) => {
    if (a.native !== b.native) return a.native ? 1 : -1;
    if (a.named !== b.named) return a.named ? -1 : 1;
    return (b.candidate.updatedAt ?? 0) - (a.candidate.updatedAt ?? 0);
  });

  return ranked.map(({ candidate, native }) => ({
    id: candidate.id,
    title: sessionListTitle(candidate),
    state: candidate.state,
    adapterId: candidate.adapterId,
    origin: native ? ('native' as const) : ('dirijen' as const),
  }));
}
