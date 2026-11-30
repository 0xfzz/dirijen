# PRD normative extract — `@dirijen/web`

> **Historical research snapshot (pre-implementation):** This document captured the
> external PRD corpus and audited `sample-web-client/` before `@dirijen/web` was built
> and before the `@dirijen/exec` / `@dirijen/cli` extraction refactored `@dirijen/core`
> (removing `workspaces`, `export`, `seen`/`done`, `rename`, `archive`, `policy.load`,
> `statusOsc`, `resumeArgv`, and `WORKSPACE_NOT_FOUND` from core while moving UI state into
> `packages/web/src/server/client-state.ts`). For current shipped architecture, routes,
> and status, see [`../PLAN.md`](../PLAN.md) and [`../../README.md`](../../README.md).

Source: external `prds/` design corpus (kept outside this repository).
Package: `@dirijen/web` — a web chat UI + HTTP/SSE server that reuses `@dirijen/core`
in-process. Every claim is tagged with file + §. Quoted text is verbatim and normative;
commentary is marked *(note)*. Line numbers refer to the current file content and were
re-checked against the corpus (see `## Verification` at the end).

Package job, verbatim (`07-prd/05-scope.md:46` §5.2):

> A web app that **reuses** `@dirijen/core` in-process and puts a chat interface on it.

`05-scope.md:14` §5.1 lists what is **explicitly NOT in core** and therefore web's job:

> ❌ no HTTP server, no SSE, no routes, no static assets
> ❌ no browser code, no UI framework, no message rendering
> ❌ no network listeners of any kind — core is a library you `import`

---

## 1. REQUIREMENTS (FR-*)

Source: `07-prd/06-requirements.md`. Chapter preamble (`06-requirements.md:3`):

> Two things, one core. **FR-1 ... FR-9 are core capabilities** (the harness wrapper),
> reached through the library API (B). `@dirijen/web` re-exposes them over HTTP+SSE
> (C) and renders them. **FR-10 ... FR-13 are the boundary, UI and server
> requirements.**

> **The boundary rules (R1–R4).** `web` reuses core, never reimplements it. For
> every UI capability there MUST be a core public-API call that does the same
> thing. A requirement, not a guideline — this is what keeps the v2 orchestrator
> cheap (§9.3, ch. 7 §7.4). (`06-requirements.md:8`)

### Which FRs are core-only vs web-touching

| FR | Title | Line | Owner | Web touches it? |
|---|---|---|---|---|
| FR-1 | Discovery | 17 | core | yes — `GET /api/adapters`; new-session picker |
| FR-2 | Sessions | 30 | core | yes — `/api/sessions*`; sessions list |
| FR-3 | Run a turn | 57 | core | yes — `POST .../prompt`; composer |
| FR-4 | Events | 75 | core | yes — `GET /api/events` SSE; whole UI |
| FR-5 | Attention | 97 | core | yes — `/api/attention*`; approval cards + badge |
| FR-6 | Normalized event contract | 118 | **core-only** | rendering constraint |
| FR-7 | Compliance guard | 125 | **core-only** | a refusal must surface as an error, not a stack trace |
| FR-8 | Adapter loading | 134 | **core-only** | indirect, via FR-1 |
| FR-9 | Transcript & history | 146 | core | yes — "the thread" |
| FR-10 | Core↔web boundary | 192 | cross | yes — web's own rule set |
| FR-11 | Chat UI | 209 | **web** | yes |
| FR-12 | Status out (optional) | 240 | **core-only** | OSC 7501 emitter, no web route |
| FR-13 | Web server | 249 | **web** | yes |

### FR-1 Discovery (`:17`)

`core.adapters.list() → AdapterInfo[]`

> Per adapter: `installed`, resolved `binary`, `version`, `auth`
> (ok/missing/unknown), `capabilities`, and `authProfile` (incl. whether consumer
> OAuth is permitted for orchestrated use). (`:22`)

*Acceptance* (`:26`): "on a machine with all four installed, returns four entries with real
parsed versions; on a machine with none, returns four with `installed: false` and
a reason — never throws."

*(note)* "all four" = `claude`, `codex`, `agy`, `opencode` (the wrapper list); core itself
ships **no** adapters — `DirijenOptions` requires them to be passed in
(`packages/core/src/contract/api.ts`).

### FR-2 Sessions (`:30`)

```
core.sessions.create(init)      → Session
core.sessions.get(id)           → Session
core.sessions.list(filter?)     → Session[]
core.sessions.resume(id)        → Session
core.sessions.close(id)         → void
```
(`:32`–`:38`)

`Session` (`:42`–`:50`):
```ts
{
  id, agent, workspaceId, parentSessionId: string | null,   // lineage, day 1
  state: AgentState, transport: 'exec' | 'acp',
  cwd, model?, title?,
  nativeId?: string, resumeArgv?: string[],                 // resume
  createdAt, lastEventAt, turnCount
}
```

> Persisted at `$XDG_STATE_HOME/dirijen/sessions.json` — **no credentials, ever**.
> (`:52`)

*Acceptance* (`:54`): "the store round-trips; `resume(id)` continues the same native session
(the harness echoes prior context); `parentSessionId` is present and nullable."

*(note)* `close(id)` is listed here as its own call — relevant to the DELETE-vs-close
inconsistency in §7.5 (see §8.3 finding 2).

### FR-3 Run a turn (`:57`)

```
core.sessions.prompt(id, prompt) → Turn
core.sessions.interrupt(id)      → void
core.sessions.steer(id, text)    → void
core.runOnce({agent, prompt, ...}) → Result            (convenience, no session kept)
```
(`:59`–`:64`)

> `prompt` resolves with a `Turn` handle (`{ turnId, status }`) and does **not**
> block on completion — the caller observes the event stream. `runOnce` is the
> scripted path: create, prompt, wait for `turn.completed`, return
> `{sessionId, text, usage, stopReason, durationMs}`. (`:66`)

*Acceptance* (`:71`): "`runOnce` returns one result object; `prompt` returns immediately and
the completion arrives on the stream (never "resolve when done" — that would make
long turns untimeoutable)." ← **the normative kernel of the 202 behaviour** (see §2.2).

### FR-4 Events (`:75`)

```
core.events.subscribe(filter?) → AsyncIterable<DirijenEvent>
```
(`:77`)

> One global, filterable stream carrying both `AgentEvent`s and session/attention
> lifecycle events. Events are **sequenced** so a reconnecting client can backfill
> from a cursor. (`:81`)

```ts
type DirijenEvent =
  | { kind: 'session'; seq: number; sessionId: string; event: AgentEvent }
  | { kind: 'session.lifecycle'; seq: number; sessionId: string; state: AgentState }
  | { kind: 'attention'; seq: number; request: AttentionRequest }
  | { kind: 'attention.resolved'; seq: number; id: string; outcome: AttentionOutcome }
```
(`:85`–`:91`)

*Acceptance* (`:93`): "two subscribers with different filters each receive only their
matching events; a client reconnecting with `?since=<seq>` receives exactly the
missed events, in order, with no duplicates." ← **the normative reconnect/backfill rule.**

*(note — verified drift)* the shipped `DirijenEvent` is **not** this 4-arm `kind:` union.
Core defines `StreamItem` as a 2-arm union (`stream: 'agent' | 'runtime'`) and
`DirijenEvent = AgentEvent & { seq; at; sessionId; adapterId; parentSessionId; turnId? }`
(`packages/core/src/contract/events.ts:379`–`:415`). See §3.1 and §8.3 finding 5.

### FR-5 Attention (`:97`)

```
core.attention.list(filter?)              → AttentionRequest[]
core.attention.answer(id, req, outcome)   → Acceptance
core.policy.load(file) / core.policy.explain(intent) → Decision
```

> Seven kinds, ONE `AttentionRequest`, ONE `answer()` with 8 outcomes. `cancelled`
> MUST stay distinct from `rejected`. Answers are idempotent, generation-guarded,
> first-wins; **an agent can never answer its own request**. If
> `attention.structured === false`, the adapter MUST NOT emit an attention request
> and MUST resolve at launch (pre-authorise or deny). **It MUST NOT hang.**

*Acceptance* (`:113`): "(a) a real permission prompt is answerable and the turn then
finishes; (b) with no answerer + default policy the session **terminates**;
(c) a stale-generation answer is refused; (d) after a restart a pending request is
`expired`, never live."

### FR-6 Normalized event contract (`:118`, core-only)

> Adapters emit **only** the 13 frozen types + `AttentionRequest` (ch. 8 §8.3).
> Anything unmappable goes to `raw` — never dropped, never a crash.

*Acceptance* (`:123`): "a recorded fixture per adapter replays to identical normalized output."

### FR-7 Compliance guard (`:125`, core-only; web renders whatever the failure is)

