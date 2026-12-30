/**
 * Pure rules for announcing new asks.
 *
 * Each ask is announced at most once, and what was already waiting when the
 * page loaded is never announced. A notification leaves the browser and can sit
 * on a lock screen, so its text is fixed per kind: it never reads an ask's
 * title, detail, command, path, or the session it belongs to.
 */
import { APP_NAME, type AttentionRequest } from '@dirijen/web-sdk';
import type { WaitingAsk } from './inbox-model.ts';
import type { AttentionNotice } from './notification-port.ts';

export interface AnnounceState {
  /** Keys already accounted for; `null` until the first loaded list. */
  readonly seen: ReadonlySet<string> | null;
  /** Keys that arrived since the last announcement. */
  readonly fresh: readonly string[];
}

export const INITIAL_ANNOUNCE_STATE: AnnounceState = { seen: null, fresh: [] };

/** Request ids restart with a fresh state directory; session ids do not repeat. */
export function askKey(ask: Pick<WaitingAsk, 'id' | 'sessionId'>): string {
  return `${ask.sessionId}:${ask.id}`;
}

/** Record the current list; asks not seen before become `fresh`. */
export function observeAsks(state: AnnounceState, waiting: readonly WaitingAsk[]): AnnounceState {
  const keys = waiting.map(askKey);
  if (state.seen === null) return { seen: new Set(keys), fresh: [] };
  const seen = state.seen;
  const added = keys.filter((key) => !seen.has(key));
  if (added.length === 0) return state;
  return { seen: new Set([...seen, ...added]), fresh: [...state.fresh, ...added] };
}

/** The fresh asks that are still waiting; an ask settled meanwhile is dropped. */
export function takeDue<T extends WaitingAsk>(
  state: AnnounceState,
  waiting: readonly T[],
): { readonly state: AnnounceState; readonly due: T[] } {
  const fresh = new Set(state.fresh);
  return { state: { seen: state.seen, fresh: [] }, due: waiting.filter((ask) => fresh.has(askKey(ask))) };
}

const BODY_BY_KIND: ReadonlyMap<string, string> = new Map([
  ['permission', 'An agent is waiting for your permission.'],
  ['question', 'An agent has a question for you.'],
  ['plan', 'An agent has a plan for you to review.'],
  ['form', 'An agent needs you to fill in a form.'],
  ['auth', 'An agent needs you to sign in.'],
  ['trust', 'An agent needs a trust decision.'],
  ['limit', 'An agent reached a limit and needs a decision.'],
]);

export type AnnouncedAsk = Pick<AttentionRequest, 'id' | 'sessionId' | 'kind'>;

/** One notification for a batch of new asks, or `null` when there is none. */
export function attentionNotice(due: readonly AnnouncedAsk[]): AttentionNotice | null {
  const first = due[0];
  if (first === undefined) return null;
  return {
    title: APP_NAME,
    body:
      due.length === 1
        ? (BODY_BY_KIND.get(first.kind) ?? 'An agent is waiting for you.')
        : `${due.length} requests are waiting for you.`,
    // Not displayed. Two tabs announcing the same ask replace each other.
    tag: `dirijen-attention:${askKey(first)}`,
  };
}
