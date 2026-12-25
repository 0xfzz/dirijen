# 01 — Architecture

`@dirijen/web` is a thin microkernel web host over [`@dirijen/protocol`](../../protocol/README.md) and [`@dirijen/web-sdk`](../../web-sdk/README.md).

## Dependency Inversion (`web` &harr; `web-sdk` &larr; `plugins`)

Neither `@dirijen/web` nor external plugins import each other. Both depend inward on `@dirijen/web-sdk`:

```
  packages/web (kernel host) ──┐
                               ├──▶ @dirijen/web-sdk (contracts, Display IR, UI kit, runtime)
  plugins/* (extensions)     ──┘
```

## Boundaries (`R1`–`R4`)

These mirror the boundary table in [`packages/web/README.md`](../README.md#boundaries):

| Rule | Meaning |
|---|---|
| **R1** | Core domain code uses `@dirijen/protocol` (interface B). At the composition root (`server.ts`), the host imports only adapter *types* and specs (`AgentAdapter` from `@dirijen/protocol/adapter`, `AdapterSpec` from `@dirijen/exec`); concrete wrappers arrive through manifest/directory discovery (`HarnessProvider`), never as package dependencies. |
| **R2** | Harness-agnostic protocol capabilities belong in core (B); UI-only ergonomics (`workspaces`, `panes`, `rename`, `archive`, `seen`/`unread`, `prompt_drafts`, `prompt_history`, `attachments`, markdown export, policy-file loading, stderr `LogBuffer`) live in `src/server/`. |
| **R3** | One-way dependency: `web → core`; `@dirijen/protocol` / `@dirijen/runtime` never import `@dirijen/web`. |
| **R4** | Conversation logs and core snapshots survive server restarts in `<stateDir>/dirijen.db` (`core_*` tables); web keeps workspaces, saved panes, session ownership, drafts, prompt history, attachments, auth, and plugin state in additional tables in that same SQLite file. Browser-derived session titles cache in `localStorage`, and `LogBuffer` holds an in-memory 1,000-entry stderr ring buffer. `src/server/**` may import `@dirijen/protocol`; `src/client/**` never does — browser code speaks interface C via `@dirijen/web-sdk` and `@dirijen/web-sdk/client`, whose shared contracts are `import type` over core so `public/app.js` contains zero core code. |

## Server Structure (`server.ts` + `src/server/`)

`server.ts` (`startServer()`) is the composition root:

1. Resolves bind host, port, `stateDir` (default `<home>/.dirijen` via `@dirijen/platform/env`'s `resolveStateDir`; `--state-dir`/`DIRIJEN_STATE_DIR` override it, with relative values resolved against `cwd`), auth configuration, and `HarnessProvider` registry (`src/server/harness-registry.ts`, including plugin-contributed providers via `harness:provider`).
2. Opens the shared SQLite handle (`src/server/state/sqlite-db.ts` -> `<stateDir>/dirijen.db`) via the portable `SqlDriver` port (`bun:sqlite`).
3. Constructs `createDirijen()`, `ClientState` (`src/server/client-state.ts`), `AuthService` (`src/server/auth.ts`), `LogBuffer` (`src/server/log-buffer.ts`), and `PluginManager` (`src/server/plugins/manager.ts`).
4. Discovers and boots plugins in resolver order (`discovery.ts` &rarr; `resolvePluginOrder` &rarr; `onLoad` / `onStart`), staging plugin routes/middleware and `ServerHookPipeline` handlers.
5. Creates the Hono wire (`src/server/wire.ts` + `src/server/routes/*.ts`), Web-Standard static handler (`src/server/static.ts` serving `public/`), and `HttpServerAdapter` listener (`Bun.serve` via `src/server/http-server.ts`).

| Path | Responsibility |
|---|---|
| `src/server/wire.ts`, `router.ts`, `http.ts` | Hono app composition, error serialization (`HttpError` re-exported from `@dirijen/web-sdk/server`), and route-module mounting (`WireModule`) |
| `src/server/routes/*.ts` | Cohesive REST/SSE route modules (incl. `coordination.ts`, `recall.ts`, and auth-protected immutable tool-media reads in `media.ts`: `/api/media/:id`) plus helper modules (`coordination-mentions.ts`, `hook-seams.ts`, `native-session-search.ts`, `prompt-context.ts`, `session-schemas.ts`) |
| `src/server/harnesses/` | Multi-tier harness discovery (injected/package-relative builtin roots, manifest-filtered adapters), managed install storage, and hot-reload manager |
| `src/server/files/` | Session-scoped file access (`files.ts`, `files-policy.ts`), `fs-safety.ts` containment guards, and `attachments.ts` |
| `src/server/git/` | Hardened git CLI runner (`git-runner.ts`), Changes panel service (`git-panel.ts`), and worktree management (`git-worktree.ts`, configurable ephemeral worktree filter) |
| `src/server/plugins/` | Tiered `discovery.ts` (trusted bundled `builtin`, CLI/config, workspace, user), shared `host-resources.ts` layout/manifest resolution, `manager.ts`, `scoped-db.ts`, SQLite lifecycle `store.ts`, and `events.ts` SSE bridge |
| `src/server/state/` | `sqlite-db.ts`, normalized stores (`store.ts`, `workspace-service.ts`, `pane-service.ts`, `attachment-correlator.ts`) |
| `src/server/auth/` & `src/server/auth.ts`, `security-headers.ts`, `static.ts` | Scrypt/JWT/refresh-token auth, CSRF guard, CSP/security headers, and confined static serving |
| `src/server/builtin-tools.ts`, `caches.ts`, `client-state.ts`, `harness-registry.ts`, `log-buffer.ts`, `transcript-markdown.ts` | Built-in harness tool registry (skills resolved from injected/package-relative host resources), shared caches, client-owned persistence, harness registry, 1,000-entry stderr ring buffer, and markdown export |

## Client Structure (`src/client/`)

The React application builds with `build.mjs` (`Bun.build` + `@tailwindcss/cli`) into `public/`:

| Path | Responsibility |
|---|---|
| `src/client/main.tsx` | Host module shim (`globalThis.__DIRIJEN_HOST__`), auth/bootstrap sequencing (`bootstrapPlugins` + live `plugin.lifecycle` hot-reload), top-level page routing (`/` chat shell + self-hosted `/plugins` & `/__ui-gallery` + plugin `overlayPage` contributions), `<Overridable id="app.login">` and `<Overridable id="app.root">` |
| `src/client/shell.tsx` | Responsive three-pane layout (`sidebar`, `thread`, `panels`), `<ScopeProvider scope={{ kind: 'app' }}>`, global `KeybindingRegistry` shortcuts (`hooks/use-shell-effects.ts`), `<Slot id="shell.banner">`, `<Overridable>` layout regions |
| `src/client/composer/` | Prompt input (`composer.tsx`), `<ScopeProvider scope={{ kind: 'textBuffer' }}>` with `TextBufferCapabilityToken`, self-hosted slash/`@file` completion providers (`ExtensionPoints.completionProvider`), `<ActionBar>` / `<ActionMenuItems>` menus, `<Overridable id="composer.root">`, `<Slot>` composer slots, `sdk.composer.loadPrompt` dispatch, and `composer.interceptSubmit` execution |
| `src/client/sidebar/` | Workspace-grouped session list with OKLab workspace surface accents (`workspace-tone.ts`), `Panes` (`sidebar.view` extension point), `<ActionMenuItems>` action/footer/session menus, drag-and-drop reassignment, workspace/worktree dialogs, session filter/sort plugin extensions |
| `src/client/thread/` | `thread-pane.tsx` & `session-pane.tsx` (`<ScopeProvider>` + `HostStore` sync), `workspace-pane-bar.tsx`, `pane-grid.tsx`, `pane-slot-cell.tsx`, `split-candidates.ts`, `use-pane-swipe.ts`, `cwd-context-pill.tsx`, `panes.ts`, `pane-template-registry.ts`, `thread-header.tsx` (`<ActionMenuItems location="thread.header.menu" />`), `transcript-view.tsx` with row-preserving scroll anchor controller + stable earlier-controls slot, inline attention strip, onboarding, event folding (`fold.ts`), `controls/`, `new-session/` |
| `src/client/panels/` | Inspector shell (`detail-panel.tsx`) powered by `ExtensionPoints.inspectorPanel`, pinned rail (`panel-launcher.tsx`), `overview-panel.tsx`, `logs-panel.tsx`, `policy-panel.tsx` |
| `src/client/files/`, `src/client/git/` | File tree & self-hosted `ExtensionPoints.filePreviewer` registry (`previewers/`: code/JSON, CSV, Markdown, media, image, archive, email, hex, lazy `pdfjs-dist` behind `universal-viewer-port.ts`) and Git diff/history panels |
| `src/client/transcript/`, `src/client/attention/` | Transcript block renderers, canonical tool presenter + operation bodies (`tool-presenter.ts`, `tool-bodies/`), legacy fallback presenter, media gallery/lightbox, interactive attention cards |
| `src/client/display/` | Built-in `DisplayTranslator` adapters across all `DisplayDomain`s, `DisplaySessionProvider` (`session` propagation into `DisplayTarget` context), and `DisplayRenderEnhancers` wiring (`renderer.tsx`) |
| `src/client/coordination/`, `src/client/harnesses/`, `src/client/settings/` | Multi-agent coordination views (activity, crew stage/dock, participant tree/detail, runs, state), Settings → Harnesses control plane, and Settings dialogs/panes |
| `src/client/router/`, `src/client/components/` | Client path router and shared app-level components |
| `src/client/plugins/` | Runtime client plugin loader (`bootstrap.ts` with `?rev=` cache-busting & SSE `plugin.lifecycle` hot-reload/enable/disable/reorder, lazy `host-globals.ts` `__DIRIJEN_HOST__` + `@phosphor-icons/react/lib/context` bridge, `plugin-card.tsx`, `plugin-install-card.tsx`, `plugin-settings-schema.ts`, `use-plugins-manager.ts`, `?safeMode=1`) and self-hosted `/plugins` Manager overlay page (`manager-page.tsx`); built-in pages and extractors register in `main.tsx` and `transcript/change-extractors/extractors.ts` |
| `src/client/hooks/`, `lib/`, `theme/`, `gallery/` | App state sync, `event-hub.ts`, `use-git-context.ts`, shared client utilities & cached/lazy engines (`marked`, `diff`, `papaparse`, `@speed-highlight/core`), themes, `/__ui-gallery` |
| `bench/` | Local benchmark suites (`bun run bench`) & performance guard tests (`test/perf-regression-guards.test.ts`) |