> Before launch, the core checks `adapter.authProfile`:
> `agy` + `oauth-personal` + machine-generated prompt → **refuse** with the
> API-key/Vertex remediation. `claude` + product mode + `oauth-personal` → warn.

*Acceptance* (`:131`): "a refused launch returns a typed error (`AuthRefused`) with a
remediation string, and **no process is spawned**."

> ⚠ **Verified correction** (the prior draft hedged this as "likely gap"). The PRD names a
> typed error `AuthRefused`, and the traceability table (`:269`) demands **"4xx
> `AuthRefused`"** — but **no such type exists in core today**, and core explicitly does
> *not* enforce the guard:
>
> > `prohibited` means the harness forbids driving its consumer OAuth with a
> > machine-generated prompt. **Core records this and does not enforce it: the caller
> > decides how its prompts are generated.**
> > (`packages/core/src/contract/adapter.ts:85`–`:90`)
>
> The runtime error union `DirijenErrorCode` (`packages/core/src/core/errors.ts:15`–`:27`)
> has exactly 13 codes — `CONTRACT_MISMATCH · ADAPTER_NOT_FOUND · ADAPTER_INVALID ·
> SESSION_NOT_FOUND · WORKSPACE_NOT_FOUND · INVALID_STATE · POLICY_REQUIRED ·
> ATTENTION_INVALID · ADAPTER_FAILED · STATE_LOCKED · MODEL_UNSUPPORTED · MODEL_UNKNOWN ·
> MODEL_REJECTED` — and **none is an auth refusal**. The sample's `STATUS_BY_CODE`
> (`lib/http.ts:26`–`:40`) lists exactly those 13, so any unmapped code falls through to
> **500** (`sendError`, `lib/http.ts`).
>
> **Consequence for web:** FR-7 is **unimplemented in core** — its milestone is **M6**
> (`12-milestones.md`: "Compliance guard — `AuthProfile` enforcement, `agy` refusal +
> remediation — *required before public*"). Until core grows it, web has no `AuthRefused`
> to render. What the sample *can* do, and does, is display the declaration read-only:
> `auth: <modes> · orchestrator OAuth: <allowed|discouraged|prohibited>`
> (`public/ui/render.js` `renderAdapterCard`). This is a **spec-vs-implementation gap in
> core**, not a defect the sample can fix. See §9 and §8.3 finding 7.

### FR-8 Adapter loading (`:134`, core-only)

> Built-ins, plus `~/.config/dirijen/adapters/*.{toml,js,ts}`. Manifests (T1) and code
> adapters (T2) load through the same registry and pass the same conformance battery.

*Acceptance* (`:140`): "dropping a manifest makes it appear in `adapters.list()`."

*(note)* core as shipped takes `adapters` / `adapterSpecs` in `DirijenOptions`; the
"directory drop" form above is the PRD's intent. The sample installs its four wrapper
packages explicitly (`server.ts` `WRAPPERS`). Not a web concern either way.

### FR-9 Transcript & history (`:146`)

```
core.sessions.messages(id, opts?)  → Message[]     // the conversation, normalized
core.sessions.export(id, format)   → string | object
```

> A coding agent is a chat participant, so `core` MUST own a **normalized
> transcript** per session — otherwise every consumer would re-derive a thread from
> raw events and get it subtly different. This is what lets a UI reopen a
> conversation. (`:152`)

```ts
type Message = {
  id, sessionId, seq, at,
  role: 'user' | 'assistant' | 'tool' | 'system',
  blocks: Block[],
  attentionId?: string,          // links to the attention that paused it
};
type Block =
  | { type: 'text';      text: string }
  | { type: 'thinking';  text: string }
  | { type: 'tool_call'; id; name; input?; status: 'pending'|'in_progress'|'ok'|'failed'; result?; title? }
  | { type: 'attention'; kind: AttentionKind; title; options?; outcome?: AttentionOutcome }
  | { type: 'usage';     inputTokens?; outputTokens?; costUsd? }
  | { type: 'error';     message: string };
```

Rules (verbatim, normative):
- "The transcript is a **projection** of the event stream, not a second source of
  truth. It MUST be rebuildable from the persisted event log."
- "Reopening a conversation MUST return its transcript **without re-running the
  harness**."
- "If the harness can replay its own history ... an adapter MAY enrich the thread — but
  `core`'s transcript is authoritative for display."
- "The transcript is **bounded in memory** (keep the newest N blocks; configurable) and
  **persisted in full** to disk alongside the session."
- "Tool calls appear as **typed blocks with status transitions**, never as raw JSON."

*Acceptance* (`:187`): "start a conversation → prompt → reply → kill the process →
`messages(id)` returns the same thread; a tool call shows as one block whose status moves
`in_progress → ok`, not as two unrelated events; and `export(id)` round-trips."

*(note — verified drift)* core's shipped `Block` union has **13** variants, not 6: it adds
`diff`, `subagent`, `task`, `compaction`, `notice`, `retry`, `plan`
(`packages/core/src/contract/message.ts:17`–`:82`). The PRD's 6 are a subset.

### FR-10 Core↔web boundary (`:192`)

> `@dirijen/web` is a **consumer of core**, not a privileged layer. Three rules, all
> enforced in CI:

- **R1** `web` imports `@dirijen/core`'s entrypoint only — never a deep path
  (package `exports` map + import-boundary lint, ch. 7 §8.8).
- **R2** every capability the UI exposes exists in core's public API (B) first.
  A UI feature needing new core behaviour **adds a method to B**; it does not
  reimplement logic in `web`.
- **R3/R4** core never imports `web`, and `web`'s server holds no session state of
  its own — it is a projection of core.

*Acceptance* (`:205`): "the lint fails if `web` deep-imports core; the parity table (ch. 7
§7.5) has a core method behind every route; stopping and restarting the web server loses
no session state."

*(note)* This is the requirement web is actually graded on. R2 is why the §3.1 finding
matters: the parity table must be satisfiable against the **shipped** B, not just the
frozen PRD excerpt.

### FR-11 Chat UI (`:209`)

> The web surface is a **chat app** — the shape everyone already knows — not a
> dashboard. One conversation per thread; the harness is chosen when the
> conversation starts. (`:211`)

| Area | Capability | Uses (core B) |
|---|---|---|
| **Sidebar** | conversation list, grouped by folder; state dot (working/blocked/done); attention count | `sessions.list`, `events` |
| **Thread** | message history rendered from the transcript; roles; newest first-pinned scroll | `sessions.messages` |
| **Streaming** | assistant text appends live; thinking collapsed by default | `events` (filtered) |
| **Tool cards** | one collapsed card per tool call, expandable to input/result; status transition shown | `events` → transcript blocks |
| **Attention cards** | permission options (with the command/diff), questions, plan, trust; answered inline in the thread | `attention.list`, `attention.answer` |
| **Composer** | send · stop (interrupt) · steer when supported; disabled while blocked | `sessions.prompt`, `.interrupt`, `.steer` |
| **New conversation** | harness picker (from discovery), folder, model, permission mode | `adapters.list`, `sessions.create` |
| **Resume** | reopening a conversation restores the thread and reattaches the harness session | `sessions.messages`, `sessions.resume` |
| **Errors** | a refused launch (e.g. `agy` on consumer OAuth) shows the remediation, not a stack trace | typed error from FR-7 |

Rules (verbatim):
- "The UI is a **projection of the transcript and the event stream**. It holds no
  conversation state of its own (R4)."
- "Every action above maps to a core API call (R2). No UI-only code path."
- "A blocked conversation MUST be visually obvious from the sidebar — that is the primary
  screen, not the thread." (`:231`)

*Acceptance* (`:235`): "from a cold load a user can pick `claude`, send a prompt, watch it
stream, expand a tool card, answer a permission prompt, see `done`, reload the page and
still see the whole thread — with no reload-induced state loss and no UI-only logic."

### FR-12 Status out (optional) (`:240`, core-only)

> `--status-osc` (or config) emits
> `ESC ] 7501 ; state=<state>:kind=<attention-kind>:app=dirijen:<agent> ST` on state
> change, so herdr-core and compatible terminals show our agents. (`:242`)

*Acceptance* (`:246`): "running under `hc`, `hc ls` shows the agent with a status; `kind`
matches the attention kind."

*(note)* No web obligation; core exposes it as `DirijenOptions.statusOsc`
(`packages/core/src/contract/api.ts`).

### FR-13 Web server (in `@dirijen/web`) (`:249`)

> `dirijen-web [--port N] [--host H] [--token T]` (or `dirijen serve` as a wrapper).
> Starts a core instance and serves the UI + API. Binds `127.0.0.1` by default; a
> non-loopback host requires an explicit token (CR-10). The browser client is served
> from the same origin as the API by default. (`:251`)

