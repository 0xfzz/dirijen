# `@dirijen/web`

The Dirijen **web chat UI**: a browser app for driving installed coding-agent harnesses (for
example Claude Code, Codex, OpenCode, Antigravity, Pi, or Command Code), plus the `Bun.serve` + `Hono` server that feeds it.

It is a *consumer* of [`@dirijen/protocol`](../protocol), exactly as an orchestrator would be.
It adds no harness knowledge of its own.

## The three jobs

In order ([`ARCHITECTURE.md`](../../ARCHITECTURE.md)), and nothing else:

1. **host one core instance** — `createDirijen()` once per server;
2. **expose core over HTTP + SSE** — a *mechanical* 1:1 mapping of interface B onto
   our own wire (interface C);
3. **render a chat UI** — against those routes, never against core directly.

If a chat capability cannot be expressed through interface B, the fix belongs in
**B**, not here.

A harness is **discovered, not imported**: `src/server/harnesses/discovery.ts` scans the
tier roots (`cli` → `workspace` → `user` / `npm` → `plugin` → `builtin`), `storage.ts` owns the
managed install directory, and `manager.ts` loads a manifest, imports its entry, calls
`createAdapter(settings)`, and registers the result with core — hot, and undoable.
No adapter package is a dependency of this package. Host-shipped resources (bundled plugins,
builtin skills, and builtin harness adapters) resolve from explicit `StartOptions` overrides,
a `dirijen.host.json` manifest, or package-relative packaged/workspace layouts through
`src/server/plugins/host-resources.ts`; no monorepo-relative `../../` path or
`@dirijen/adapter-*` package-name assumption is required. `--no-default-adapters` skips the
builtin adapter discovery scope; `--adapter` / `--adapter-dir` add roots, exactly as the CLI
does. That is rule **R2**, and it is what makes this package evidence that core's API is
complete rather than merely plausible.

Plugins use the same trusted discovery model: host-shipped bundled plugins are registered from
the explicit `builtin` source tier, while project-local (`./plugins` and `./.ansambel/plugins`)
and global user (`~/.dirijen/plugins`) sources stay `user` tier.
`--safe-mode` boots only the bundled `builtin` tier — workspace/user plugins stay disabled even
if their manifest claims `layer: 'builtin'`. Plugin and adapter discovery share the SDK manifest
reader (`dirijen.plugin.json` or `package.json#dirijen` for plugins; `dirijen.adapter.json`,
`package.json#dirijenAdapter`, or adapter-shaped `package.json#dirijen` for harnesses).
Plugin asset URLs and cache revisions derive from manifest `client`/`styles` entries inside `dist/`,
local installs resolve relative paths against the host `cwd`, KV routes require `storage:kv`
(`wire:routes` is not a substitute), and the declarative protected-prefix registry blocks overrides
of `/api/auth`, `/api/plugins`, `/api/adapters`, and `/api/coordination`.

```
   web  ─┐
         ├──▶  B: Dirijen   (the one surface every consumer shares)
  orch  ─┘
```

## Run it

```bash
bun install
cp ../../.env.example .env         # configure the web server in .env (loaded automatically via loadCliEnvFiles)
bun run build                      # Bun.build -> public/app.js, Tailwind v4 CLI -> public/globals.css, PWA -> public/sw.js + manifest + icons
bun start                          # http://127.0.0.1:<DEFAULT_WEB_PORT> (default 8788)

# behind an HTTPS reverse proxy / tunnel on port 9000
DIRIJEN_WEB_PASSWORD="$(openssl rand -hex 24)" bun server.ts --port 9000 --host 0.0.0.0 --trust-proxy

# explicit local loopback opt-out (dev only; forbidden on non-loopback binds)
bun server.ts --no-auth
```

