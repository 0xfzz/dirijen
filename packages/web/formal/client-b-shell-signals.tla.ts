/**
 * DIRECT — exercises `src/client/lib/shell-signal-state.ts` pending-target rules
 * (delegated by `src/client/lib/shell-signals.ts`).
 *
 * State: `pendingSession` (`none`/s1/s2), `pendingPath` (`none`/a.ts/b.ts),
 * `lastAction`, `lastMatched`.
 * Actions: `requestFile(session, path)`, `consumeFile(session)`.
 * Bounds: two sessions, two paths.
 * Properties: a pending file target left alone is only cleared by its addressed
 * session (mismatch preserves it, match clears it); pending session/path stay
 * paired; a pending participant is cleared once consumed.
 * Exclusions: listener sets, signal emission ordering (covered by
 * `client-b-client-stores.tla.ts` typed-signal cases), cross-panel component
 * mounts, DOM.
 *
 * @covers packages/web/src/client/lib/shell-signal-state.ts
 * @covers packages/web/src/client/lib/shell-signals.ts
 */
import { TLA } from 'tla-ts';
import {
  type CrossPanelFileTarget,
  consumePendingParticipant,
  consumePendingTarget,
  pendingTargetAfterRequest,
} from '../src/client/lib/shell-signal-state.ts';

type SessionId = 'none' | 's1' | 's2';
type FilePath = 'none' | 'a.ts' | 'b.ts';

let pendingSession: SessionId = 'none';
let pendingPath: FilePath = 'none';
let lastAction = 'none' as 'none' | 'request_file' | 'consume_file';
let lastMatched = false;

const currentPending = (): CrossPanelFileTarget | null =>
  pendingSession === 'none' || pendingPath === 'none'
    ? null
    : { sessionId: pendingSession, path: pendingPath };

export const requestFile = (session: 's1' | 's2', path: 'a.ts' | 'b.ts') => {
  const target: CrossPanelFileTarget = { sessionId: session, path };
  const resolved = pendingTargetAfterRequest<CrossPanelFileTarget>(currentPending(), target);
  pendingSession = resolved.sessionId as SessionId;
  pendingPath = resolved.path as FilePath;
  lastAction = 'request_file';
  lastMatched = false;
};

export const consumeFile = (session: 's1' | 's2') => {
  const consumed = consumePendingTarget(currentPending(), session);
  pendingSession = consumed.next === null ? 'none' : (consumed.next.sessionId as SessionId);
  pendingPath = consumed.next === null ? 'none' : (consumed.next.path as FilePath);
  lastAction = 'consume_file';
  lastMatched = consumed.matched !== null;
};

export const consumeMismatchPreservesPending = TLA.always(
  (before: { pendingSession: SessionId; pendingPath: FilePath }) => {
    if (lastAction !== 'consume_file' || lastMatched) return true;
    return before.pendingSession === pendingSession && before.pendingPath === pendingPath;
  },
);

export const consumeMatchClearsPending = TLA.always((before: { pendingSession: SessionId }) => {
  if (lastAction !== 'consume_file' || !lastMatched) return true;
  return before.pendingSession !== 'none' && pendingSession === 'none' && pendingPath === 'none';
});

export const pendingTargetPaired = () => (pendingSession === 'none') === (pendingPath === 'none');

export const participantConsumptionClears = () => {
  const consumed = consumePendingParticipant('p1');
  return consumed.next === null && consumed.matched === 'p1';
};
