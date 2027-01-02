/**
 * DIRECT + MODELED — the dispatch auth/method/scope gate action directly
 * imports and calls `dispatchCoordRequest`, `COORD_METHODS`, and
 * `MethodRegistry` from `packages/coordination/src/broker/dispatch.ts` (whose
 * core/participant method tables are
 * `packages/coordination/src/broker/dispatch-core-methods.ts` and
 * `packages/coordination/src/broker/dispatch-participant-methods.ts`) with an
 * in-memory fake service for representative real methods (`ping` scope null,
 * `events.read` scope `journal-read`, `runs.create` scope `spawn`) plus a
 * plugin-registered `acme.echo` namespace method injected via `service.methods`
 * without editing `COORD_METHODS`.
 * The NDJSON framing/in-flight/queue rules from
 * `packages/coordination/src/broker/server.ts` (`MAX_FRAME_BYTES`,
 * `MAX_CONCURRENT_PER_SOCKET`, `drainLines`, `data` framing, `handleLine`,
 * `onDisconnect`) remain MODELED because `server.ts` imports `node:net`,
 * `node:string_decoder`, `@dirijen/platform/fs` and `effect`, which TLA-ts
 * cannot load.
 *
 * State: dispatch configuration `tokenValid`, `method`
 * (`ping|events.read|runs.create|acme.echo|unknown`), `scopeGranted`, `lastOutcome`
 * (`none|ok|unauthorised_auth|invalid_state_method|unauthorised_scope|
 * unexpected_error`), `handlerCalled`; framing/in-flight `partialBytes`
 * (0..1 abstract units),
 * `closeReason` (`alive|cap_exceeded|disconnect`), `inFlight` (0..2),
 * `pendingFrames` (0..2), `lastEvent`
 * (`none|frame_accepted|frame_completed|empty_ignored|invalid_json|cap_exceeded|disconnect`).
 * Actions: `configureToken`, `configureMethod`, `configureScope`, `dispatch`,
 * `receiveChunk(bytes, kind)`, `completeFrame`, `disconnectSocket`.
 * Bounds: one socket; frame limit abstracted to 1 unit representing
 * `MAX_FRAME_BYTES` (1 MiB) (chunk/line sizes 0..2 units); per-socket in-flight
 * cap abstracted to 2 (source `MAX_CONCURRENT_PER_SOCKET = 32`); pending FIFO
 * depth 2 (source unbounded); one newline/at-most-one line per chunk, no
 * trailing bytes after newline; 4 representative real methods/scopes (3 built-in
 * plus 1 plugin-registered via injected `MethodRegistry`).
 * No constraints or symmetry reductions.
 * Exclusions: socket/pipe/TCP creation and `parseTcpEndpoint`, JSON parse
 * payload field coercion beyond line-level valid/invalid abstraction, response
 * frame bytes/id echo, request `params` validation beyond the fake handlers'
 * fixed params, `AbortSignal` propagation into blocking handlers (e.g. `wait`),
 * server `close()` fiber interruption, `connectionCount`/
 * `activeConnectionsChanged`/`onActivity`, per-socket `pendingLines` growth
 * past depth 2 (modeled as a no-op tail), FIFO ordering within pending beyond
 * count, handler business logic beyond auth/method/scope gating (method table
 * scope metadata is read from the injected production `MethodRegistry`, which
 * seeds the built-in table plus the custom namespace; `COORD_METHODS` remains
 * the legacy built-in snapshot checked not to contain the custom method).
 */
import { TLA } from 'tla-ts';
import { COORD_METHODS, dispatchCoordRequest, MethodRegistry } from '../src/broker/dispatch.ts';
import { CoordError, type LeaseClaims } from '../src/types.ts';

type Method = 'ping' | 'events.read' | 'runs.create' | 'acme.echo' | 'unknown';
type DispatchOutcome =
  'none' | 'ok' | 'unauthorised_auth' | 'invalid_state_method' | 'unauthorised_scope' | 'unexpected_error';
type ChunkKind = 'no_newline' | 'line_empty' | 'line_valid' | 'line_invalid';
type CloseReason = 'alive' | 'cap_exceeded' | 'disconnect';
type SocketEvent =
  | 'none'
  | 'frame_accepted'
  | 'frame_completed'
  | 'empty_ignored'
  | 'invalid_json'
  | 'cap_exceeded'
  | 'disconnect';

const MAX_FRAME_UNITS = 1;
const MAX_IN_FLIGHT = 2;
const MAX_PENDING = 2;

let tokenValid = true;
let method: Method = 'ping';
let scopeGranted = true;
let lastOutcome: DispatchOutcome = 'none';
let handlerCalled = false;

