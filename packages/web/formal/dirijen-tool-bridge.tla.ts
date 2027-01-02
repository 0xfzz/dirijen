/**
 * MODELED — bounded mirror of the loopback MCP tool bridge rules in
 * `packages/coordination/src/mcp-bridge/{bridge,agent-dispatch,skill-context}.ts`,
 * `packages/coordination/src/participant.ts` (`resolveSessionActor`), and the
 * web plugin agent-tool dispatcher (`packages/web/src/server/agent-tools/
 * plugin-dispatch.ts`).
 *
 * Direct import is blocked by the bridge's Node HTTP/crypto/platform layer and
 * the web dispatcher's `node:async_hooks` / Hono / Effect dependencies, so the
 * security/state rules are mirrored here over bounded literals. Three
 * independently selected subsystems model the concerns without a cross-product
 * state explosion:
 *   - `auth`: per-session bearer tokens (issue/revoke/revokeAll), actor claims
 *     derived from the session id (never request args), coordinator-only
 *     methods (`runs.create`, `participants.spawn`) rejected for participant
 *     sessions, actor override rejection, and state-free denied requests.
 *   - `wait`: authorized wait start plus resolve/timeout/cancel release-once
 *     semantics (matching journal/mailbox waiter settling).
 *   - `plugin`: active plugin + `agent:tools` capability gate, generation
 *     reload stale rejection, schema/hook rejection, bounded serial queue,
 *     timeout/cancel release-once, and session-scoped KV pruning + token
 *     revocation on session delete while global KV survives.
 *
 * State: `mode` (`init|auth|wait|plugin`), bounded `steps` (0..7 per mode),
 * per-session tokens/issue counter/deleted-session marker, last auth result +
 * session/token, last effect session/actor, privileged executor, waiter state/
 * session/releases, plugin status/generation/run state/run generation/releases/
 * queue length/outcome, KV booleans.
 * Bounds: 2 sessions (`s1` coordinator, `s2` participant), 2 issued tokens
 * (`t1`,`t2`; revoked tokens are never reissued), 4 broker methods
 * (`runs.create`, `participants.spawn`, `state.put`, `messages.send`),
 * one waiter lifecycle, plugin generations 0..2, queue length 0..2, one
 * session delete (`s1|s2`), max 7 actions after mode selection.
 * Actions: `selectAuthMode`, `selectWaitMode`, `selectPluginMode`,
 * `issueToken`, `revokeSession`, `revokeAll`, `request`,
 * `overrideRequest`, `waitStart`, `waitResolve`, `waitTimeout`, `waitCancel`,
 * `pluginActivate`, `pluginReload`, `pluginDisable`, `pluginExecute`,
 * `pluginFinish`, `pluginStartNext`, `pluginKvPut`, `deleteSession`.
 * Properties (independent oracles): tokens distinct/revoked for deleted
 * sessions; no privilege escalation (s2 never executes coordinator-only
 * methods); effects always use the actor derived from the executing session;
 * successful auth requires the current session token; denied/override
 * requests leave authorization/effect state unchanged; waiter release count is
 * exactly 1 when settled and 0 while waiting; plugin running requires active
 * capability + current generation + zero releases; terminal plugin runs have
 * exactly one release; queue stays bounded and clears on reload/disable;
 * rejected schema/hook/unavailable/queue-full executions never start work;
 * queued execution grows only the queue; deleting a session clears only its
 * KV/token and preserves global KV/other session KV.
 * Exclusions: real HTTP/JSON/body caps/constant-time digest compare, URL/route
 * validation, skill rendering/URI containment, multi-request interleavings
 * across modes (mode partition; token revocation during an in-flight wait and
 * session delete cancelling an active waiter are not interleaved), actual
 * plugin handler effects/audit/timeouts beyond the bounded release counters,
 * workspace-scoped plugin KV, SQLite persistence, multiple simultaneous waits
 * or plugin runs, generation > 2, token reissue after both tokens are spent,
 * and exact error payload/nextStep text.
 */
import { TLA } from 'tla-ts';

