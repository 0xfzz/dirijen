# `@dirijen/web`

The Dirijen **web chat UI**: a browser app for driving coding-agent harnesses (Claude
Code, Codex, OpenCode, Antigravity, and Pi), plus the `node:http` + `Hono` server that feeds it.

It is a *consumer* of [`@dirijen/core`](../core), exactly as an orchestrator would be.
It adds no harness knowledge of its own.

## The three jobs

In the PRD's order (`prds/07-prd/09-architecture.md` §9.2), and nothing else:

1. **host one core instance** — `createDirijen()` once per server;
2. **expose core over HTTP + SSE** — a *mechanical* 1:1 mapping of interface B onto
   our own wire (interface C);
3. **render a chat UI** — against those routes, never against core directly.

If a chat capability cannot be expressed through interface B, the fix belongs in
**B**, not here. That is rule **R2**, and it is what makes this package evidence that
core's API is complete rather than merely plausible.

```
   web  ─┐
         ├──▶  B: Dirijen   (the one surface every consumer shares)
  orch  ─┘
```

## Run it

```bash
npm install
npm run build      # esbuild → public/app.js, Tailwind v4 CLI → public/globals.css
npm start          # http://127.0.0.1:8788

# non-loopback requires a token; it will refuse to start without one
node server.ts --port 9000 --host 0.0.0.0 --token "$(openssl rand -hex 16)"
```

| Flag | Default | Meaning |
|---|---|---|
| `--port` | `8788` | TCP port |
| `--host` | `127.0.0.1` | Any non-loopback host **requires** `--token` |
| `--token` | — | Bearer token; also read from `DIRIJEN_WEB_TOKEN` |
| `--state-dir` | `./.state` | Where core persists sessions/logs and `client-state` writes `workspaces.json` + `ui-sessions.json` (`DIRIJEN_STATE_DIR`) |
| `--turn-timeout` | `300000` | A turn that asks and is never answered must not hang forever (`DIRIJEN_WEB_TURN_TIMEOUT_MS`) |

For local UI work with no external CLI or API key, `node scripts/dev-fixture.ts` boots the
server on port `8792` against the deterministic fixture harness (supports `--port`,
`--state-dir`, `--ask`, `--no-perm`).

The installed command is `dirijen-web`, and the package entrypoint is `server.ts`
(`startServer()`), so a test or another program can boot it in-process.

## Architecture