let partialBytes = 0;
let closeReason: CloseReason = 'alive';
let inFlight = 0;
let pendingFrames = 0;
let lastEvent: SocketEvent = 'none';

const clearDispatchObservation = (): void => {
  lastOutcome = 'none';
  handlerCalled = false;
};

const clearEvent = (): void => {
  lastEvent = 'none';
};

const customMethods = new MethodRegistry();
customMethods.registerNamespace('acme', {
  echo: {
    scope: null,
    async handle() {
      return { ok: true };
    },
  },
});

const methodDefinition = (candidate: Method) =>
  candidate === 'unknown' ? undefined : customMethods.get(candidate);

export const methodRegistryExtensionAddsMethodWithoutCoreEdit = () =>
  COORD_METHODS['acme.echo'] === undefined &&
  COORD_METHODS['ping'] !== undefined &&
  customMethods.has('acme.echo') &&
  customMethods.get('acme.echo')?.scope === null &&
  customMethods.get('ping') !== undefined &&
  customMethods.names().includes('acme.echo');

const requiresScope = (candidate: Method): boolean => {
  const def = methodDefinition(candidate);
  return def !== undefined && def.scope !== null;
};

const modelClaims = {
  leaseId: 'l1',
  kind: 'coordinator',
  subjectId: 'p1',
  rootId: 'r1',
  parentId: null,
  depth: 0,
  scopes: [],
  caps: {
    maxDepth: 2,
    maxConcurrent: 4,
    maxParticipants: 24,
    maxTurnsPerParticipant: 12,
    maxMessagesPerRoot: 200,
    turnTimeoutMs: 600_000,
    maxCostTier: 'frontier',
    allowUncatalogedModels: true,
  },
} as unknown as LeaseClaims;

const makeService = () =>
  ({
    authority: {
      async verify(_token: string) {
        return tokenValid ? modelClaims : null;
      },
      authorize(_claims: LeaseClaims, action: { readonly scope?: string }) {
        if (action.scope !== undefined && !scopeGranted) {
          throw new CoordError('UNAUTHORISED', `missing scope '${action.scope}'`);
        }
      },
    },
    journal: {
      async read() {
        return { headSeq: 0, events: [], truncated: false };
      },
    },
    runs: {
      async create() {
        return {
          id: 'run1',
          originSessionId: null,
          cwd: '/work',
          kind: 'council',
          title: 'modeled',
          state: 'active',
          deadlineAt: null,
          createdAt: 1,
          updatedAt: 1,
        };
      },
    },
    // `runs.create` bills an agent's new run, records its opener and checks whether it existed.
    store: { getRun: () => null, getParticipant: () => ({ sessionId: 'ses_caller' }) },
    budgets: { assertOpen() {}, billTo() {} },
    methods: customMethods,
  }) as unknown as Parameters<typeof dispatchCoordRequest>[0];

export const configureToken = (valid: boolean) => {
  tokenValid = valid;
  clearDispatchObservation();
  clearEvent();
};

export const configureMethod = (next: Method) => {
  method = next;
  clearDispatchObservation();
  clearEvent();
};

export const configureScope = (granted: boolean) => {
  scopeGranted = granted;
  clearDispatchObservation();
  clearEvent();
};

export const dispatch = async () => {
  clearEvent();
  const frame = {
    id: 'req1',
    auth: 'token',
    method,
    params: method === 'runs.create' ? { cwd: '/work' } : {},
  };
  try {
    const response = await dispatchCoordRequest(makeService(), frame, () => 1);
    handlerCalled = response.kind === 'ok';
    if (response.kind === 'ok') {
      lastOutcome = 'ok';
    } else if (response.kind === 'err') {
      if (response.code === 'UNAUTHORISED') {
        lastOutcome = tokenValid ? 'unauthorised_scope' : 'unauthorised_auth';
      } else if (response.code === 'INVALID_STATE' && method === 'unknown') {
        lastOutcome = 'invalid_state_method';
      } else {
        lastOutcome = 'unexpected_error';
      }
    } else {
      lastOutcome = 'unexpected_error';
    }
  } catch {
    handlerCalled = false;
    lastOutcome = 'unexpected_error';
  }
};

export const receiveChunk = (bytes: 0 | 1 | 2, kind: ChunkKind) => {
  clearEvent();
  clearDispatchObservation();
  if (closeReason !== 'alive') return;
  if (kind === 'no_newline') {
    const total = partialBytes + bytes;
    if (total > MAX_FRAME_UNITS) {
      lastEvent = 'cap_exceeded';
      closeReason = 'cap_exceeded';
      return;
    }
    partialBytes = total;
    return;
  }
  const lineBytes = partialBytes + bytes;
  partialBytes = 0;
  if (lineBytes > MAX_FRAME_UNITS) {
    lastEvent = 'cap_exceeded';
    closeReason = 'cap_exceeded';
    return;
  }
  if (kind === 'line_empty') {
    lastEvent = 'empty_ignored';
    return;
  }
  if (kind === 'line_invalid') {
    lastEvent = 'invalid_json';
    return;
  }
  if (inFlight < MAX_IN_FLIGHT) {
    inFlight += 1;
    lastEvent = 'frame_accepted';
    return;
  }
  if (pendingFrames < MAX_PENDING) {
    pendingFrames += 1;
    lastEvent = 'frame_accepted';
  }
};

