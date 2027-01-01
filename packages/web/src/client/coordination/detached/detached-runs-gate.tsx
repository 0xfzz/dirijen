/**
 * Agents panel hook-up for detached runs: loads the runs whose chat is gone and
 * wires the person-only "Adopt here" action to the current session.
 */

import { DetachedRunsNotice } from './detached-runs-notice.tsx';
import { useDetachedRuns } from './use-detached-runs.ts';

export function DetachedRunsGate({ sessionId, onAdopted }: { sessionId: string; onAdopted: () => void }) {
  const detached = useDetachedRuns(sessionId, onAdopted);
  return (
    <DetachedRunsNotice
      runs={detached.runs}
      busyRootId={detached.busyRootId}
      busyAction={detached.busyAction}
      error={detached.error}
      onAdopt={detached.adopt}
      onClose={detached.close}
    />
  );
}
