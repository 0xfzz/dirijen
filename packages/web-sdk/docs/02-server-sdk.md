# 02 — Server SDK (`@dirijen/web-sdk/server`)

Plugins running on Node import only `@dirijen/web-sdk/server` (and `@dirijen/web-sdk`).

## Module Hooks (`PluginServerModule`)

A plugin server entry exports optional lifecycle hooks:

- `onLoad(ctx)` — database migrations (`ctx.dbScoped.migrate(version, fn)`), initial state setup.
- `onStart(ctx)` — route/middleware registration (`ctx.routes`), `ctx.hooks.use(...)`, `ctx.harness.registerProvider(...)`, event setup.
- `onStop(ctx)` — plugin-owned cleanup when disabled or shutting down (registered routes, middlewares, hooks, and providers are also automatically unmounted by the kernel).
- `onSettingsChange(settings, ctx)` — invoked when schema-validated settings are updated via `PATCH /api/plugins/:id/settings`.

## `PluginServerContext` (`src/server/context.ts`)

| Field | Type / Capabilities |
|---|---|
| `dirijen`, `clientState`, `auth`, `logBuffer` | Host protocol API, client UI state, auth state, and diagnostic ring buffer |
| `db` | Shared SQLite handle (`{ db, dbPath, owned }`, requires `db:own-tables` capability) |
| `dbScoped` (`PluginScopedDb`) | Per-plugin isolated KV (`get`, `set`, `delete`, `keys`, `all` scoped by `'global' \| 'workspace:<id>' \| 'session:<id>'`), `settings()`, `saveSettings()`, `migrate()`, `appliedMigrations()`, `transaction()` |
| `routes` (`PluginRouteMount`) | `mount(path, honoApp)` and `use(path, middleware)` (requires `wire:routes` or `wire:override`) |
| `hooks` (`ServerHookPipeline`) | Chainable async hook pipeline (`ctx.hooks.use(name, handler, { id?, priority? })`, requires `hooks:core`) |
| `services` | Host services: `files`, `git`, `transcriptMarkdown.toMarkdown(messages)` |
| `harness` | Registered `HarnessProvider`s + `registerProvider(provider)` (requires `harness:provider`) |
| `events` | `publish(type, data, { sessionId? })` forwarding into `/api/events` SSE (requires `events:publish`) |
| `wire`, `settings` | Structural wire metadata (`version`, `startedAt`, `cwd`, `defaultTurnTimeoutMs`) and hydrated plugin settings |

`v` (`valibot`) and Hono HTTP helpers (`HttpError`, `parseJsonBody`, `parseQuery`, `parseOptionalIntQuery`, `readBoundedRequestBytes`, `statusForErrorCode`, `DEFAULT_MAX_JSON_BYTES`) are re-exported directly from `@dirijen/web-sdk/server`.

## Server Hooks (`src/server/hooks.ts`)

Handlers have signature `(payload, next) => Promise<payload>`. Calling `next(modified?)` continues the chain; returning a modified payload transforms downstream values; returning an object with cancellation semantics short-circuits where supported by the host route (or throws `HttpError`). Higher `priority` executes outermost.

| Hook Name | Fired Around |
|---|---|
| `session.beforeCreate`, `session.afterCreate` | Session creation in `routes/sessions.ts` |
| `session.beforePrompt`, `session.afterPrompt` | Prompt dispatch (`POST /api/sessions/:id/prompt`) |
| `session.beforeDelete` | Session deletion (`DELETE /api/sessions/:id`) |
| `attention.onRequest` | Outgoing `permission.request` attention emission (`routes/events.ts`) |
| `attention.beforeAnswer`, `attention.afterAnswer` | Attention responses (`POST /api/attention/:requestId/answer`) |
| `workspace.beforeDelete` | Workspace removal (`DELETE /api/workspaces/:id`) |
| `pane.beforeCreate`, `pane.afterCreate` | Multi-pane group creation (`POST /api/panes`) |
| `pane.beforeUpdate`, `pane.beforeDelete` | Multi-pane group update/removal (`PATCH/DELETE /api/panes/:id`) |
| `messages.beforeRespond` | Message list response shaping (`GET /api/sessions/:id/messages`) |
| `events.onPublish` | SSE stream item publication (`GET /api/events`) |
| `plugin.<id>.<event>` | Plugin-defined namespaced custom hooks |

## Settings Validation (`src/server/settings.ts`)

`validatePluginSettings(schema, value)` validates `object` schemas (`properties` of type `string | number | integer | boolean | array`, `required`, `enum`, `additionalProperties`) both on `PATCH /api/plugins/:id/settings` and inside `PluginLifecycleManager`.