| Flag | Env var (`.env`) | Default | Meaning |
|---|---|---|---|
| `--port` | `DIRIJEN_WEB_PORT` | `DEFAULT_WEB_PORT` (8788) | TCP port |
| `--host` | `DIRIJEN_WEB_HOST` | `127.0.0.1` | Bind host (`--no-auth` is refused on non-loopback binds) |
| `--password` | `DIRIJEN_WEB_PASSWORD` | — | Login passphrase (also `--token` / `DIRIJEN_WEB_TOKEN`); required unless `--no-auth` on loopback |
| `--password-file` | `DIRIJEN_WEB_PASSWORD_FILE` | — | File holding the login passphrase |
| `--no-auth` | `DIRIJEN_WEB_NO_AUTH` | `false` | Explicitly disable auth on loopback only (boolean env value) |
| `--trust-proxy` | `DIRIJEN_WEB_TRUST_PROXY` | `false` | Respect `X-Forwarded-Proto`/`X-Forwarded-Host`/`X-Forwarded-For` behind an HTTPS reverse proxy |
| `--safe-mode` | `DIRIJEN_WEB_SAFE_MODE` | `false` | Boot only the bundled `builtin` plugin tier |
| `--trust-local-code` | — (flag only) | `false` | Approve local (non-bundled, non-`~/.dirijen`) plugins and adapters, and this repository's `.dirijen/worktree.json`, at their current contents; [details](docs/03-security-and-ops.md) |
| `--skip-integration-hooks` | — (flag only) | `false` | Integrate participant work without running git hooks; [details](docs/03-security-and-ops.md) |
| `--run-token-budget` | — (flag only) | unlimited | Tokens each coordination run may spend. Kept in the state database until changed; `off` removes it; [details](../coordination/docs/06-spend-budgets.md) |
| `--run-cost-budget` | — (flag only) | unlimited | USD each coordination run may spend, with the same rules |
| — | `DIRIJEN_WEB_ALLOWED_HOSTS` | — | Extra `Host` names accepted with `--no-auth` (comma-separated) |
| `--state-dir` | `DIRIJEN_STATE_DIR` | `<home>/.dirijen` | Global Dirijen config/state directory holding `dirijen.db` (core sessions, attention, event log, plus web workspaces, drafts, auth and plugin state). Relative flag/env paths resolve against `cwd`. Working-directory artifacts (attachments, worktrees, workspace plugins/adapters/catalog) live under `<cwd>/.ansambel`. |
| `--attention-timeout` | `DIRIJEN_WEB_ATTENTION_TIMEOUT_MS` | `0` (wait) | Deny an unanswered ask after this many ms, with a countdown on its card (duration suffixes accepted in env). `--turn-timeout` / `DIRIJEN_WEB_TURN_TIMEOUT_MS` are deprecated aliases |
| — | `DIRIJEN_ADAPTERS` / `DIRIJEN_WEB_ADAPTER_DIRS` | — | Adapter specifiers / additional adapter roots (comma-separated) |
| — | `DIRIJEN_WEB_PLUGIN_DIRS` | — | Additional plugin roots (comma-separated) |
| `--env-file` | — | auto `.env` | Load a specific env file (`process.loadEnvFile`); defaults to `.env` in cwd, package root, or repo root |

State-root, timeout, auth, adapter, plugin, CLI, and coordination variables are enumerated with
safe placeholders in the root [`.env.example`](../../.env.example). Invalid env values fail fast at
startup with an `EnvError` naming the key and raw value.

For local UI work with no external CLI or API key, `bun scripts/dev-fixture.ts` boots the
server on `DEFAULT_DEV_FIXTURE_PORT` (8792) against the deterministic fixture harness (supports
`--port`, `--state-dir`, `--ask`, `--no-perm`).

`Ctrl+C` (or `SIGTERM`) closes sessions and exits. A second one stops waiting, kills the harness
process trees and exits with status 130.

The installed command is `dirijen-web`, and the package entrypoint is `server.ts`
(`startServer()`), so a test or another program can boot it in-process.

## Compiled server

```bash
bun run build          # the client and plugin servers it serves and embeds
bun run build:server   # dist/dirijen-web
./dist/dirijen-web --port 9000
```