*Acceptance* (`:256`): "with no token, a non-loopback bind is refused; with a token,
requests without it get 401; the server holds no session state (restart is lossless)."

### Traceability table (`:261`, verbatim)

| FR | Core API | Wire | UI |
|---|---|---|---|
| FR-1 | `adapters.list` | `GET /api/adapters` *(web)* | new-session picker |
| FR-2 | `sessions.*` | `/api/sessions*` *(web)* | sessions list |
| FR-3 | `sessions.prompt`, `runOnce` | `POST .../prompt` *(web)* | composer |
| FR-4 | `events.subscribe` | `GET /api/events` SSE *(web)* | whole UI |
| FR-5 | `attention.*`, `policy.*` | `/api/attention*` *(web)* | approval cards in thread + sidebar badge |
| FR-6 | — (contract) | — | rendering |
| FR-7 | — (guard) | 4xx `AuthRefused` | error banner |
| FR-8 | registry | — | (via FR-1) |
| FR-9 | `sessions.messages/export` | `GET /api/sessions/:id/messages` | **the thread** |
| FR-10 | boundary R1–R4 | — | `web` reuses core |
| FR-11 | — | — | all (chat) |
| FR-12 | status emitter | — | — |
| FR-13 | — | web server (in `web`) | connection |

---

## 2. INTERFACE C (the browser wire) — normative statements

Source: `07-prd/07-interface.md:140` §7.5 + FR-4/FR-13.

> `@dirijen/web` adds a third thing on top — **C, its own HTTP/SSE wire API** — but
> that belongs to `web`, not core (ch. 5 §5.1, §9). C is built *from* B; it can
> never require a change to B beyond adding a method. (`07-interface.md:10`)

> Not a core concern, and not part of B's freeze. It maps 1:1 onto B so the mapping
> stays mechanical: (`07-interface.md:142`)

| B (core) | C (web) — verbatim §7.5 table (`:144`–`:154`) |
|---|---|
| `adapters.list()` / `get(id)` | `GET /api/adapters`, `GET /api/adapters/:id` |
| `workspaces.list()` / `create()` | `GET`, `POST /api/workspaces` |
| `sessions.list()` / `get()` / `create()` | `GET`, `GET :id`, `POST /api/sessions` |
| `sessions.prompt()` / `interrupt()` / `steer()` | `POST /api/sessions/:id/{prompt,interrupt,steer}` |
| `sessions.resume()` / `close()` | `POST .../resume`, `DELETE /api/sessions/:id` |
| `sessions.messages()` / `export()` | `GET /api/sessions/:id/messages`, `.../export` |
| `attention.list()` / `answer()` | `GET /api/attention`, `POST /api/attention/:id/answer` |
| `policy.explain()` | `POST /api/policy/explain` |
| `events.subscribe()` | `GET /api/events` (SSE, `?since=<seq>`) |

> If a route needs a core method that does not exist, **add the method to B** — do not
> reimplement the logic in `web`. (`07-interface.md:156`)

### 2.1 Normative statements on routes / SSE framing / prompt / reconnect

1. **Route parity is a requirement, not a nicety.** FR-10 acceptance demands "the parity
   table (ch. 7 §7.5) has a core method behind every route" (`06-requirements.md:205`).
   Every C route must be one B call, its argument, its result.
2. **The 1:1 rule is mechanical (R2).** `07-interface.md:142` — "It maps **1:1 onto B** so
   the mapping stays mechanical" — and `:156` — "add the method to B — do not reimplement
   the logic in `web`." R1+R2 are "the load-bearing ones" (`07-interface.md:136`).
3. **SSE, not WebSocket** (`09-architecture.md:120` §9.6):
   > **SSE, not WebSocket** — Node ships an HTTP server but no WebSocket server, so SSE
   > keeps both packages dependency-light and the reconnect story explicit.
4. **Framing / backfill / reconnect.** Events are `seq`-numbered
   (`09-architecture.md:121`):
   > Events are `seq`-numbered so a reconnecting client backfills instead of losing a
   > window (FR-4).
   §7.5 fixes the endpoint as `GET /api/events` **(SSE, `?since=<seq>`)**. Acceptance:
   "receives exactly the missed events, in order, with no duplicates"
   (`06-requirements.md:93`). *(note)* The PRD does **not** prescribe SSE frame syntax:
   no `event:`/`id:`/`data:` naming rule and no heartbeat interval appear anywhere in the
   corpus. Those are the sample's choices (see §9.2).
5. **Same-origin** (`09-architecture.md:122`):
   > The browser client is served from the same origin as the API by default, so there is
   > no CORS surface and no cookie/CSRF story in v1.
6. **No server-side session state (R4)** (`09-architecture.md:123`):
   > The server holds **no session state of its own** (R4): it is a projection of core, and
   > can be restarted without losing anything.

### 2.2 Prompt-202 semantics *(note)*

The PRD does **not** literally specify HTTP 202 — re-verified: no "202" in
`06-requirements.md`, `07-interface.md`, or `09-architecture.md`. The normative kernel is
FR-3: `prompt` "does **not** block on completion — the caller observes the event stream"
(`06-requirements.md:66`), and the acceptance "`prompt` returns immediately and the
completion arrives on the stream (never 'resolve when done')" (`:71`). The concrete
`202 { sessionId, turnId, accepted:true, state }` mapping is the **sample client's**
realisation of that rule, via core's `PromptOpts.await: false`
(`packages/core/src/contract/api.ts:139`–`:146`; the sample's `lib/wire.ts` prompt route).
It is not stated in the PRD. See §9.2 and §8.3 finding 6.

### 2.3 HTTP outcomes that **are** normative

- FR-13 acceptance: a non-loopback bind without a token is **refused**; a request lacking
  the token → **401** (`06-requirements.md:256`).
- FR-7 → **4xx `AuthRefused`** in the traceability table (`06-requirements.md:269`) — but
  see the §1 FR-7 correction: that type does not exist in core yet.
- FR-5: `attention.answer` returns an `Acceptance` **value**, not an HTTP error — "Answers
  are idempotent, generation-guarded, first-wins" (`06-requirements.md:105`), and
  "expected → values, `throw` for bugs" (`08-code-patterns.md:140` §8.6). So the sample's
  `200 {acceptance}` is the faithful mapping; a non-2xx would be wrong.
- FR-6: content the UI cannot map is kept, "never dropped" (`06-requirements.md:120`) —
  so no route may fail on an unknown block type.

---

## 3. INTERFACE B SURFACE (exact core calls web may use)

Source: `07-prd/07-interface.md:50` §7.2. This is the **frozen v1 B as written in the
PRD**; web imports only `packages/core/src/index.ts`. **Read §3.1 before treating this
list as complete — the shipped package is a superset.**

```ts
export function createDirijen(opts?: DirijenOptions): Promise<Dirijen>;
export interface Dirijen {
  adapters: { list(): Promise<AdapterInfo[]>; get(id: string): Promise<AdapterInfo> };
  workspaces: {
    create(init: { cwd: string; name?: string }): Promise<Workspace>;
    list(): Promise<Workspace[]>;
  };
  sessions: {
    create(init: CreateSession): Promise<Session>;
    get(id: string): Promise<Session>;
    list(filter?: SessionFilter): Promise<Session[]>;
    prompt(id: string, prompt: Prompt, opts?: PromptOpts): Promise<Turn>;
    interrupt(id: string): Promise<void>;
    steer(id: string, text: string): Promise<void>;
    resume(id: string): Promise<Session>;
    close(id: string): Promise<void>;
    messages(id: string, opts?: MessageOpts): Promise<Message[]>;  // transcript (FR-9)
    export(id: string, format: 'json' | 'markdown'): Promise<string | object>;
  };
  attention: {
    list(filter?: AttentionFilter): Promise<AttentionRequest[]>;
    answer(id: string, requestId: string, generation: number,
           outcome: AttentionOutcome): Promise<Acceptance>;
  };
  policy: {
    load(file: string): Promise<void>;
    explain(intent: PolicyIntent): Promise<Decision>;   // "why was this allowed?"
  };
  events: { subscribe(filter?: EventFilter): AsyncIterable<DirijenEvent> };
  close(): Promise<void>;
}
export function runOnce(opts: RunOnce): Promise<RunResult>;
```

> **No `server` key.** Core opens no listeners. If you want HTTP, use `@dirijen/web` or
> write your own server over B — it is ~200 lines, and `web` is the worked example.
> (`07-interface.md:103`)

> **A session is owned by the runtime, not by the caller.** Creating one does not
> tie it to the calling process; that is what lets `web` (and later an orchestrator)
> drive sessions created elsewhere. (`07-interface.md:105`)

> `messages()` is what makes a chat UI possible without re-deriving a thread from
> raw events (FR-9). (`07-interface.md:99`)

Lineage fields, present from day one (`07-interface.md:160` §7.6):
```ts
Session.parentSessionId: string | null;   // worker -> parent
Session.workspaceId: string;              // grouping / isolation boundary
DirijenEvent.seq: number;                 // ordering for backfill
CreateSession.parentSessionId?: string;   // a coordinator can set it today
```

### 3.1 Verified correction — the shipped B is a **superset** of the frozen §7.2 table

The prior draft framed this as an open contradiction ("either §7.2 is stale, or the sample
violates R1/R2 by inventing methods"). **It is resolvable, and resolved:** the sample does
**not** invent anything. Core's real entrypoint type (`Dirijen`, in
`packages/core/src/contract/api.ts`) declares every method the sample calls. **The PRD's
§7.2/§7.5 tables are stale relative to the shipped package** — an extract-spec problem, not
a boundary violation.

Methods present in the **shipped** `Dirijen` but absent from §7.2 / §7.5:

- `adapters.register`, `adapters.models`, `adapters.login`, `adapters.listNative`
- `workspaces.get`
- `sessions.setModel`, `setMode`, `commands`, `fork`, `resumeLatest`, `seen`, `compact`,
  `rollback`, `importNative`, `rename`, `archive`, `setConfig`, `shell`, `stopTask`, `delete`
- `policy.add`
- `events.history`, `events.agentHistory`

And two shape changes the PRD still states the older way:
- `events.subscribe` yields **`StreamItem`** (2-arm: `stream:'agent' | 'runtime'`), not the
  4-arm `kind:` union in FR-4 (`packages/core/src/contract/events.ts:379`–`:415`).
- `Block` has 13 variants, not 6 (`packages/core/src/contract/message.ts:17`–`:82`).

**What this means for the plan:** R1/R2 stay satisfied *only if* the parity table is
regenerated against `packages/core/src/contract/api.ts`, not against PRD §7.5. The PRD text
should be updated (it is the artifact that is behind), and no core change is required to
justify what the sample already does. This is the most important finding in this document
for whoever owns the spec.

---

## 4. BOUNDARIES & SMELLS

### 4.1 R1–R4 (verbatim, `07-interface.md:121` §7.4)

- **R1 — `web` uses only B.** "`@dirijen/web` imports `@dirijen/core` (the
  entrypoint) and nothing deeper. No `core/dist/*`, no internal modules. Enforced by
  the package `exports` map **and** an import-boundary lint (ch. 7 §8.8)."