type Mode = 'init' | 'auth' | 'wait' | 'plugin';
type SessionId = 's1' | 's2';
type Token = 'none' | 't1' | 't2';
type Method = 'runs.create' | 'participants.spawn' | 'state.put' | 'messages.send';
type Actor = 'coordinator' | 'participant';
type AuthOutcome = 'none' | 'ok' | 'unauthorised' | 'forbidden' | 'override_rejected';
type WaiterState = 'idle' | 'waiting' | 'resolved' | 'timed_out' | 'cancelled';
type PluginStatus = 'inactive' | 'active' | 'active-no-cap' | 'disabled';
type Generation = 0 | 1 | 2;
type RunState = 'idle' | 'running' | 'done' | 'timed_out' | 'cancelled' | 'stale';
type ReleaseCount = 0 | 1 | 2;
type StepCount = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7;
type KvTarget = 'global' | 'session_s1' | 'session_s2';
type PluginOutcome = 'none' | 'started' | 'queued' | 'rejected';
type FinishKind = 'ok' | 'timeout' | 'cancel';

let mode: Mode = 'init';
let steps: StepCount = 0;

let tokenS1: Token = 'none';
let tokenS2: Token = 'none';
let issueCount: 0 | 1 | 2 = 0;
let deleted: 'none' | SessionId = 'none';
let lastAuth: AuthOutcome = 'none';
let lastAuthSession: SessionId | 'none' = 'none';
let lastAuthToken: Token = 'none';
let effectSession: SessionId | 'none' = 'none';
let effectActor: Actor | 'none' = 'none';
let privilegedExecutor: SessionId | 'none' = 'none';

let waiterState: WaiterState = 'idle';
let waiterSession: SessionId | 'none' = 'none';
let waiterReleases: ReleaseCount = 0;

let pluginStatus: PluginStatus = 'inactive';
let pluginGen: Generation = 0;
let pluginRunState: RunState = 'idle';
let pluginRunGen: Generation = 0;
let pluginReleases: ReleaseCount = 0;
let pluginQueue: 0 | 1 | 2 = 0;
let pluginOutcome: PluginOutcome = 'none';
let kvGlobal = false;
let kvS1 = false;
let kvS2 = false;

const actorFor = (session: SessionId): Actor => (session === 's1' ? 'coordinator' : 'participant');

const tokenFor = (session: SessionId): Token => (session === 's1' ? tokenS1 : tokenS2);

const setSessionToken = (session: SessionId, token: Token): void => {
  if (session === 's1') tokenS1 = token;
  else tokenS2 = token;
};

const resetAuthReport = (): void => {
  lastAuth = 'none';
  lastAuthSession = 'none';
  lastAuthToken = 'none';
};

const advanceStep = (): void => {
  if (steps < 7) steps = (steps + 1) as StepCount;
};

const isTerminalRun = (state: RunState): boolean =>
  state === 'done' || state === 'timed_out' || state === 'cancelled' || state === 'stale';

export const selectAuthMode = () => {
  if (mode !== 'init') return;
  mode = 'auth';
  steps = 0;
};

export const selectWaitMode = () => {
  if (mode !== 'init') return;
  mode = 'wait';
  steps = 0;
};

export const selectPluginMode = () => {
  if (mode !== 'init') return;
  mode = 'plugin';
  steps = 0;
};

export const issueToken = (session: SessionId) => {
  if (mode !== 'auth' && mode !== 'wait' && mode !== 'plugin') return;
  if (steps >= 7) return;
  if (deleted === session) return;
  if (tokenFor(session) !== 'none') return;
  if (issueCount >= 2) return;
  pluginOutcome = 'none';
  const next: Token = issueCount === 0 ? 't1' : 't2';
  setSessionToken(session, next);
  issueCount = (issueCount + 1) as 1 | 2;
  resetAuthReport();
  advanceStep();
};

export const revokeSession = (session: SessionId) => {
  if (mode !== 'auth' || steps >= 7) return;
  if (tokenFor(session) === 'none') return;
  pluginOutcome = 'none';
  setSessionToken(session, 'none');
  resetAuthReport();
  advanceStep();
};

export const revokeAll = () => {
  if (mode !== 'auth' || steps >= 7) return;
  if (tokenS1 === 'none' && tokenS2 === 'none') return;
  pluginOutcome = 'none';
  tokenS1 = 'none';
  tokenS2 = 'none';
  resetAuthReport();
  advanceStep();
};