One program with the server, the built-in adapters and the bundled plugins,
compiled with bytecode: it starts about three times faster than `bun server.ts`
and uses less memory. It belongs to the checkout that built it, which it reads
`public/`, manifests and skill files from. A source file changed since the build
is loaded from disk; rebuild after updating Bun or the sources.

## Load on demand

The shell (sidebar and header) loads first. The chat view, Markdown,
highlighting, file previews and attention cards are fetched when first shown
(`src/client/lib/deferred.tsx`), and ahead of time once the session list is up.
`bun run bench:bundle` limits what `app.js` loads before it can run.

## Architecture

```
packages/web/
├─ server.ts                  composition root: createDirijen() + HarnessProvider registry + HTTP/SSE + static
├─ build.mjs                  Bun.build + Tailwind v4 CLI + asset copier
├─ index.html                 HTML shell + pre-paint theme script
├─ components.json            shadcn/ui lint configuration (validated against `@dirijen/web-sdk/ui`)
├─ bench/                     local benchmark suites (`bun run bench`: bundle, server, state-sse, engines, browser, memory)
├─ scripts/dev-fixture.ts     local dev launcher backed by test/fixtures/spec.ts
├─ scripts/lint-shadcn.ts     enforces shadcn primitives, tokens, icons, and gallery coverage
├─ src/server/                Hono router (`router.ts`, `wire.ts`, `routes/*`), `http-server.ts`, `auth/`, `harnesses/`, `harness-registry.ts`, `builtin-tools.ts`, `caches.ts`, `policy-file.ts`, `security-headers.ts`, `static.ts`, `client-state.ts`, `state/*` (`workspace-service`, `pane-service`, `sqlite-db`), `files/*`, `git/*`, `plugins/*`, `shared/`, log-buffer, transcript-markdown
├─ src/client/                React app: `main.tsx`, `shell.tsx`, `assets/`, `attention/`, `auth/`, `components/`, `composer/`, `coordination/`, `display/`, `files/` (with `previewers/` + Flyfish universal viewer), `gallery/`, `git/`, `harnesses/`, `hooks/`, `lib/`, `panels/`, `plugins/`, `pwa/`, `router/`, `settings/`, `sidebar/`, `styles/`, `theme/`, `thread/` (with multi-pane tabs/grid + CWD/git context bar), `transcript/`
├─ public/                    build output (`index.html`, `app.js`, `app.js.map`, `globals.css`, `theme-init.js`, `manifest.webmanifest`, `sw.js`, `icons/`, `chunks/`, `file-viewer/`), served at runtime
└─ test/                      lint:ui + build + tsc + unit/server/wire-parity/perf-guard/git-file/multi-pane/responsive/Chromium CDP E2E tests
```

### Boundaries

| Rule | Meaning |
|---|---|
| **R1** | Core domain code uses `@dirijen/protocol` (interface B). At the composition root (`server.ts`), the host imports only adapter *types* (`AgentAdapter` from `@dirijen/protocol/adapter`, `AdapterSpec` from `@dirijen/exec`), and concrete wrappers arrive through manifest/directory discovery — never as package dependencies. |
| **R2** | Harness-agnostic protocol capabilities belong in core (B); UI-only ergonomics (`workspaces`, `panes`, `rename`, `archive`, `seen` / `'done'`, markdown export, policy-file loading, and stderr log streaming) live in `src/server/` (`client-state.ts`, `state/pane-service.ts`, `log-buffer.ts`, `transcript-markdown.ts`). |
| **R3** | Core never imports `web`. Dependency direction is one-way: `web → core`. |
| **R4** | Conversation logs and core snapshots survive server restarts in `<stateDir>/dirijen.db` (core's `core_*` tables); web keeps workspaces, saved panes, session ownership, drafts, prompt history, attachments, auth and plugin state in additional tables in that same SQLite file. Browser-derived session titles also cache in `localStorage`, and `LogBuffer` holds an in-memory 1,000-entry stderr ring buffer. |

`src/server/**` may import `@dirijen/protocol`; `src/client/**` may not — the browser
speaks interface C via `@dirijen/web-sdk` and `@dirijen/web-sdk/client`, whose
shared contracts are `import type` over core so the browser bundle contains
**zero core code**.

### PWA & cache invalidation

`src/client/pwa/` holds the manifest, icons, and the service-worker template.
`build.mjs` stamps `public/sw.js` with a content hash of the emitted shell
(`app.js`, `globals.css`, `index.html`, `theme-init.js`) and appends
`?v=<content hash>` to every bundle URL in `index.html` and in the worker's
precache list. A new build therefore changes both the cache name and the asset
URLs, so the next load fetches the fresh bundle instead of a stale cache hit. On
activation the worker deletes every older `dirijen-shell-*` cache, and an open
tab polls `/sw.js` (plus re-checks on focus/visibility) and reloads once when
the new worker takes control. Navigations are network-first (cached shell only
as an offline fallback), assets are stale-while-revalidate, and `/api/*` is
never cached. Registration is skipped for the `--watch` build.

## Interface C & UI surfaces

142 HTTP/SSE routes mounted across 19 route modules through `src/server/wire.ts` and `src/server/routes/*`.
Core-backed routes map cleanly onto interface B (enforced by `test/wire-parity.test.ts`,
which explicitly exempts utility/client-owned routes for `/api/health`, `/api/auth/*`,
`/api/logs*`, `/api/fs/*`, `/api/workspaces*`, `/api/panes*`, `/api/attachments*`, `/api/media/:id`,
drafts/history, and `/api/plugins/*`, adding `POST /api/plugins/:id/reload` and `GET/PUT/DELETE /api/plugins/:id/kv`;
harness control-plane routes in `/api/adapters/*` (19 total) are held to the same rule one level up —
each must call the host's `AdapterHarnessManager`). Notable additions beyond basic session CRUD include
`POST /api/auth/{login,refresh,logout}` and `GET /api/auth/status`, `GET/POST/PATCH/DELETE /api/panes*`,
`POST /api/sessions/resume-native` (`importNative`), `GET /api/sessions/:id/history` (`nativeHistory`),
`GET /api/sessions/:id/mcp` (`mcpServers`), `GET /api/sessions/:id/files/*`,
`GET /api/sessions/:id/git/*` (including `GET /api/sessions/:id/git/context`), `x-dirijen-seq` on `GET /api/sessions/:id/messages`, auth-protected immutable tool-media reads at `GET /api/media/:id`, and live
diagnostics at `GET /api/logs` and `GET /api/logs/stream`.

One deliberate departure: `POST /api/sessions/:id/prompt` answers **202** as soon as
the turn *starts* (`await: false` is core's own semantics). A turn can legitimately
block for minutes on a human; an HTTP request must not. Progress arrives on the SSE
stream, which is the API.

An ask on such a turn waits for its answer (see `--attention-timeout`), and interrupting
the turn releases it. A prompt queued with `onBusy: 'queue'` is journaled in
`dirijen.db`; if it can no longer run (including after a restart) the thread shows it as
not run, and it is never replayed.

SSE framing rules that matter (used by both `/api/events` and `/api/logs/stream`): **no
`event:` name** (the type travels in `data`, so a new event type is never silently
missed), `id:` carries the `seq` (or log entry `id`), a `: connected` comment then
15 s `: ping` heartbeats, and `Last-Event-ID`/`?since=` (or `?afterId=`) are honoured so
reconnects are gap-free and duplicate-free. The browser client uses streaming `fetch()`
with `Authorization: Bearer` headers, proactive + reactive refresh on `401`, and
`HttpOnly` cookies (never placing auth tokens in URL query strings).

Key UI workflows in `src/client/`:
- **Path routing & self-hosted extensions**: `/session/<id>`, `/pane/<id>` (a saved pane, the only form a split takes), `/plugins`, `/gallery`, plus plugin-contributed overlay pages (`ExtensionPoints.overlayPage`); legacy `?session=`/`?pane=` links are rewritten once on boot. Built-in pages, sidebar views (`ExtensionPoints.sidebarView`), inspector panels (`ExtensionPoints.inspectorPanel`), file previewers (`ExtensionPoints.filePreviewer`), composer completion providers (`ExtensionPoints.completionProvider`), `<ScopeProvider>` subtrees, `HostStore`, `CommandBus`, `<ActionBar>` / `<ActionMenuItems>`, and SSE `plugin.lifecycle` hot-sync (`?rev=`) use the exact same extension substrate exposed to external plugins.
- **Needs you inbox**: every waiting agent across sessions and runs, `Cmd/Ctrl+J` to jump to the next one, and opt-in browser notifications ([details](docs/02-features-and-api.md#needs-you-inbox)).
- **Three-region shell & consolidated chrome**: resizable sessions sidebar (workspace-grouped cards with deterministic OKLab surface accents, `Panes` section, `Active`/`Archived` tabs, `Cmd/Ctrl+K` filter, compact `⋯` new menu & `Tools & settings` footer menu), main thread (`OnboardingState`, `WorkspacePaneBar` multi-pane split tabs & layout templates up to 4 concurrent panes with 1 shared composer, split pickers prioritizing Dirijen-created/named sessions over adopted CLI history, mobile swipe modes via `pane-swipe-intent.ts`, `SessionCwdContextBar` showing full CWD path + live git branch/dirty popover, `TranscriptView` with `Load older` native history paging, slash-command / `@file` / past-prompts & mode menus under composer `+`, attachment uploads/previews, composer model pill (`ModelChip` popover: the model for the next message, always visible in the toolbar; on phones the header's `⋯` menu opens the Inspector and the back arrow returns to the full-page session list), effort pill (`EffortChip` popover: the thinking/effort level for the next message, shown only when the current model offers adjustable levels) and session-details gear panel (`SessionDetailsPopover`: approval mode, MCP servers, quota usage fetched on open), `ContextMeter`, `ExportDialog`, `RenameDialog`, `DeleteSessionDialog`), and right-side **Inspector** (`DetailPanel`) with **Overview**, **Tools**, **Files** (virtualized code/JSON, Markdown, CSV, plus Flyfish `@file-viewer/*` universal previewer for PDF/Office/diagrams/images/3D/binary with zoom dropdown), **Changes** (staged/unstaged/untracked diffs with expandable context and [review comments](#review-comments-on-diffs)), **MCP**, and live **Logs** (`LogsPanel` streaming `/api/logs/stream` and `/api/events`).
- **Searchable model picker**: `ModelSearchList` in `OnboardingState` (`AssistantModelPopover`) and the composer model pill's `ModelPickerBody` indexes provider, family, and version tokens from each model id/name, so multi-word queries like `deep open` find ids such as `opencode-go/deepseek-v4.1-flash`. It ranks contiguous matches first, supports Enter-to-select, and keeps the custom model ID fallback.
- **Native session import & starters**: accessible from onboarding options (`+`) alongside folder and workspace target selectors.
- **Settings → Harnesses**: the harness control plane in the browser. `src/client/harnesses/` lists every managed harness from `GET /api/adapters/catalog`, renders each harness's **own** label, light/dark icons (`iconUrls`) and `settingsSchema` through the shared `<SchemaSettingsForm />`, and installs (preview → install), enables/disables, re-probes, hot-reloads, re-configures, and uninstalls — all without a server restart. The page is wrapped in `<Overridable id="settings.harnesses">` with `harnesses.actions` / `harnesses.above` / `harnesses.below` slots, so a plugin can wrap or replace it.
- **On-demand skills & session MCP**: Settings → Tools and built-in skill/recall-MCP install contributions were removed. Every session opened by the host receives the session-scoped `dirijen` MCP spec (when the adapter supports MCP) and runtime skill preload injection; a loopback bridge (`@dirijen/coordination`) authenticates per-session tokens and dispatches coordination, skills, and plugin `agent:tools` calls. Host startup runs `runLegacyBuiltinCleanup` to remove only SHA-256-verified legacy global `dirijen-agent`/`dirijen-recall` copies without touching user-modified or unrelated files, logging every removal. Session close/delete revokes bridge tokens and prunes plugin session KV. The composer `@session:` picker pins the active session as an Active option, and session action menus include **Mention in active session** to insert a session reference into the focused composer.
- **Zero harness knowledge in the client**: `src/client/lib/harness-meta.tsx` holds a single `AdapterMetaRegistry` hydrated from the host (`info.adapters`, then decorated `client.adapters()` with icons) and kept live by the `adapter.registered` / `adapter.unregistered` runtime events. An unknown id renders the neutral `agent-*.svg` mark with a title-cased label, so a harness installed one second ago already looks native. `test/agnostic-web.test.ts` fails the build if any harness id, vendor label, `@dirijen/adapter-*` import, vendor icon path, or vendor-named helper reappears anywhere under `src/` or in `build.mjs`.

## Review comments on diffs

In the **Changes** panel, select diff lines and choose **Comment**. Drafts appear under their
lines, can be edited or removed, and persist per session in the browser (not on the host, so
they do not follow you to another device). **Review and send** delivers every draft of the
session as one `<dirijen_review>` block (the `review` prompt-reference kind in
[`review-comments.ts`](../web-sdk/src/contracts/review-comments.ts)), queued if a turn is
running. Drafts are removed only once the host accepts the prompt.

When the diff changes, a comment follows its quoted lines and is labelled **Moved**. If they
can no longer be found, or match in more than one place, it is labelled **Stale**, listed above
the diff with the original quote, and sent with `stale="true"`. Lines that were only visible
after expanding context cannot be re-located once the diff changes, so they also read as stale.

A batch holds at most 50 comments of 4,000 characters each, 64,000 characters in total.
Pull requests are handled by the [`pull-request` plugin](../../plugins/pull-request/README.md).

## Design system

The design language is intentionally self-contained and deliberately **not** dependent on any
external app. The tokens (`src/client/styles/globals.css`), the 27 shared UI primitives, the
theme module and its pre-paint script live in this repo so host and plugins share one system
without sharing a codebase. Pre-paint applies the stored color mode (`dirijen-web:theme`) and
animation preference (`dirijen-web:animations`, default `on`, `html[data-animations="on|off"]`).
**Settings → Appearance → Animations** (`src/client/theme/animations.ts`,
`src/client/settings/settings-panes.tsx`) toggles UI motion; the OS `prefers-reduced-motion` is
always honored too. Either gate disables CSS animations/transitions across host and plugin
surfaces and gates JS primitives (`LiveAppear`, `AnimatedCollapsibleContent`); thinking
generations and tool-call cards use `LiveAppear` with stable `appearKey`s so status updates and
virtualized remounts do not replay arrivals. `bun run lint:ui` enforces strict use of
`@dirijen/web-sdk/ui` primitives, semantic CSS tokens, `@phosphor-icons/react` icons, and
gallery coverage across `src/client/`.

Build: **Bun.build + the Tailwind v4 CLI**, driven from CSS. No Vite,
no PostCSS, no `tailwind.config.js` — zero extra frontend tooling. `@dirijen/web` is
the package in the repo with a frontend build step (`packages/protocol` and
`packages/runtime` have none).

## Security

- **Fail-closed by default**: binds `127.0.0.1` by default and **refuses to start without authentication** on any host (safe behind reverse proxies / tunnels) unless `--no-auth` is explicitly passed on loopback.
- **Passphrase + scrypt verification**: configured passphrase is hashed per-boot with `scrypt` and compared in constant time (`timingSafeEqual`); it is only accepted at `POST /api/auth/login`, never directly as a route Bearer token or query parameter.
- **Short-lived JWT access tokens + rotating refresh tokens**:
  - Access tokens are `HS256` JWTs (`hono/jwt`, 15 min default TTL) with immediate family revocation on logout or compromise.
  - Refresh tokens are opaque 256-bit secrets stored SHA-256 hashed in the `auth_families` table of `<stateDir>/dirijen.db`, rotated single-use on every `/api/auth/refresh`, with reuse detection that revokes the entire session family.
  - Browser clients receive strict `HttpOnly` cookies (`dirijen_rt` `SameSite=Strict` on `/api/auth`, `dirijen_at` `SameSite=Lax` on `/api`, `Secure` when HTTPS / `--trust-proxy`) with CSRF same-origin / `Sec-Fetch-Site` enforcement on cookie mutations and single-flight multi-tab refresh coordination (`BroadcastChannel` + Web Locks); non-browser API callers can request explicit `tokenDelivery: 'json'` separation.
- **Login rate limiting & hardened headers**: per-IP + global failed-attempt rate limiting (`429 RATE_LIMITED`), strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/api/*`.
- **Same origin & safe rendering**: all routes under `/api/*` (including unknown paths) are gated before routing so `404` probing is impossible; static serving is confined to `public/`; agent-emitted strings render strictly as text nodes.

## Tests

```bash
bun run lint:ui    # enforce shadcn primitives, tokens, and icons
bun run build      # rebuild public/ before running browser tests
bun run typecheck
# Run individual integration/E2E suites with bun test:
bun test --timeout 60000 test/e2e.test.ts
DIRIJEN_REQUIRE_E2E=1 bun test --timeout 60000 test/e2e.test.ts
bun run test:smoke # build, serve the UI and complete one turn (run on every CI platform)
```

`test/crash-recovery.test.ts` kills a real host with a harness tree running and checks that the
tree is gone and the transcript kept. It is skipped where process start ids are unavailable
(Windows).

Server tests boot a **real** server with a **real** core instance and talk over real HTTP
(pure unit suites cover `fold`, `context-usage`, `ui-helpers`, `log-buffer`, and
`wire-parity`; headless Chromium CDP tests in `test/e2e.test.ts` skip automatically unless
a Chromium binary is found or `DIRIJEN_REQUIRE_E2E=1` is set). The only substitution is
the harness: `test/fixtures/agent.mjs` speaks the same NDJSON convention a real CLI does,
so the suite needs no installed CLI binary and no API key.

Covered: interface C breadth, `202` prompts, SSE backfill and `Last-Event-ID`,
attention idempotency and the generation guard, transcript projection, export, policy,
error→status mapping, the token guard, web-root containment, the bind-time refusal,
concurrency, reconnect/restart, hostile input, misbehaving harnesses, log buffering/streaming,
context meter & transcript folding helpers, headless Chromium E2E flows (realtime turn +
title isolation, searchable model picker, Inspector `Logs` SSE streams), and the route↔B
parity guard.

## Documents

| Doc | What it is |
|---|---|
| [`docs/00-index.md`](./docs/00-index.md) | Documentation index for `@dirijen/web`. |
| [`docs/01-architecture.md`](./docs/01-architecture.md) | Microkernel composition, boundaries (`R1`–`R4`), server modules, and client feature layout. |
| [`docs/02-interface-c.md`](./docs/02-interface-c.md) | Full Interface C route inventory (142 routes across 19 modules), SSE framing, wire parity, media route, and plugin routing. |
| [`docs/03-security-and-ops.md`](./docs/03-security-and-ops.md) | Auth (`scrypt`, HS256 JWT, rotating refresh), CSP/headers, SQLite schema, CLI/env flags, and testing. |
| [`docs/04-ui-and-design-system.md`](./docs/04-ui-and-design-system.md) | Design system tokens, motion primitives/preference, `@layer dirijen-plugins`, `lint-shadcn.ts`, `/__ui-gallery`, Display IR, and `/plugins`. |
| [`docs/05-remote-deployment.md`](./docs/05-remote-deployment.md) | Latency-first proxy/CDN contract for remote access and single-request bootstrap. |

## Deliberately not here

Multi-user RBAC · in-browser file editing · orchestration views · plugin marketplace · WebSocket transport.

Core opens **no listeners**. This package owns the web HTTP/SSE server.