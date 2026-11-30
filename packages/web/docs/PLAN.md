# `@dirijen/web` — implementation plan (v1)

| | |
|---|---|
| **Status** | Implemented — slices W0–W6 landed, plus Inspector Logs, model search, and CDP E2E |
| **Branch** | Merged to `main` (from `feat/dirijen-web`) |
| **Package** | `packages/web` → `@dirijen/web` |
| **Depends on** | `@dirijen/core`, `@dirijen/exec`, wrapper packages + web tooling |
| **PRD** | `prds/07-prd/` (§5 scope, §6 requirements, §7 interface, §8 code patterns, §9 architecture, §10 compliance, §12 milestones) |
| **Reference UI** | `pi-workflow-extensions/web` (`pi-web-minimal`) — the visual/structural north star (see §4) |

> **The one sentence.** `@dirijen/web` hosts one `@dirijen/core` instance, exposes
> interface B over HTTP + SSE as a *mechanical* 1:1 mapping (interface C), and
> puts a chat UI on top of its own routes — nothing more.

---

## 1. Why this package exists

The PRD's two-package shape (`prds/07-prd/05-scope.md`) is:

| | `@dirijen/core` | `@dirijen/web` |
|---|---|---|
| **Job** | wrap every harness behind one API | serve a chat UI that reuses core |
| **Form** | pure library — no network, no UI | web server + browser app |
| **Talks to** | harness CLIs | browsers |

`web` is **not a privileged layer**. It exists to (a) give the product a face, and
(b) **prove that interface B is complete** (`prds/07-prd/09-architecture.md` §9.2):
if a chat capability cannot be expressed through B, the fix belongs in *B*, not in
`web` (rule **R2**). The v2 orchestrator is a *peer* of `web`, not a layer under it.

```
   web  ─┐
         ├──▶  B: Dirijen   (the one surface every consumer shares)
  orch  ─┘
```

The `sample-web-client` in this repo is the **proven skeleton** of that idea: it
already demonstrates wire-level 1:1 mapping, SSE backfill/reconnect, attention
round-trips and the token guard. `@dirijen/web` is the *product* built from the
same bones — not a rewrite of the protocol mapping.

## 2. Decisions already fixed upstream (do not re-litigate)

These come from the PRD; the plan inherits them:

1. **One direction only: `web → core`.** `core` never learns that `web` exists
   (R3). `web` imports only the package entrypoint `@dirijen/core` (R1).
2. **Three jobs, in order** (`09-architecture.md` §9.2): host one core instance →
   expose it over HTTP+SSE → render a chat UI against its own routes.
