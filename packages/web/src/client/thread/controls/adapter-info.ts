import { useCallback, useEffect, useState } from 'react';
import type { AdapterInfo } from '../../../shared/api.ts';
import type { WireClient } from '../../lib/api.ts';
import { refusalOf, type Refusal } from './refusal.tsx';

export interface AdapterInfoState {
  adapter: AdapterInfo | undefined;
  loading: boolean;
  refusal: Refusal | null;
  reload: () => void;
}

/**
 * What one harness declares, straight from `GET /api/adapters/:id`.
 *
 * The capability vocabulary is core's `Capabilities` object, so the UI reads it
 * at runtime instead of keeping its own list in step. Nothing here probes: the
 * route is `adapters.get()`, which reports the declaration and never spawns.
 */
export function useAdapterInfo(client: WireClient, adapterId: string | undefined): AdapterInfoState {
  const [adapter, setAdapter] = useState<AdapterInfo | undefined>(undefined);
  const [loading, setLoading] = useState(adapterId !== undefined);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  // `nonce` is a deliberate re-read trigger (`reload`), so it belongs in the deps
  // even though the body never reads it.
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (adapterId === undefined) {
      setAdapter(undefined);
      setLoading(false);
      return;
    }

    let live = true;
    setLoading(true);
    void client
      .adapter(adapterId)
      .then((info) => {
        if (!live) return;
        setAdapter(info);
        setRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setLoading(false);
      });

    return () => {
      live = false;
    };
  }, [adapterId, client, nonce]);

  const reload = useCallback((): void => {
    setNonce((current) => current + 1);
  }, []);

  return { adapter, loading, refusal, reload };
}

export interface SessionAdapterState {
  /** The session's adapter id, once the session has been read. */
  adapterId: string | undefined;
  adapter: AdapterInfo | undefined;
  loading: boolean;
  refusal: Refusal | null;
}

/**
 * The adapter behind a session id.
 *
 * The composer only receives an id (`ThreadPane`'s prop contract is fixed), and
 * it needs one declared fact — `session.longLived` — to offer Steer honestly, so
 * it reads the session and then its adapter. Two cheap GETs per conversation.
 */
export function useSessionAdapter(
  client: WireClient,
  sessionId: string | undefined,
): SessionAdapterState {
  const [adapterId, setAdapterId] = useState<string | undefined>(undefined);
  const [sessionRefusal, setSessionRefusal] = useState<Refusal | null>(null);
  const [sessionLoading, setSessionLoading] = useState(sessionId !== undefined);

  useEffect(() => {
    if (sessionId === undefined) {
      setAdapterId(undefined);
      setSessionLoading(false);
      return;
    }

    let live = true;
    setSessionLoading(true);
    void client
      .session(sessionId)
      .then((session) => {
        if (!live) return;
        setAdapterId(session.adapterId);
        setSessionRefusal(null);
      })
      .catch((error: unknown) => {
        if (!live) return;
        setSessionRefusal(refusalOf(error));
      })
      .finally(() => {
        if (live) setSessionLoading(false);
      });

    return () => {
      live = false;
    };
  }, [client, sessionId]);

  const info = useAdapterInfo(client, adapterId);

  return {
    adapterId,
    adapter: info.adapter,
    loading: sessionLoading || info.loading,
    refusal: sessionRefusal ?? info.refusal,
  };
}