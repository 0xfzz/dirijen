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

| Rule | Meaning |
|---|---|
| **R1** | Domain operations delegate to `@dirijen/protocol` (`Dirijen`). At the composition root (`server.ts`), built-in wrappers and `@dirijen/exec` specs are assembled via `HarnessProvider`. |
| **R2** | Protocol capabilities belong in `@dirijen/protocol` (interface B). UI ergonomics (`workspaces`, `panes`, `rename`, `archive`, `seen`/`unread`, `prompt_drafts`, `prompt_history`, `attachments`, markdown export, policy loading, stderr `LogBuffer`) live in `src/server/`. |
| **R3** | `@dirijen/protocol` never imports `@dirijen/web`. |
| **R4** | `src/server/**` may import `@dirijen/protocol`; `src/client/**` never does. Browser code imports types and interface-C clients from `@dirijen/web-sdk` and `@dirijen/web-sdk/client`, so `public/app.js` contains zero `@dirijen/protocol` runtime code. |

## Server Structure (`server.ts` + `src/server/`)

`server.ts` (`startServer()`) is the composition root:

1. Resolves bind host, port, `stateDir` (default `<cwd>/.dirijen`), auth configuration, and `HarnessProvider` registry (`src/server/harness-registry.ts`, including plugin-contributed providers via `harness:provider`).
2. Opens the shared SQLite handle (`src/server/state/sqlite-db.ts` -> `<stateDir>/dirijen.db`) via the portable `SqlDriver` port (`bun:sqlite`).
3. Constructs `createDirijen()`, `ClientState` (`src/server/client-state.ts`), `AuthService` (`src/server/auth.ts`), `LogBuffer` (`src/server/log-buffer.ts`), and `PluginManager` (`src/server/plugins/manager.ts`).
4. Discovers and boots plugins in resolver order (`discovery.ts` &rarr; `resolvePluginOrder` &rarr; `onLoad` / `onStart`), staging plugin routes/middleware and `ServerHookPipeline` handlers.
5. Creates the Hono wire (`src/server/wire.ts` + `src/server/routes/*.ts`), Web-Standard static handler (`src/server/static.ts` serving `public/`), and `HttpServerAdapter` listener (`Bun.serve` via `src/server/http-server.ts`).

| Path | Responsibility |
|---|---|
| `src/server/wire.ts`, `router.ts`, `http.ts` | Hono app composition, error serialization (`HttpError` re-exported from `@dirijen/web-sdk/server`), and route-module mounting (`WireModule`) |
| `src/server/routes/*.ts` | 18 cohesive REST/SSE route modules (141 routes total, incl. `coordination.ts` and `recall.ts`) plus helper modules (`coordination-mentions.ts`, `hook-seams.ts`, `native-session-search.ts`, `prompt-context.ts`, `session-schemas.ts`) |
| `src/server/harnesses/` | Multi-tier harness discovery, managed install storage, and hot-reload manager |
| `src/server/files/` | Session-scoped file access (`files.ts`, `files-policy.ts`), `fs-safety.ts` containment guards, and `attachments.ts` |
| `src/server/git/` | Hardened git CLI runner (`git-runner.ts`), Changes panel service (`git-panel.ts`), and worktree management (`git-worktree.ts`) |
| `src/server/plugins/` | Four-tier `discovery.ts`, `manager.ts`, `scoped-db.ts`, SQLite lifecycle `store.ts`, and `events.ts` SSE bridge |
| `src/server/state/` | `sqlite-db.ts`, normalized stores (`store.ts`, `workspace-service.ts`, `pane-service.ts`, `attachment-correlator.ts`) |
| `src/server/auth/` & `src/server/auth.ts`, `security-headers.ts`, `static.ts` | Scrypt/JWT/refresh-token auth, CSRF guard, CSP/security headers, and confined static serving |
| `src/server/builtin-tools.ts`, `caches.ts`, `client-state.ts`, `harness-registry.ts`, `log-buffer.ts`, `transcript-markdown.ts` | Built-in harness tool registry, shared caches, client-owned persistence, harness registry, 1,000-entry stderr ring buffer, and markdown export |

## Client Structure (`src/client/`)

The React application builds with `build.mjs` (`Bun.build` + `@tailwindcss/cli`) into `public/`:

| Path | Responsibility |
|---|---|
| `src/client/main.tsx` | Host module shim (`globalThis.__DIRIJEN_HOST__`), auth/bootstrap sequencing (`bootstrapPlugins` + live `plugin.lifecycle` hot-reload), top-level page routing (`/` chat shell + self-hosted `/plugins` & `/__ui-gallery` + plugin `overlayPage` contributions), `<Overridable id="app.login">` and `<Overridable id="app.root">` |
| `src/client/shell.tsx` | Responsive three-pane layout (`sidebar`, `thread`, `panels`), `<ScopeProvider scope={{ kind: 'app' }}>`, global `KeybindingRegistry` shortcuts (`hooks/use-shell-effects.ts`), `<Slot id="shell.banner">`, `<Overridable>` layout regions |
| `src/client/composer/` | Prompt input (`composer.tsx`), `<ScopeProvider scope={{ kind: 'textBuffer' }}>` with `TextBufferCapabilityToken`, self-hosted slash/`@file` completion providers (`ExtensionPoints.completionProvider`), `<ActionBar>` / `<ActionMenuItems>` menus, `<Overridable id="composer.root">`, `<Slot>` composer slots, `sdk.composer.loadPrompt` dispatch, and `composer.interceptSubmit` execution |
| `src/client/sidebar/` | Workspace-grouped session list with OKLab workspace surface accents (`workspace-tone.ts`), `Panes` (`sidebar.view` extension point), `<ActionMenuItems>` action/footer/session menus, drag-and-drop reassignment, workspace/worktree dialogs, session filter/sort plugin extensions |
| `src/client/thread/` | `thread-pane.tsx` & `session-pane.tsx` (`<ScopeProvider>` + `HostStore` sync), `workspace-pane-bar.tsx`, `pane-grid.tsx`, `pane-slot-cell.tsx`, `split-candidates.ts`, `use-pane-swipe.ts`, `cwd-context-pill.tsx`, `panes.ts`, `pane-template-registry.ts`, `thread-header.tsx` (`<ActionMenuItems location="thread.header.menu" />`), `transcript-view.tsx`, inline attention strip, onboarding, event folding (`fold.ts`), `controls/`, `new-session/` |
| `src/client/panels/` | Inspector shell (`detail-panel.tsx`) powered by `ExtensionPoints.inspectorPanel`, pinned rail (`panel-launcher.tsx`), `overview-panel.tsx`, `logs-panel.tsx`, `policy-panel.tsx` |
| `src/client/files/`, `src/client/git/` | File tree & self-hosted `ExtensionPoints.filePreviewer` registry (`previewers/`: code/JSON, CSV, Markdown, media, image, archive, email, hex, lazy `pdfjs-dist` behind `universal-viewer-port.ts`) and Git diff/history panels |
| `src/client/transcript/`, `src/client/attention/` | Transcript block renderers + tool file-change extractors, interactive attention cards |
| `src/client/display/` | Built-in `DisplayTranslator` adapters across all `DisplayDomain`s, `DisplaySessionProvider` (`session` propagation into `DisplayTarget` context), and `DisplayRenderEnhancers` wiring (`renderer.tsx`) |
| `src/client/coordination/`, `src/client/harnesses/`, `src/client/settings/` | Multi-agent coordination views (activity, crew stage/dock, participant tree/detail, runs, state), Settings → Harnesses control plane, and Settings dialogs/panes |
| `src/client/router/`, `src/client/components/` | Client path router and shared app-level components |
| `src/client/plugins/` | Runtime client plugin loader (`bootstrap.ts` with `?rev=` cache-busting & SSE `plugin.lifecycle` hot-reload/enable/disable/reorder, lazy `host-globals.ts` `__DIRIJEN_HOST__` + `@phosphor-icons/react/lib/context` bridge, `plugin-card.tsx`, `plugin-install-card.tsx`, `plugin-settings-schema.ts`, `use-plugins-manager.ts`, `?safeMode=1`, `?plugins=`) and self-hosted `/plugins` Manager overlay page (`manager-page.tsx`); built-in pages and extractors register in `main.tsx` and `transcript/change-extractors/extractors.ts` |
| `src/client/hooks/`, `lib/`, `theme/`, `gallery/` | App state sync, `event-hub.ts`, `use-git-context.ts`, shared client utilities & cached/lazy engines (`marked`, `diff`, `papaparse`, `@speed-highlight/core`), themes, `/__ui-gallery` |
| `bench/` | Local benchmark suites (`bun run bench`) & performance guard tests (`test/perf-regression-guards.test.ts`) |
