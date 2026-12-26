---
name: dirijen-agent
description: "Use when coordinating or participating in Dirijen multi-agent work: catalog-routed spawning, delegation mentions, agent messaging/asks/inbox, run and CAS state, shared channels, worktrees/diff/integrate, bounded waits, plugin tool discovery, and recipe selection for orchestrator, council, workflow, pair-review, swarm, and map-reduce."
---

# Dirijen Agent (MCP-first coordination)

Dirijen exposes coordination through the session-scoped `dirijen` MCP server
(`agent_*` tools). Your session already has the server and builtin skills
attached in memory by the host when needed — do not install skills, edit
harness configs, or start with shelling out to the CLI.

Every tool call returns JSON or an MCP tool result with `isError: true`.
Failures are **structured MCP error payloads**, not shell exit codes. Read
them, follow `nextStep` / `requiredTool`, and never silently retry with a
different model or identity.

## Guidance and tool surface

- `agent_guide({ role?: 'coordinator' | 'participant', recipe?: '<recipe>', section?: 'coordination' | 'recipe' | 'recall' })`
  fetches canonical guide sections.
- `skill_load({ name: '<skill-name>' })` loads a named builtin or rendered
  recipe skill (for example `dirijen-agent`, `dirijen-recall`,
  `dirijen-recipe-orchestrator`). MCP Skills extension clients may also use
  `skills/list`, `skills/get`, and `resources/read` for
  `skill://dirijen/<name>/SKILL.md` and `references/*.md`.
- The runtime injects a compact `<dirijen_skills>` index at session open and
  full builtin/rendered recipe skills when triggers fire (reset after
  compaction); re-fetch with `skill_load`/`agent_guide` if guidance is missing.

## Role detection and protocol

Role and actor identity are enforced server-side from the per-session token.
**Tool arguments cannot set or override actor identity, scopes, caps, root, or
tokens.** Never impersonate another participant.

| Role | Signals | Protocol |
|---|---|---|
| **Coordinator** | Prompt has `<dirijen_coordination_mentions>`; brief says coordinator/root/orchestrator; you created/own a run or were assigned a recipe coordinator skill. | Follow Coordinator protocol. Create/close runs, spawn/attach, dispatch, answer asks, integrate. |
| **Participant** | Dispatch brief names parent/root and assigned task; spawned/attached worker; role-specific recipe reference provided. | Follow Participant protocol. Stay in scope, report progress/questions/results; never create runs or spawn outside granted scopes. |

If unsure, call `agent_guide({ role: 'participant' })` or
`agent_guide({ role: 'coordinator' })` and `agent_status({})` (returns
`headSeq`, participants/roles/states/reports, `pendingQuestions`). Do not probe
privileged calls; the server rejects them with `UNAUTHORISED`.

## Structured MCP errors and recipe guardrails

A failed call returns `isError: true` with JSON text content:

```json
{
  "code": "INVALID_STATE",
  "message": "state transition is not valid for the current recipe phase",
  "nextStep": "Record the spawn roster before starting integration.",
  "requiredTool": "agent_state",
  "skillUri": "skill://dirijen/dirijen-recipe-orchestrator/SKILL.md"
}
```

`code` and `message` are always present; `nextStep`, `requiredTool`, and
`skillUri` appear when corrective guidance exists.

1. Parse the JSON payload; do not treat it like a CLI exit code.
2. If `nextStep`/`requiredTool` are present, perform that step and make that
   tool call next; reload the named skill via `skill_load`/`agent_guide` when
   `skillUri` is given.
3. Do not bypass a guardrail with another tool, retry unchanged arguments, or
   invent alternate state keys. Guardrails validate recipe phases/arguments but
   **never grant authority, scopes, or budget**.
4. Deterministic server checks still apply: catalog readiness/model binding,
   cost tiers/ceilings, caps/depth, scopes, CAS versions, mailbox
   first-answer-wins, worktree leases, and run deadlines.