3. **Interface C is mechanical.** Every route is one core call, its argument and
   its result. The moment a route needs real logic, that logic belongs in core
   (R2). One deliberate departure: `prompt` answers `202` when the turn *starts*
   (`await: false` is core's own semantics), because a turn may legitimately
   block for minutes on a human.
4. **SSE, not WebSocket** — Node ships an HTTP server but no WebSocket server
   (`09-architecture.md` §9.6). `history()` and `subscribe()` yield the same
   `StreamItem`, so backfill-then-follow is gap-free and duplicate-free.
5. **Security is `web`'s** (`09-architecture.md` §9.6, PRD CR-10): binds
   `127.0.0.1` by default; a non-loopback host **requires** a token; same-origin
   UI and API (no CORS, no cookies, no CSRF story); static serving confined to the
   web root; all agent output rendered as text, never parsed as HTML.
6. **v1 non-goals** (`05-scope.md` §5.2): accounts/auth, teams, file/image
   upload, in-browser file editing, diff-review UI, orchestration views, mobile
   polish, plugin marketplace.
7. **Browser client** must be typed, with reconnect + backfill.
8. **The shipped core entrypoint is the authoritative interface B, supplemented by web's `client-state`.** The PRD's frozen
   sketch (`prds/07-prd/07-interface.md` §7.2) differs from the shipped core interface:
   core later extracted exec specs (`@dirijen/exec`), CLI (`@dirijen/cli`), and UI
   bookkeeping (`workspaces`, `rename`, `archive`, `seen`/`done`, `export`, `policy.load`)
   out of `@dirijen/core` (which live in `src/server/client-state.ts` and
   `src/server/transcript-markdown.ts`), while adding `sessions.nativeHistory`,
   `sessions.setConfig`, `sessions.shell`, `sessions.stopTask`, and `sessions.delete`.
   Per **R1** — interface C maps onto **`packages/core/src/index.ts` as it actually is**,
   plus the client-owned UI persistence/helper routes implemented in `src/server/`.

## 3. Baseline — what already exists

### 3.1 `sample-web-client/` (the skeleton to promote)

| Piece | File | State |
|---|---|---|
| HTTP + SSE server | `server.ts` | loopback default, token guard (constant-time), non-loopback refusal without token, `interactive: true`, graceful shutdown with live SSE clients |
| Interface C wire | `lib/wire.ts` | the full route table as a data table, not a layer; `202` prompt; SSE backfill-then-follow honouring `Last-Event-ID` |
| HTTP helpers | `lib/http.ts` | JSON/body parsing, typed `HttpError` → status mapping |
| Static serving | `lib/static.ts` | web-root containment, no traversal |
| UI (vanilla JS) | `public/` (`app.js`, `ui/*.js`, `styles.css`, `index.html`) | three-column operator console: sidebar (new session, sessions, native import, policy) · thread (transcript, attention, chips, composer) · inspector (raw event stream) |
| Tests | `test/*.test.ts` | boot a real server + real core; a fixture harness replaces the CLI (no binary, no API key); edge/concurrency/reconnect/attention/hostile-input/interface-B suites |

**What the sample proves** (and `web` must keep): DI→HTTP status mapping, SSE
backfill from `since=0`, `Last-Event-ID` replay with no duplicates, attention
idempotency (`accepted` → `already_answered`) and the generation guard
(`stale_generation`), capability-gated controls refused with a typed
`INVALID_STATE`, workspace read-back, `onBusy: queue`, and the whole UI rendered
with `textContent` (untrusted output never parsed as HTML).

**What the sample is not:** a product UI. It is a single-file-per-concern vanilla
app optimised for *debugging core*, with no design system, no framework, no
component model, and no build step.

### 3.2 Interface B — the shipped core surface

From `packages/core/src/contract/api.ts` (`Dirijen`):

- `adapters`: `list` · `get` · `register` · `models` · `login` · `listNative`
- `sessions`: `create` · `get` · `list` · `prompt` · `setModel` · `setMode` ·
  `commands` · `fork` · `resumeLatest` · `interrupt` · `steer` · `resume` ·
  `close` · `messages` · `compact` · `rollback` ·
  `importNative` · `nativeHistory` · `setConfig` · `shell` · `stopTask` ·
  `delete`
- `attention`: `list` · `answer`
- `policy`: `add` · `explain`
- `events`: `subscribe` · `history` · `agentHistory`
- `close`

(UI-owned routes — `workspaces` (`create`/`list`/`get`), `sessions.rename`/`archive`/`seen`,
`sessions.export`, `policy.load`, and `logs` — are implemented in `src/server/`.)

Not mapped on purpose (`src/server/wire.ts` header): `events.agentHistory()` (a
`RunResult` helper a browser does not need) and `adapters.register()` (a server
installs adapters at startup, never over HTTP).

The transcript is core's *projection* (`packages/core/src/contract/message.ts`
`Block` union): `text`, `thinking`, `tool_call`, `diff`, `subagent`, `task`,
`compaction`, `notice`, `retry`, `attention`, `plan`, `usage`, `error` — plus
message-level `role`, `model`, `turnId`, `agentId`. The UI renders this union and
nothing else; an unknown block type is shown as data, never dropped.

## 4. Relationship to the reference UI — the consistency contract