const isCoordinatorOnly = (method: Method): boolean =>
  method === 'runs.create' || method === 'participants.spawn';

export const request = (session: SessionId, presented: Token, method: Method) => {
  if (mode !== 'auth' || steps >= 7) return;
  pluginOutcome = 'none';
  lastAuthSession = session;
  lastAuthToken = presented;
  const expected = tokenFor(session);
  if (expected === 'none' || presented !== expected) {
    lastAuth = 'unauthorised';
    advanceStep();
    return;
  }
  const actor = actorFor(session);
  if (isCoordinatorOnly(method) && actor !== 'coordinator') {
    lastAuth = 'forbidden';
    advanceStep();
    return;
  }
  if (isCoordinatorOnly(method)) privilegedExecutor = session;
  effectSession = session;
  effectActor = actor;
  lastAuth = 'ok';
  advanceStep();
};

export const overrideRequest = (session: SessionId, presented: Token) => {
  if (mode !== 'auth' || steps >= 7) return;
  pluginOutcome = 'none';
  lastAuthSession = session;
  lastAuthToken = presented;
  const expected = tokenFor(session);
  if (expected === 'none' || presented !== expected) {
    lastAuth = 'unauthorised';
    advanceStep();
    return;
  }
  lastAuth = 'override_rejected';
  advanceStep();
};

export const waitStart = (session: SessionId, presented: Token) => {
  if (mode !== 'wait' || steps >= 7) return;
  if (waiterState !== 'idle') return;
  if (deleted === session) return;
  const expected = tokenFor(session);
  if (expected === 'none' || presented !== expected) return;
  pluginOutcome = 'none';
  waiterState = 'waiting';
  waiterSession = session;
  waiterReleases = 0;
  advanceStep();
};

const finishWait = (next: 'resolved' | 'timed_out' | 'cancelled'): void => {
  if (mode !== 'wait' || steps >= 7) return;
  if (waiterState !== 'waiting') return;
  pluginOutcome = 'none';
  waiterState = next;
  waiterReleases = (waiterReleases + 1) as ReleaseCount;
  advanceStep();
};

export const waitResolve = () => finishWait('resolved');
export const waitTimeout = () => finishWait('timed_out');
export const waitCancel = () => finishWait('cancelled');

export const pluginActivate = (withCap: boolean) => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginStatus !== 'inactive') return;
  pluginStatus = withCap ? 'active' : 'active-no-cap';
  pluginGen = 1;
  pluginRunState = 'idle';
  pluginRunGen = 0;
  pluginReleases = 0;
  pluginQueue = 0;
  pluginOutcome = 'none';
  advanceStep();
};

export const pluginReload = (withCap: boolean) => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginStatus === 'inactive' || pluginGen >= 2) return;
  if (pluginRunState === 'running') {
    pluginRunState = 'stale';
    pluginReleases = (pluginReleases + 1) as ReleaseCount;
  }
  pluginGen = (pluginGen + 1) as 1 | 2;
  pluginStatus = withCap ? 'active' : 'active-no-cap';
  pluginQueue = 0;
  pluginOutcome = 'none';
  advanceStep();
};

export const pluginDisable = () => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginStatus === 'inactive' || pluginStatus === 'disabled') return;
  if (pluginRunState === 'running') {
    pluginRunState = 'stale';
    pluginReleases = (pluginReleases + 1) as ReleaseCount;
  }
  pluginStatus = 'disabled';
  pluginQueue = 0;
  pluginOutcome = 'none';
  advanceStep();
};

export const pluginExecute = (schemaValid: boolean, hookAllowed: boolean) => {
  if (mode !== 'plugin' || steps >= 7) return;
  pluginOutcome = 'none';
  if (pluginStatus !== 'active' || !schemaValid || !hookAllowed) {
    pluginOutcome = 'rejected';
    advanceStep();
    return;
  }
  if (pluginRunState === 'running' || pluginQueue > 0) {
    if (pluginQueue >= 2) {
      pluginOutcome = 'rejected';
      advanceStep();
      return;
    }
    pluginQueue = (pluginQueue + 1) as 1 | 2;
    pluginOutcome = 'queued';
    advanceStep();
    return;
  }
  pluginRunState = 'running';
  pluginRunGen = pluginGen;
  pluginReleases = 0;
  pluginOutcome = 'started';
  advanceStep();
};

