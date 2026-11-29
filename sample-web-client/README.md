# `@dirijen/sample-web-client`

A chat UI and a `node:http` server that consume **`@dirijen/core` through interface B
only**. It exists so you can *poke core from a browser* and see whether it actually
works: real harnesses, real sessions, real approvals, real event stream.

```bash
# from the repository root
npm install
node sample-web-client/server.ts        # -> http://127.0.0.1:8788
```

No build step, no runtime dependencies, no CDN. Node 22.18+ strips the TypeScript.

This is a **consumer**, not a layer. Core opens no listeners; this is the server that
does. It holds **no session state of its own** — kill it, start it again, and every
conversation is still there because core persisted it.

---

## What you can do in it

| | |
|---|---|
| **Pick a harness** | `agy`, `claude`, `codex`, `opencode` — the four wrapper packages this client installs (core ships none), probed on demand (`✓ installed · v1.5.19`, or *not installed* with the reason). |
| **Start a session** | Working directory, model (prefilled from the harness's own model list), permission mode, and *when nobody answers*. |
| **Prompt it** | The reply streams into the thread. Enter sends, Shift+Enter breaks the line. |
| **Answer what it asks** | Approval cards appear above the composer. `agy` is the only one of them that can *ask*; the other three are `structured: false`. |
| **Watch core work** | The right-hand **Core activity** panel lists every `StreamItem` core emitted — agent events *and* its own runtime bookkeeping — next to the transcript core *projected* from them. |
| **Authorise by policy** | Explain why an action would be allowed, and add an `allow_once` rule. This is how you unblock `claude` / `codex` / `opencode`, which cannot ask. |
| **Manage a session** | Rename, archive (with a *show archived* toggle), fork into a new session, compact, and close. Each control appears only when the harness declares the capability. |
| **Steer it while it works** | While a turn runs, Send **queues** the prompt behind it, and **Steer** puts it into the running turn (shown only for a long-lived harness). |
| **Roll back a turn** | *Roll back to here* on a user turn drops that turn and every later one from the conversation. The event log keeps them. |
| **Change its settings live** | The model and mode pickers, and any configuration option the harness advertises (a select, a checkbox or a text field). |
| **Use what it suggests** | The harness's slash commands and follow-up suggestions appear as chips above the composer; a click fills the composer. |
| **Continue what it already had** | *Harness sessions* lists the sessions the harness has in this directory; *Import* adopts one, and *Continue latest* resumes the most recent. |
| **Log in** | When a harness declares a login flow, the adapter card offers *Log in*, which runs the harness's own flow. |


---

## Layout

```
server.ts              createDirijen() once, node:http, static + wire, shutdown
lib/wire.ts            the route table — one core call per route
lib/http.ts            JSON/body/error helpers; core error code -> HTTP status
lib/static.ts          serves public/, with a containment guard
public/index.html      the UI shell
public/app.js          entry: bind gestures, open the SSE stream, boot
public/ui/actions.js   every gesture -> exactly one wire call
public/ui/render*.js   projections -> DOM (transcript, sessions, cards, controls)
public/ui/inspector.js the Core activity panel
test/                 65 tests over real HTTP + a fixture harness (wire, static, edge, interface-b)
```

---

## The wire API (C) is a mechanical map of B

Nothing here decides anything about harnesses. Every route is one core call, its
argument, and its result. When a route would need real logic, that logic belongs in
`@dirijen/core` — not here.

| core (interface B) | this server (interface C) |
|---|---|
| `adapters.list()` | `GET /api/adapters` |
| `adapters.get(id)` — *probes* | `GET /api/adapters/:id` |
| `adapters.models(id, {refresh})` | `GET /api/adapters/:id/models?refresh=1` |
| `adapters.listNative(id, {cwd})` | `GET /api/adapters/:id/native?cwd=` |
| `adapters.login(id)` | `POST /api/adapters/:id/login` |
| `workspaces.list()` / `get(id)` / `create()` | `GET /api/workspaces`, `GET /api/workspaces/:id`, `POST /api/workspaces` |
| `sessions.list(filter)` | `GET /api/sessions?adapterId=&state=&needingAttention=&archived=` |
| `sessions.create(init)` | `POST /api/sessions` |
| `sessions.get(id)` | `GET /api/sessions/:id` |
| `sessions.importNative(adapterId, nativeId, init)` | `POST /api/sessions/import` |
| `sessions.resumeLatest(filter)` | `POST /api/sessions/resume-latest` |
| `sessions.delete(id)` | `DELETE /api/sessions/:id` |
| `sessions.close(id)` | `POST /api/sessions/:id/close` |
| `sessions.prompt(id, text, opts)` (`onBusy`, `effort`) | `POST /api/sessions/:id/prompt` → **202** (`queued: true` when queued) |
| `sessions.interrupt` / `resume` / `steer` / `seen` | `POST /api/sessions/:id/{interrupt,resume,steer,seen}` |
| `sessions.setModel(id, model \| null)` | `POST /api/sessions/:id/model` |
| `sessions.setMode(id, mode \| null)` | `POST /api/sessions/:id/mode` |
| `sessions.setConfig(id, optionId, value)` | `POST /api/sessions/:id/config` |
| `sessions.commands(id)` | `GET /api/sessions/:id/commands` |
| `sessions.rename(id, title)` | `POST /api/sessions/:id/rename` |
| `sessions.archive(id, archived?)` | `POST /api/sessions/:id/archive` (`{"archived": false}` restores) |
| `sessions.fork(id, init?)` | `POST /api/sessions/:id/fork` → **201** (a new session) |
| `sessions.compact(id)` | `POST /api/sessions/:id/compact` → **202** |
| `sessions.rollback(id, turnId)` | `POST /api/sessions/:id/rollback` |
| `sessions.shell(id, command)` | `POST /api/sessions/:id/shell` → **202** |
| `sessions.stopTask(id, taskId)` | `POST /api/sessions/:id/tasks/:taskId/stop` → **202** |
| `sessions.messages(id, opts)` | `GET /api/sessions/:id/messages?limit=&afterSeq=&roles=` |
| `sessions.export(id, format)` | `GET /api/sessions/:id/export?format=markdown` |
| `attention.list(filter)` | `GET /api/attention?sessionId=&kind=&pending=` |
| `attention.answer(session, request, generation, outcome)` | `POST /api/attention/:requestId/answer` |
| `policy.explain(intent)` | `POST /api/policy/explain` |
| `policy.add(rules)` / `policy.load(file)` | `POST /api/policy`, `POST /api/policy/load` |
| `events.subscribe` **+** `events.history` | `GET /api/events` (SSE, `?sessionId=&since=`) |

Not mapped, on purpose: `events.agentHistory()` (a `RunResult` helper a browser does not
need) and `adapters.register()` (a server installs its adapters at startup, never over HTTP).

**Changed from the first version of this table:** `DELETE /api/sessions/:id` now calls
`sessions.delete`, which publishes `session.deleted`. It used to call `sessions.close`;
close has its own route now (`POST .../close`). Both remove the record, as core does.

### One deliberate departure

**`prompt` answers `202`, not `200`.** A turn may legitimately sit for minutes while
it waits for a human to approve a command. An HTTP request must not. So the route asks
core for `await: false` — core's own semantics — and answers as soon as the turn is
running; all progress arrives on the event stream, which *is* the API.

A refused prompt still fails fast: core validates and rejects *the call* before moving
the session into a turn, so a bad model, empty prompt, bad state or
missing policy comes back as a 4xx on the same request.

**`onBusy: "queue"` answers `202` at once too.** A prompt queued behind a running turn
settles when that turn runs, which can be minutes away. So the route gives the call one
tick: a refusal (an empty prompt, say) comes back as a 4xx, and anything still pending is
answered `202 { queued: true }`. A queued turn that later fails is reported on the event
stream, as every turn is.

**`events` needs no shim.** `history()` and `subscribe()` both yield `StreamItem`, with
the same filter applied once, so the wire backfills then follows and the client sees one
ordered stream with no gap, no duplicate and no translation. Reconnects work because the
server honours the `Last-Event-ID` header that `EventSource` sends. SSE frames carry
**no `event:` name** on purpose — `EventSource` only routes named events to
`addEventListener`, so naming them would silently drop any event type the client forgot
to enumerate. The type travels in `data`.

### Attention is a value, not a status code

`POST /api/attention/:id/answer` returns `200` with core's own `Acceptance`:

```
accepted · already_answered · stale_generation
unknown_request · expired · not_supported · not_permitted
```

The UI shows it. `already_answered` and `stale_generation` are *correct answers*, not
errors — which is what makes double-clicking a button harmless.

---

## Security

- Binds **`127.0.0.1`** by default. A non-loopback bind **requires** a token
  (`--token` or `DIRIJEN_WEB_TOKEN`); the server refuses to start without one.
- The token is compared in constant time and must be sent as
  `Authorization: Bearer …` or `?token=…` (the query form exists because `EventSource`
  cannot set headers). The guard runs before routing, so the UI is behind it too.
- The UI is served from the **same origin** as the API: no CORS surface, no cookies,
  no CSRF story.
- Static serving resolves the decoded path and refuses anything outside `public/`.
  A path that tries to climb out — or that merely *looks* like a missing asset — gets
  a 404, never the app shell.
- Everything an agent emits is rendered with `textContent`. Tool results, request
  details and model output are **untrusted** and never parsed as HTML.

---

## Options

```
node server.ts [--port 8788] [--host 127.0.0.1] [--state-dir <dir>]
              [--token <secret>] [--turn-timeout <ms>]
```

| Variable | Meaning |
|---|---|
| `DIRIJEN_STATE_DIR` | where core persists sessions and the event log (default `.state/` next to this server) |
| `DIRIJEN_WEB_TOKEN` | same as `--token` |
| `DIRIJEN_WEB_TURN_TIMEOUT_MS` | how long a turn may wait for an answer (default 5 min) |

`--turn-timeout` matters: with `interactive: true` an unanswered request waits for a
human, so without a bound a stuck approval would hold a turn forever.

---

## Tests

```bash
cd sample-web-client
npm test          # tsc --strict, then 65 tests
```

The tests boot a real server with a real core instance and talk real HTTP. The only
substitution is the harness: `test/fixtures/agent.mjs` speaks the same NDJSON
convention a real CLI does, so the suite needs **no installed binary and no API key**.

Covered: adapter listing vs probing, session lifecycle, `202` prompts, SSE backfill
from `since=0`, the full attention round-trip including idempotency
(`accepted` → `already_answered`) and the generation guard (`stale_generation`),
transcript projection, export, policy explain/add, core-error → HTTP-status mapping,
the token guard, and web-root containment.

Interface B management (`test/interface-b.test.ts`): rename and archive (with the live
list hiding an archived session), `DELETE` against `POST …/close`, every capability-gated
control refused with a typed `INVALID_STATE` whose hint names the capability (the fixture
declares none), import and login refused for a harness that cannot, workspace read-back
and its 404, `resume-latest`, `onBusy: "queue"` (accepted at once, runs when the running
turn ends) and `steer` refused when nothing runs.

### In a browser

The UI was also driven in headless Chromium, with a scratch Playwright script outside the
repo (so the repo takes no dependency on one). Three runs, 44 checks, no page errors:
the basic session flow; a held turn with Queue; and an in-process harness that declares
every capability, covering login, mode and config controls, chips, rollback, compact,
fork, import, continue-latest and the model picker. The run found three bugs in this
client, all fixed: the *Log in* button sat inside the new-session form and submitted it,
the mode picker never showed because its element started `hidden`, and an open form
squeezed the session list to nothing.

### Real-world edge cases (`test/edge.test.ts`)

The fixture harness has flags that make it misbehave on purpose
(`--fail --hang --crash --garbage --huge --unicode`), so these run with no binary:

| Area | What is checked |
|---|---|
| **Misbehaving harness** | fatal error → `errored`; death mid-turn → `errored` and the session stays usable; garbage and unknown lines are skipped; a 512 KB delta arrives intact; multi-byte text and ZWJ emoji survive |
| **Control** | interrupt ends a hung turn; interrupt on idle is harmless; a second prompt while running is a 409; an unanswered request times out instead of wedging; closing a running session frees it; shutdown with live SSE clients finishes |
| **Concurrency** | six sessions side by side with no crosstalk; session-scoped streams; several subscribers see the same stream |
| **Reconnect / restart** | `Last-Event-ID` replays only what was missed, in order, with no duplicates; a restart keeps sessions and transcripts and the session still accepts prompts; a session that was running when the server died does not come back working |
| **Attention** | turn-ending question; rejecting is acted on; interrupt while blocked clears the card; unknown request → 404 |
| **Hostile input** | malformed JSON, wrong types, bad cwd, bad timeouts, 2 MB body → 413, path-like ids, markup and control characters stored verbatim, NUL byte refused up front |
| **Interface B breadth** | model set/clear, list filters, message paging, export formats, runtime policy rules, two harnesses side by side |

Writing these found two real bugs in core, both fixed:

1. **A harness that died with a non-zero exit was reported as `done`.** The exec
   transport reported `exit_9` as the stop reason, which core reads as a normal
   ending. It is now `error`, so the session is `errored`.
2. **A prompt containing a NUL byte was accepted (202) and then failed at spawn**, because an
   OS argument cannot hold one. Core now refuses it up front with `INVALID_STATE`.

---

## What building a consumer changed in core

Writing a real consumer is how you find out whether an API is complete. This client
found three real gaps. All three are now **fixed in core**, so the sample no longer
works around any of them:

1. **`AdapterInfo` did not expose `permissions.modes`**, so a UI had to hardcode
   vendor vocabulary — exactly what the adapter contract forbids. Core now derives the
   modes from each adapter's own `spec.permissions.modes` and reports them, and the
   permission field here is filled from that. An adapter offering none reports `[]`, and
   the field falls back to free text rather than inventing a vocabulary.

2. **`events.history()` returned agent events only**, so a reconnect could rebuild the
   conversation but not the session: `session.state` and `prompt.submitted` were
   live-only. `history()` now replays the *whole* log, in the same `StreamItem` shape and
   through the same filter `subscribe` uses — so this server backfills and follows
   without translating anything.

3. **`PromptOpts.await` was declared but ignored**, because the session loop always
   awaited the turn. `await: false` now returns the running `Turn` handle immediately,
   which is exactly what a browser needs — so the `202` route above is a direct core
   call instead of a `setImmediate` race.

Two further bugs surfaced while verifying those fixes, both fixed: an interrupt landing
while a session was `blocked` could throw inside the turn's `finally` and leave the
session wedged in `blocked` forever; and the shared event filter applied `types` only to
agent items, so a `types` filter leaked runtime events once `history()` included them.

The interface-B update found two more, both fixed in core:

4. **An unknown workspace id came back as a 500.** `workspaces.get` threw a plain `Error`
   with no code, while core already had a typed `WorkspaceNotFoundError`. It now uses that,
   so the route answers `404 WORKSPACE_NOT_FOUND`.

5. **Every compaction (and every shell command) logged an illegal transition.** Between-turn
   operations run as `working` and settle to `idle`, but the lifecycle table did not allow
   `working → idle`. The settle still happened, so nothing broke, but the warning fired on
   every compact. The table now allows it, and a test asserts the step is legal.

One gap is **open**, and the UI cannot close it from here. `AdapterInfo.session.longLived`
is documented as "steer, queue and live switches work", but an ACP session can queue and
switch live and cannot steer. The Steer button therefore shows for every long-lived
harness, and core's refusal (`does not support steer`, with a hint to queue) explains a
harness that cannot take one. A `steer` flag on the capabilities would make the button
exact; that is a contract change, so it is left for a decision.

---

## Bringing your own harness

Register a typed spec; core builds it with its own context. No directory to drop a
file in, no manifest to compile:

```ts
import { startServer } from './server.ts';
import { demoSpec } from './test/fixtures/spec.ts';

await startServer({ port: 8788, adapterSpecs: [demoSpec({ fast: true })] });
```

The adapter then appears in `GET /api/adapters` with `source: "user"`, and works with
sessions, attention, policy, messages, export and the CLI — everything.