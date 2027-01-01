/**
 * Tracks message IDs that arrive live after a session's initial hydration so
 * newly sent user messages and incoming assistant replies animate reliably even
 * when `session.state` flips to `busy` a frame later, while hydrated history
 * and prepended older pages stay completely static.
 */
import { useRef } from 'react';

export interface LiveMessageTrackerState {
  readonly sessionId: string | null;
  readonly hydrated: boolean;
  readonly seenIds: ReadonlySet<string>;
  readonly liveIds: ReadonlySet<string>;
}

export function createLiveMessageTrackerState(sessionId: string | null = null): LiveMessageTrackerState {
  return {
    sessionId,
    hydrated: false,
    seenIds: new Set<string>(),
    liveIds: new Set<string>(),
  };
}

function findLastSeenIndex(
  messages: readonly { readonly id: string }[],
  seenIds: ReadonlySet<string>,
): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const id = messages[index]?.id;
    if (id !== undefined && seenIds.has(id)) return index;
  }
  return -1;
}

/**
 * Pure state transition for live-message arrival detection.
 *
 * - Resets whenever `sessionId` changes.
 * - Seeds all messages present on the first non-loading snapshot as seen (not live).
 * - After hydration, unseen IDs appended at the tail (past the last previously
 *   seen message) are marked live; unseen IDs prepended before existing messages
 *   (older history pages) are marked seen without animating.
 */
export function advanceLiveMessageTracker(
  prev: LiveMessageTrackerState,
  input: {
    readonly sessionId: string | null;
    readonly loading: boolean;
    readonly messages: readonly { readonly id: string }[];
  },
): LiveMessageTrackerState {
  const base = prev.sessionId === input.sessionId ? prev : createLiveMessageTrackerState(input.sessionId);

  if (input.loading) {
    return base;
  }

  if (!base.hydrated) {
    const seenIds = new Set<string>();
    for (const message of input.messages) {
      seenIds.add(message.id);
    }
    return {
      sessionId: input.sessionId,
      hydrated: true,
      seenIds,
      liveIds: new Set<string>(),
    };
  }

  let nextSeen: Set<string> | null = null;
  let nextLive: Set<string> | null = null;
  const lastSeenIndex = findLastSeenIndex(input.messages, base.seenIds);

  for (let index = 0; index < input.messages.length; index += 1) {
    const id = input.messages[index]?.id;
    if (id === undefined || base.seenIds.has(id)) continue;
    if (nextSeen === null) nextSeen = new Set(base.seenIds);
    nextSeen.add(id);
    // Tail arrivals (or the very first message in an empty session) are live.
    // Prepended messages before the last seen row are loaded older history.
    if (index > lastSeenIndex) {
      if (nextLive === null) nextLive = new Set(base.liveIds);
      nextLive.add(id);
    }
  }

  if (nextSeen === null) return base;
  return {
    sessionId: input.sessionId,
    hydrated: true,
    seenIds: nextSeen,
    liveIds: nextLive ?? base.liveIds,
  };
}

/**
 * Returns the set of message IDs that arrived live after initial hydration for
 * the current session.
 */
export function useLiveMessageIds(
  sessionId: string | null | undefined,
  loading: boolean,
  messages: readonly { readonly id: string }[],
): ReadonlySet<string> {
  const normalizedSessionId = sessionId ?? null;
  const stateRef = useRef<LiveMessageTrackerState | null>(null);
  if (stateRef.current === null) {
    stateRef.current = createLiveMessageTrackerState(normalizedSessionId);
  }
  const next = advanceLiveMessageTracker(stateRef.current, {
    sessionId: normalizedSessionId,
    loading,
    messages,
  });
  stateRef.current = next;
  return next.liveIds;
}