```
packages/web/
├─ server.ts                  composition root: createDirijen() + HarnessProvider registry + HTTP/SSE + static
├─ build.mjs                  esbuild (splitting: false) + Tailwind v4 CLI
├─ index.html                 HTML shell + pre-paint theme script
├─ scripts/dev-fixture.ts     local dev launcher backed by test/fixtures/spec.ts
├─ scripts/lint-shadcn.ts     enforces shadcn primitives, tokens, icons, and gallery coverage
├─ src/server/                Hono router (`router.ts`, `wire.ts`, `routes/*`), `client-state.ts`, `state/*`, attachments, workspace/worktrees, files, git panel, MCP discovery, log-buffer, transcript-markdown
├─ src/client/                React app: `main.tsx`, `shell.tsx`, `attention/`, `hooks/`, `theme/`, `thread/`, `transcript/`, `files/` (`previewers/`), `git/`, `gallery/`
│  ├─ lib/                    `api.ts` + typed HTTP/SSE transport (`http-transport.ts`, `events-api.ts`, `engines/*`)
│  ├─ components/ui/          22 vendored shadcn primitives
│  └─ styles/globals.css      the token layer (the single palette owner)
├─ src/shared/                shared wire & domain types (`api.ts`, `file-kind.ts`, `git-types.ts`, `prompt-reference.ts`)
├─ public/                    build output (index.html, app.js, app.js.map, globals.css), served at runtime
└─ test/                      lint:ui + build + tsc + node --test (unit, server, wire-parity, git/file, Chromium CDP E2E)
```

### Boundaries

| Rule | Meaning |
|---|---|
| **R1** | Core domain code uses `@dirijen/core` (interface B). At the composition root (`server.ts`), wrapper installation imports `type { AgentAdapter } from '@dirijen/core/adapter'`, `defineExecAdapter` / `AdapterSpec` from `@dirijen/exec`, and the wrapper packages. |
| **R2** | Harness-agnostic protocol capabilities belong in core (B); UI-only ergonomics (`workspaces`, `rename`, `archive`, `seen` / `'done'`, markdown export, policy-file loading, and stderr log streaming) live in `src/server/` (`client-state.ts`, `log-buffer.ts`, `transcript-markdown.ts`). |
| **R3** | Core never imports `web`. Dependency direction is one-way: `web → core`. |
| **R4** | Conversation logs and core snapshots survive server restarts via core's `stateDir`, alongside web's `workspaces.json` and `ui-sessions.json`; browser-derived session titles also cache in `localStorage`, and `LogBuffer` holds an in-memory 1,000-entry stderr ring buffer. |

`src/server/**` may import `@dirijen/core`; `src/client/**` may not — the browser
speaks interface C, and `src/shared/api.ts` is type-only so the browser bundle
contains **zero core code**.

## Interface C & UI surfaces

61 HTTP/SSE routes mounted through `src/server/wire.ts` and `src/server/routes/*`.
Core-backed routes map cleanly onto interface B (enforced by `test/wire-parity.test.ts`,
which explicitly exempts utility/client-owned routes for `/api/health`, `/api/logs*`,
`/api/fs/*`, `/api/workspaces*`, and `/api/attachments*`). Notable additions beyond basic
session CRUD include `POST /api/sessions/resume-native` (`importNative`),
`GET /api/sessions/:id/history` (`nativeHistory`), `GET /api/sessions/:id/mcp`
(`mcpServers`), `GET /api/sessions/:id/files/*`, `GET /api/sessions/:id/git/*`,
`x-dirijen-seq` on `GET /api/sessions/:id/messages`, and live diagnostics at
`GET /api/logs` and `GET /api/logs/stream`.

One deliberate departure: `POST /api/sessions/:id/prompt` answers **202** as soon as
the turn *starts* (`await: false` is core's own semantics). A turn can legitimately
block for minutes on a human; an HTTP request must not. Progress arrives on the SSE
stream, which is the API.

SSE framing rules that matter (used by both `/api/events` and `/api/logs/stream`): **no
`event:` name** (the type travels in `data`, so a new event type is never silently
missed), `id:` carries the `seq` (or log entry `id`), a `: connected` comment then
15 s `: ping` heartbeats, and `Last-Event-ID`/`?since=` (or `?afterId=`) are honoured so
reconnects are gap-free and duplicate-free. The browser client uses streaming `fetch()`
with `Authorization: Bearer` headers and query cursors (no `EventSource` header limit),
while the server also honours `Last-Event-ID` and `?token=` for standard SSE clients.

Key UI workflows in `src/client/`:
- **Three-region shell**: resizable sessions sidebar (grouped by workspace & git worktrees, `Active`/`Archived` tabs, `Cmd/Ctrl+K` filter, `New` / `Policy` dialogs), main thread (`TranscriptView` with `Load older` native history paging, slash-command & `@file` mention autocomplete, attachment uploads/previews, `ModelChip`, `ContextMeter`, `ExportDialog`, `RenameDialog`, `DeleteSessionDialog`), and right-side **Inspector** (`DetailPanel`) with **Overview**, **Tools**, **Files** (virtualized code, Markdown, CSV, image/media previews), **Changes** (staged/unstaged/untracked diffs with expandable context), **MCP**, and live **Logs** (`LogsPanel` streaming `/api/logs/stream` runtime stderr logs and `/api/events` core events).
- **Searchable model picker**: `ModelSearchList` in `NewSessionDialog` and composer `ModelChip` supports substring matching across id/name, Enter-to-select, and custom model ID fallback.
- **Native session import**: `Resume existing` tab in `NewSessionDialog` (and `OnboardingState`).

## Design system

Visually consistent with the reference `pi-web-minimal` UI (`pi-workflow-extensions/web`),
and deliberately **not** dependent on it. The tokens (`src/client/styles/globals.css`),
the 22 shadcn primitives, the theme module and its pre-paint script are copied so the
two apps share a design language without sharing a codebase. `npm run lint:ui` enforces
strict use of `@/components/ui/*` primitives, semantic CSS tokens, `@phosphor-icons/react`
icons, and gallery coverage across `src/client/`.

Build: **esbuild (`splitting: false`) + the Tailwind v4 CLI**, driven from CSS. No Vite,
no PostCSS, no `tailwind.config.js` — the same zero-extra-tooling route the reference
takes. `@dirijen/web` is the package in the repo with a frontend build step (`packages/core`
has none).

## Security (v1)

- Binds `127.0.0.1` by default; **refuses to start** on a non-loopback host without a token.
- Token compared in constant time; accepted as `Authorization: Bearer` or `?token=`
  (SSE cannot set headers), and the query token is stripped before routing.
- Same origin for UI and API: no CORS surface, no cookies, no CSRF story.
- Static serving resolved and confined to `public/`; traversal and file-looking
  unknown paths get `404`, never the app shell.
- Every agent-emitted string renders as a text node. No `dangerouslySetInnerHTML`, no
  HTML parsing of model output.

## Tests

```bash
npm run lint:ui    # enforce shadcn primitives, tokens, and icons
npm test           # lint:ui, npm run build, tsc, then node --test test/*.test.ts
npm run typecheck
npm run test:e2e   # npm run build && DIRIJEN_REQUIRE_E2E=1 node --test test/e2e.test.ts
```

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
| [`docs/PLAN.md`](./docs/PLAN.md) | **The plan.** Architecture, UI consistency contract, interface C, FR mapping, security, tests, milestones, open decisions. |
| [`docs/research/reference-ui-design-system.md`](./docs/research/reference-ui-design-system.md) | The design-system inventory being matched: tokens with values, build pipeline, primitive surfaces, shell, theme, reuse table. |
| [`docs/research/prd-dirijen-web.md`](./docs/research/prd-dirijen-web.md) | Every normative PRD requirement for this package, with sources, plus a gap table. |

## Relationship to `sample-web-client`

[`sample-web-client`](../../sample-web-client) is the **proven skeleton**: the same
wire, demonstrated with a vanilla-JS UI whose purpose is debugging core. `@dirijen/web`
promoted that server essentially unchanged (slice **W0**) and replaced the UI with the
real design system. The sample stays as the protocol's reference implementation.

## Deliberately not here

Accounts/auth · multi-user teams · in-browser file editing · orchestration views · plugin marketplace · WebSocket transport.

Core opens **no listeners**. This package owns the web HTTP/SSE server.