# `@dirijen/web` — implementation plan (v1)

| | |
|---|---|
| **Status** | Draft 2 — architecture, UI contract, FR mapping and milestones fixed |
| **Branch** | `feat/dirijen-web` |
| **Package** | `packages/web` → `@dirijen/web` |
| **Depends on** | `@dirijen/core` (interface B only) + web tooling |
| **PRD** | `prds/07-prd/` (§5 scope, §6 requirements, §7 interface, §8 code patterns, §9 architecture, §10 compliance, §12 milestones) |
| **Reference UI** | `pi-workflow-extensions/web` — the visual/structural north star (see §4) |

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
6. **v1 non-goals** (`05-scope.md` §5.2): accounts/auth, teams, teams, file/image
   upload, in-browser file editing, diff-review UI, orchestration views, mobile
   polish, plugin marketplace.
7. **Browser client** must be typed, with reconnect + backfill.
8. **The shipped core entrypoint is the authoritative interface B.** The PRD's frozen
   sketch (`prds/07-prd/07-interface.md` §7.2) declares a much narrower B than the code
   that exists: the working sample already consumes 23 methods that §7.2 does not list
   (the research's §9.1 enumerates every one)
   (`adapters.models/listNative/login`, `sessions.setModel/setMode/setConfig/commands/
   fork/compact/rollback/rename/archive/seen/delete/importNative/resumeLatest/shell/
   stopTask`, `policy.add`, `events.history`), and `StreamItem` (2-arm, carrying 28
   agent event types) supersedes the 4-variant `DirijenEvent` sketch. Per **R1** —
   "imports `@dirijen/core` (the entrypoint) and nothing deeper" — interface C maps
   onto **`packages/core/src/index.ts` as it actually is**, and the PRD §7.2/§7.5
   sketches are treated as superseded. **Verified in review:**
   `packages/core/src/contract/api.ts` declares all 23 of those methods, so the
   sample is R1/R2-compliant and the PRD tables are the stale artifact. The plan
   records this as a documentation debt to fix in the PRD, not a licence for `web` to
   invent B methods.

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

### 3.2 Interface B — the surface `web` must expose

From `packages/core/src/contract/api.ts` (`Dirijen`):

- `adapters`: `list` · `get` · `register` · `models` · `login` · `listNative`
- `workspaces`: `create` · `list` · `get`
- `sessions`: `create` · `get` · `list` · `prompt` · `setModel` · `setMode` ·
  `commands` · `fork` · `resumeLatest` · `interrupt` · `steer` · `resume` ·
  `close` · `messages` · `export` · `seen` · `compact` · `rollback` ·
  `importNative` · `rename` · `archive` · `setConfig` · `shell` · `stopTask` ·
  `delete`
- `attention`: `list` · `answer`
- `policy`: `load` · `add` · `explain`
- `events`: `subscribe` · `history` · `agentHistory`
- `close`

Not mapped on purpose (`lib/wire.ts` header): `events.agentHistory()` (a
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
| Primitives | 22 vendored shadcn "new-york" primitives under `core/client/components/ui/*` (Button, Input, Textarea, Select, Label, Card, Badge, Alert, Dialog, Sheet, Popover, DropdownMenu, Tooltip, ScrollArea, Separator, Checkbox, RadioGroup, Switch, Tabs, Collapsible, Toast, Skeleton) + `cn()` in `core/client/lib/utils.ts` | **Copy verbatim**, then rewire `@/` alias and `StatusTone` |
| Accessibility work | native-`<dialog>` modals with compact bottom-sheet, 44px coarse hit areas baked into Checkbox/Switch/Radio, WCAG-checked palette | **Copy verbatim** — highest-value, hardest to re-derive |
| Theme | `.dark` on `<html>`, storage key + `system` option via `prefers-color-scheme`, **pre-paint inline script** to avoid a flash, `ThemeControl` dropdown | **Copy verbatim** (rename the storage key) |
| Fonts / icons | system font stacks only (no `@font-face`, no font assets); `@phosphor-icons/react` (lucide disallowed) | **Copy verbatim** |
| `responsive.ts` + `shell-layout.ts` | compact-viewport rule + persisted split | **Copy verbatim** (pure, tested, harness-agnostic) |
| `base.css` | legacy shell CSS (`.app-shell`, `.msg-*`) coexisting with Tailwind | **Adapt / drop** — greenfield takes **Tailwind-only**; do not port a second CSS vocabulary |
| Shell (`shell.tsx`) | ~1,140 lines of pi plugin slots, anchors, panel launcher | **Rebuild** — keep only the 3-region skeleton |
| Sidebar / Transcript / Composer | pi data layer wired to `/api/sessions` | **Adapt** — reuse the visual grammar, replace the data layer with interface C |
| Plugin system (`plugin-system/*`, `pw:` kit, `installBrowserStyles`) | out-of-tree plugin marketplace | **Drop in v1** — ship host-only, prefix-free CSS; revisit only if an extension API is added |
| `build.mjs` | esbuild (ESM, splitting, `@`→`core/client` alias, budget check) + Tailwind v4 CLI from CSS; no Vite/PostCSS/tailwind.config | **Adapt** — keep structure, change `entryPoints` and the two CLI inputs, drop plugin-halves/gallery/import-map |

### 4.2 Build pipeline (decided)

Tailwind **v4** driven entirely from CSS (`@tailwindcss/cli`), bundled by **esbuild** —
no Vite, no PostCSS, no `tailwind.config.js`. `globals.css` uses
`@import "tailwindcss" source(none)` plus an explicit `@source "./**/*.{ts,tsx}"`.
Outputs: one HTML entry, one JS bundle, one compiled CSS. We add no dependency the
reference does not already use. This is the one place in the repo where a **build step
exists** — which is precisely why `web` is its own package (`08-code-patterns.md` §8.1
binds *core* to "no build step", not `web`).

### 4.3 Layout grammar (decided)

Three regions, resizable on wide viewports (≥900px), overlay drawers on compact
(≤720px): **sessions sidebar · main column (header → thread → composer) · detail side
panel**. Reading column capped at `--chat-content-max-width` (800px). User messages
right-aligned; assistant full width. 44px minimum touch targets on coarse pointers;
inputs ≥16px to avoid iOS zoom. Persisted split under a `dirijen-web:` key.

## 5. Architecture of `@dirijen/web`

```
packages/web/
├─ docs/PLAN.md            ← this file
├─ server.ts               ← composition root: createDirijen() + HTTP + static
├─ src/server/             ← interface C: routes, SSE, static, token guard
├─ src/client/            ← React app: shell, thread, sidebar, attention, composer
├─ src/shared/            ← wire types shared by server and client (C's schema)
├─ public/                ← built assets (index.html + bundle + css) served at runtime
├─ test/                  ← tsc + node:test, real server + fixture harness
└─ package.json · tsconfig.json
```

Boundaries (from `08-code-patterns.md` + R1–R4):

- `src/server/**` may import only `@dirijen/core` and Node stdlib — never
  `src/client/**`.
- `src/client/**` may import only `src/shared/**` and browser APIs — never
  `@dirijen/core` (the browser speaks interface C, not B).
- `src/shared/**` is types-only: the wire schema both halves agree on.

**R1 and the `/adapter` subpath.** R1 says: import `@dirijen/core` and nothing deeper.
The composition root still has to install wrapper packages, which needs the interface‑A
`AdapterSpec` type — and the entrypoint re-exports `AgentAdapter` but **not**
`AdapterSpec`. Decision:

- wrapper installation lives at the package root (`server.ts`), the only place that
  touches interface A;
- there it uses a **type-only** import of the declared public subpath
  `@dirijen/core/adapter` (a real `exports` entry, not an internal module) — exactly
  as the sample's `server.ts` does;
- `src/server/**` and `src/client/**` never reach for A;
- if the subpath import proves awkward, the fix is to ask core to re-export
  `AdapterSpec` from the entrypoint — an *additive* B change, which R2 permits.

**Deviation from the sample to make explicit:** the sample's server and UI are
the same origin but different languages (TypeScript server, vanilla-JS client,
no build). `web` introduces a build step (TypeScript → browser bundle, Tailwind
for CSS). This is the one place where "no build step" (the repo's core rule) does
*not* apply — and that is exactly why `web` is a separate package.

## 6. Interface C — the frozen browser surface (v1)

Promoted from `sample-web-client/lib/wire.ts`, which is already the mechanical
map. Nothing new is invented here. The sample declares **41 routes**; every one is
covered below (verified route-by-route against `lib/wire.ts`).

| Method + path | Core call |
|---|---|
| `GET /api/health`, `GET /api/info` | local server facts + `adapters.list()` |
| `GET /api/adapters`, `GET /api/adapters/:id` | `adapters.list()` / `adapters.get()` |
| `GET /api/adapters/:id/models` | `adapters.models()` |
| `GET /api/adapters/:id/native` | `adapters.listNative()` |
| `POST /api/adapters/:id/login` | `adapters.login()` |
| `GET/POST /api/workspaces`, `GET /api/workspaces/:id` | `workspaces.*` |
| `GET/POST /api/sessions` | `sessions.list()` / `sessions.create()` |
| `POST /api/sessions/import`, `POST /api/sessions/resume-latest` | `importNative` / `resumeLatest` |
| `GET /api/sessions/:id`, `DELETE /api/sessions/:id` | `sessions.get()` / `sessions.delete()` |
| `POST /api/sessions/:id/{close,model,mode,config,commands,fork,compact,rollback,rename,archive,shell,seen,interrupt,steer,resume}` | the matching `sessions.*` call |
| `POST /api/sessions/:id/tasks/:taskId/stop` | `sessions.stopTask()` |
| `POST /api/sessions/:id/prompt` | `sessions.prompt({ await: false })` → `202` |
| `GET /api/sessions/:id/messages`, `.../export` | `sessions.messages()` / `sessions.export()` |
| `GET /api/attention`, `POST /api/attention/:requestId/answer` | `attention.list()` / `attention.answer()` |
| `POST /api/policy/{explain,load}`, `POST /api/policy` | `policy.explain/add/load` |
| `GET /api/events` (SSE) | `events.history()` then `events.subscribe()` |

SSE framing rules (keep exactly): no `event:` name — the type travels in `data`
so a new event type is never silently missed; `id:` is the `seq`; a `: connected`
comment then 15 s `: ping` heartbeats; honour `Last-Event-ID` and `?since=`;
`backfill=0` opts a fresh client out.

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

## 9. Testing strategy

- **Server/wire:** promote the sample's suites — they already run a real server
  and real core with a fixture harness, so no installed CLI and no API key.
  Keep: adapter listing vs probing, session lifecycle, `202` prompts, SSE backfill
  and `Last-Event-ID`, attention idempotency + generation guard, transcript
  projection, export, policy, error→status mapping, token guard, web-root
  containment, interface-B breadth, concurrency, reconnect/restart, hostile
  input, misbehaving-harness edge cases.
- **Client:** component/hook tests for the transcript `Block` union (every block
  type renders, unknown type shown not dropped), attention cards (each
  `AttentionOutcome`), capability gating (`can(flag)`), and reconnect state.
- **End-to-end:** one headless-browser pass over the real server — session flow,
  held turn with Queue, and a fixture harness declaring every capability.
- **Contract guard:** a test asserting every route in interface C maps to exactly
  one core call (the mechanical-map rule), so a route that grows logic fails CI.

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
| W0 — extract | **done** | the sample's server/wire/http/static promoted unchanged; its 65 suites pass against the promoted copy |
| W1 — wire types + typed client | **done** | `src/shared/api.ts` derives every type from core's own `Dirijen`; 9 tests pin the gap-free/duplicate-free resume |
| W2 — design system | **done** | 22 primitives + the token layer vendored; `tsc` clean |
| W3 — shell + thread | **done** | three-region shell (resizable wide / Sheet drawers compact); all 13 `Block` variants with an explicit unknown-variant fallback; live stream verified in a real browser |
| W4 — attention | **done** | 7 kind cards + fallback; all 8 outcomes; all 7 `Acceptance` values distinct, only `accepted` is success; `generation` always sent |
| W5 — controls | **done** | composer (send/stop/queue/steer), new-session form, per-capability controls, policy panel; gating derived from core's flags, refusals print core's own code+hint |
| W6 — hardening | **done** | parity guard (5) + §8 security acceptance (5) incl. the bind-time refusal; build proven end-to-end; `static.test.ts` asserts the built shell and that the bundle carries no core code |

**All slices landed.** The FR-11 acceptance pass was run in a real browser against
the fixture harness (`scripts/dev-fixture.ts`, so no CLI is required): onboarding →
create (auto-opened) → prompt streams → `Glob` tool card done → permission ask
answered `allow` → `done` → reload rebuilds the thread from `messages()` with the
prompt, thinking, plan, tool card, answered ask, final text and usage all intact.

**Resolved during W3:** `test/static.test.ts` asserted the vanilla sample's
`/styles.css` and `/ui/dom.js`. It now asserts the built shell (`/app.js` +
`/globals.css` + `#root`), and `npm test` builds first so the suite tests the
artefact a browser actually receives.

**Found by the browser, invisible to the Node suite:** the event stream called
`opts.doFetch(...)`, which sets `this` to the options object; Chrome rejects that
with *Illegal invocation*, so the UI sat on "reconnecting" forever while all 9
passing client tests stayed green (Node tolerates a wrong `this`). `fetch` is now
called as a bare function, with a browser-strict regression test.

**M2 done-condition:** the §7.5 boundary table is complete — every route has a core
method behind it, and our parity test asserts it.

## 11. Open questions and decisions

**Decided by this plan** (so they are not re-opened):

- **Authoritative B** = the shipped `@dirijen/core` entrypoint, not PRD §7.2 (§2
  decision 8). Action: fix the PRD text as documentation debt.
- **Build tooling**: esbuild + Tailwind v4 CLI, no Vite — consistent with the
  reference UI (`14-open-questions.md` #3 leaned "Vite is fine"; we take the
  reference's zero-extra-tooling route instead, since parity matters more).
- **Transport**: SSE, not WebSocket (`14-open-questions.md` #4).
- **Token model** for non-loopback binds: a static bearer token
  (`14-open-questions.md` #6).
- **No `web`-owned server state** (R4); a `web` restart is lossless.
- **FR-7 is a core-side dependency, not a `web` bug (verified).** Core's
  `DirijenErrorCode` has 13 codes and none is auth-related; `AuthProfile`'s own doc
  says core "records this and does not enforce it"
  (`packages/core/src/contract/adapter.ts`); the guard is PRD milestone **M6**. A
  refusal therefore cannot surface as a typed 4xx today. Decision: `web` renders
  core's error and its `hint`, and maps a status **only** when core ships an auth
  code — a one-line change in `lib/http.ts`.
- **Render the shipped event/transcript model, not the PRD sketch.** `StreamItem` is
  **2-arm** (`stream: 'agent' | 'runtime'`), the agent stream carries **28** event
  types, and `message.ts` has **13** `Block` variants (the PRD's FR-9 sketch lists 6,
  its §7.2 sketch 4 `DirijenEvent` kinds). Render all 13 blocks; show an unknown
  variant as data, never drop it.

**Open — needs a decision before or during implementation:**

1. **`createdAt`/`seq` cursors are per-core-instance** (`14-open-questions.md` #5).
   Two cores on one machine produce non-comparable `seq`s. Document it; do not
   assume a global counter.
2. **Steer capability is not expressible.** `AdapterInfo.session.longLived` cannot
   distinguish "can steer" from "can queue and switch live" (sample README; ACP can
   queue/switch but not steer). Options: (a) show Steer for all long-lived harnesses
   and let core's refusal explain it (today's behaviour); (b) add a `steer` capability
   flag to the contract — a **contract change**, so it needs sign-off.
3. **Session titles**: derive locally from the first prompt
   (`14-open-questions.md` #9).
4. **Workspaces visible or implicit?** Leaning "visible-but-implicit: one per cwd,
   named on demand" (`14-open-questions.md` #8).
5. **PRD internally inconsistent on delete vs close**: §7.5 maps
   `DELETE /api/sessions/:id` to `sessions.close()`, while FR-2/§7.2 give `close()`
   its own call and the sample separates them. Follow the **code** (separate), record
   the PRD fix.
6. **PRD §7.5 omits `policy.add`/`policy.load` and `workspaces.get`**, which the UI
   needs (non-asking-harness unblocking). Follow the code; record the PRD fix.

## 12. Non-goals (v1)

Accounts/auth · teams · file/image upload · in-browser file editing · diff-review
UI · orchestration views · mobile polish · plugin marketplace · WebSocket
transport · multi-machine.
