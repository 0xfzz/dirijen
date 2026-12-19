# 02 — Server SDK (`@dirijen/web-sdk/server`)

Plugins running on Bun import only `@dirijen/web-sdk/server` (and `@dirijen/web-sdk`).

## Module Hooks (`PluginServerModule`)

A plugin server entry exports optional lifecycle hooks:

- `onLoad(ctx)` — database migrations (`ctx.scopedDb.migrate(version, fn)`), initial state setup.
- `onStart(ctx)` — route/middleware registration (`ctx.routes`), `ctx.hooks.use(...)`, `ctx.services.transcriptMarkdown.registerFormatter(...)`, `ctx.harness.registerProvider(...)`, event setup.
- `onStop(ctx)` — plugin-owned cleanup when disabled or shutting down (registered routes, middlewares, hooks, markdown formatters, and providers are also automatically unmounted by the kernel).
- `onSettingsChange(settings, ctx)` — invoked when schema-validated settings are updated via `PATCH /api/plugins/:id/settings`.

## `PluginServerContext` (`src/server/context.ts`)

| Field | Type / Capabilities |
|---|---|
| `dirijen`, `clientState`, `auth`, `logBuffer` | Host protocol API, client UI state, auth state, and diagnostic ring buffer |
| `log` (`PluginScopedLogger`) | Optional pre-scoped logger (`debug`, `info`, `warn`, `error`) automatically tagging `source: 'plugin:<id>'` |
| `db` | Shared SQLite handle (`{ db, dbPath, owned }`, requires `db:own-tables` capability) |
| `scopedDb` (`PluginScopedDb`) | Per-plugin isolated KV (`get`, `set`, `delete`, `keys`, `all` scoped by `'global' \| 'workspace:<id>' \| 'session:<id>'`), `settings()`, `saveSettings()`, `migrate()`, `appliedMigrations()`, `transaction()` |
| `routes` (`PluginRouteMount`) | `mount(path, honoApp)` and `use(path, middleware)` (requires `wire:routes` or `wire:override`) |
| `hooks` (`ServerHookPipeline`) | Chainable async hook pipeline (`ctx.hooks.use(name, handler, { id?, priority? })`, requires `hooks:core`) |
| `services` | Host services: `files`, `git`, `transcriptMarkdown` (`toMarkdown(messages)` + extensible `registerFormatter(type, fn, { priority? })` gated by `display:translate` / `ui:contribute`) |
| `harness` | Registered `HarnessProvider`s + `registerProvider(provider)` (requires `harness:provider`) |
| `events` | `publish(type, data, { sessionId? })` forwarding into `/api/events` SSE (requires `events:publish`) |
| `wire` | Structural wire metadata (`version`, `startedAt`, `cwd`, `defaultTurnTimeoutMs`, `dirijen`, `clientState`, `logBuffer`, `auth`) |

`v` (`valibot`) and Hono HTTP helpers (`HttpError`, `parseJsonBody`, `parseQuery`, `parseOptionalIntQuery`, `readBoundedRequestBytes`, `statusForErrorCode`, `DEFAULT_MAX_JSON_BYTES`) are re-exported directly from `@dirijen/web-sdk/server`.

## Server Hooks & Typed `OperationPipeline` (`src/server/hooks.ts`)

Handlers have signature `(payload, next) => Promise<payload>`. Calling `next(modified?)` continues the chain; returning a modified payload transforms downstream values; returning an object with cancellation semantics short-circuits where supported by the host route (or throws `HttpError`). Higher `priority` executes outermost.

- **`HookPayloadMap` / `HookPayloadFor<K>`:** Provides typed payload contracts for mapped core hooks (`session.beforeCreate`, `session.afterCreate`, `session.beforePrompt`, `session.afterPrompt`, `attention.*`, `plugin.*`, `messages.beforeRespond`, `events.onPublish`, etc.) while keeping `plugin.<id>.<event>` hooks open.
- **`executeHookedOperation(options)`:** Reusable async wrapper that runs `beforeHook` (applying transforms and `{ cancel, reason }` vetoes), executes the operation, and passes the result through `afterHook`.

