import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  Acceptance,
  AttentionAnswerBody,
  AttentionRequest,
  StreamItem,
} from '../../shared/api.ts';
import type { WireClient } from '../lib/api.ts';
import type { EventHub } from './event-hub.ts';
import { describeError } from './errors.ts';

export interface AttentionState {
  /** Every unanswered request across sessions. */
  pending: AttentionRequest[];
  /** Waiting requests for one session — the thread's inline cards. */
  forSession: (sessionId: string) => AttentionRequest[];
  /** The live request behind a transcript `attention` block, by request id. */
  byId: (requestId: string) => AttentionRequest | undefined;
  error: string | null;
  /** Answer and return the acceptance *value* — `already_answered` is not an error. */
  answer: (requestId: string, body: AttentionAnswerBody) => Promise<Acceptance>;
  refresh: () => void;
}

/**
 * Pending attention, kept fresh from the stream.
 *
 * The transcript's `attention` block carries a `requestId` but not the
 * generation that a stale answer is rejected against, so the inline card needs
 * the live `AttentionRequest` to answer safely. That lookup is what `byId` is.
 */
export function useAttention(client: WireClient, events: EventHub): AttentionState {
  const [pending, setPending] = useState<AttentionRequest[]>([]);
  const [error, setError] = useState<string | null>(null);
  const generationRef = useRef(0);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(async (): Promise<void> => {
    const generation = generationRef.current + 1;
    generationRef.current = generation;
    try {
      const list = await client.attention({ pending: true });
      if (generation !== generationRef.current) return;
      setPending(list);
      setError(null);
    } catch (caught) {
      if (generation !== generationRef.current) return;
      setError(describeError(caught));
    }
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
      if (item.event.type.startsWith('attention.') || item.event.type === 'stream.lagged') schedule();
    });
  }, [events, load]);

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current);
    },
    [],
  );

  const index = useMemo(() => {
    const map = new Map<string, AttentionRequest>();
    for (const request of pending) map.set(request.id, request);
    return map;
  }, [pending]);

  const answer = useCallback(
    async (requestId: string, body: AttentionAnswerBody): Promise<Acceptance> => {
      const result = await client.answerAttention(requestId, body);
      await load();
      return result.acceptance;
    },
    [client, load],
  );

  return {
    pending,
    forSession: (sessionId) => pending.filter((request) => request.sessionId === sessionId),
    byId: (requestId) => index.get(requestId),
    error,
    answer,
    refresh: () => {
      void load();
    },
  };
}