- **R2 — no capability lives only in the UI.** "If the browser can do it, B can do
  it. A UI feature that needs something new adds a method to B *first*."
- **R3 — core never imports web.** "Dependency direction is one-way: `web → core`.
  `core` does not know `web` exists."
- **R4 — no UI-only state in `web`'s server.** "The server is a thin adapter over B;
  session state lives in core. If the server must remember it, core must remember
  it (via `events.subscribe` + `sessions.get`)."
- "> R1+R2 are the load-bearing ones." (`07-interface.md:136`)

### 4.2 Module boundaries, enforced mechanically (`08-code-patterns.md:167` §8.8)

```
cli.ts ─▶ core/ ─▶ contract/        (core imports the port)
adapters/ ─▶ contract/              (adapters import ONLY the port)
adapters/ ─✗─ core/                 (forbidden)
core/     ─✗─ adapters/             (forbidden)
```

> Enforced in CI with ESLint `no-restricted-imports` (or `dependency-cruiser`).
> **A boundary violation fails the build.**

*(note)* This diagram is core-internal; the `web → core → contract` direction is the same
rule one level up (R1/R3).

### 4.3 Banned smells (`08-code-patterns.md:206` §8.11, verbatim)

- ❌ `if (adapter.id === '...')` anywhere in `core/`
- ❌ `any`, `as unknown as`, non-null `!` in `contract/`
- ❌ inheritance for adapters; no `BaseAdapter`
- ❌ `EventEmitter` for the core stream
- ❌ `throw` to mean "the user denied" / "expired" / "no such session"
- ❌ module-level mutable state (sessions live in the store and are passed in)
- ❌ silent `catch {}` — a dropped event is a bug, not a shrug
- ❌ a DI container, decorators, or reflect-metadata
- ❌ positional booleans (`run(prompt, true, false)`) — options objects only
- ❌ a mapper that reads the clock, the FS, or a global
- ❌ adding an event type without bumping the contract (ch. 8 §8.11)

*(note)* Stated for the whole codebase, so web inherits them where they apply: no
`EventEmitter` for the stream, no silent `catch {}`, no module-level mutable session
state, options objects only, no `any`.

### 4.4 Related structural rules that constrain web

- `08-code-patterns.md:6` §8.1: **TypeScript, ESM-only, Node 22+, zero runtime deps in
  `contract/` and `core/`**; every import `node:`-prefixed; no build step. *(note:* the
  zero-dep rule binds core; §5.2 lets web use "web tooling"*.)*
- `08-code-patterns.md:98` §8.4: all I/O through an explicitly passed `CoreCtx` — no
  singletons / DI container / decorators (core-side; web consumes the result).
- `08-code-patterns.md:140` §8.6 "Errors: values for expected, `throw` for bugs" — why
  `attention.answer` returns `Acceptance` and a refusal is a typed value, both of which web
  renders rather than treats as exceptions.
- `08-code-patterns.md:158` §8.7 "Cancellation & backpressure" — `AbortSignal`; inherited
  from `AsyncIterable`; deterministic cleanup (`try/finally`).
- `08-code-patterns.md:293` §8.14 Naming: events `<noun>.<past-participle>`; adapter ids =
  lowercased binary name; no `I`/`Impl` prefixes; kebab-case files.

### 4.5 Three traps v1 must avoid (`09-architecture.md:88` §9.3)

1. "**Do not bind a session's life to a foreground caller.** The runtime owns it; the
   caller observes."
2. "**Do not let the UI be the only path to a capability.** If the browser needs it, B
   gets it first. *(R2.)*"
3. "**Do not hide the event stream behind UI state.** The stream is the API; the UI is a
   projection of it."

### 4.6 web is a thin consumer — exactly three jobs (`09-architecture.md:46` §9.2)

> 1. **hosts a core instance** — `createDirijen()` once per server;
> 2. **exposes core over HTTP+SSE** — a mechanical 1:1 mapping of B (ch. 7 §7.5);
> 3. **renders a chat UI** against its own routes.

> Everything interesting — sessions, transcripts, state, attention, policy, events
> — is core's. This is deliberate: `web` is the **proof that the core API is
> complete**. If a chat capability cannot be expressed through B, the fix belongs in
> B, not in `web` (R2). (`09-architecture.md:56`)

---

## 5. SECURITY & COMPLIANCE (items touching web)

### 5.1 Web server & security — `09-architecture.md:116` §9.6 (verbatim)

- "Binds `127.0.0.1` by default. A non-loopback host **requires** an explicit token
  (CR-10)."
- "**SSE, not WebSocket** — ... Events are `seq`-numbered so a reconnecting client
  backfills instead of losing a window (FR-4)."
- "The browser client is served from the same origin as the API by default, so there is no
  CORS surface and no cookie/CSRF story in v1."
- "The server holds **no session state of its own** (R4)."

§7.3 of the changelog (`README.md` "What changed in v3") reinforces: "**`web` owns the
server**; core opens **no listeners**".

### 5.2 CR-* touching web — `07-prd/10-compliance.md`

| ID | Requirement (verbatim) | Relevance to web |
|---|---|---|
| CR-1 | Never read, store, log, or transmit a provider token. Persist only `{nativeId, resumeArgv}`. | session/transcript payloads web serves carry no token |
| CR-2 | No vendor-branded sign-in UI. Document "run `claude login` / `codex login` / `agy` / `opencode auth` yourself". | web must **not** build a vendor login screen; a login button may only run the harness's own flow |
| CR-3 | Never modify or shim a vendor binary; never spoof its client identity. | core-side |
| CR-4 | `agy` refuses `oauth-personal` for machine-generated prompts, in **both** exec and ACP. | web must surface the refusal, not swallow it (blocked on FR-7/M6) |
| CR-5 | No account switching, pooling, or rotation — by design, not by policy. | no account UI |
| CR-6 | Self-imposed rate limit + exponential backoff (never look like the abuse pattern). | core-side |
| CR-7 | Log the auth mode per session for auditability. | session payload web may expose |
| CR-8 | Own branding; factual "supports X" statements only; retain Apache-2.0/MIT notices for reused ideas/code. | web branding + notices |
| CR-9 | Document that Antigravity requires `GEMINI_API_KEY` or Vertex for orchestrated use. | remediation text web shows |
| **CR-10** | **The server binds `127.0.0.1` by default; a non-loopback bind requires an explicit token. Never expose an unauthenticated endpoint that can spawn harnesses.** | **the primary web security requirement** |