export const pluginFinish = (outcome: FinishKind) => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginRunState !== 'running' || pluginReleases !== 0) return;
  pluginOutcome = 'none';
  pluginReleases = (pluginReleases + 1) as ReleaseCount;
  if (outcome === 'timeout') {
    pluginRunState = 'timed_out';
  } else if (outcome === 'cancel') {
    pluginRunState = 'cancelled';
  } else if (pluginStatus === 'active' && pluginRunGen === pluginGen) {
    pluginRunState = 'done';
  } else {
    pluginRunState = 'stale';
  }
  advanceStep();
};

export const pluginStartNext = () => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginQueue === 0 || pluginRunState === 'running') return;
  if (pluginStatus !== 'active') return;
  pluginOutcome = 'none';
  pluginQueue = (pluginQueue - 1) as 0 | 1;
  pluginRunState = 'running';
  pluginRunGen = pluginGen;
  pluginReleases = 0;
  advanceStep();
};

export const pluginKvPut = (target: KvTarget) => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (pluginStatus !== 'active' && pluginStatus !== 'active-no-cap') return;
  pluginOutcome = 'none';
  if (target === 'global') {
    kvGlobal = true;
  } else if (target === 'session_s1') {
    if (deleted === 's1') return;
    kvS1 = true;
  } else {
    if (deleted === 's2') return;
    kvS2 = true;
  }
  advanceStep();
};

export const deleteSession = (session: SessionId) => {
  if (mode !== 'plugin' || steps >= 7) return;
  if (deleted !== 'none') return;
  pluginOutcome = 'none';
  deleted = session;
  if (session === 's1') {
    kvS1 = false;
    tokenS1 = 'none';
  } else {
    kvS2 = false;
    tokenS2 = 'none';
  }
  resetAuthReport();
  advanceStep();
};

export const tokensStayDistinct = () => !(tokenS1 !== 'none' && tokenS2 !== 'none' && tokenS1 === tokenS2);

export const deletedSessionIsClean = () => {
  if (deleted === 'none') return true;
  return deleted === 's1' ? tokenS1 === 'none' && !kvS1 : tokenS2 === 'none' && !kvS2;
};

export const noPrivilegeEscalation = () =>
  privilegedExecutor !== 's2' &&
  (privilegedExecutor === 'none' || actorFor(privilegedExecutor) === 'coordinator');

export const effectActorDerivedFromSession = () => {
  if (effectSession === 'none') return effectActor === 'none';
  return effectActor === actorFor(effectSession);
};

export const successfulAuthUsesCurrentToken = () =>
  lastAuth !== 'ok' ||
  (lastAuthSession !== 'none' && lastAuthToken !== 'none' && lastAuthToken === tokenFor(lastAuthSession));

export const authOutcomeMatchesToken = () => {
  if (lastAuth === 'none') return true;
  if (lastAuthSession === 'none') return false;
  const expected = tokenFor(lastAuthSession);
  if (lastAuth === 'unauthorised') {
    return expected === 'none' || lastAuthToken !== expected;
  }
  return expected !== 'none' && lastAuthToken === expected;
};

export const deniedAuthLeavesStateUnchanged = TLA.always(
  (before: {
    tokenS1: Token;
    tokenS2: Token;
    issueCount: 0 | 1 | 2;
    deleted: 'none' | SessionId;
    effectSession: SessionId | 'none';
    effectActor: Actor | 'none';
    privilegedExecutor: SessionId | 'none';
  }) => {
    if (lastAuth !== 'unauthorised' && lastAuth !== 'forbidden' && lastAuth !== 'override_rejected') {
      return true;
    }
    return (
      before.tokenS1 === tokenS1 &&
      before.tokenS2 === tokenS2 &&
      before.issueCount === issueCount &&
      before.deleted === deleted &&
      before.effectSession === effectSession &&
      before.effectActor === effectActor &&
      before.privilegedExecutor === privilegedExecutor
    );
  },
);

