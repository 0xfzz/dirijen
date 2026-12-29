/**
 * Detached runs for the Agents panel: active runs whose coordinator has no
 * session, plus the person-only action that adopts one into the current chat.
 */

import { useCallback, useEffect, useState } from 'react';
import { useOptionalApp } from '../../hooks/app-context.tsx';
import type { DetachedRun } from './detached-runs-notice.tsx';

export interface DetachedRunsHook {
  readonly runs: readonly DetachedRun[];
  readonly busyRootId: string | null;
  readonly error: string | null;
  readonly adopt: (rootId: string) => void;
}

export function useDetachedRuns(sessionId: string, onAdopted: () => void): DetachedRunsHook {
  const app = useOptionalApp();
  const [runs, setRuns] = useState<readonly DetachedRun[]>([]);
  const [busyRootId, setBusyRootId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async (): Promise<void> => {
    if (app === null) return;
    try {
      const [active, coordinators] = await Promise.all([
        app.client.coordinationRuns({ state: 'active' }),
        app.client.coordinationParticipants({ role: 'coordinator' }),
      ]);
      const detached = coordinators.participants.filter(
        (coordinator) => coordinator.sessionId === null && coordinator.parentId === null,
      );
      const found: DetachedRun[] = [];
      for (const coordinator of detached) {
        const run = active.runs.find((candidate) => candidate.id === coordinator.rootId);
        if (run === undefined) continue;
        const children = await app.client.coordinationParticipants({ rootId: run.id });
        found.push({
          rootId: run.id,
          title: run.title ?? coordinator.name ?? 'A coordination run',
          runningChildren: children.participants.filter((child) => child.state === 'running').length,
        });
      }
      setRuns(found);
    } catch {
      // The notice is an aid; a failed lookup must not break the Agents panel.
      setRuns([]);
    }
  }, [app]);

  useEffect(() => {
    void sessionId;
    void load();
  }, [load, sessionId]);

  const adopt = useCallback(
    (rootId: string): void => {
      if (app === null) return;
      setBusyRootId(rootId);
      setError(null);
      app.client
        .adoptCoordinationRun(rootId, { sessionId })
        .then(() => {
          onAdopted();
          return load();
        })
        .catch((cause: unknown) => {
          setError(cause instanceof Error ? cause.message : 'Could not adopt this run.');
        })
        .finally(() => setBusyRootId(null));
    },
    [app, load, onAdopted, sessionId],
  );

  return { runs, busyRootId, error, adopt };
}
