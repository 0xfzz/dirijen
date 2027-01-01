# 02 — Broker & security

Primitives **P4 (Broker & Host Discovery)** and **P5 (Authority & Lease)** form
the single-writer IPC boundary and capability-based security model shared by
`dirijen-web`, the standalone daemon, and `dirijen agent` CLI invocations.

## P4 — Host discovery (`src/host.ts`)

`startCoordHost(opts)` binds a single-writer broker server, ensures the root
coordinator participant exists, revokes any prior coordinator lease, issues a
fresh `drj_coord_*` token with `ALL_COORD_SCOPES`, and writes discovery files
atomically (temp file + `chmod 0600` + `renameSync`):

| File | Default path | Mode | Contents |
|---|---|---|---|
| Descriptor | `<stateDir>/coord-host.json` | `0600` | `{ version: 1, pid, startId?, mode: 'web' \| 'daemon', transport: 'unix' \| 'pipe' \| 'tcp', endpoint, startedAt, webUrl? }` |
| Coordinator token | `<stateDir>/coord.token` | `0600` | Plaintext `drj_coord_*` bearer secret (newline-terminated) |
| Socket | `<stateDir>/coord.sock` | `0600` (unix) | Unix domain socket (falls back to `<tmpdir>/dirijen-<uid>/coord-<sha12>.sock` in a `0700` dir when path exceeds 100 UTF-8 bytes) |

On Windows (`process.platform === 'win32'`), `transport` defaults to `'pipe'`.

On `host.close()`, the descriptor, token, and unix socket are unlinked only if
the descriptor on disk still carries `process.pid`.

Optional idle shutdown (`idleTtlMs` + `onIdle`) checks periodically and fires
only when there are zero open connections, zero active session-backed
participants (`queued | running | waiting | blocked`), and zero pending
`question` / `escalation` messages.

Helper functions:

- `coordHostPaths(stateDir)` / `coordHostPath` / `coordTokenPath` / `coordSocketPath`
- `readCoordHostDescriptor(stateDir)` — validates `version === 1` and field types
- `readCoordToken(stateDir)` / `requireCoordToken(stateDir)`
- `isPidAlive(pid, proc?, startId?)` — `process.kill(pid, 0)` probe; with a
  recorded `startId`, a reused pid counts as dead
- `pingCoordHost(stateDir, timeoutMs = 500)` — verifies descriptor, token, live PID, and `ping` RPC

`dirijen agent daemon --stop` signals the recorded pid only when its `startId`
still matches, or (for a descriptor without one) when the host answers `ping`.

## P4 — Wire protocol (`src/broker.ts`)

Transport is **newline-delimited JSON (NDJSON)** over unix socket, named pipe,
or TCP.

- Maximum frame size: **`MAX_FRAME_BYTES` = 1 MiB** (`1024 * 1024` bytes). Oversized frames return `CAP_EXCEEDED` and close the socket.
- Per-socket concurrency cap: **32** in-flight requests (`DEFAULT_MAX_CONCURRENT_PER_SOCKET`), queued FIFO on the socket.
- Per-socket pending backlog cap: **32** (`DEFAULT_MAX_PENDING_PER_SOCKET`). Overflow frames return `CAP_EXCEEDED` without dispatching; admitted calls still finish.
- Socket disconnect aborts the per-connection `AbortSignal` passed to blocking RPC handlers (such as `wait` and `messages.wait`).

Request frame:

```json
{ "id": "req_1", "auth": "drj_agent_...", "method": "messages.send", "params": { } }
```

Response frames:

```json
{ "id": "req_1", "kind": "ok", "result": { } }
{ "id": "req_1", "kind": "err", "code": "UNAUTHORISED", "message": "..." }
{ "id": "req_1", "kind": "event", "data": { } }
```

`dispatchCoordRequest(service, frame, now, signal?, methods?)`:

1. Verifies `frame.auth` via `service.authority.verify(token)` (returns `UNAUTHORISED` if invalid, expired, or revoked).
2. Looks up `frame.method` in the injected `MethodRegistry` (defaults to `service.methods`, seeded with the 32 built-in methods; returns `INVALID_STATE` if unknown). Plugins register methods/namespaces through `service.methods` or the `methods` service option without editing core tables; legacy `COORD_METHODS` remains a built-in snapshot.
3. Enforces the method's static `scope` via `service.authority.authorize(claims, { scope })` (if non-null).
4. Invokes the handler; maps `CoordError` to its typed `code` and unexpected errors to `INVALID_STATE`.

### Built-in RPC method catalog (`COORD_METHODS` — 32 methods)

| Method | Required scope | Notes |
|---|---|---|
| `ping` | `null` (any valid token) | Returns `{ pong: true, now }` |
| `events.read` | `journal-read` | Root-scoped read (`afterSeq`, `beforeSeq`, `tail`, `types`, `subjectId`, `limit`) |
| `events.append` | `report` | Appends an event from a registered namespace (default `recipe.*`; plugin namespaces via `service.eventTypes.registerNamespace`) scoped to caller's root |
| `runs.create` | `spawn` | Creates a `coord_runs` envelope |
| `runs.get` | `journal-read` | Fetches a run |
| `runs.list` | `journal-read` | Lists runs |
| `runs.update` | `spawn` | Updates run metadata/title/kind/deadline/state |
| `runs.close` | `spawn` | Closes run and optionally cancels active participants |
| `wait` | `journal-read` | Replay-safe blocking wait (`any` / `all` / `{ quorum }`, `interruptTypes`) |
| `catalog.list` | `journal-read` | Lists merged catalog entries enriched with live adapter/model status |
| `catalog.get` | `journal-read` | Fetches one enriched profile |
| `catalog.recommend` | `journal-read` | Picks cheapest ready matching profile `<= maxCostTier` |
| `catalog.discover` | `journal-read` | Lists registered adapters, readiness, and models mapped to profile IDs |
| `catalog.set` | `catalog-write` | Upserts a profile into a registered catalog tier (built-in `db`, `user`, `workspace`; plugin tiers via `service.catalogTiers.register`) |
| `catalog.remove` | `catalog-write` | Removes a profile from a registered catalog tier (built-in `db`, `user`, `workspace`; plugin tiers via `service.catalogTiers.register`) |
| `participants.spawn` | `spawn` | Spawns a child via P9 target resolution, P5 attenuation, optional P6 worktree |
| `participants.attach` | `spawn` | Attaches an existing session or coordinator into a run |
| `participants.cancel` | dynamic (`cancel-self` or `cancel-child`) | Self-cancel checks `cancel-self`; cancelling another checks `cancel-child` + ownership |
| `participants.progress` | `report` | Sends a `progress` message to parent/root |
| `participants.report` | `report` | Records an explicit CLI report (`reportSource: 'explicit_cli'`) |
| `delegations.handover` | `report` | Gives a chat the person named its task, from the caller's own chat (see doc 07) |
| `messages.send` | `message` | Sends direct or channel message; the messaging service tracks delivery and wakes the target per the wake policy (see doc 05) |
| `messages.reply` | `message` | CAS first-answer-wins reply to `question` or `escalation` |
| `messages.inbox` | `inbox` | Reads inbox (`markDelivered` optional) |
| `messages.wait` | `inbox` | Zero-polling wait for incoming message |
| `state.get` | `state-read` | Reads a key from P10 Run Store |
| `state.put` | `state-write` | Writes/CAS a key in P10 Run Store |
| `state.list` | `state-read` | Lists keys by optional prefix |
| `state.delete` | `state-write` | Deletes/CAS a key in P10 Run Store |
| `workspace.diff` | `workspace-diff` | Handler also enforces ownership or `inspectParticipantIds` grant |
| `workspace.integrate` | `workspace-integrate` | Serialized integration; handler also enforces ownership |
| `coord.status` | `journal-read` | Returns run/participant/message snapshot (journal head is read first, for state-based `join`) |
| `coord.hello` | `null` (any valid token) | Version handshake: `{ portVersion, methods }` for `createBrokerCoordination` |

