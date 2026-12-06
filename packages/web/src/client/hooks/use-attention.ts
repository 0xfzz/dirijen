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
  /** Answer and return the acceptance *value* — `already_answered` is not an error. */
  answer: (requestId: string, body: AttentionAnswerBody) => Promise<Acceptance>;
  refresh: () => void;
}

function applyAttentionEvent(
  list: AttentionRequest[],
  item: StreamItem,
): { next: AttentionRequest[]; changed: boolean } {
  if (item.stream === 'agent') {
    if (item.event.type !== 'permission.request') return { next: list, changed: false };
    const req = item.event.request;
    const idx = list.findIndex((candidate) => candidate.id === req.id);
    if (idx >= 0) {
      const next = list.slice();
      next[idx] = req;
      return { next, changed: true };
    }
    return { next: [...list, req], changed: true };
  }

  if (item.stream !== 'runtime') return { next: list, changed: false };
  const event = item.event;
  if (event.type === 'attention.answered' || event.type === 'attention.expired') {
    const next = list.filter((candidate) => candidate.id !== event.requestId);
    return { next, changed: next.length !== list.length };
  }
  if (event.type === 'session.closed' || event.type === 'session.deleted') {
    const next = list.filter((candidate) => candidate.sessionId !== event.sessionId);
    return { next, changed: next.length !== list.length };
  }
  return { next: list, changed: false };
}

export function useAttention(
  client: AttentionApi,
  events: EventHub,
  adapters: readonly AdapterSummary[],
  sessions: readonly Session[],
): AttentionState {
  const [pending, setPending] = useState<AttentionRequest[]>([]);
  const [feedback, setFeedback] = useState<Record<string, AnswerFeedback>>({});
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const loadingRef = useRef(false);
  const bufferedRef = useRef<StreamItem[]>([]);

  const load = useCallback(async (): Promise<void> => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    loadingRef.current = true;
    bufferedRef.current = [];

    try {
      const base = await client.attention({ pending: true });
      if (generation !== generationRef.current) return;

      let merged = base;
      for (const item of bufferedRef.current) {
        if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
          bufferedRef.current = [];
          void load();
          return;
        }
        const applied = applyAttentionEvent(merged, item);
        if (applied.changed) merged = applied.next;
      }
      bufferedRef.current = [];
      loadingRef.current = false;

      setPending(merged);
      setError(null);
    } catch (caught) {
      if (generation !== generationRef.current) return;
      loadingRef.current = false;
      bufferedRef.current = [];
      setError(describeError(caught));
    } finally {
      if (generation === generationRef.current) loadingRef.current = false;
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    return events.subscribe((item: StreamItem) => {
      if (item.stream === 'runtime' && item.event.type === 'stream.lagged') {
        void load();
        return;
      }
      if (loadingRef.current) {
        bufferedRef.current.push(item);
        return;
      }
      setPending((prev) => {
        const applied = applyAttentionEvent(prev, item);
        return applied.changed ? applied.next : prev;
      });
    });
  }, [events, load]);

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
          await load();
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
    [client, load],
  );

  return {
    pending: views,
    forSession: (sessionId) => views.filter((request) => request.sessionId === sessionId),
    byId: (requestId) => index.get(requestId),
    feedbackFor: (requestId) => feedback[requestId],
    error,
    answer,
    refresh: () => {
      void load();
    },
  };
}
