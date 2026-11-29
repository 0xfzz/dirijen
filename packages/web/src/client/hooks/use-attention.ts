/**
 * Pending attention: the list, the capability each request is gated by, and the
 * honest result of answering one.
 *
 * Three facts make this hook more than a fetch:
 *
 *   1. **A request needs the adapter's capabilities.** The transcript block and
 *      the `AttentionRequest` both omit them, but the card must not offer an
 *      answer a harness cannot deliver. So the session→adapter→`attention` chain
 *      is resolved here and hung off each request as an `AttentionRequestView`.
 *   2. **Acceptance is a value.** `answerAttention` resolves 200 even for an
 *      unknown request; the hook records the `Acceptance` as feedback state and
 *      returns it, so the card can say "already answered" instead of "done".
 *   3. **Generation is never optional.** The card builds the body, but the hook
 *      backfills `request.generation` if a caller forgot it — the one field that
 *      makes a stale answer impossible to apply (§9.5 rule 2).
 *
 * Freshness is driven by the live stream: any `attention.*` event (or a lagged
 * stream) coalesces a reload, which is what makes the sidebar badge and the cards
 * track another tab without a manual refresh.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Acceptance,
  AdapterSummary,
  AttentionAnswerBody,
  AttentionRequest,
  Session,
  StreamItem,
} from '../../shared/api.ts';
import { describeAcceptance, failureMessage, type AnswerFeedback } from '../attention/acceptance.ts';
import type { AttentionCapabilities } from '../attention/capabilities.ts';
import type { AttentionRequestView } from '../attention/types.ts';
import type { WireClient } from '../lib/api.ts';
import type { EventHub } from './event-hub.ts';
import { describeError } from './errors.ts';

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

export function useAttention(client: WireClient, events: EventHub): AttentionState {
  const [pending, setPending] = useState<AttentionRequest[]>([]);
  const [adapters, setAdapters] = useState<AdapterSummary[]>([]);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [feedback, setFeedback] = useState<Record<string, AnswerFeedback>>({});
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<void> => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;

    // The three reads are independent: a failing adapter list must not wipe the
    // pending requests it is meant to gate.
    const [attentionResult, infoResult, sessionsResult] = await Promise.allSettled([
      client.attention({ pending: true }),
      client.info(),
      client.sessions({ archived: false }),
    ]);

    if (generation !== generationRef.current) return;

    if (attentionResult.status === 'fulfilled') {
      setPending(attentionResult.value);
      setError(null);
    } else {
      setError(describeError(attentionResult.reason));
    }
    if (infoResult.status === 'fulfilled') setAdapters(infoResult.value.adapters);
    if (sessionsResult.status === 'fulfilled') setSessions(sessionsResult.value);
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const schedule = (): void => {
      if (timerRef.current !== null) return;
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        void load();
      }, 60);
    };
    return events.subscribe((item: StreamItem) => {
      if (item.stream !== 'runtime') return;
      const type = item.event.type;
      if (type.startsWith('attention.') || type.startsWith('session.') || type === 'stream.lagged') {
        schedule();
      }
    });
  }, [events, load]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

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
        ...(body.generation === undefined && current !== undefined
          ? { generation: current.generation }
          : {}),
        ...(body.sessionId === undefined && current !== undefined ? { sessionId: current.sessionId } : {}),
      };

      try {
        const result = await client.answerAttention(requestId, payload);
        setFeedback((previous) => ({
          ...previous,
          [requestId]: describeAcceptance(result.acceptance),
        }));
        await load();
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