Full detail: [`research/reference-ui-design-system.md`](./research/reference-ui-design-system.md)
(tokens with values and line numbers, build pipeline, 22-primitive inventory, shell,
theme, `pw:` mechanism, reuse table).

**Consistency means the same look and feel, not the same codebase.** `@dirijen/web`
must not depend on `pi-workflow-extensions` or on pi. The two apps share a *design
language* — tokens, primitives, layout grammar — not modules.

### 4.1 The shared foundation (from the reference UI)

| Layer | The reference UI | Verdict for us |
|---|---|---|
| Tokens | `web/core/client/globals.css` — the single palette owner. `:root` light / `.dark` on `<html>`; **hex + `rgba()`** shadcn-named CSS vars, lifted to utilities by `@theme inline` (not HSL triples, not OKLCH). Also owns type/space/radius/z/motion/shadow scales. | **Copy verbatim** (drop `--yarl__*` and `--git-panel-*` if we do not use those libs; note `--file-viewer-*` is *not* in `globals.css`) |
| Breakpoints / variants | `--breakpoint-compact: 721px`, `--breakpoint-wide: 900px`; `dark`, `coarse`, `short-landscape`, `touch-or-compact` custom variants | **Copy verbatim** |
| Primitives | 21 vendored shadcn "new-york" primitives under `core/client/components/ui/*` (Button, Input, Textarea, Select, Label, Card, Badge, Alert, Dialog, Sheet, Popover, DropdownMenu, Tooltip, ScrollArea, Separator, Checkbox, RadioGroup, Switch, Tabs, Collapsible, Toast) + `cn()` in `core/client/lib/utils.ts` | **Copied verbatim** (excluding `Skeleton`), rewired `@/` alias and `StatusTone` |
| Accessibility work | native-`<dialog>` modals with compact bottom-sheet, 44px coarse hit areas baked into Checkbox/Switch/Radio, WCAG-checked palette | **Copy verbatim** — highest-value, hardest to re-derive |
| Theme | `.dark` on `<html>`, storage key + `system` option via `prefers-color-scheme`, **pre-paint inline script** to avoid a flash, `ThemeControl` dropdown | **Copy verbatim** (rename the storage key) |
| Fonts / icons | system font stacks only (no `@font-face`, no font assets); `@phosphor-icons/react` (lucide disallowed) | **Copy verbatim** |
| `responsive.ts` + `shell-layout.ts` | compact-viewport rule + persisted split | **Copy verbatim** (pure, tested, harness-agnostic) |
| `base.css` | legacy shell CSS (`.app-shell`, `.msg-*`) coexisting with Tailwind | **Adapt / drop** — greenfield takes **Tailwind-only**; do not port a second CSS vocabulary |
| Shell (`shell.tsx`) | ~1,140 lines of pi plugin slots, anchors, panel launcher | **Rebuild** — keep only the 3-region skeleton |
| Sidebar / Transcript / Composer | pi data layer wired to `/api/sessions` | **Adapt** — reuse the visual grammar, replace the data layer with interface C |
| Plugin system (`plugin-system/*`, `pw:` kit, `installBrowserStyles`) | out-of-tree plugin marketplace | **Drop in v1** — ship host-only, prefix-free CSS; revisit only if an extension API is added |
| `build.mjs` | esbuild (`splitting: false`, `@`→`src/client` alias, budget check `700 KB` warn / `1400 KB` fail) + Tailwind v4 CLI from CSS; no Vite/PostCSS/tailwind.config | **Adapted** — emits `public/app.js`, `public/app.js.map`, `public/globals.css`, `public/index.html` |

### 4.2 Build pipeline (decided)

Tailwind **v4** driven entirely from CSS (`@tailwindcss/cli`), bundled by **esbuild**
(`splitting: false`) — no Vite, no PostCSS, no `tailwind.config.js`. `globals.css` uses
`@import "tailwindcss" source(none)` plus `@source "../**/*.{ts,tsx}";`. Outputs:
`public/index.html`, `public/app.js` (+ `public/app.js.map`), and `public/globals.css`.
We add no dependency the reference does not already use. This is the one place in the
repo where a **build step exists** — which is precisely why `web` is its own package
(`08-code-patterns.md` §8.1 binds *core* to "no build step", not `web`).