> *This is the herdr posture: hold no credential, automate no identity.*
> (`10-compliance.md:16`)

### 5.3 Untrusted rendering

`09-attention-and-lifecycle.md` §9.2: `detail` is "human text; markdown allowed, **must be
escaped on display**". §9.5.6: "**Untrusted text is never an answer.**" §9.5.5: "Answers are
never inferred."

*(note — verified)* The PRD never spells out `textContent` vs `innerHTML`; the sample
resolves it by rendering every agent-derived string with text nodes only
(`public/ui/render-transcript.js` builds every block with `el(..., { text })`; tool output
is `JSON.stringify(..., null, 2)` into a `text` node). That satisfies "must be escaped on
display" without a sanitiser.

### 5.4 Static serving / CORS

The §9.6 same-origin statement is the only PRD statement on CORS. Static serving is
required by §5.2 ("Node HTTP: command routes + **SSE** event stream + static assets",
`05-scope.md` §5.2) and by **M2** ("HTTP commands + SSE + static assets",
`12-milestones.md`). The PRD names **no** path-containment rule; the sample adds one (§9.2).

### 5.5 Web v1 non-goals (security-relevant) — `05-scope.md` §5.2

> **Web v1 non-goals:** accounts/auth, teams, file/image upload, in-browser file
> editing, diff review UI, orchestration views, mobile polish.

Reinforced by `03-non-goals.md`: single-user, local-first, no multi-user/accounts/teams/
hosted service ("the server binds `127.0.0.1`"); "**The web chat UI is the only surface.**"

---

## 6. MILESTONES

Source: `07-prd/12-milestones.md` (§12 table). Milestones that deliver web:

| # | Milestone | Deliverable (verbatim) | Ships |
|---|---|---|---|
| **M2** | **Web server** | "`@dirijen/web` server: HTTP commands + SSE + static assets, driving core in-process; boundary table (ch. 7 §7.5) complete" | "core, reachable" |
| **M2.5** | **Transcript** | "normalized `Message[]` projection + persistence + `messages()`/`export()` (FR-9)" | "conversation is reopenable" |
| **M3** | **Chat UI** | "sidebar, message thread, streaming replies, tool cards, approval cards, composer, new conversation" | "**yes — the usable product**" |
| **M4** | **Attention end-to-end** | "`AttentionRequest` routing, policy engine, approval cards, no-hang defaults, C11–C18" | "yes" |
| **M6** | **Compliance guard** | "`AuthProfile` enforcement, `agy` refusal + remediation" | "required before public" |
| **M7** | **Seam test** | "the fake-orchestrator spike (G5) + import-boundary lint (R1–R4) in CI" | "proves v2 is cheap" |