export const completeFrame = () => {
  clearEvent();
  clearDispatchObservation();
  if (inFlight === 0) return;
  inFlight -= 1;
  if (pendingFrames > 0) {
    pendingFrames -= 1;
    inFlight += 1;
  }
  lastEvent = 'frame_completed';
};

export const disconnectSocket = () => {
  clearDispatchObservation();
  if (closeReason === 'alive') closeReason = 'disconnect';
  pendingFrames = 0;
  lastEvent = 'disconnect';
};

export const dispatchAuthAndScopeRules = () => {
  if (lastOutcome === 'unexpected_error') return false;
  if (lastOutcome === 'none') return !handlerCalled;
  if (lastOutcome === 'unauthorised_auth') {
    return !tokenValid && !handlerCalled;
  }
  if (lastOutcome === 'invalid_state_method') {
    return tokenValid && method === 'unknown' && !handlerCalled;
  }
  if (lastOutcome === 'unauthorised_scope') {
    return tokenValid && method !== 'unknown' && requiresScope(method) && !scopeGranted && !handlerCalled;
  }
  return tokenValid && method !== 'unknown' && (!requiresScope(method) || scopeGranted) && handlerCalled;
};

export const authCheckedBeforeMethodLookup = () =>
  !(!tokenValid && lastOutcome !== 'none') || lastOutcome === 'unauthorised_auth';

export const unknownMethodRejectedAfterAuth = () =>
  method !== 'unknown' || lastOutcome !== 'invalid_state_method' || tokenValid;

export const scopeCheckedBeforeHandler = () =>
  !handlerCalled || (tokenValid && method !== 'unknown' && (!requiresScope(method) || scopeGranted));

export const inFlightAndPendingBounded = () =>
  inFlight >= 0 &&
  inFlight <= MAX_IN_FLIGHT &&
  pendingFrames >= 0 &&
  pendingFrames <= MAX_PENDING &&
  partialBytes >= 0 &&
  partialBytes <= MAX_FRAME_UNITS;

export const frameAcceptedRespectsCapAndQueue = TLA.always(
  (before: { inFlight: number; pendingFrames: number }) =>
    lastEvent !== 'frame_accepted' ||
    (inFlight <= MAX_IN_FLIGHT &&
      pendingFrames <= MAX_PENDING &&
      (before.inFlight < MAX_IN_FLIGHT
        ? inFlight === before.inFlight + 1 && pendingFrames === before.pendingFrames
        : before.pendingFrames < MAX_PENDING &&
          pendingFrames === before.pendingFrames + 1 &&
          inFlight === before.inFlight)),
);

export const frameCompletedDrainsQueue = TLA.always(
  (before: { inFlight: number; pendingFrames: number }) =>
    lastEvent !== 'frame_completed' ||
    (before.inFlight > 0 &&
      (before.pendingFrames > 0
        ? inFlight === before.inFlight && pendingFrames === before.pendingFrames - 1
        : inFlight === before.inFlight - 1 && pendingFrames === before.pendingFrames)),
);

export const capExceededClosesSocket = () => lastEvent !== 'cap_exceeded' || closeReason === 'cap_exceeded';

export const invalidJsonKeepsSocketAlive = () => lastEvent !== 'invalid_json' || closeReason === 'alive';

export const emptyLineLeavesQueueUnchanged = TLA.always(
  (before: { inFlight: number; pendingFrames: number }) =>
    lastEvent !== 'empty_ignored' ||
    (inFlight === before.inFlight && pendingFrames === before.pendingFrames && closeReason === 'alive'),
);

export const destroyedSocketAcceptsNoNewFrames = TLA.always(
  (before: { partialBytes: number; closeReason: CloseReason }) =>
    before.closeReason === 'alive' ||
    (lastEvent !== 'frame_accepted' &&
      lastEvent !== 'cap_exceeded' &&
      partialBytes === before.partialBytes &&
      closeReason === before.closeReason),
);

export const disconnectClearsPending = () =>
  lastEvent !== 'disconnect' || (pendingFrames === 0 && closeReason !== 'alive');

export const partialBufferNeverExceedsFrameLimit = () => partialBytes >= 0 && partialBytes <= MAX_FRAME_UNITS;
