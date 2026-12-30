/**
 * Pending attention: the list, the capability each request is gated by, and the
 * honest result of answering one.
 *
 * Freshness is driven directly by the live SSE stream (`permission.request`,
 * `attention.answered`, `attention.expired`, `session.closed`, `session.deleted`)
 * rather than debounced HTTP reloads — so inline attention cards and sidebar
 * badges appear and clear on the exact frame the event lands, with zero flicker.
 */

import type {
  Acceptance,
  AdapterSummary,
  AttentionAnswerBody,
  AttentionRequest,
  Session,
  StreamItem,
} from '@dirijen/web-sdk';
import type { AttentionApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { type AnswerFeedback, describeAcceptance, failureMessage } from '../attention/acceptance.ts';
import type { AttentionCapabilities } from '../attention/capabilities.ts';
import type { AttentionRequestView } from '../attention/types.ts';
import { applyAttentionEvent, replayAttentionEvents } from '../lib/attention-event-fold.ts';
import { useObjectIdentityKey } from '../lib/use-object-identity-key.ts';
import { useStreamLoader } from '../thread/use-stream-loader.ts';
import type { EventHub } from './event-hub.ts';

export interface AttentionState {
  /** Every unanswered request across sessions, enriched with capabilities/feedback. */
  pending: AttentionRequestView[];
  /** Waiting requests for one session — the thread's inline cards. */
  forSession: (sessionId: string) => AttentionRequestView[];
  /** The live request behind a transcript `attention` block, by request id. */
  byId: (requestId: string) => AttentionRequestView | undefined;
  /** The recorded acceptance/failure for a request, if it has been answered here. */
  feedbackFor: (requestId: string) => AnswerFeedback | undefined;
  error: string | null;
  /** The first fetch has committed, so `pending` is the server's list. */
  loaded: boolean;
  /** Answer and return the acceptance *value* — `already_answered` is not an error. */
  answer: (requestId: string, body: AttentionAnswerBody) => Promise<Acceptance>;
  refresh: () => void;
}

export function useAttention(
  client: AttentionApi,
  events: EventHub,
  adapters: readonly AdapterSummary[],
  sessions: readonly Session[],
): AttentionState {
  const [pending, setPending] = useState<AttentionRequest[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [feedback, setFeedback] = useState<Record<string, AnswerFeedback>>({});
  const streamKey = useObjectIdentityKey(client, events);

  const loader = useStreamLoader<AttentionRequest[]>({
    key: `attention:${streamKey}`,
    subscribe: (listener) => events.subscribe(listener),
    load: () => client.attention({ pending: true }),
    apply: (_key, base, buffered) => {
      const replayed = replayAttentionEvents(base, buffered);
      if (replayed.reload) return 'reload';
      setPending(replayed.next);
      setLoaded(true);
      return 'commit';
    },
    onItem: (item: StreamItem) => {
      setPending((prev) => {
        const applied = applyAttentionEvent(prev, item);
        return applied.changed ? applied.next : prev;
      });
    },
  });
  const { reload, error } = loader;

  /** sessionId → the attention abilities of the adapter running that session. */
  const capabilitiesBySession = useMemo(() => {
    const byAdapter = new Map<string, AttentionCapabilities>();
    for (const adapter of adapters) byAdapter.set(adapter.id, adapter.attention);
    const bySession = new Map<string, AttentionCapabilities>();
    for (const session of sessions) {
      const capabilities = byAdapter.get(session.adapterId);
      if (capabilities !== undefined) bySession.set(session.id, capabilities);
    }
    return bySession;
  }, [adapters, sessions]);

  const views = useMemo<AttentionRequestView[]>(() => {
    return pending.map((request) => {
      const capabilities = capabilitiesBySession.get(request.sessionId);
      const recorded = feedback[request.id];
      const view: AttentionRequestView = { ...request };
      if (capabilities !== undefined) view.capabilities = capabilities;
      if (recorded !== undefined) view.feedback = recorded;
      return view;
    });
  }, [pending, capabilitiesBySession, feedback]);

  const index = useMemo(() => {
    const map = new Map<string, AttentionRequestView>();
    for (const view of views) map.set(view.id, view);
    return map;
  }, [views]);

  // A ref, so `answer` can backfill the generation without taking `pending` as a
  // dependency (which would rebuild it on every refresh).
  const pendingRef = useRef<AttentionRequest[]>(pending);
  useEffect(() => {
    pendingRef.current = pending;
  }, [pending]);

  const answer = useCallback(
    async (requestId: string, body: AttentionAnswerBody): Promise<Acceptance> => {
      const current = pendingRef.current.find((request) => request.id === requestId);
      const payload: AttentionAnswerBody = {
        ...body,
        ...(body.generation === undefined && current !== undefined ? { generation: current.generation } : {}),
        ...(body.sessionId === undefined && current !== undefined ? { sessionId: current.sessionId } : {}),
      };

      try {
        const result = await client.answerAttention(requestId, payload);
        setFeedback((previous) => ({
          ...previous,
          [requestId]: describeAcceptance(result.acceptance),
        }));
        if (result.acceptance === 'accepted' || result.acceptance === 'already_answered') {
          setPending((previous) => previous.filter((request) => request.id !== requestId));
        } else {
          reload();
        }
        return result.acceptance;
      } catch (caught) {
        // A thrown answer is a transport/validation failure, not an acceptance
        // value; it gets its own message so it is never read as "delivered".
        setFeedback((previous) => ({
          ...previous,
          [requestId]: failureMessage(describeError(caught)),
        }));
        throw caught;
      }
    },
    [client, reload],
  );

  return {
    pending: views,
    forSession: (sessionId) => views.filter((request) => request.sessionId === sessionId),
    byId: (requestId) => index.get(requestId),
    feedbackFor: (requestId) => feedback[requestId],
    error,
    loaded,
    answer,
    refresh: () => {
      reload();
    },
  };
}