Core-side prerequisites web depends on: **M0** contract; **M1** core wrapper ("library
usable — the main goal").

> **M1 is the foundation; M3 is where it becomes something a person uses.** Ship M1 + M2 +
> M3 before touching anything in M8 or v2. (`12-milestones.md`)

> Note the ordering choice: the web UI lands at M3, *before* the remaining real
> adapters (M5). One adapter end-to-end through the UI is worth more than four
> adapters with no way to look at them — and it forces the core API to be complete
> early, which is exactly what the orchestrator later depends on. (`12-milestones.md`)

### 6.1 Done-conditions for web

- **M2 done** = the §7.5 boundary table is **complete** — i.e. every route has a core
  method behind it (FR-10 acceptance, `06-requirements.md:205`). *(note)* Per §3.1, that
table must be satisfied against the shipped `Dirijen`, not the stale PRD excerpt.
- **M2.5 done** = FR-9 acceptance: conversation survives a process kill and
  `export(id)` round-trips (`06-requirements.md:187`).
- **M3 done** = FR-11 acceptance: cold load → pick `claude` → stream → expand a tool card →
  answer a permission prompt → see `done` → reload, thread intact, no reload-induced state
  loss (`06-requirements.md:235`) **and** "stopping and restarting the web server loses no
  session state" (`:205`).
- **M6 done** = FR-7 acceptance: a refused launch returns a typed error with remediation
  and spawns no process (`06-requirements.md:131`). *(note)* This is the precondition for
  web's "Errors: shows the remediation" row in FR-11.

---

## 7. METRICS (pertaining to web)

Source: `07-prd/11-metrics.md`.

| Metric (verbatim) | v1 target | Web relevance |
|---|---|---|
| Network listeners opened by `core` | **0** | web owns the only listener |
| Core internals imported by `web` | **0** (lint-enforced) | R1 |
| UI capabilities with a core API call behind them | **100%** (boundary R2) | FR-11 |
| Web server session state of its own | **0** (restart is lossless) | R4 / FR-13 |
| Chat UI state held outside core | **0** | FR-11 / R4 |
| Conversations reopenable without re-running the harness | 100% | FR-9 / M2.5 |
| Sessions that hang on an unanswered prompt | **0** (ch. 9 C12) | approval cards / no-hang |
| Provider credential reads in the whole codebase | **0** | CR-1 |
| Normalized event types | 13 + `AttentionRequest` (frozen) | rendering |
| Fake-orchestrator spike (G5) | passes with **no core change** | R1/R2 consequence |
| Web: cold load → conversation list showing blocked conversations (local, 20 sessions) | **< 500 ms** | FR-11 sidebar |

*(note)* The last row is the only *latency* target stated for web; the PRD gives no other
UI performance budget.

---

## 8. OPEN QUESTIONS / RISKS the plan must call out or decide

### 8.1 Open questions — `07-prd/14-open-questions.md` (web-relevant)

| # | Question (verbatim, abridged) | Stated lean / decision |
|---|---|---|
| **1** | "**pnpm workspaces or Bun workspaces?**" | "decide at M0" |
| **2** | "**Node baseline, or Bun as the primary runtime?**" | "Lean Node for reach" |
| **3** | "**Web build tooling** — Vite + React is the low-risk default. Do we want a zero-build web client (web components / htmx) to keep the 'no build step' story uniform?" | "*probably not worth it for the event-stream UI; Vite is fine.*" — **not closed** |
| **4** | "SSE confirmed for v1 ... Do we need server→client *commands* ...?" | "*not in v1; revisit with orchestration*" |
| **5** | "**Event cursor semantics** — `?since=<seq>` assumes a single monotonic counter per core instance. With two cores on one machine, seqs are per-instance." | "*document it*" |
| **6** | "**Token model for non-loopback binds** — static bearer token vs a pairing code (opencode's `/api/pair`)?" | "*static token in v1*" |
| **7** | "**Does the UI need to work with zero sessions / no adapters installed?**" | "*yes: an onboarding screen driven by `adapters.list()` and the remediation strings from FR-7. Treat it as a first-class state, not an error.*" — **normative-ish** |
| **8** | "**Should `workspaces` be user-visible in v1**, or just an internal grouping?" | "*lean visible-but-implicit: a workspace per cwd, named on demand.*" |
| **9** | "**Session titles** — derived from the first prompt, or asked of the harness?" | "*derived locally; don't spend a model call on it.*" |

*(note)* #3 is the only one that changes web's build shape; the rest are semantics web must
match. #7 is effectively a requirement (a first-class onboarding state), and #5 constrains
backfill to a single core instance.

### 8.2 Risks — `07-prd/13-risks.md` (web-relevant rows, verbatim)

| Risk | Mitigation (verbatim) |
|---|---|
| "**`web` reimplements logic instead of reusing core** — the reuse boundary rots" | "R2: a UI capability must add a method to core's API, never logic to `web`. Parity table (ch. 7 §7.5) is a required M2 deliverable." |
| "**`web` deep-imports core internals**" | "R1: `exports` map forbids deep paths; import-boundary lint fails the build." |
| "**Core grows a server 'just for convenience'**" | "§5.1: core opens no listeners; a metric asserts 0. HTTP belongs to `web` (or your own consumer)." |
| "**A session is tied to a foreground caller**, unwritable by remote clients" | "The runtime owns sessions; clients observe and command." |
| "**`web`'s server holds state that core does not** — restart loses work" | "R4: the server is a projection; session state lives in core. Restart must be lossless." |
| "**Local server exposed beyond localhost**" | "`web` binds `127.0.0.1` by default; a non-loopback bind requires an explicit token (CR-10)." |
| "**Transcript drifts from the event stream**" | "the transcript is a pure projection, rebuildable from the persisted event log (FR-9); asserted in tests" |
| "**The chat UI invents its own thread model**" | "R2/R4: it renders `sessions.messages()`; no conversation state in `web`" |

*(note — corpus inconsistency)* the "restart loses work" row cites "FR-12 acceptance", but
restart-losslessness is FR-**13**'s acceptance. Minor cross-reference typo in
`13-risks.md`; the substance is unchanged.

### 8.3 Contradictions / tensions found *(analyst findings, each now verified)*

1. **PRD B (§7.2/§7.5) is stale relative to the shipped core — the sample is compliant.**
   Every "undeclared" B method the sample calls is declared in
   `packages/core/src/contract/api.ts`. So this is an **extract-spec defect in the PRD**, not
   an R1/R2 violation by the sample. Full list and remedy in §3.1. **Resolved.**
   (The prior draft called this "the single most important thing to resolve"; it is now
   resolved — the answer is "update the PRD tables", not "change the sample".)
2. **`DELETE` vs `close` is genuinely inconsistent in the PRD.** §7.5 maps
   `sessions.resume() / close()` to `POST .../resume`, `DELETE /api/sessions/:id`
   (`07-interface.md:149`) — i.e. DELETE = close. But FR-2 lists `close(id)` as its own
   call (`06-requirements.md:37`) and §7.2 lists `close(id)` (`07-interface.md:70`). Core
   resolves it by shipping **both** `close(id)` and `delete(id)`
   (`packages/core/src/contract/api.ts`), and the sample separates them:
   `DELETE /api/sessions/:id` → `sessions.delete`, `POST .../close` → `sessions.close`
   (`lib/wire.ts`, and `README.md` calls the change out explicitly). **PRD still wrong.**
3. **§7.5 has no route for `policy.add` or `policy.load`** (only `policy.explain`,
   `07-interface.md:153`), yet FR-5's API list includes `core.policy.load`
   (`06-requirements.md:106`) and the sample exposes `POST /api/policy` and
   `POST /api/policy/load` (`lib/wire.ts`). Core's B has `policy.add` + `policy.load`
   (`contract/api.ts`). **Gap in §7.5; core and sample agree with each other, not the PRD.**
4. **`workspaces.get`** is in the sample and in core (`contract/api.ts`) but missing from
   §7.2's `Dirijen` excerpt; §7.5's `GET /api/workspaces` group implies it. **Gap in §7.2.**
5. **`DirijenEvent` shape drift.** FR-4 states a 4-arm `kind:` union
   (`06-requirements.md:86`–`:91`); core ships `StreamItem` (2-arm `stream:` union) and
   `DirijenEvent = AgentEvent & provenance` (`contract/events.ts:379`–`:415`). The wire and
   UI speak the core shape. **PRD stale.** (The prior draft's "22-variant StreamItem" was an
   imprecise count; what is verifiable is the 2-arm union plus the separate `AgentEvent`
   union — see Verification, `UNVERIFIED` note on the exact AgentEvent count.)
6. **`Block` union drift.** FR-9 lists 6 block types; core ships 13 (adds `diff`,
   `subagent`, `task`, `compaction`, `notice`, `retry`, `plan`,
   `contract/message.ts:17`–`:82`). **PRD stale.**
7. **FR-7 `AuthRefused` does not exist in core.** The guard is deferred to M6 and core's
   `AuthProfile` doc says it "does not enforce it". Web cannot render a typed refusal that
   core never produces. **Spec-vs-implementation gap in core**, see §1 FR-7.

---

## 9. GAP TABLE — PRD requirement vs `sample-web-client`

Assessed against `sample-web-client/` in this repository
(`server.ts`, `lib/wire.ts`, `lib/http.ts`, `lib/static.ts`, `public/`, `test/`).
Status = **satisfied** / **partial** / **missing**. "Beyond PRD" = the sample does more
than the PRD asks, which is not a gap.

| # | Requirement (source §) | sample status | Evidence / what is missing |
|---|---|---|---|
| 1 | FR-1 discovery `GET /api/adapters` + `:id` (`06:268`) | **satisfied** | `lib/wire.ts` routes `GET /api/adapters` (list, cheap) and `GET /api/adapters/:id` (probes). |
| 2 | FR-2 sessions create/get/list (`06:269`) | **satisfied** | `GET/POST /api/sessions`, `GET /api/sessions/:id`. |
| 3 | FR-2 `list(filter?)` (`06:35`) | **satisfied** | filters `adapterId`, `state`, `needingAttention`, `archived`. |
| 4 | FR-2 `close(id)` (`06:37`) | **satisfied** | `POST /api/sessions/:id/close`; test `interface-b.test.ts` asserts 204 + later prompt 404. |
| 5 | FR-2 `resume(id)` (`06:36`) | **satisfied** | `POST /api/sessions/:id/resume`. |
| 6 | FR-3 `POST .../prompt` (`06:270`) + non-blocking (`06:66`) | **satisfied** | returns **202** `{sessionId, turnId, accepted, state}`; route uses `await:false`; refusal → 4xx on the same request. |
| 7 | FR-3 `interrupt` / `steer` routes (`06:270`) | **satisfied** | `POST .../interrupt` (202), `.../steer` (202). |
| 8 | FR-4 `GET /api/events` SSE (`06:271`) | **satisfied** | `streamEvents`: `text/event-stream`, `id:`+`data:` frames, 15 s heartbeat comment. |
| 9 | FR-4 `?since=<seq>` backfill, ordered, no dupes (`06:93`) | **satisfied** | honours `since` **and** `Last-Event-ID`; `history()` then `subscribe({since:lastSeq})`; `edge.test.ts` reconnect case. |
| 10 | FR-4 no prescribed SSE framing | **satisfied (beyond PRD)** | deliberate: **no `event:` name** — type travels in `data`. PRD silent; sample documents why. |
| 11 | FR-5 `GET /api/attention` + answer (`06:272`) | **satisfied** | `GET /api/attention` (+`sessionId`,`kind`,`pending`), `POST /api/attention/:requestId/answer`. |
| 12 | FR-5 answer returns `Acceptance` as a **value** (`06:105`) | **satisfied** | `200 {acceptance,...}`; never a status code for `already_answered`/`stale_generation`. |
| 13 | FR-5 idempotent / generation-guarded (`06:105`) | **satisfied** | passes `generation`; `wire.test.ts`/`edge.test.ts` cover `already_answered`, `stale_generation`. |
| 14 | FR-5 no-hang (`06:107`) | **satisfied (beyond PRD)** | `interactive:true` + `onNoAnswer:'deny'` + `--turn-timeout` (default 5 min). |
| 15 | FR-6 render only frozen types + `raw` (`06:118`) | **partial / beyond PRD** | renders ~13 `Block` types (`render-transcript.js`) incl. `diff`,`task`,`subagent`,`compaction`,`notice`,`retry`,`plan` — beyond FR-9's 6 but matching **shipped** core. Unknown types fall back to `JSON.stringify` (never dropped), satisfying FR-6's "never dropped". |
| 16 | FR-7 refused launch → **4xx `AuthRefused`** + remediation (`06:131`,`:269`) | **missing (blocked in core)** | No `AuthRefused` and no auth code exists in core (`errors.ts:15`–`:27`); guard is M6. The sample only displays the declaration (`renderAdapterCard`: `auth:` + `orchestrator OAuth:`), and an unmapped error is **500** (`lib/http.ts`). **Cannot be satisfied by web until core implements M6.** |
| 17 | FR-8 adapter loading (core) | n/a | core-side. |
| 18 | FR-9 `GET /api/sessions/:id/messages` (`06:273`) | **satisfied** | `?limit=&afterSeq=&roles=`. |
| 19 | FR-9 `export?format=` (`06:273`) | **satisfied** | `format=markdown` → `text/markdown`, else JSON. |
| 20 | FR-9 thread reopenable without re-running harness (`06:156`) | **satisfied** | renders from `messages()`; `edge.test.ts` restart keeps transcripts. |
| 21 | FR-9 tool call = one block, status transitions (`06:184`) | **satisfied** | `render-transcript.js` `case 'tool_call'` renders one `<details>` with status. |
| 22 | FR-10 **R1** entrypoint-only import (`06:196`) | **satisfied** | imports `@dirijen/core` (+ `@dirijen/core/adapter` for types in `server.ts`); README: "through interface B only". *(note)* the `@dirijen/core/adapter` type import is a **subpath** — see §9.3 flag. |
| 23 | FR-10 **R2** parity: core method behind every route (`06:203`) | **satisfied vs shipped B** | every route is one B call; all methods exist in `contract/api.ts`. Satisfied against **shipped** B; **fails** against stale PRD §7.5 (see §3.1). |
| 24 | FR-10 **R3** core never imports web (`06:199`) | **satisfied** | one-way; `server.ts` imports core only. |
| 25 | FR-10 **R4** no server session state; restart lossless (`06:200`) | **satisfied** | `server.ts` holds no session state; README + `edge.test.ts` restart case. |
| 26 | FR-11 Sidebar (list, state dot, attention count) (`06:215`) | **satisfied** | `index.html` `#sessions`; `render.js` `renderSessions()` emits `<span class="state ${state}">` + `${pending} pending`. |
| 27 | FR-11 Thread from transcript (`06:216`) | **satisfied** | `render-transcript.js` renders `state.messages`. |
| 28 | FR-11 Streaming text / collapsed thinking (`06:217`) | **satisfied** | `b-thinking` collapsed; live via SSE. |
| 29 | FR-11 Tool cards (`06:218`) | **satisfied** | `<details class="tool">` expandable. |
| 30 | FR-11 Attention cards inline (`06:219`) | **satisfied** | `#attention-slot` above composer; `attentionCard()`; `cancelled` distinct from `rejected`. |
| 31 | FR-11 Composer send/stop/steer, disabled while blocked (`06:220`) | **satisfied** | `#composer`,`#send`,`#steer`; `PROMPTABLE`/`RUNNING` gating in `state.js`. |
| 32 | FR-11 New conversation picker (`06:221`) | **satisfied** | `#new-session`: harness/cwd/model/permission/onNoAnswer. |
| 33 | FR-11 Resume (`06:222`) | **satisfied** | `POST .../resume` + reopen on boot. |
| 34 | FR-11 Errors show remediation not stack (`06:223`) | **partial (blocked on FR-7)** | generic `HttpError`→message rendering exists; the FR-7 remediation path has nothing to render until M6. |
| 35 | FR-11 "blocked visually obvious from sidebar" (`06:231`) | **satisfied** | state dot class + `pending` count in `renderSessions()`. |
| 36 | FR-11 onboarding with zero adapters/sessions (`14-open-questions` #7) | **partial** | `#adapter-card` says "select a harness"; transcript says "Pick a session". Not yet a **first-class** onboarding screen driven by `adapters.list()` + FR-7 remediation strings. |
| 37 | FR-12 OSC 7501 status out | **n/a (core-only)** | `DirijenOptions.statusOsc`; not a web responsibility. |
| 38 | FR-13 CLI `dirijen-web [--port][--host][--token]` (`06:251`) | **satisfied** | `server.ts` parses `--port/--host/--token/--state-dir/--turn-timeout`. |
| 39 | FR-13 binds `127.0.0.1` by default (CR-10) (`06:253`) | **satisfied** | `host ?? '127.0.0.1'`. |
| 40 | FR-13 non-loopback requires explicit token (`06:256`) | **satisfied** | throws if `!LOOPBACK.has(host) && !opts.token`. |
| 41 | FR-13 requests without token → 401 (`06:256`) | **satisfied** | token guard before routing; `401 UNAUTHORIZED`; `timingSafeEqual`; `wire.test.ts:307`, `edge.test.ts:440`. |
| 42 | FR-13 same-origin UI+API, no CORS (`06:254`) | **satisfied** | static `public/` served by the same server; `static.test.ts` asserts same origin. |
| 43 | FR-13 restart is lossless (`06:256`) | **satisfied** | state in core; README + tests. |
| 44 | §9.6 SSE not WebSocket (`09:120`) | **satisfied** | `text/event-stream`. |
| 45 | §9.6 static assets served (`05:53`) | **satisfied** | `lib/static.ts` serves `public/`, GET/HEAD only. |

**Summary:** 33 satisfied, 4 partial / blocked (rows 15, 34, 36 and the §9.3 R1 flag),
1 missing and blocked in core (row 16 / FR-7), 2 n/a (FR-8, FR-12). No requirement is
blocked by anything the sample could fix alone except onboarding (row 36).

### 9.1 B methods the sample uses that are absent from PRD §7.2 (see §3.1)

`adapters.register/models/login/listNative`; `workspaces.get`;
`sessions.setModel/setMode/commands/fork/resumeLatest/seen/compact/rollback/importNative/rename/archive/setConfig/shell/stopTask/delete`;
`policy.add`; `events.history/agentHistory`. **All exist in
`packages/core/src/contract/api.ts`** — so this is a stale PRD, not a sample violation.
Types that also drifted: `StreamItem`, `Turn.id`, `PromptOpts.await/onBusy/effort/interactive/timeoutMs`,
`AttentionOutcome.not_permitted`, `AdapterInfo.tier/source/session.longLived`, `Session.archived`,
`Message.turnId/model`, extra `Block` variants.

### 9.2 Extra web behaviour the sample adds beyond the PRD

- **202 prompt semantics** (core `await:false`) — not in the PRD text (§2.2).
- **`onBusy: reject|queue|steer`**, with a `setImmediate` race so a `queue` answers at once.
- **`interactive:true` + `onNoAnswer:'deny'` + `--turn-timeout`** — serves FR-5's "MUST NOT hang".
- **`Last-Event-ID`** honouring (PRD only names `?since=`).
- **`backfill=0`** opt-out and `sessionId`-scoped streams.
- **Static containment guard** — resolves the decoded path, refuses anything outside
  `public/` (`lib/static.ts`), and no app-shell fallback for a traversal-looking path;
  `static.test.ts` proves `/%2e%2e/server.ts` etc. 404 without leaking.
- **`textContent`-only rendering** of all agent output (§5.3).
- **`GET /api/health`, `GET /api/info`** (version, contractVersion, cwd, turnTimeoutMs).
- **`policy.add` / `policy.load` routes** (only `explain` is in §7.5).
- **`DELETE` vs `close` split** (§8.3 finding 2).

### 9.3 Flags for the parent (not in the PRD's own terms)

1. **R1 vs the `@dirijen/core/adapter` subpath.** `server.ts` imports types from
   `@dirijen/core/adapter` (a subpath) as well as `@dirijen/core`. R1 says "the entrypoint
   and nothing deeper". *Type-only* subpath imports may be acceptable if the `exports` map
   allows them — but as written this **needs a decision**: either the `exports` map
   sanctions `./adapter`, or the sample should take those types from the entrypoint.
   **UNVERIFIED** whether the package `exports` map allows `./adapter` (I did not read
   `packages/core/package.json`; the lane forbids touching it — see Verification).
2. **`test/helpers.ts` boots a real server per test** — matches M2/M3 done-conditions.
3. The sample's own README notes one **open** core gap (`AdapterInfo.session.longLived`
   vs steer capability) that is a **contract change**, out of web's lane.

---

## Verification

Every source cited above was re-opened and checked during this pass. "no change" means the
prior draft's claim survived re-checking.

### PRD corpus (external `prds/` directory)

| File | What was checked | Result |
|---|---|---|
| `07-prd/05-scope.md` | §5.1 "not in core" list (`:14`), §5.2 web job (`:46`) + web v1 non-goals | **corrected**: the web-job quote is at `:48`, not `:46`; non-goals are at `:60`. Content unchanged. |
| `07-prd/06-requirements.md` | All FR headings + acceptance lines (grep-verified: FR-1`:17`, FR-2`:30`, FR-3`:57`, FR-4`:75`, FR-5`:97`, FR-6`:118`, FR-7`:125`, FR-8`:134`, FR-9`:146`, FR-10`:192`, FR-11`:209`, FR-12`:240`, FR-13`:249`; acceptance lines `:26,:54,:71,:93,:113,:123,:131,:140,:187,:205,:235,:246,:256`) | **no change** to FR text; **changed** the FR-7 interpretation (see below). Added `Exposure` heading at `:144` and traceability at `:261`. |
| `07-prd/07-interface.md` | §7.1–§7.6; verified §7.2 starts `:50`, §7.4 R1–R4 `:121`–`:137`, §7.5 table `:140`–`:157`, §7.6 `:160` | **changed**: §7.5 table row line refs tightened to `:144`–`:154`, rule at `:156`. Confirmed §7.5 has **no** `policy.add`/`policy.load`, **no** `workspaces.get`. §7.2 `close(id)` present. |
| `07-prd/08-code-patterns.md` | §8.1 `:6`, §8.4 `:98`, §8.6 `:140`, §8.7 `:158`, §8.8 `:167`, §8.11 `:206`, §8.14 `:293` | **no change**; banned-smell list re-quoted verbatim in full (prior draft elided the last bullet). |
| `07-prd/09-architecture.md` | §9.1–§9.6; §9.2 `:46`, §9.3 `:67`, §9.3 traps `:88`, §9.6 `:116` | **no change**; added the §9.2 "proof that the core API is complete" quote at `:56`. |
| `07-prd/10-compliance.md` | CR-1…CR-10 table; herdr posture line | **no change**; CR-8 row restored the "for reused ideas/code" tail the prior draft dropped. |
| `07-prd/11-metrics.md` | All 17 rows; web-relevant subset | **no change**; flagged that only one row is a web latency budget. |
| `07-prd/12-milestones.md` | M0–M8 + v2 rows; the ordering note | **changed**: added **M6** (Compliance guard) and **M7** (Seam test) to the web-relevant set; the prior draft's "M4 ships yes" was kept but the done-conditions were rewritten to cite FR acceptance lines. Per-row line numbers **not** individually verified — cited by §, not `:line`. |
| `07-prd/13-risks.md` | All rows; web-relevant subset | **changed**: added the `FR-12`-vs-`FR-13` cross-reference typo the corpus itself contains (§8.2 note). |
| `07-prd/14-open-questions.md` | #1–#12 | **changed**: prior draft's #7 was marked "normative-ish"; now stated as effectively a requirement, and #5's single-counter constraint made explicit. |
| `07-prd/15-appendix.md` | Adapter cheat sheet | **no change** (nothing web-specific). |
| `07-prd/README.md` | v3 changelog table ("`web` owns the server; core opens no listeners") | **changed**: cited by title, not `:60` — the line number was not re-verified. |
| `07-prd/02-goals.md` | G1–G8, esp. G5 (web reuses core) | **no change** (used as corroboration only). |
| `07-prd/03-non-goals.md` | single-user/local-first, "only surface" | **no change**. |
| `07-prd/04-users.md` | JTBD-3…JTBD-6 = the chat UI | **no change** (corroboration). |
| `07-prd/00-name.md`, `01-problem.md` | not web-relevant | not opened in depth. |
| `04-proposed-design.md` | adapter surface (A), transports | **no change** (context only; A is not web's contract). |
| `09-attention-and-lifecycle.md` | §9.2 `detail` escaping rule, §9.5.5/§9.5.6, §9.7 no-hang, §9.11 C11–C18 | **no change**; the "escaped on display" quote re-verified. |

### Target package (`packages/`) — read to settle the open questions

| File | What was checked | Result |
|---|---|---|
| `packages/core/src/contract/api.ts` | The shipped `Dirijen` interface, `PromptOpts`, `Session`, `Block`/`Message` re-exports, `policy.add/load`, `events.history/agentHistory`, `sessions.delete`, `workspaces.get`, `adapters.models/login/listNative/register` | **major correction**: the shipped B is a **superset** of PRD §7.2 — resolves contradiction #1 (§3.1). `PromptOpts.await` at `:139`–`:146` confirmed as the 202 kernel. |
| `packages/core/src/core/errors.ts` | `DirijenErrorCode` union (`:15`–`:27`) | **major correction**: exactly **13** codes, **no** auth-refusal code → FR-7 is unimplemented in core (§1 FR-7, §8.3 #7). |
| `packages/core/src/contract/adapter.ts` | `AuthProfile` doc block (`:85`–`:90`) | **correction confirmed**: "Core records this and does not enforce it" — the PRD's FR-7 guard is not in core. |
| `packages/core/src/contract/message.ts` | `Block` union (`:17`–`:82`) | **correction**: 13 variants, not 6 (§8.3 #6). |
| `packages/core/src/contract/events.ts` | `StreamItem` (`:379`–`:406`) and `DirijenEvent` (`:407`–`:415`) | **correction**: `StreamItem` is a **2-arm** union (`stream:'agent'|'runtime'`); `DirijenEvent = AgentEvent & provenance` — **not** FR-4's 4-arm `kind:` union (§8.3 #5). |
| `packages/core/src/core/session/factory.ts` | `resolveNoAnswer` — the no-hang / `PolicyRequiredError` path | **no change** (corroborates FR-5(b) "session terminates"). |

### Sample (`sample-web-client/`)

| File | What was checked | Result |
|---|---|---|
| `server.ts` | default host `127.0.0.1`, non-loopback token refusal, constant-time compare, 401-before-routing, CLI flags, "three jobs" | **confirmed** — rows 38–43 of §9. |
| `lib/wire.ts` | every route ↔ one B call; `await:false` → 202; SSE `id:`/`data:`, no `event:`, `Last-Event-ID`, heartbeat, `history()`+`subscribe()`; `DELETE`→`delete` vs `POST .../close`→`close` | **confirmed** — §9 rows 6–14, 18–25; §8.3 #2. |
| `lib/http.ts` | `STATUS_BY_CODE` = the 13 core codes; unmapped → 500; `sendError` shape | **confirmed** — and this is *evidence* that FR-7 cannot be 4xx today (`AuthRefused` is not among the 13). |
| `lib/static.ts` | containment guard (decode, NUL, `resolve` under base), GET/HEAD only | **confirmed** — §9.2. |
| `public/index.html` | sidebar, transcript, `#attention-slot`, composer, steer, new-session form, `#adapter-card` | **confirmed** — §9 rows 26–36. |
| `public/ui/render.js` | `renderSessions()` state dot + `${pending} pending`; `renderAdapterCard` `auth:` display; attention cards; `cancelled` distinct | **confirmed** — rows 26, 35, 16. |
| `public/ui/render-transcript.js` | one `tool_call` block; 13 block cases incl. `diff/task/subagent/compaction/notice/retry/plan`; unknown → `JSON.stringify` | **confirmed** — rows 15, 21. |
| `public/ui/state.js` | `PROMPTABLE`/`RUNNING`/`can()` gating | **confirmed** — row 31. |
| `public/app.js` | boot, `SIDEBAR_EVENTS`, SSE → refresh; one gesture → one wire call | **confirmed**. |
| `test/interface-b.test.ts` | DELETE vs close, capability refusals (`409 INVALID_STATE` naming the flag), workspace 404, `queue`/`steer` | **confirmed** — rows 4, 22–25. |
| `test/static.test.ts` | same-origin shell, HEAD, traversal 404s, app-shell fallback, unknown API 404 | **confirmed** — rows 42, §9.2. |
| `test/wire.test.ts` | `401` token cases (`:307`, `:313`, `:315`); attention idempotency | **confirmed** — row 41. |
| `test/edge.test.ts` | reconnect/`Last-Event-ID`, restart keeps sessions, `401` (`:440`–`:444`) | **confirmed** — rows 9, 20, 25. |
| `README.md` | the C↔B table, the 202 rationale, the DELETED-vs-close note, the security list, the "what building a consumer changed in core" section | **confirmed** — used for §3.1 and §9. |

### What changed vs the prior draft (net)

1. **FR-7 re-diagnosed and settled.** No longer "likely gap / verify"; verified that core has
   no `AuthRefused` and does not enforce `AuthProfile` → FR-7 is **blocked in core (M6)**, and
   the sample's 500-fallback is the correct consequence, not a bug.
2. **Contradiction #1 resolved.** The "B is narrower than the sample" tension is resolved: the
   **PRD tables are stale**, core's `contract/api.ts` declares everything → the sample is
   R1/R2-compliant and the *spec* needs updating. This removes the prior draft's biggest open
   question.
3. **Event/Block counts made exact** where verifiable (2-arm `StreamItem`; 13 `Block`s; 13
   error codes) and the unverifiable "22 variants" claim dropped (see `UNVERIFIED`).
4. **Milestones** gained **M6** and **M7**; done-conditions now cite FR acceptance lines.
5. **Risks** note the corpus's own `FR-12`/`FR-13` cross-reference typo.
6. **§9 gap table** expanded from ~30 to 45 numbered rows, each with a file-level evidence
   pointer, and a status tally.
7. **New §9.3 flag**: R1 vs the `@dirijen/core/adapter` **subpath** import in `server.ts`.

### Could not verify — marked `UNVERIFIED`

- **`UNVERIFIED`** — the exact count of `AgentEvent` variants (the prior draft's "22-variant
  `StreamItem`"). The `events.ts` copy at
  `packages/core/src/contract/events.ts` was read up to `:415` (enough for `StreamItem` and
  `DirijenEvent`), but a full `AgentEvent` enumeration was **not** completed; a later `read`
  on that absolute path returned `ENOENT` (an index/lane artefact), so the count is left out
  rather than guessed. The *drift* (2-arm union ≠ 4-arm `kind:` union) is verified and stands.
- **`UNVERIFIED`** — whether `packages/core/package.json`'s `exports` map sanctions the
  `@dirijen/core/adapter` subpath (R1). Outside this lane; see §9.3 flag 1.
- **`UNVERIFIED`** — per-row line numbers inside the `12-milestones.md` and `11-metrics.md`
  tables (cited by § and by verbatim text, not by `:line`).
- **Not attempted** — running the sample's test suite (no `bash` capability in this lane;
  read-only + write). Statuses in §9 are from **source reading**, corroborated by the test
  files' assertions, not from an executed run.
- **Not opened** — `07-prd/00-name.md`, `07-prd/01-problem.md` (not web-relevant).