### 4.3 Layout grammar (decided)

Three regions, resizable on wide viewports (≥900px), overlay drawers on compact
(≤720px): **sessions sidebar · main column (header → thread → composer) · detail side
panel**. Reading column capped at `--chat-content-max-width` (800px). User messages
right-aligned; assistant full width. 44px minimum touch targets on coarse pointers;
inputs ≥16px to avoid iOS zoom. Persisted split under a `dirijen-web:` key.

## 5. Architecture of `@dirijen/web`

```
packages/web/
├─ docs/                    PLAN.md + docs/research/*
├─ server.ts                composition root: createDirijen() + wrappers + HTTP + static
├─ build.mjs                esbuild + Tailwind v4 CLI builder
├─ index.html               app HTML template
├─ scripts/dev-fixture.ts   deterministic fixture dev launcher
├─ src/server/              interface C: wire.ts, http.ts, static.ts, client-state.ts, log-buffer.ts, transcript-markdown.ts
├─ src/client/              React app: shell.tsx, main.tsx, attention/, hooks/, theme/, thread/ (+ controls/, logs-panel.tsx), transcript/, components/ui/ (21 primitives), new-session-dialog.tsx, policy-dialog.tsx, styles/
├─ src/shared/              wire types shared by server and client (C's schema)
├─ public/                  built assets (index.html + app.js + app.js.map + globals.css) served at runtime
├─ test/                    build + tsc + node:test (unit + real server + CDP E2E)
└─ package.json · tsconfig.json
```

Boundaries (from `08-code-patterns.md` + R1–R4):

- `src/server/**` may import only `@dirijen/core` and Node stdlib — never
  `src/client/**`.
- `src/client/**` may import only `src/shared/**` and browser APIs — never
  `@dirijen/core` (the browser speaks interface C, not B).
- `src/shared/**` is types-only: the wire schema both halves agree on.

**Composition root & wrapper installation.** `server.ts` is the composition root: it
imports `@dirijen/core`, `type { AgentAdapter } from '@dirijen/core/adapter'`,
`{ type AdapterSpec, defineExecAdapter } from '@dirijen/exec'`, and the four wrapper
packages; `src/server/**` and `src/client/**` never reach for interface A. (`test/fixtures/spec.ts`
uses `ExecAdapterSpec` from `@dirijen/exec`.)