export const waiterStateConsistent = () => {
  if (waiterState === 'idle') return waiterSession === 'none' && waiterReleases === 0;
  if (waiterState === 'waiting') return waiterSession !== 'none' && waiterReleases === 0;
  return waiterReleases === 1;
};

export const waiterReleasesAtMostOnce = () => {
  if (waiterState === 'resolved' || waiterState === 'timed_out' || waiterState === 'cancelled') {
    return waiterReleases === 1;
  }
  return waiterReleases === 0;
};

export const finishedWaitStaysFinished = TLA.always((before: { waiterState: WaiterState }) => {
  if (
    before.waiterState === 'resolved' ||
    before.waiterState === 'timed_out' ||
    before.waiterState === 'cancelled'
  ) {
    return waiterState === before.waiterState;
  }
  return true;
});

export const waitingSessionNotDeleted = () =>
  waiterState !== 'waiting' || waiterSession === 'none' || deleted !== waiterSession;

export const pluginRunningRequiresActiveCapability = () =>
  pluginRunState !== 'running' ||
  (pluginStatus === 'active' && pluginGen > 0 && pluginRunGen === pluginGen && pluginReleases === 0);

export const pluginTerminalRunsReleasedOnce = () => {
  if (pluginRunState === 'idle' || pluginRunState === 'running') {
    return pluginReleases === 0;
  }
  return pluginReleases === 1;
};

export const pluginQueueBoundedAndActive = () =>
  pluginQueue <= 2 &&
  (pluginQueue === 0 ||
    (pluginStatus === 'active' &&
      pluginGen > 0 &&
      (pluginRunState === 'running' || isTerminalRun(pluginRunState))));

export const pluginGenerationInvariant = () => {
  if (pluginStatus === 'inactive') return pluginGen === 0 && pluginRunGen === 0;
  return pluginGen > 0 && pluginRunGen <= pluginGen;
};

export const rejectedPluginExecuteLeavesStateUnchanged = TLA.always(
  (before: {
    pluginStatus: PluginStatus;
    pluginGen: Generation;
    pluginRunState: RunState;
    pluginRunGen: Generation;
    pluginReleases: ReleaseCount;
    pluginQueue: 0 | 1 | 2;
  }) => {
    if (pluginOutcome !== 'rejected') return true;
    return (
      before.pluginStatus === pluginStatus &&
      before.pluginGen === pluginGen &&
      before.pluginRunState === pluginRunState &&
      before.pluginRunGen === pluginRunGen &&
      before.pluginReleases === pluginReleases &&
      before.pluginQueue === pluginQueue
    );
  },
);

export const queuedPluginExecuteOnlyGrowsQueue = TLA.always(
  (before: {
    pluginStatus: PluginStatus;
    pluginRunState: RunState;
    pluginReleases: ReleaseCount;
    pluginQueue: 0 | 1 | 2;
  }) => {
    if (pluginOutcome !== 'queued') return true;
    return (
      pluginQueue === before.pluginQueue + 1 &&
      pluginQueue <= 2 &&
      pluginStatus === before.pluginStatus &&
      pluginRunState === before.pluginRunState &&
      pluginReleases === before.pluginReleases
    );
  },
);

export const deleteSessionPrunesOnlyTargetKvAndRevokesToken = TLA.always(
  (before: {
    deleted: 'none' | SessionId;
    tokenS1: Token;
    tokenS2: Token;
    kvGlobal: boolean;
    kvS1: boolean;
    kvS2: boolean;
    waiterState: WaiterState;
    waiterSession: SessionId | 'none';
    waiterReleases: ReleaseCount;
  }) => {
    if (before.deleted !== 'none' || deleted === 'none') return true;
    if (kvGlobal !== before.kvGlobal) return false;
    if (deleted === 's1') {
      if (kvS1 || kvS2 !== before.kvS2 || tokenS1 !== 'none' || tokenS2 !== before.tokenS2) {
        return false;
      }
    } else if (kvS2 || kvS1 !== before.kvS1 || tokenS2 !== 'none' || tokenS1 !== before.tokenS1) {
      return false;
    }
    return (
      waiterState === before.waiterState &&
      waiterSession === before.waiterSession &&
      waiterReleases === before.waiterReleases
    );
  },
);

export const stepsStayBounded = () => steps <= 7;