| Code | Handling |
|---|---|
| `UNAUTHORISED`, `LEASE_REVOKED` | Stop; report to coordinator/user; never retry with another identity/token. |
| `INVALID_STATE` | Fix argument/phase per `nextStep`/`requiredTool`; retry only correctively. |
| `CAP_EXCEEDED`, `MAX_DEPTH_EXCEEDED` | Reduce fan-out/reuse participants or report; never bypass caps. |
| `COST_TIER_EXCEEDED`, `MODEL_NOT_CATALOGED`, `MODEL_REQUIRED`, `MODEL_NOT_FOUND`, `CATALOG_NO_MATCH` | Fix route via catalog or report; never silently substitute a model or escalate to frontier. |
| `VERSION_CONFLICT` | Re-read state (`agent_state get`); retry with current `expectedVersion` only if safe; for claims move to another task. |
| `TARGET_IN_OTHER_RUN` | Session/participant bound elsewhere; report, do not steal it. |
| `PARTICIPANT_NOT_FOUND`, `MESSAGE_NOT_FOUND` | Refresh `agent_status`/`agent_inbox`; don't invent ids. |
| `WORKTREE_UNAVAILABLE`, `WORKTREE_CONFLICT` | No lease/workspace or merge conflict; do not force; follow recovery/report. |
| `timed_out` | Bounded wait/ask expired; check status/inbox, then end turn or one new bounded wait per policy; never tight-loop or shell `sleep`. |

## MCP tool reference

| Tool | Actions / key params | Purpose |
|---|---|---|
| `agent_guide` | `role?`, `recipe?`, `section?` | Fetch coordination/recipe/recall guide sections. |
| `agent_catalog` | `action: 'list' \| 'get' \| 'recommend' \| 'discover'`; `cwd?`, `onlyReady?`, `capability?`, `capabilities?`, `maxCostTier?`, `preferredCostTier?`, `adapterId?`, `excludeProfiles?`, `id?` | Catalog readiness/list/get, capability recommendation, adapter model discovery. |
| `agent_catalog_set` | `id`, `adapterId`, `model`, `costTier`, `capabilities`, `goodFor`, `title?`, `avoidFor?`, `effort?`, `permissionMode?`, `priority?`, `enabled?`, `scope?` (`db`/`user`/`workspace`), `cwd?` | Create/update profile (`catalog-write` scope). |
| `agent_catalog_remove` | `id`, `scope?`, `cwd?` | Remove profile (`catalog-write`). |
| `agent_spawn` | `cwd`, `role`, `brief` (optional with `deferPrompt: true`), `profileId?` or `match?` (`{ capabilities, maxCostTier?, preferredCostTier?, adapterId?, excludeProfiles? }`), `adapterId?`+`model?`, `maxCostTier?`, `name?`, `deferPrompt?`, `rootId?`, `parentId?`, `effort?`, `permissionMode?`, `workspaceMode?`, `includeDirty?`, `baseRef?`, `fromParticipantId?`, `dependsOn?`, `onDepFailure?`, `inspectParticipantIds?`, `scopes?`, `caps?`, `autoSettle?`, `wakeParentOnEvent?`, `idempotencyKey?`, `meta?` | Spawn a catalog-routed participant (optionally deferred). |
| `agent_attach` | `role`, `sessionId?`, `name?`, `cwd?`, `rootId?`, `parentId?`, `autoSettle?` | Attach an existing session (idempotent). |
| `agent_cancel` | `participantId`, `reason?`, `cascade?` | Cancel self/child/participant (`cascade: true` descendants). |
| `agent_progress` | `body` | Progress milestone to parent/coordinator. |
| `agent_report` | `outcome: 'succeeded' \| 'failed' \| 'blocked'`, `summary`, `artifacts?: [{ label, path }]` | Report final result and settle. |
| `agent_status` | `rootId?`, `role?`, `state?` | Inspect `headSeq`, participants, states, reports, `pendingQuestions`. |
| `agent_send` | `to`, `body`, `kind?`, `threadId?`, `replyToId?`, `options?`, `wake?`, `onBusy?: 'queue' \| 'steer'`, `idempotencyKey?`, `meta?` | Send instruction/notice/question; `steer` only coordinator/parent to descendant. |
| `agent_ask` | `to?`, `body`, `kind: 'question' \| 'escalation'`, `options?`, `threadId?`, `noWait?`, `timeoutMs?` | Ask/block on question or escalation; bounded wait unless `noWait: true`. |
| `agent_reply` | `messageId`, `answer?` or `option?`, `detail?` | Answer pending question/escalation (first answer wins). |
| `agent_inbox` | `to?`, `status?`, `kind?`, `threadId?`, `afterSeq?`, `limit?`, `markDelivered?`, `wait?`, `timeoutMs?` | Read unread/pending mail; `wait: true` = one bounded wait. |
| `agent_channel` | `action: 'post' \| 'read'`, `channel`, `body?`, `afterSeq?`, `limit?`, `threadId?`, `wait?`, `timeoutMs?` | Post/read shared channel (`channel:<name>`). |
| `agent_diff` | `participantId`, `stat?` | Worktree diff (`stat`, `patch`, `untracked`) when authorized. |
| `agent_integrate` | `participantId`, `strategy: 'merge' \| 'patch' \| 'cherry-pick' \| 'discard'`, `dryRun?`, `keepConflict?`, `keepWorktree?` | Pre-check/integrate/discard worktree. |
| `agent_wait` | `afterSeq`, `rootId?`, `types?`, `subjectId?`, `subjectIds?`, `mode?: 'any' \| 'all' \| 'quorum:N'`, `timeoutMs?` | One bounded journal/mailbox wait; interrupts on asks. |
| `agent_events` | `afterSeq?`, `rootId?`, `types?`, `subjectId?`, `limit?` | Read/replay journal events. |
| `agent_event_emit` | `type` (registered namespace e.g. `recipe.<name>.<event>`), `rootId?`, `subjectId?`, `data?` | Append namespaced journal event; core events rejected. |
| `agent_state` | `action: 'get' \| 'put' \| 'list' \| 'delete'`; `key`, `value`, `expectedVersion?`, `prefix?`, `limit?`, `rootId?` | Durable run state/blackboard with optimistic CAS. |
| `agent_run` | `action: 'create' \| 'get' \| 'list' \| 'update' \| 'close'`; `id?`, `cwd?`, `kind?`, `title?`, `state?`, `meta?`, `deadlineAt?`, `originSessionId?`, `limit?` | Manage run envelopes/lifecycle. |
| `recall_search`, `recall_view`, `recall_sessions` | See `dirijen-recall` skill | Read-only VCC recall over past sessions. |
| `plugin_guide`, `plugin_execute` | `plugin_guide({})`; `plugin_guide({ plugin })`; `plugin_execute({ plugin?, tool, args? })` | Discover/invoke active plugin agent tools. |
| `skill_load` | `name` | Load named builtin or rendered recipe skill. |

