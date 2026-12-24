/**
 * DIRECT — exercises `src/client/lib/shell-signal-state.ts` pending-target and
 * crew-handler rules (delegated by `src/client/lib/shell-signals.ts`).
 *
 * State: `pendingSession` (`none`/s1/s2), `pendingPath` (`none`/a.ts/b.ts),
 * `lastAction`, `lastMatched`; `crewHandler` (`none`/h1/h2), `crewMode`
 * (`accept`/`reject`), `crewResult`, `crewAction`.
 * Actions: `requestFile(session, path)`, `consumeFile(session)`,
 * `registerCrew(handle, mode)`, `unregisterCrew(target)`, `requestCrew()`.
 * Bounds: two sessions, two paths, two handler tokens.
 * Properties: a pending file target left alone is only cleared by its addressed
 * session (mismatch preserves it, match clears it); pending session/path stay
 * paired; crew requests reject when no handler is mounted and follow mounted
 * handler acceptance; unregistering another token keeps the current handler.
 * Exclusions: listener sets, signal emission ordering (covered by
 * `client-b-client-stores.tla.ts` typed-signal cases), cross-panel component
 * mounts, DOM.
 *
 * @covers packages/web/src/client/lib/shell-signal-state.ts
 * @covers packages/web/src/client/lib/shell-signals.ts
 */
import {
  type CrossPanelFileTarget,
  consumePendingParticipant,
  consumePendingTarget,
  crewGlanceAccepted,
  pendingTargetAfterRequest,
  unregisterCrewGlanceHandler,
} from '../src/client/lib/shell-signal-state.ts';

type SessionId = 'none' | 's1' | 's2';
type FilePath = 'none' | 'a.ts' | 'b.ts';
type Handler = 'none' | 'h1' | 'h2';

let pendingSession: SessionId = 'none';
let pendingPath: FilePath = 'none';
let lastAction = 'none' as 'none' | 'request_file' | 'consume_file';
let lastMatched = false;

let crewHandler: Handler = 'none';
let crewMode: 'accept' | 'reject' = 'accept';
let crewResult = false;
let crewAction = 'none' as 'none' | 'register' | 'unregister' | 'request';
let crewChanged = false;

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
  crewAction = 'none';
};

export const consumeFile = (session: 's1' | 's2') => {
  const consumed = consumePendingTarget(currentPending(), session);
  pendingSession = consumed.next === null ? 'none' : (consumed.next.sessionId as SessionId);
  pendingPath = consumed.next === null ? 'none' : (consumed.next.path as FilePath);
  lastAction = 'consume_file';
  lastMatched = consumed.matched !== null;
  crewAction = 'none';
};

export const registerCrew = (handle: 'h1' | 'h2', mode: 'accept' | 'reject') => {
  crewHandler = handle;
  crewMode = mode;
  crewAction = 'register';
  crewChanged = true;
  lastAction = 'none';
};

export const unregisterCrew = (target: 'h1' | 'h2') => {
  const beforeHandler = crewHandler;
  const next = unregisterCrewGlanceHandler(crewHandler === 'none' ? null : crewHandler, target);
  crewHandler = next === null ? 'none' : next;
  crewAction = 'unregister';
  crewChanged = crewHandler !== beforeHandler;
  lastAction = 'none';
};

export const requestCrew = () => {
  crewResult = crewGlanceAccepted(crewHandler === 'none' ? undefined : crewMode === 'accept');
  crewAction = 'request';
  lastAction = 'none';
};

/** @always */
export const consumeMismatchPreservesPending = (before: {
  pendingSession: SessionId;
  pendingPath: FilePath;
}) => {
  if (lastAction !== 'consume_file' || lastMatched) return true;
  return before.pendingSession === pendingSession && before.pendingPath === pendingPath;
};

/** @always */
export const consumeMatchClearsPending = (before: { pendingSession: SessionId }) => {
  if (lastAction !== 'consume_file' || !lastMatched) return true;
  return before.pendingSession !== 'none' && pendingSession === 'none' && pendingPath === 'none';
};

/** @always */
export const unregisterOtherKeepsHandler = (before: { crewHandler: Handler }) => {
  if (crewAction !== 'unregister' || crewChanged) return true;
  return before.crewHandler === crewHandler;
};

export const pendingTargetPaired = () => (pendingSession === 'none') === (pendingPath === 'none');

export const crewRequestMatchesHandler = () => {
  if (crewAction !== 'request') return true;
  if (crewHandler === 'none') return crewResult === false;
  return crewResult === (crewMode === 'accept');
};

export const participantConsumptionClears = () => {
  const consumed = consumePendingParticipant('p1');
  return consumed.next === null && consumed.matched === 'p1';
};