A lease without `catalog-write` (every agent's) reads only its own run through `events.read`, `wait` and `coord.status` when it passes no `rootId`; a wait that names participants of one other run follows it there, returning their events only. The person's host token reads every run.

**Which runs an agent can name** ([`src/broker/run-access.ts`](../src/broker/run-access.ts)): the run it sits in and, for a coordinator, the runs its chat started, opened (`creatorSessionId`) or holds a seat in. `runs.list` returns only those. `runs.get`, `runs.create` with an existing id, a `rootId` on journal, status, state and inbox reads, and another agent's inbox all refuse the rest with `UNAUTHORISED`. Writes addressed by id (send, cancel, integrate) keep their own authority checks.

**A run an agent opens** has a coordinator no chat sits in. Its mail and settlements wake the chat that opened it, and the wake names that run's `rootId`. While a recipient's turn is in flight (`starting`, `working` or `blocked`), results wait for the turn to end, so one already read with `wait` is not delivered again; questions and instructions go at once.

## P5 — Authority & Lease (`src/authority.ts`)

Every broker caller authenticates with a bearer token whose prefix encodes its
kind:

- Coordinator: `drj_coord_<32-char-base64url>` (24 random bytes)
- Participant: `drj_agent_<32-char-base64url>` (24 random bytes)

Only the SHA-256 hex digest (`token_sha256`) is stored in `coord_leases`.
`verify(token)` rejects empty strings, unrecognized prefixes, unknown hashes,
revoked leases (`revoked_at !== null`), and expired leases (`expires_at <= now()`).

### Scopes (`ALL_COORD_SCOPES` — 12 scopes)

| Scope | Default for coordinator | Default for participant |
|---|---|---|
| `spawn` | Yes | No |
| `message` | Yes | Yes |
| `inbox` | Yes | Yes |
| `report` | Yes | Yes |
| `cancel-self` | Yes | Yes |
| `cancel-child` | Yes | No |
| `workspace-diff` | Yes | No (added when `inspectParticipantIds` is set, if parent holds it) |
| `workspace-integrate` | Yes | No |
| `journal-read` | Yes | Yes |
| `state-read` | Yes | Yes |
| `state-write` | Yes | Yes |
| `catalog-write` | Host daemon / human CLI only (`ALL_COORD_SCOPES`); **No** for agent coordinator leases (`COORDINATOR_DEFAULT_SCOPES`) and **Never** for participants (stripped by `attenuateChildScopes`) |

### Monotonic attenuation

Child leases can only stay equal to or tighten their parent lease:

- **`attenuateChildScopes(parentScopes, requested?)`** — intersects requested (or `PARTICIPANT_DEFAULT_SCOPES`) with `parentScopes` and unconditionally removes `catalog-write`.
- **`attenuateChildCaps(parentCaps, requested?)`** — clamps every numeric cap to `min(requested, parent, CAP_CEILINGS)`, clamps `maxCostTier` with `minCostTier(requested ?? min(parent, 'standard'), parent)`, computes `allowUncatalogedModels = parent && requested === true`, and takes `min` of optional positive caps (`maxTotalTurns`, `maxRunDurationMs`).

### Default caps & hard ceilings (`src/types.ts`)

| Cap | `DEFAULT_COORD_CAPS` | `PARTICIPANT_DEFAULT_CAPS` | `CAP_CEILINGS` |
|---|---|---|---|
| `maxDepth` | `2` | `2` | `4` |
| `maxConcurrent` | `4` | `4` | `16` |
| `maxParticipants` | `24` | `24` | `100` |
| `maxTurnsPerParticipant` | `12` | `12` | `64` |
| `maxMessagesPerRoot` | `200` | `200` | `2000` |
| `turnTimeoutMs` | `600_000` (10 min) | `600_000` (10 min) | `3_600_000` (60 min) |
| `maxCostTier` | `'frontier'` | `'standard'` | — |
| `allowUncatalogedModels` | `false` | `false` | — |
| `maxTotalTurns` | unset (optional) | unset (optional) | positive integer |
| `maxRunDurationMs` | unset (optional) | unset (optional) | positive integer |

### Multi-hop ownership & authorization

`authorize(claims, { scope, target? })`:

1. Rejects expired leases (`UNAUTHORISED`).
2. Checks `claims.scopes.includes(scope)` (`UNAUTHORISED`).
3. Rejects `spawn` when `claims.depth >= claims.caps.maxDepth` (`MAX_DEPTH_EXCEEDED`).
4. For non-coordinator leases acting on a `target`:
   - `cancel-self` may only target `claims.subjectId`.
   - Other actions require `target.parentId === claims.subjectId`, `target.participantId === claims.subjectId`, or `isDescendant(store, claims.subjectId, target.participantId)` walking `parentId` links bounded by `CAP_CEILINGS.maxDepth + 2`.

### Environment sanitization (`sanitizeChildEnv`)

Before launching a child session:

1. Strips all `DIRIJEN_WEB_*` keys (prevents leaking web UI passwords/JWT secrets).
2. Strips all inherited `DIRIJEN_AGENT_*` keys (prevents token inheritance or role confusion).
3. From caller-supplied `extraEnv`, drops `DIRIJEN_WEB_*`, `DIRIJEN_AGENT_*`, and dangerous loader/shell keys (case-insensitive): `PATH`, `LD_PRELOAD`, `LD_LIBRARY_PATH`, `DYLD_INSERT_LIBRARIES`, `DYLD_LIBRARY_PATH`, `NODE_OPTIONS`, `BUN_OPTIONS`, `BASH_ENV`, `ENV`, `IFS`.
4. Injects only the child's own scoped `DIRIJEN_AGENT_*` variables (`ID`, `ROOT`, `ROLE`, `PARENT`, `DEPTH`, `TOKEN`, `ENDPOINT`, `DIRIJEN_STATE_DIR`).

## Error codes (`CoordErrorCode`)

Typed failures throw `CoordError(code, message, hint?)`. The `@dirijen/cli`
`agent` command maps these deterministically to exit codes:

| `CoordErrorCode` | CLI exit code | Meaning |
|---|---|---|
| `UNAUTHORISED` | `4` | Missing/invalid token, missing scope, cross-root access, or hook cancellation |
| `LEASE_REVOKED` | `4` | Lease was revoked |
| `MAX_DEPTH_EXCEEDED` | `4` | Spawn depth exceeds `maxDepth` |
| `CAP_EXCEEDED` | `4` | Numeric cap, turn budget, duration, frame size, message size, or state limit exceeded |
| `BUDGET_EXCEEDED` | `4` | The run reached its [token or cost budget](./06-spend-budgets.md) |
| `COST_TIER_EXCEEDED` | `4` | Profile or uncataloged target exceeds effective `maxCostTier` / lease cap |
| `MODEL_NOT_CATALOGED` | `4` | Uncataloged target disallowed by `allowUncatalogedModels: false` |
| `COMMIT_REJECTED` | `5` | A git identity is missing, a hook or signature refused a commit, or the change rewrites the hooks; nothing was committed |
| `WORKTREE_CONFLICT` | `5` | Merge/cherry-pick/patch conflict or in-progress git operation in root repo |
| `TARGET_IN_OTHER_RUN` | `5` | Session or dependency belongs to another `rootId` |
| `VERSION_CONFLICT` | `5` | Optimistic CAS `expectedVersion` mismatch in P10 Run Store |
| `INVALID_STATE` | `2` | Illegal FSM transition, empty/invalid payload, unknown event/method, non-answerable message |
| `MODEL_REQUIRED` | `2` | Missing profile/capabilities or selectable adapter spawned without explicit model |
| `MODEL_NOT_FOUND` | `2` | Requested model not present in adapter's live model list |
| `CATALOG_NO_MATCH` | `2` | Unknown profile, unregistered/unauthenticated adapter, or no ready matching profile |
| `PARTICIPANT_NOT_FOUND` | `2` | Unknown participant, run, dependency, or inspection target |
| `MESSAGE_NOT_FOUND` | `2` | Unknown message id |
| `WORKTREE_UNAVAILABLE` | `2` | Not a git repo, missing `HEAD`/ref/worktree, git timeout/output cap, or disabled port |