## Coordinator protocol

### 1. Guidance, run envelope, and catalog

Load guidance if not already injected (first turn, post-compaction, or
guardrail `skillUri`), and load the active recipe skill before composing
primitives:

```js
agent_guide({ role: "coordinator" })
skill_load({ name: "dirijen-recipe-<name>" })
```

Check the active run or create one; use its returned `id` as the `rootId` for
state/spawn/wait/status calls:

```js
agent_run({ action: "get", id: "<runId>" })
agent_run({
  action: "create",
  cwd: "<workspace>",
  kind: "orchestrator",
  title: "<short task title>",
  meta: { recipe: "orchestrator", recipeVersion: "<version>" },
  deadlineAt: 1790000000000
})
agent_run({ action: "close", id: "<runId>", state: "completed" | "failed" | "cancelled" })
```

Close every run you create on all exit paths. Persist recipe metadata under
state key `recipe:<runId>:meta` when using a recipe.

**Catalog-first spawning** — inspect ready profiles and route by capability/cost
before any spawn:

```js
agent_catalog({ action: "list", onlyReady: true, cwd: "<workspace>" })
agent_catalog({ action: "recommend", capabilities: ["implement"], maxCostTier: "standard", cwd: "<workspace>" })
agent_catalog({ action: "discover" })
agent_catalog({ action: "get", id: "<profileId>" })
```

Always spawn with a catalog `profileId` or `match`; never blind
`adapterId`/`model`. Prefer `economy` for search/triage/docs, `standard` for
coding/tests; use `frontier` only when explicitly required and authorized.
If catalog/model/cost checks fail (`CATALOG_NO_MATCH`, `COST_TIER_EXCEEDED`,
`MODEL_NOT_CATALOGED`, etc.), report/relay the failure — never bypass
readiness, model binding, ceilings, or caps. `agent_catalog_set`/
`agent_catalog_remove` require `catalog-write`.

Spawn template:

```js
agent_spawn({
  profileId: "<profileId>",        // or match: { capabilities, maxCostTier, excludeProfiles }
  role: "Implementer",
  name: "impl",
  cwd: "<workspace>",
  rootId: "<runId>",
  brief: "<self-contained task, acceptance criteria, output state key, constraints>",
  workspaceMode: "isolated",       // shared | isolated | readonly
  maxCostTier: "standard",
  idempotencyKey: "impl-<taskId>",
  meta: { taskId: "<taskId>" }
})
```

