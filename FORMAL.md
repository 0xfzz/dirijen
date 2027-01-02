# Formal verification (TLA-ts)

This repository checks selected stateful and security-sensitive logic with [TLA-ts](https://tla-ts.com/) (pinned `tla-ts@0.0.37`). The workflow follows the official docs ([llms.txt](https://tla-ts.com/llms.txt), [coding agents](https://tla-ts.com/docs/coding-agents.md), [separate models](https://tla-ts.com/docs/separate-models.md), [types and bounds](https://tla-ts.com/docs/types-and-bounds.md), [invariants and checks](https://tla-ts.com/docs/invariants.md), [limits](https://tla-ts.com/docs/limits.md), [CLI](https://tla-ts.com/docs/cli.md), [continuous integration](https://tla-ts.com/docs/continuous-integration.md)) and the t3code community pattern ([aidenybai/t3code#1](https://github.com/aidenybai/t3code/pull/1)).

## Run

TLA-ts runs its TypeScript checker on Node 26, so Node 26 must be on `PATH` when checking models. The root `tla-ts` devDependency provides the `tla` binary; each package whose models import `TLA` declares it too.

```bash
bun install
bun run formal:affected   # the models your changes can touch
bun run formal            # every model
```

One model manually, with the same flags the runner uses:

```bash
node_modules/.bin/tla packages/runtime/formal/policy.tla.ts -noGenerateSpecTE -strictThrows -frame
```

`-noGenerateSpecTE` prevents a failing run from writing `Program_TTrace_*` and `.bin` files into the workspace. `-strictThrows` makes every thrown value fail the run (status 14), instead of only engine `TypeError`/`RangeError`/`ReferenceError` failures. `-frame` prints the generated `Frame` module and config so the model's variables, actions, and checked properties can be inspected. Add `-checkDeadlock` only when a state with no enabled action is a bug in that model; TLA-ts does not report TypeScript deadlocks without it (status 11). A failing invariant exits 12, a failed temporal/action property 13, and printed traces map actions to the model's exported functions and state values; parse errors or unsupported constructs fail with nonzero status instead of a pass.

`bun run formal` runs `scripts/run-formal.ts`:

- Discovery covers every `packages/*/formal/*.tla.ts` and `plugins/*/formal/*.tla.ts` model (currently **329 models**, one of them under `plugins/*/formal`). Each model gets its own TLA-ts process; this also avoids a cross-file stale-invariant bug seen in TLA-ts 0.0.23. Optional file/directory arguments run only those models, with unknown or outside-repo selections rejected; no arguments preserves the complete-discovery contract.
- Every attempt gets a fresh `TLA_TS_UNIT_DIR`. TLA-ts's shared unit cache can go stale after interrupted or concurrent runs, causing a misleading `TlaError: A state refers to an object of another kind than it holds there` or non-boolean invariant results (tla-ts issues #2411 and #2431).
- Every run passes `-noGenerateSpecTE`, `-strictThrows`, and `-frame`.
- Each model ends in one verdict: **holds**, **violated** (a rule is broken), **invalid** (it could not be checked as written), or **inconclusive** (it ran out of time or memory, with the reason). Inconclusive is never a pass.
- The runner fails a model on a nonzero exit, on TLA-ts's skipped-export notices (`tla-ts calls no ...`, `tla-ts renders no ...`, or `tla-ts checks N of the M functions ...`), on narrowed-bound notices (lines such as `tla-ts calls run with callbacks as tables of their first argument; arrays up to length 2` or `tla-ts calls ... with ...`), or on invalid frame structure: no state variables in `VARIABLES`, `Next` with no action, or no exported invariant/property/check. TLA-ts prints skipped/narrowed notices and still exits 0, so a pass without these checks would silently cover less.
- Models run in a bounded pool (at most 2 model processes by default, scaled down by core count; set `DIRIJEN_FORMAL_JOBS=N` to override, `DIRIJEN_FORMAL_WORKERS=N` to pass `-workers N`, and `DIRIJEN_FORMAL_SHARD=i/total` to split models round-robin across parallel CI jobs). One model may run for 600 s (`--timeout=<seconds>` or `DIRIJEN_FORMAL_TIMEOUT_SECONDS`); `DIRIJEN_FORMAL_BUDGET_SECONDS` bounds a whole run and lists what it did not reach. TLA-ts can auto-select multiple TLC workers for larger generated programs; a few object-state models pin `-workers 1`, and any other model that hits the parallel-worker `TlaError` is retried once with one worker. Use explicit file/directory selectors for bounded groups, and report completed versus resource-limited models separately. Models whose generated spec exceeds TLA-ts's default heap-derived program-size limit (e.g. two coordination models that import Effect) are retried once with `--max-old-space-size=4096`.

### When models run

| Where | Which models | Fails on |
|---|---|---|
| `bun run formal:affected`, and CI on a push or pull request | affected ones since the last push where formal passed (or PR base), 120 s each; CI skips 0, shards >20 across up to 4 runners, stops each shard at 15 min | violated, invalid |
| `bun run formal` | all, or the paths you name | violated, invalid, inconclusive |
| `.github/workflows/nightly.yml` (nightly, or started by hand) | all, in 4 shards | violated, invalid, inconclusive |

A model is affected when the changes since the main branch (or `--since=<ref>`) touch a file it imports, directly or indirectly, a type it imports, or a source file its comments name. A change to the runner or to the `tla-ts` version affects every model.

### Hand-written models

A model that imports no production source is a copy, and would keep passing after the code changed. `scripts/check-formal-freshness.ts` (part of `bun run check`) records a fingerprint of each file such a model names in its comments, ignoring comments, types, and spacing. When one differs, `check` fails until someone compares the model with the code, updates it, and records the review with `--accept <model>`. The record shows that a review happened, not that it was right. A model that names a file that does not exist fails too.

## Model structure and best practices

Put model state in top-level `let` declarations in the model file so state is tracked and traces name the variables (even when production code holds state). Export:

- **actions** that mutate that state and become branches of `Next`;
- **invariants**: zero-argument functions returning `true` in every state;
- **checks**: functions TLA-ts calls in every state that must not throw (they may return a non-boolean value or take parameters);
- **temporal properties** when a rule is about steps or fairness, not a one-state invariant: `import { TLA } from 'tla-ts'`, then `export const name = TLA.always((before) => …)` for a rule on every step (`before` is the state before it), or `TLA.eventually`, `TLA.leadsTo`, and `TLA.fair(action)`. See [temporal properties](https://tla-ts.com/docs/temporal-properties).

Prefer modeling the real production module directly: import the actual module in `[name].tla.ts`, expose bounded actions whose parameters are finite literal unions at the relevant boundary values, and assert an independent oracle invariant that computes the expected property separately from the implementation path under test. This is the t3code pattern: production module imported/bundled into the model, bounded action, independent invariant, explicit scope limits. When the production module cannot be loaded by TLA-ts's Node realm (for example it pulls `node:crypto`, `node:readline`, host filesystem I/O, or exceeds TLA-ts program limits), write a separate `MODELED` `[name].tla.ts` that mirrors the rules and cites the source functions; mark models `DIRECT`/`MODELED`/`MIXED` in the header and package README.

Bounds come from TypeScript types and cannot be changed by a CLI flag: literal unions are exact; `boolean` is `true`/`false`; `number` is `-3..3`; `string` is `""`/`"a"`/`"b"`; arrays have length up to 3; objects and tuples are Cartesian products. Put boundary values (such as `0 | 5 | 100`) in literal unions when a bug lives outside the default bounds, and keep types narrow so the state space stays finite and small. An exported `async` function is one atomic action through every `await`; split it into one action per await boundary only where another action can interleave, as the separate-models guide describes.

Do not weaken an invariant, narrow a type, or add a constraint just to make a run pass. Correct the model only when the implementation or requirements justify it, and preserve the failing property. Fairness tags are only for scheduling guarantees the implementation/environment actually provides; `@constraint` limits search rather than asserting a property, so document what it leaves out. Keep the explored bounds and any dropped fields explicit.

Read the checker output before trusting a pass. Skipped exports (`tla-ts calls no ...`, `tla-ts checks N of the M functions ...`), narrowed-bound notes (`tla-ts calls ... with ...`), unsupported-operation warnings, and incomplete searches mean the run covered less than the whole model. This runner treats skipped exports and narrowed-bound notices as failures.

## Honest limits

A passing run means the exported invariants/properties held in the states TLA-ts explored within the model's finite bounds and under its constraints/fairness assumptions. It does **not** prove the whole package or repository:

- A bug that needs a value outside the bounds, an omitted action/input, or an unmodeled interleaving is not found.
- `DIRECT` models exercise production code only through the paths the model calls; `MODELED` models verify a mirror of the rules, not the production implementation. Neither is 100% module coverage.
- TLA-ts evaluates only the exported functions it can bound. The runner fails on skipped exports and narrowed bounds, but warnings and exclusions in each package's `formal/README.md` still define the scope of each claim.

Package `formal/README.md` files are the source of truth for individual models: state, actions, properties, bounds, exclusions, recorded results, and seeded-defect checks. For a model not yet individually summarized in its package README, the coverage note there lists it and the model file header is the description of record. Resolved production defects found by counterexamples are summarized below; they do not imply that every source module or behavior is modeled.

## Resolved production defects

- `runtime/policy.ts`: omitted/empty/wildcard command/path matchers could bypass `wildcardRefusal`, and shell grouping `( )`/`{ }` allowed dangerous commands (`policy.tla.ts`).
- `runtime/fsm.ts`: blocked sessions could settle to `idle` even though `blocked -> idle` was missing from `TRANSITIONS` (`fsm.tla.ts`).
- `runtime/recall/rank.ts`: `minScore` was not applied to the >20 keyword tail or native hits (`recall-rank.tla.ts`).
- `runtime/recall/abort.ts`: a pre-aborted signal abandoned the input promise without consuming its rejection, leaving an unhandled rejection when the input later failed (`recall-abort.tla.ts` via `-strictThrows`).
- `runtime/sessions/session/recovery.ts`: startup recovery rewrote running sessions and swept their highlight/open-tool state instead of skipping them (`recovery.tla.ts`).
- `runtime/sessions/session/turn-methods.ts`: queued prompts skipped empty/NUL/model/option validation before enqueueing (`session-turn-methods.tla.ts`).
- `runtime/sessions/session/turn.ts`: async model validation could allow two overlapping turns after `assertPromptable` passed before the await (`turn.tla.ts`).
- `runtime/sessions/session/queue.ts`: a rejected drained dispatch left remaining queued prompts stranded on an idle session (`queue.tla.ts`).
- `coordination/spawn-queue`/`participant-fsm`: `queued -> failed` transition missing for default dependency-failure promotion (`spawn-queue.tla.ts`).
- `coordination/workspace integrate`: check-then-act outside the per-root lock allowed duplicate integration marks/journal events (`workspace-integrate.tla.ts`).
- `coordination/recipes/{pair-review,workflow,council}.ts`: timeout/throw paths left active runs or spawned participants behind, a lookup rejection could skip remaining cleanup, and council accepted/re-prompted failed peers; shared failure cleanup now aborts/cancels non-terminal participants and closes recipe-owned runs (`recipes-*.tla.ts`).
- `web/server/routes/auth.ts`: logout CSRF verification could be bypassed via body token/cookie (`server-auth-crypto-routes.tla.ts`).
- `web/server/files/content-disposition.ts`: non-ASCII/control filename characters could produce invalid or header-unsafe values (`content-disposition.tla.ts`).
- `web/server/files/fs-safety.ts` and `files-policy.ts`: root `/` containment was wrong and regular-file reads could block on a FIFO; moved pure containment helpers and added `O_NONBLOCK` (`fs-safety.tla.ts`).
- `web/server/routes/session-files.ts`: response-construction failure did not run stream cleanup.
- `web/server/routes/events.ts` (`sse-coalescer`): immediate publish could bypass/flush order for a session's buffered frame when coalescing toggled, violating per-session order (`sse-coalescer.tla.ts`).
- `web/server/state/store.ts`: prompt-history search treated `%`, `_`, and `\` as LIKE wildcards; now escaped with `ESCAPE '\'`.
- `web/server/log-buffer.ts`: zero/negative/NaN limits were mishandled; invalid finite limits now fail closed (`log-buffer.tla.ts`).
- `web/server/state/pane-service.ts`: create/update/delete did not roll back state or auto-ID counter on persist failure, and could emit events for failed writes (`pane-service.tla.ts`).
- `web/client/panels/panel-pins.ts`: unknown panel IDs were accepted and non-positive/NaN limits could expose an overflow active panel (`panel-pins.tla.ts`).
- `web/client/thread/fold.ts`: seq-idempotence dropped a foreign server submission colliding with a synthetic `local_*` seq (`thread-fold-local-echo.tla.ts`).
- `web/client/coordination/store.ts`: rootless/mismatched-root plugin events and `headSeq` reset on root switch were mishandled.
- `web-sdk/shared/plugin-settings.ts`: non-object settings, invalid defaults, and prototype/own-key access were not rejected safely (`plugin-settings.tla.ts`).
- `web-sdk/plugins/lifecycle.ts`, `lifecycle-types.ts`, `server/hooks.ts`: non-atomic disable, `satisfiesApiVersion` semantics, and concurrent `next()` invocation in the hook pipeline (`plugin-lifecycle.tla.ts`, `server-hooks.tla.ts`).
- `harness-kit/transport/json-rpc-stdio.ts`: stdout EOF/child exit did not latch the transport, so a request arriving after EOF/exit stayed pending and `close()` could mask cleanup; it now latches ended, rejects late requests with exit info, and keeps close cleanup (`json-rpc-stdio.tla.ts`).
- `adapter-pi/src/pi-session.ts`: best-effort catalog requests swallowed a child exit during bootstrap (`catch(() => ({}))`) and returned a dead session handle; bootstrap now checks the exit/transport-open latch and fails/cleans up (`session-open.tla.ts`).
- `acp/src/transport/rpc.ts`: `rejectAll` on stdout EOF/exit did not latch closed, so requests issued after exit (for example a handshake racing an immediate child exit) could enter a pending map nobody would drain; it now rejects future requests (`rpc.tla.ts`).
- `adapter-pi/src/pi-sessions.ts`: `findPiSessionFile` promised a header-id fallback across folders but only matched filenames, so a session listed under its header id became unreadable when the filename suffix differed or the cwd moved; it now falls back to scanning session header ids (`sessions.tla.ts`).
- `adapter-pi/src/pi-mcp.ts`: `installPiMcpServer` serialized unsupported `sse` transport entries that Pi's own config validation rejects on read-back; installation now rejects `sse` before writing (`mcp.tla.ts`).
- `adapter-pi/src/pi-session.ts`: interrupting a turn with a running tool call left the old `send` iterator waiting on the session-wide event queue and its late `agent_settled` could complete the next prompt with no response (first follow-up silently cancelled, its events attributed to the third turn); each turn/shell now gets an isolated event channel, interrupt closes the old channel, stale aborted-turn frames are fenced until the next `agent_start`, and old generator cleanup cannot clear the newer channel (`session-turns.tla.ts`).
- `adapter-commandcode/src/commandcode-sessions.ts`: whitespace-only `session_info` names shadowed the first-user-prompt title fallback; blank names are now ignored (`sessions.tla.ts`).
- `acp/src/session.ts` + `acp/src/transport.ts`: `close()`/`runAcp` cleanup awaited background-close/cancel steps before stopping the child, so a rejected close/cancel could skip `child.stop()` and leak the ACP process tree; cleanup is now nested so child stop always runs (`session-controls.tla.ts`, `run.tla.ts`).
- `exec/src/adapters/common/validate.ts`: unreachable-rule error path used `rules[i + 1]` (off-by-one/inconsistent with the zero-based rule in the message); it now points at `rules[i]` (`validate.tla.ts`).
- `adapter-claude/src/claude-control-pure.ts`: question answers read inherited Object.prototype keys (`outcome.values[question.prompt]`) and could treat a prompt named `constructor` as an answer; answers now use own-property reads and defineProperty for prompt keys (`control.tla.ts`).
- `adapter-claude/src/claude-sessions.ts`: a transcript file literally named `.jsonl` produced an empty-native-id session entry; nameless transcript files are now skipped (`adapter.tla.ts`).
- `harness-kit/src/transport/json-rpc-stdio.ts`: a throwing `onMessage` consumer escaped the stdout reader fiber, ending the transport and rejecting every pending request; handler failures are now caught and logged so later frames/pending calls survive (`json-rpc-stdio.tla.ts` + lifecycle regression test).

- `runtime/sessions/session/mcp-surface.ts`: malformed URL userinfo could leak through sanitized status fallback; invalid URLs now strip credentials/query and drop scheme-only targets, and absolute command args are omitted from targets.
- `runtime/sessions/session/skill-preload.ts`: identical prompt text with changed live run context skipped recipe re-injection; per-session tracking now compares render digests directly and re-injects on context/version changes.
- `coordination/recipes/*` + `host.ts` + `watch.ts`: ask events now interrupt recipe waits deterministically, all recipe-owned runs propagate deadlines and close on every exit path, host startup uses atomic lockfile election with DC-8 precedence, and watch iterators auto-resubscribe with bounded backoff/reconciliation.

## What belongs in `formal/*.tla.ts`

Keep formal models focused on state machines, concurrent interleavings, queues, locks/leases,
protocol handshakes, rotation/recovery lifecycles, and security invariants. Do **not** add new
`formal/*.tla.ts` files for pure barrel/re-export identity checks, constant-default pinning, or
single-step case tables; put those in unit or `fast-check` property tests (`test/*.test.ts`).

## Model catalog

Counts below are derived from the current `packages/*/formal/*.tla.ts` and `plugins/*/formal/*.tla.ts` files (329 total); each name is the `<name>.tla.ts` stem, and `bun run check:docs` fails when a total, count or name drifts from the files.

- `packages/acp` (16): `contract`, `define`, `envelope`, `handshake`, `helpers`, `inbound`, `models`, `process`, `protocol`, `rpc`, `run`, `session`, `session-controls`, `turn`, `updates`, `wait-for-event`
- `packages/adapter-agy` (5): `adapter`, `history`, `protocol`, `rules`, `sessions`
- `packages/adapter-claude` (8): `adapter`, `control`, `mcp`, `rules`, `sessions`, `spec`, `tasks`, `transcript`
- `packages/adapter-codex` (13): `app-server`, `app-server-exit`, `app-server-session`, `collab-terminals`, `factory`, `history`, `mcp`, `rpc`, `rpc-client`, `rules`, `session-open`, `session-runtime`, `spec`
- `packages/adapter-commandcode` (7): `commands`, `models`, `rules`, `sessions`, `spec`, `subagents`, `tasks`
- `packages/adapter-opencode` (9): `acp-spec`, `commands`, `factory`, `history`, `mcp`, `rules`, `session`, `sessions`, `spec`
- `packages/adapter-pi` (14): `adapter`, `attachments`, `events`, `history`, `mcp`, `models`, `probe`, `rpc`, `run`, `session-exit`, `session-open`, `session-turns`, `sessions`, `ui`
- `packages/cli` (8): `agent-mcp-parity`, `args`, `dirijen-mcp`, `pkgcore-cli-agent-commands`, `pkgcore-cli-rules`, `recall-mcp`, `run-once`, `skills-resolution`
- `packages/coordination` (46): `attention-bridge`, `authority`, `authority-descendant`, `broker`, `broker-client`, `broker-params`, `budget-accounting`, `catalog`, `delegation`, `delivery`, `dispatch-participant`, `errors`, `events`, `host`, `host-descriptor`, `ids-address`, `journal-wait`, `mailbox`, `parent-wake`, `parent-wake-format`, `participant-fsm`, `participant-shared`, `recipe-guidance`, `recipes-cleanup`, `recipes-council`, `recipes-map-reduce`, `recipes-review`, `recipes-workflow`, `repo-lock`, `run-access`, `runs`, `seat`, `settlement`, `spawn-queue`, `state-store`, `store-catalog-runs`, `store-events`, `store-leases-workspaces`, `store-lifecycle`, `store-participants`, `store-rows`, `store-schema`, `store-tx`, `validation`, `watch-settle`, `workspace-integrate`
- `packages/exec` (13): `adapter-loader`, `compile-rules`, `contract`, `exec-adapter`, `exec-process`, `exec-session`, `exec-session-close`, `exec-session-open`, `launch`, `replay`, `run-exec`, `spawn-exec`, `validate`
- `packages/harness-kit` (7): `core-cli-runner`, `event-queue`, `history-page`, `json-rpc-stdio`, `pkgcore-harness-kit-rules`, `probe`, `stdio-process`
- `packages/platform` (12): `atomic-write`, `json-file`, `lock-registry`, `module-loader`, `pkgcore-platform-ctx`, `pkgcore-platform-fs`, `pkgcore-platform-git-sql`, `pkgcore-platform-spawn`, `pkgcore-platform-workspace`, `process-ledger`, `sql`, `state-database`
- `packages/plugin-annotation` (2): `history`, `reference`
- `packages/protocol` (3): `pkgcore-protocol-contract`, `prompt-block`, `state`
- `packages/runtime` (62): `attention`, `attention-deadline`, `bus`, `delta-compaction`, `dynamic-recipe-skill`, `facade`, `fsm`, `guards`, `handles`, `lifecycle`, `lock`, `models`, `policy`, `projection-cache`, `queue`, `recall`, `recall-abort`, `recall-context`, `recall-digest`, `recall-gather`, `recall-helpers`, `recall-query`, `recall-rank`, `recall-runtime`, `recovery`, `redact`, `reducer`, `registry`, `ring-buffer`, `runtime-composition`, `session-config`, `session-contracts`, `session-facade-helpers`, `session-factory`, `session-filter`, `session-harness-methods`, `session-mcp`, `session-mcp-surface`, `session-native-loader`, `session-skill-preload`, `session-snapshot`, `session-turn-methods`, `store-attention`, `store-coalesce`, `store-coalesce-retry`, `store-delta`, `store-lifecycle`, `store-migrate`, `store-rows`, `store-schema`, `store-search`, `store-search-query`, `store-validators`, `transcript`, `transcript-cleanup`, `transcript-compaction`, `turn`, `turn-consume`, `views`, `views-compiler`, `views-lower`, `views-pointer`
- `packages/web` (76): `attachment-correlator`, `auth-prune`, `auth-rotation`, `auth-store`, `client-a-attention`, `client-a-composer`, `client-a-coordination-activity`, `client-a-coordination-misc`, `client-a-fold-events`, `client-a-inbox`, `client-a-panels`, `client-a-sidebar`, `client-a-thread-logic`, `client-a-thread-panes`, `client-a-transcript`, `client-b-client-lib`, `client-b-client-stores`, `client-b-context-quota`, `client-b-file-previewers`, `client-b-mention-queue`, `client-b-participant-hover`, `client-b-router`, `client-b-shell-signals`, `client-b-theme-pwa-settings`, `completion-logic`, `content-disposition`, `coordination-store`, `dirijen-tool-bridge`, `event-hub`, `events-stream`, `files-policy`, `fs-safety`, `harness-manager`, `legacy-builtin-cleanup`, `log-buffer`, `offline-cache`, `pane-service`, `panel-pins`, `plugin-discovery`, `plugin-host-ports`, `plugin-sdk-resolver`, `rate-limiter`, `rate-limiter-inflight`, `server-attachments`, `server-auth-crypto-routes`, `server-auth-http`, `server-buses`, `server-caches`, `server-client-state`, `server-env`, `server-files-service`, `server-git`, `server-harness-discovery`, `server-harness-errors`, `server-harness-manager`, `server-host-resources`, `server-managed-storage`, `server-plugin-lifecycle`, `server-policy-hooks`, `server-routes-prompt`, `server-routes-session`, `server-transcript-builtin`, `server-wire-static`, `server-workspace-service`, `session-history-sync`, `sessions-store`, `sse-coalescer`, `state-import`, `state-schemas`, `state-store`, `thread-fold`, `thread-fold-local-echo`, `thread-history`, `transcript-scroll`, `transcript-segments`, `virtual-transcript`
- `packages/web-sdk` (27): `agent-tool-registry`, `command-bus`, `extension-registry`, `lifecycle-guards`, `manifest-validation`, `observable-store`, `plugin-auto-grant`, `plugin-lifecycle`, `plugin-manager`, `plugin-resolver`, `plugin-safemode`, `plugin-settings`, `plugin-storage-cache`, `plugin-trust`, `scope-tree`, `sdk-core-client-api`, `sdk-core-context`, `sdk-core-extension-points`, `sdk-core-file-contracts`, `sdk-core-http`, `sdk-core-plugin-registries`, `sdk-core-prompt-contracts`, `sdk-core-react-context`, `sdk-core-shared-manifest`, `sdk-core-wire`, `server-hooks`, `ui-runtime-registry`
- `plugins/pull-request` (1): `confirmation`

## Violation workflow

For each counterexample: capture the command, failing property export, bounds, numbered state trace mapped to source actions/values, and whether the cause is a production defect, an inaccurate model, or an unsupported assumption. Fix production code only after approval, add a regression test for the trace, and rerun the affected model plus `bun run verify`; update a model only when the implementation/requirements justify it, preserving the failing property. See `Resolved production defects` above for production fixes; package READMEs record model-specific bounds and model-only corrections.