**Deviation from the sample to make explicit:** the sample's server and UI are
the same origin but different languages (TypeScript server, vanilla-JS client,
no build). `web` introduces a build step (TypeScript → browser bundle, Tailwind
for CSS). This is the one place where "no build step" (the repo's core rule) does
*not* apply — and that is exactly why `web` is a separate package.

## 6. Interface C — the shipped browser surface (v1)

Promoted from `sample-web-client/lib/wire.ts` and extended with native history paging
and live log streaming. `src/server/wire.ts` declares **44 routes**:

| Method + path | Handler / Core call |
|---|---|
| `GET /api/health`, `GET /api/info` | local server facts + `adapters.list()` |
| `GET /api/adapters`, `GET /api/adapters/:id` | `adapters.list()` / `adapters.get()` |
| `GET /api/adapters/:id/models` | `adapters.models()` |
| `GET /api/adapters/:id/native` | `adapters.listNative()` |
| `POST /api/adapters/:id/login` | `adapters.login()` |
| `GET/POST /api/workspaces`, `GET /api/workspaces/:id` | `clientState` workspaces |
| `GET/POST /api/sessions` | `sessions.list()` (+ client filters) / `sessions.create()` |
| `POST /api/sessions/resume-latest` | `resumeLatest` / `resume` via `clientState` sorting |
| `POST /api/sessions/resume-native` | `sessions.importNative()` |
| `GET /api/sessions/:id`, `DELETE /api/sessions/:id` | `sessions.get()` / `sessions.delete()` |
| `GET /api/sessions/:id/commands` | `sessions.commands()` |
| `POST /api/sessions/:id/{close,model,mode,config,fork,compact,rollback,shell,interrupt,steer,resume}` | the matching `sessions.*` call |
| `POST /api/sessions/:id/{rename,archive,seen}` | `clientState.{rename,archive,markSeen}` |
| `POST /api/sessions/:id/tasks/:taskId/stop` | `sessions.stopTask()` |
| `POST /api/sessions/:id/prompt` | `sessions.prompt({ await: false })` → `202` |
| `GET /api/sessions/:id/messages`, `.../history`, `.../export` | `sessions.messages()` (with `x-dirijen-seq`) / `sessions.nativeHistory()` / markdown/JSON export |
| `GET /api/attention`, `POST /api/attention/:requestId/answer` | `attention.list()` / `attention.answer()` |
| `POST /api/policy/{explain,load}`, `POST /api/policy` | `policy.explain/add` (`load` reads rules via `readPolicyRulesFile`) |
| `GET /api/events` (SSE) | `events.history()` then `events.subscribe()` |
| `GET /api/logs`, `GET /api/logs/stream` (SSE) | `LogBuffer` stderr ring buffer snapshot + live stream |

SSE framing rules (used by both `/api/events` and `/api/logs/stream`): no `event:` name —
the type travels in `data` so a new event type is never silently missed; `id:` is the
`seq` (or log `id`); a `: connected` comment then 15 s `: ping` heartbeats; honour
`Last-Event-ID`, `?since=` / `?afterId=`, and `backfill=0` on `/api/events`. Browser
SSE uses streaming `fetch()` with `Authorization: Bearer` headers and query cursors.

## 7. v1 UI scope and FR mapping

Full extract with verbatim requirement text: [`research/prd-dirijen-web.md`](./research/prd-dirijen-web.md).

The PRD numbers 13 functional requirements; five bind `web` and one is its own server
requirement. `sample status` = what `sample-web-client` already proves.

| FR | Requirement (source §) | Touches `web` as | sample status | v1 work |
|---|---|---|---|---|
| FR-1 | Adapter discovery — `GET /api/adapters` (`06-requirements.md` §FR-1) | route + new-session picker | satisfied | restyle picker |
| FR-2 | Sessions — `/api/sessions*` CRUD (`§FR-2`) | routes + sidebar | satisfied | restyle sidebar |
| FR-3 | Run a turn — `POST .../prompt` returns **without blocking** (`§FR-3`) | route (`202`, core `await:false`) + composer | satisfied | composer UX, queue/steer |
| FR-4 | Events — `GET /api/events` SSE, `seq`-numbered backfill (`§FR-4`) | SSE route + whole UI | satisfied | typed client, reconnect |
| FR-5 | Attention — `/api/attention*`, `Acceptance` as a value (`§FR-5`) | routes + approval cards + badge | satisfied | card set per kind |
| FR-6 | Normalized event contract, render only frozen types + `raw` (`§FR-6`) | — (rendering) | partial | render the `Block` union exhaustively, unknown → shown |
| FR-7 | Compliance guard — refusal surfaces as **4xx with remediation** (`§FR-7`) | error banner | **not implementable today** — core's `DirijenErrorCode` is 13 codes and **none is auth-related**, and `AuthProfile`'s own doc says core "records this and does not enforce it"; the guard is PRD milestone **M6**. The sample's unmapped→**500** fallback is the correct consequence, not a bug. | render core's error with its `hint`; do **not** invent a 4xx mapping (see §11) |
| FR-8 | Adapter loading (core) | via FR-1 | n/a | — |
| FR-9 | Transcript — `messages()`/`export()`, one tool call = one block (`§FR-9`) | thread | satisfied | restyle thread |
| FR-10 | Core↔web boundary R1–R4 (`§FR-10`) | package structure | satisfied — verified: core's shipped `Dirijen` declares every method the sample calls | CI boundary check; the `/adapter` subpath rule in §5 |
| FR-11 | Chat UI — sidebar, thread, streaming, tool cards, approval cards, composer, new conversation (`§FR-11`) | all (chat) | satisfied (vanilla) | **the rebuild** |
| FR-12 | Status out OSC 7501 (optional) | — | core-only | — |
| FR-13 | **Web server** — `dirijen-web [--port][--host][--token]`; loopback default; non-loopback needs a token; 401 without it; same origin; restart lossless (`§FR-13`) | the server | satisfied | promote as-is |

FR-11 acceptance is the v1 definition of done: **cold load → pick `claude` → stream →
expand a tool card → answer a prompt → see `done` → reload, thread intact.**

FR-11's UI surface (`05-scope.md` §5.2) delivered in v1: conversation list grouped by
workspace with an attention badge · thread from `messages()` with live streaming ·
collapsed inline tool cards · approval cards (permission, question, plan, trust) answered
inline · composer (send · interrupt/stop · steer when the harness supports it) ·
new-conversation form (harness, folder, model, permission mode) · per-conversation live
state (working/blocked/done) · typed browser client with reconnect + backfill · a
first-class **onboarding state** for zero adapters/sessions (`14-open-questions.md` #7).

Non-goals (v1): accounts/auth, teams, file/image upload, in-browser file editing,
diff-review UI, orchestration views, mobile polish, plugin marketplace (`05-scope.md` §5.2).

## 8. Security & compliance (v1 acceptance)

- Loopback bind by default; **refuse to start** on a non-loopback host without a
  token (`--token` / `DIRIJEN_WEB_TOKEN`).
- Token compared in constant time; accepted as `Authorization: Bearer` or
  `?token=` (SSE cannot set headers); the query token is stripped before routing.
- Same origin for UI and API; no CORS surface, no cookies, no CSRF.
- Static serving resolved and confined to the web root; traversal and
  file-looking unknown paths get `404`, never the app shell.
- Every agent-emitted string rendered as text (`textContent` / React text nodes);
  no `dangerouslySetInnerHTML` on untrusted content.
- Unanswered attention never hangs a turn (`turnTimeoutMs`).

## 9. Testing strategy (implemented: 108 tests across 12 files)

- **Server/wire (`wire`, `edge`, `interface-b`, `static`, `security`):** 64 tests across
  5 files booting a real server + real core with `test/fixtures/agent.mjs` (no installed CLI,
  no API key). Covers interface C breadth, `202` prompts, SSE backfill & `Last-Event-ID`,
  attention idempotency + generation guard, transcript projection, export, policy, error→status,
  token guard & bind refusal, web-root containment, bundle safety, concurrency, reconnect/restart,
  hostile input, and misbehaving harnesses.
- **Pure client & unit helpers (`client`, `context-usage`, `ui-helpers`, `fold`, `log-buffer`):**
  29 tests covering `WireClient` SSE reconnect/backfill (`client.test.ts`, 11 tests), context meter
  math (`context-usage.test.ts`, 7 tests), UI helpers (`ui-helpers.test.ts`, 5 tests), transcript
  event folding (`fold.test.ts`, 2 tests), and stderr `LogBuffer` ring-buffer/stream behavior
  (`log-buffer.test.ts`, 4 tests). (`availability(adapter, flag)` & UI components rely on strict
  `tsc` + CDP E2E rather than a separate DOM unit runner.)
- **End-to-end (`test/e2e.test.ts` + `test/e2e-browser.ts`):** 3 headless Chromium CDP tests
  (zero-dependency WebSocket runner; skips if no Chromium binary is present unless
  `DIRIJEN_REQUIRE_E2E=1`) covering realtime session title isolation + prompt streaming + permission
  approval + dialog cancel reset, searchable model picker + custom IDs in dialog & composer, and
  Inspector `Logs` tab live SSE streaming for core runtime logs & events.
- **Contract guard (`test/wire-parity.test.ts`, 5 tests):** asserts every direct-core route maps
  to core cleanly, explicitly listing the 4 non-core utility routes and 6 `clientState` routes.

## 10. Milestones

The PRD's own milestone table (`prds/07-prd/12-milestones.md`) delivers `web` in
**M2 → M2.5 → M3**, with **M4** completing attention end-to-end. "Ship M1 + M2 + M3
before anything in M8 or v2."

| PRD milestone | Deliverable (verbatim) | Our slices |
|---|---|---|
| **M2 — Web server** | "`@dirijen/web` server: HTTP commands + SSE + static assets, driving core in-process; boundary table (ch. 7 §7.5) complete" | **W0**, **W1** |
| **M2.5 — Transcript** | "normalized `Message[]` projection + persistence + `messages()`/`export()` (FR-9)" | **W1** (already in core; `web` exposes it) |
| **M3 — Chat UI** | "sidebar, message thread, streaming replies, tool cards, approval cards, composer, new conversation" — *"yes — the usable product"* | **W2**, **W3**, **W4**, **W5** |
| **M4 — Attention e2e** | "`AttentionRequest` routing, policy engine, approval cards, no-hang defaults" | **W4** |

Ordered slices (each ends green: typecheck + tests):

1. **W0 — extract.** Move the sample's server/wire/http/static into
   `packages/web/src/server` unchanged, behind the same tests. Proves the promotion
   is behaviour-preserving (the mechanical-map rule of §6 holds).
2. **W1 — shared wire types + typed client.** `src/shared` schema; a typed browser
   client with reconnect/backfill. Port the fixture harness and the server suites.
3. **W2 — design system.** Vendor the reference tokens + primitives (§4); replace
   `styles.css`; wire the theme module and pre-paint script.
4. **W3 — shell + thread.** Three-region shell; transcript renders the full `Block`
   union; streaming; tool cards.
5. **W4 — attention.** Approval/question/plan/trust cards; every `AttentionOutcome`;
   capability gating; sidebar badge; no-hang enforced.
6. **W5 — controls.** New-session form, model/mode/config, fork/compact/rollback,
   native import, export, policy panel, onboarding state.
7. **W6 — hardening.** Security acceptance (§8), the end-to-end browser pass, the
   route↔B parity test (§9), README/docs.

### Implementation status

Recorded as the slices land, so this document stays the authority rather than a
snapshot of intent.

| Slice | State | What proves it |
|---|---|---|
| W0 — extract | **done** | the sample's server/wire/http/static promoted unchanged; its 66 promoted server tests across 4 files pass |
| W1 — wire types + typed client | **done** | `src/shared/api.ts` derives types from core + client-state; `test/client.test.ts` (11 tests) pins gap-free/duplicate-free SSE resume and fetching |
| W2 — design system | **done** | 21 shadcn primitives + the token layer vendored; `tsc` clean |
| W3 — shell + thread | **done** | three-region shell (resizable wide / Sheet drawers compact); all 13 `Block` variants with an explicit unknown-variant fallback; live stream verified in a real browser |
| W4 — attention | **done** | 7 kind cards + fallback; all 8 outcomes; all 7 `Acceptance` values distinct, only `accepted` is success; `generation` always sent |
| W5 — controls | **done** | composer (send/stop/queue/steer), new-session dialog (including `Resume existing`), model/mode/config, fork/compact/rollback, modal `PolicyDialog`, gating derived from `availability(adapter, flag)` |
| W6 — hardening | **done** | parity guard (5) + §8 security acceptance (5) incl. the bind-time refusal; build proven end-to-end; `static.test.ts` (6) asserts the built shell and no core code in bundle |
| Post-W6 — realtime streams, logs, search, E2E | **done** | searchable `ModelSearchList` in `NewSessionDialog` & `ModelChip`; Inspector `Overview`/`Tools`/`Logs` tabs (`/api/logs`, `/api/logs/stream`) + `Web logs` header button; headless Chromium CDP E2E (`test/e2e.test.ts`, 3 tests); session title isolation |

**All slices landed.** The FR-11 acceptance pass was run in a real browser against
the fixture harness (`scripts/dev-fixture.ts`, so no CLI is required) and pinned
automated in `test/e2e.test.ts` via headless Chromium CDP.

**Resolved during W3:** `test/static.test.ts` asserted the vanilla sample's
`/styles.css` and `/ui/dom.js`. It now asserts the built shell (`/app.js` +
`/globals.css` + `#root`), and `npm test` builds first so the suite tests the
artefact a browser actually receives.

**Found by the browser, invisible to the Node suite:** the event stream called
`opts.doFetch(...)`, which sets `this` to the options object; Chrome rejects that
with *Illegal invocation*, so the UI sat on "reconnecting" forever while all 11
client tests stayed green (Node tolerates a wrong `this`). `fetch` is now
called as a bare function, with a browser-strict regression test.

**Parity status:** `test/wire-parity.test.ts` asserts direct-core mapping for the 34
core-backed routes and explicitly lists the 4 utility routes (`/api/health`, `/api/events`,
`/api/logs`, `/api/logs/stream`) plus 6 `clientState` routes.

## 11. Open questions and decisions

**Decided by code (implemented):**

- **Authoritative B + `client-state`**: interface C maps onto shipped `@dirijen/core`
  (`Dirijen`), while UI bookkeeping (`workspaces`, `rename`, `archive`, `seen`/`done`,
  markdown export, policy-file reading) lives in `src/server/`.
- **Build tooling**: esbuild (`splitting: false`) + Tailwind v4 CLI, no Vite — consistent with
  the reference UI.
- **Transport**: SSE (`/api/events` and `/api/logs/stream`), not WebSocket.
- **Token model** for non-loopback binds: a static bearer token (`--token` / `DIRIJEN_WEB_TOKEN`).
- **Session persistence**: core snapshots/logs + `workspaces.json` and `ui-sessions.json` in `stateDir`; browser-derived titles cached in `localStorage`.
- **FR-7 is a core-side dependency, not a `web` bug.** Core's `DirijenErrorCode` has 12 codes
  and none is auth-related; `AuthProfile`'s own doc says core "records this and does not enforce
  it" (`packages/core/src/contract/adapter.ts`). `web` renders core's error and its `hint`, and
  maps a status only if core adds an auth code.
- **Render the shipped event/transcript model, not the PRD sketch.** `StreamItem` is
  **2-arm** (`stream: 'agent' | 'runtime'`), the agent stream carries **28** event
  types, and `message.ts` has **13** `Block` variants. Render all 13 blocks; show an unknown
  variant as data, never drop it.
- **Steer capability**: currently gated on `capabilities` / long-lived session heuristics (`availability` + core's `INVALID_STATE` hint); adding an explicit `capabilities.steer` flag remains optional.
- **Session titles**: derived locally from the first prompt (`src/client/thread/session-title.ts`, cached per session in `localStorage`) when not overridden by `rename` or harness title.
- **Workspaces**: implicit-per-`cwd` created on demand and persisted in `clientState` (`workspaces.json`).

**Open (external PRD/multi-instance debts):**

1. **`createdAt`/`seq` cursors are per-core-instance** (`14-open-questions.md` #5).
   Two cores on one machine produce non-comparable `seq`s. Document it; do not
   assume a global counter.
2. **PRD internally inconsistent on delete vs close** and **omits `policy.add`/`policy.load` / `workspaces`** from §7.5: follow the shipped code; update the external PRD when touching upstream docs.

## 12. Non-goals (v1)

Accounts/auth · teams · file/image upload · in-browser file editing · diff-review
UI · orchestration views · mobile polish · plugin marketplace · WebSocket
transport · multi-machine.