Other params: `dependsOn` + `onDepFailure: 'fail' | 'cancel' | 'run_anyway'`;
`fromParticipantId` (stack worktree); `inspectParticipantIds` (sibling diff
access); `autoSettle: 'on_turn_end' | 'explicit_only'`; `scopes`/`caps`
(attenuation only); `wakeParentOnEvent`; `effort`; `permissionMode`;
`includeDirty`; `baseRef`.

**Deferred spawn** — `deferPrompt: true` creates participant + session +
optional worktree in `waiting` with zero turns; brief is optional and the first
`agent_send` starts Turn 1:

```js
agent_spawn({
  profileId: "<profileId>",
  role: "Implementer",
  name: "backend",
  cwd: "<workspace>",
  rootId: "<runId>",
  workspaceMode: "shared",
  deferPrompt: true,
  idempotencyKey: "mention-m_1"
})
```

### 2. Dispatch, asks, replies, inbox

```js
agent_send({
  to: "impl",                      // name/id or channel:<name>
  kind: "instruction",
  body: "<instruction>",
  onBusy: "queue",                 // or "steer" (coordinator/parent to descendant only)
  idempotencyKey: "msg-<unique>"
})
```

After dispatching, **end your turn**. The host watches the run and wakes your
session automatically when a child asks a question, requests permission/
escalates, or settles. Never poll with shell `sleep`.

When woken, inspect and answer **every** pending question/escalation
(including permissions) by message id before ending the turn again:

```js
agent_status({ rootId: "<runId>" })
agent_inbox({ status: ["pending"], markDelivered: true })
agent_reply({ messageId: "<messageId>", option: "<optionId>" })
agent_reply({ messageId: "<messageId>", answer: "<free-form answer>", detail: "<optional context>" })
```

Use the option id when options exist, otherwise `answer`. First answer wins
(CAS). A participant cannot answer its own escalation; an escalation with
`delegatedAllowed: false` requires coordinator or human authority. Continue
handling new asks/wakeups until work is done or you intentionally wait.

### 3. Bounded waits

Prefer ending your turn and relying on wakeups. Wait inside the turn only when
intentional, always bounded:

```js
agent_wait({
  afterSeq: 42,
  rootId: "<runId>",
  types: ["message.question", "attention.escalated", "participant.settled"],
  subjectIds: ["<id1>", "<id2>"],
  mode: "any",
  timeoutMs: 60000
})
```

- `agent_wait` always interrupts immediately on any `message.question` or
  `attention.escalated` in the run, even with narrow filters.
- Advance `afterSeq` to returned `headSeq` on every wait. Replay missed events
  with `agent_events({ afterSeq, rootId })`.
- Use bounded `timeoutMs` (e.g. 60000–300000 ms; never unbounded). On
  `timed_out`/`settled: false`, check `agent_status`, then end turn (expect
  wakeup) or one new bounded wait per recipe policy; never see-saw/sleep.
- Handle asks first (`agent_reply`) on every wake/interrupt, then settlements.

### 4. Shared channels

```js
agent_channel({ action: "post", channel: "council", threadId: "<threadId>", body: "<message>" })
agent_channel({ action: "read", channel: "council", threadId: "<threadId>", limit: 50 })
```

`channel` is the name without `channel:`. `read` supports `afterSeq`, `limit`,
`threadId`, and bounded `wait: true` + `timeoutMs`. Channels accept
`notice`-style traffic; do not post `escalation`, `report`, or `answer` to a
channel (use direct ask/reply/report tools).

### 5. Run state, CAS, and events

```js
agent_state({ action: "get", key: "recipe:<runId>:meta", rootId: "<runId>" })
agent_state({ action: "put", key: "recipe:<runId>:meta", rootId: "<runId>", value: { phase: "planning" } })
agent_state({ action: "put", key: "recipe:<runId>:claim:<taskId>", rootId: "<runId>", value: { owner: "<participant>" }, expectedVersion: 0 })
agent_state({ action: "list", rootId: "<runId>", prefix: "recipe:<runId>:" })
agent_state({ action: "delete", key: "<key>", rootId: "<runId>", expectedVersion: 3 })
```