| Hook Name | Fired Around |
|---|---|
| `session.beforeCreate`, `session.afterCreate` | Session creation in `routes/sessions.ts` |
| `session.beforeUpdate`, `session.afterUpdate` | Session metadata updates (rename, archive, workspace transfer) |
| `session.beforeAction`, `session.afterAction` | Session control actions (`model`, `mode`, `config`, `compact`, `rollback`, `fork`, `resume`, `close`, `shell`, etc.) |
| `session.beforePrompt`, `session.afterPrompt` | Prompt dispatch (`POST /api/sessions/:id/prompt`) |
| `session.beforeDelete`, `session.afterDelete` | Session deletion (`DELETE /api/sessions/:id`) |
| `session.beforeDraftSave`, `session.afterDraftSave`, `session.beforeDraftDelete`, `session.afterDraftDelete` | Composer draft persistence (`PUT`/`DELETE /api/sessions/:id/draft`) |
| `attention.onRequest`, `attention.beforeAnswer`, `attention.afterAnswer` | Outgoing attention emission (`routes/events.ts`) and answer responses (`POST /api/attention/:requestId/answer`) |
| `workspace.beforeCreate`, `workspace.afterCreate`, `workspace.beforeUpdate`, `workspace.afterUpdate`, `workspace.beforeDelete`, `workspace.afterDelete` | Workspace lifecycle (`routes/workspaces.ts`) |
| `worktree.beforeCreate`, `worktree.afterCreate`, `worktree.beforeDelete`, `worktree.afterDelete` | Git worktree creation/removal (`POST`/`DELETE /api/workspaces/:id/worktrees`) |
| `pane.beforeCreate`, `pane.afterCreate`, `pane.beforeUpdate`, `pane.afterUpdate`, `pane.beforeDelete`, `pane.afterDelete` | Saved multi-pane groups (`POST`/`PATCH`/`DELETE /api/panes`) |
| `attachment.beforeUpload`, `attachment.afterUpload`, `attachment.beforeDelete`, `attachment.afterDelete` | Attachment upload and deletion (`routes/attachments.ts`) |
| `policy.beforeUpdate`, `policy.afterUpdate` | Runtime approval policy updates (`POST /api/policy`, `POST /api/policy/load`) |
| `fs.beforeCreateDir`, `fs.afterCreateDir` | Server directory creation (`POST /api/fs/dirs`) |
| `plugin.beforeInstall`, `plugin.afterInstall`, `plugin.beforeEnable`, `plugin.afterEnable`, `plugin.beforeDisable`, `plugin.afterDisable`, `plugin.beforeReload`, `plugin.afterReload`, `plugin.beforeReorder`, `plugin.afterReorder`, `plugin.beforeUpdateSettings`, `plugin.afterUpdateSettings`, `plugin.beforeUninstall`, `plugin.afterUninstall` | Plugin control-plane lifecycle (`routes/plugins.ts`) |
| `adapter.before*`, `adapter.after*` (`Install`, `Enable`, `Disable`, `Reload`, `Probe`, `Login`, `UpdateSettings`, `Uninstall`, `IntegrationInstall`) | Managed harness & built-in tool control-plane lifecycle (`routes/adapters.ts`) |
| `sessions.beforeSearch`, `sessions.afterSearch`, `sessions.beforeRecall`, `sessions.afterRecall`, `sessions.beforeView`, `sessions.afterView`, `recall.beforeInject`, `recall.afterInject` | Session search, recall, view shaping, and prompt-recall injection (`routes/sessions.ts`, `routes/recall.ts`) |
| `coord.before*`, `coord.after*` (`Spawn`, `Message`, `Integrate`, `Cancel`, `RunCreate`, `StateWrite`, `StateDelete`, `CatalogUpsert`, `CatalogRemove`), `coord.onSettled`, `coord.beforeEscalate`, `coord.onRunClosed` | Multi-agent coordination lifecycle (`routes/coordination.ts`) |
| `messages.beforeRespond` | Message list response shaping (`GET /api/sessions/:id/messages`) |
| `events.onPublish` | SSE stream item publication (`GET /api/events`) |
| `plugin.<id>.<event>` | Plugin-defined namespaced custom hooks |

## Settings Validation (`src/server/settings.ts`)

`validatePluginSettings(schema, value)` validates `object` schemas (`properties` of type `string | number | integer | boolean | array`, `required`, `enum`, `additionalProperties`) both on `PATCH /api/plugins/:id/settings` and inside `PluginLifecycleManager`.