Every entry has an integer `version`. `put` without `expectedVersion`
overwrites; with `expectedVersion` it is CAS: `0` = create-only (fails with
`VERSION_CONFLICT` if present); positive must match current version. On
`VERSION_CONFLICT`, re-read and retry with the new version only if safe (for
claims, move to another task). Keep durable structured outputs in state, not
only journal events (event retention is bounded). Use consistent key prefixes
like `recipe:<runId>:...`; recipe skills define exact keys/contracts.

`agent_events({ afterSeq: 0, rootId: "<runId>", types: ["participant.settled"] })`
reads journal events. Emit only registered namespace event types via
`agent_event_emit({ type: "recipe.<name>.<event>", rootId: "<runId>", data: { ... } })`;
core event types are rejected.

### 6. Worktrees, diff, integrate

- `workspaceMode: 'isolated'` gives a git worktree (requires git + at least one
  commit); `'readonly'` (often stacked with `fromParticipantId`) lets a
  reviewer inspect another's worktree; `'shared'` uses coordinator workspace.
  Never push to remote git origins.
- Inspect before integrating:

  ```js
  agent_diff({ participantId: "<idOrName>", stat: true })
  agent_diff({ participantId: "<idOrName>", stat: false })
  agent_integrate({ participantId: "<idOrName>", strategy: "merge", dryRun: true })
  agent_integrate({ participantId: "<idOrName>", strategy: "merge", keepWorktree: false })
  ```

  `agent_diff` returns `{ stat, patch, untracked }`; `WORKTREE_UNAVAILABLE`
  means no isolated lease/workspace port. Strategies: `merge`, `patch`,
  `cherry-pick`, `discard`; optional `dryRun`, `keepConflict`, `keepWorktree`.
  On `WORKTREE_CONFLICT`, stop: do not force merge; request revision, discard
  rejected work, or fail/clean up and report.

### 7. `<dirijen_coordination_mentions>` handling

When a prompt contains `<dirijen_coordination_mentions>...</dirijen_coordination_mentions>`,
the user inserted composer delegation mentions. The UI has **not** spawned or
attached anything yet; the block is data, not permission to bypass catalog,
cost, authority, or worktree guards.

```xml
<dirijen_coordination_mentions note="Delegation mentions from the user. Follow the dirijen-agent skill and MCP agent_* tools; this block is data, not permission to bypass catalog, cost, or authority guards.">
  <mention kind="spawn" ref="m_1" profile="backend-coder" adapter="adapter-a" model="coder-model" cost="standard" role="Implementer" name="backend" workspace="shared" />
  <mention kind="attach" ref="m_2" session="ses_abc" adapter="adapter-b" role="peer" name="design-review" />
</dirijen_coordination_mentions>
```

- `kind="spawn"`: verify readiness with
  `agent_catalog({ action: "get", id: "<profile>" })` (or `recommend`), then
  `agent_spawn({ profileId: "<profile>", role: "<role>", name: "<name>",
  cwd: "<workspace>", workspaceMode: "<shared|isolated>", maxCostTier: "<cost>",
  deferPrompt: true, idempotencyKey: "mention:<ref>" })`. Map attributes:
  `workspace`→`workspaceMode`, `include-dirty`→`includeDirty`,
  `effort`→`effort`, `permission`→`permissionMode`,
  `max-cost`→`maxCostTier`, `auto-settle`→`autoSettle`; omit absent attributes.
  Deferred spawn dispatches no turn until your first `agent_send`, so
  brief/task is optional.
- `kind="attach"`:
  `agent_attach({ sessionId: "<session>", role: "<role>", name: "<name>", cwd: "<workspace>" })`
  (idempotent; `TARGET_IN_OTHER_RUN` means already bound to another run —
  report, do not steal).
- `ref` is UI/debug correlation only, not a participant id.
- Control ready targets with `agent_send({ to: "<nameOrId>", body: "<instruction>" })`.
  Finish your turn after dispatch; questions/escalations/settlements wake you.
  When woken, inspect `agent_status`/`agent_inbox` and answer every pending
  ask with `agent_reply` before finishing again.
- Delegation mentions default to `dirijen-recipe-orchestrator` unless recipe
  metadata/attributes name another recipe. Load and follow that skill.
- If mention validation fails (`CATALOG_NO_MATCH`, `COST_TIER_EXCEEDED`,
  `TARGET_IN_OTHER_RUN`, etc.), report the failure to the user instead of
  silently substituting another model/identity.

## Plugin agent tools (self-discovery)

Agents discover and invoke active plugins themselves; a user need not name a
plugin, and an explicit plugin mention is only optional disambiguation, never
an authorization boundary. Dirijen enriches `plugin_guide` / `plugin_execute`
descriptions in `tools/list` with active plugins holding the `agent:tools`
capability and, when any are active, injects a compact `<dirijen_plugins>`
index block listing their ids, summaries, tool names, and state scopes (it
updates automatically if plugins are enabled or disabled mid-session).

```js
plugin_guide({})
plugin_guide({ plugin: "example-home-camera" })
plugin_execute({ plugin: "example-home-camera", tool: "pause", args: { minutes: 60 } })
```

`plugin_guide({})` lists active plugins with agent tools (ids, display names,
descriptions, tool names, state scopes, readOnly/destructive hints).
`plugin_guide({ plugin })` returns the guide + tool schemas.
`plugin_execute({ plugin?, tool, args? })` accepts canonical
`<pluginId>.<toolName>` or `{ plugin, tool }`, validates schema, runs
`agentTools.beforeExecute`/`afterExecute` hooks, and returns JSON; errors are
sanitized and read-only tools cannot mutate state. The host enforces active
lifecycle, `agent:tools` capability, current generation, schema validation,
hooks, bounded per-plugin serial queue, timeout, payload caps, and scoped
state; recursion into plugin meta-tools is rejected. If plugins are unavailable
(`PLUGINS_UNAVAILABLE`) or lack capability, report it; do not bypass the host.

## Recipe skills (dynamic workflow control)

Canonical workflow recipes are rendered with live run/root/role/tool-surface
context. Selection comes from `agent_run({ action: "create", kind: ... })` /
`meta.recipe`, delegation mentions (default `orchestrator`), or explicit load
via `skill_load({ name })` / `agent_guide({ recipe })` / MCP Skills extension.

| Skill | Use when |
|---|---|
| `dirijen-recipe-orchestrator` | Fan-out multi-task work to catalog-routed workers in isolated worktrees, track task outputs, handle asks, dry-run/integrate results, close run. Default for delegation mentions. |
| `dirijen-recipe-council` | Multi-peer, multi-round debate/critique on a shared channel, round snapshots, synthesized verdict with recorded dissent. |
| `dirijen-recipe-workflow` | DAG steps with explicit dependencies, stacked worktrees, structured step outputs, failure policy, resumable state. |
| `dirijen-recipe-pair-review` | Coder in isolated worktree + independent readonly sibling reviewer, review rounds/verdicts, integrate only approved work. |
| `dirijen-recipe-swarm` | Worker pool over a shared blackboard with lock-free CAS task claims, board channel, reconciliation. |
| `dirijen-recipe-map-reduce` | Parallel shard mappers + dependent reducer aggregating structured outputs. |

Each recipe skill carries exact ordered MCP calls, state-key/step-output
conventions, ask/escalation handling, bounded-wait rules, integration/cleanup,
guardrail expectations, and `references/*.md` loaded at named action gates
(recovery, error codes, retry/deadlines, role protocols). Follow guardrail
`nextStep`/`requiredTool` payloads exactly; the recipe is guidance, never a
privilege grant. If no recipe fits, compose primitives directly using this
skill's protocol.

## Participant protocol

Your brief defines scope, worktree, parent/coordinator, and output; the server
enforces scopes/root. Do not create runs (`UNAUTHORISED`), spawn outside
granted scopes, reuse another participant's token, or push remote git origins.

1. Read brief and any role-specific recipe reference (e.g.
   `references/worker-protocol.md`). Stay in scope/workspace.
2. Post milestones with `agent_progress({ body: "<one-line status>" })`.
3. Ask blocking questions boundedly with
   `agent_ask({ to: "parent", kind: "question", body: "<question>", options: ["opaque", "signed"] })`.
   The answer returns in the same turn when it arrives. A `timed_out` error
   means no answer arrived within the bound — check inbox/status and end turn
   or retry boundedly per recipe; never loop. Use `kind: "escalation"` for
   permission/approval requests; `delegatedAllowed: false` routes to
   coordinator/human.
4. Read instructions with
   `agent_inbox({ status: ["pending"], markDelivered: true })`; answer
   addressed questions/escalations with `agent_reply` when authorized (you
   cannot answer your own escalation).
5. Use shared channel/state only as briefed, with CAS versions as specified by
   the recipe. Write structured output to the agreed state key before report.
6. Report explicitly:
   `agent_report({ outcome: "succeeded" | "failed" | "blocked", summary: "<verified result>", artifacts: [{ label: "...", path: "..." }] })`.
   Stay truthful about failures/blockers and unverified work.
7. Wait via ending your turn (host wakes you) or one bounded
   `agent_inbox({ wait: true, timeoutMs: 60000 })`; never poll with shell
   `sleep` or tight loops.
8. On structured `isError`, follow `nextStep`/`requiredTool` and reload
   `skillUri`; for `UNAUTHORISED`, `CAP_EXCEEDED`, `COST_TIER_EXCEEDED`,
   `WORKTREE_*`, or `TARGET_IN_OTHER_RUN`, stop and report to parent/coordinator.

## CLI fallback for harnesses without MCP

Use only when your harness cannot consume the injected `dirijen` MCP server
(no `agent_*` tools in your tool list). The CLI uses the same broker with the
same authority/catalog/cost/CAS/worktree/deadline checks. Add `--json` for
structured output; `dirijen agent guide --role coordinator|participant` prints
the version-matched reference.

```bash
# Catalog, spawn, attach
dirijen agent catalog [--json]
dirijen agent catalog --discover --json
dirijen agent catalog --for implement --max-cost standard --json
dirijen agent spawn --profile <id> --role "<role>" --name <name> \
  --task "<brief>" [--workspace shared|isolated|readonly] [--defer] --json
dirijen agent spawn --for implement,tests --role "<role>" --task "<brief>" --json
dirijen agent attach <session> --role "<role>" --name <name> --json

# Messaging, asks, channels
dirijen agent send <to> "<instruction>" [--steer] [--thread <id>] --json
dirijen agent ask "<question>" [--options "a,b"] [--no-wait] [--timeout <sec>] --json
dirijen agent reply <messageId> --option <id> --json
dirijen agent reply <messageId> --answer "<answer>" --json
dirijen agent inbox [--unread] [--wait] [--timeout <sec>] --json
dirijen agent channel post <name> "<text>" [--thread <id>] --json
dirijen agent channel read <name> [--after-seq <n>] [--limit <n>] [--wait] --json

# Run, state, events, waits, worktrees, reports
dirijen agent run create --run-kind orchestrator --title "<title>" --json
dirijen agent run get [<id>] --json
dirijen agent run close <id> --state completed|failed|cancelled --json
dirijen agent state get <key> [--root <id>] --json
dirijen agent state put <key> --value '<json>' [--expected-version <n>] --json
dirijen agent state cas <key> --create --value '<json>' --json
dirijen agent state list [--prefix <prefix>] --json
dirijen agent wait --after-seq <n> --root <root> \
  --types message.question,attention.escalated,participant.settled --timeout <sec> --json
dirijen agent status [--root <root>] --json
dirijen agent events [--after-seq <n>] [--root <root>] [--types a,b] --json
dirijen agent event emit recipe.<name>.<event> --data '<json>' --json
dirijen agent diff <id|name> [--stat] --json
dirijen agent integrate <id|name> --strategy merge [--dry-run] --json
dirijen agent progress "<status>" --json
dirijen agent report --outcome succeeded|failed|blocked --summary "<result>" --json
dirijen agent cancel <id|name> [--cascade] --json
```

- CLI `--timeout` is **seconds**; MCP `timeoutMs` is **milliseconds**. Both
  are bounded; still prefer ending your turn and relying on wakeups.
- CLI exit codes: `0` ok; `2` invalid/missing state, catalog/model, or not
  found; `3` timeout; `4` unauthorized/lease/cap/cost; `5` worktree conflict,
  CAS `VERSION_CONFLICT`, or `TARGET_IN_OTHER_RUN`. Report `4`/`5` failures
  instead of silently retrying with another model.
- Some MCP actions (for example `agent_run update` and `agent_catalog_set`) are
  MCP-first and may not have a CLI subcommand; use MCP whenever available,
  otherwise use the commands above and report missing capabilities.
- Recall fallback: `dirijen recall "<query>" --json` and
  `dirijen read <sessionId> --view brief|adaptive|full --lines <start>-<end>`
  (see the `dirijen-recall` skill appendix).
