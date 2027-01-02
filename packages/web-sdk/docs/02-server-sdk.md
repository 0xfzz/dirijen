# 02 — Server SDK (`@dirijen/web-sdk/server`)

Plugins running on Bun import only `@dirijen/web-sdk/server` (and `@dirijen/web-sdk`).

## Module Hooks (`PluginServerModule`)

A plugin server entry exports optional lifecycle hooks:

- `onLoad(ctx)` — initial state setup via scoped KV (`ctx.scopedDb.get`/`set`/`delete`), or optionally database migrations (`ctx.scopedDb.migrate(version, fn)`) when granted the privileged `db:own-tables` capability.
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
| `hooks` (`ServerHookPipeline`) | Chainable async hook pipeline (`ctx.hooks.use(name, handler, { id?, priority?, onError? })`, requires `hooks:core`). A handler that throws propagates, so a policy hook fails closed; `onError: 'skip'` opts out |
| `services` | Host services: `files`, `git`, `transcriptMarkdown` (`toMarkdown(messages)` + extensible `registerFormatter(type, fn, { priority? })` gated by `display:translate` / `ui:contribute`) |
| `harness` | Registered `PluginHarnessProvider`s + `registerProvider(provider)` (requires `harness:provider`); `createAdapterSpecs()` returns the structural `PluginHarnessAdapterSpec` contract |
| `events` | `publish(type, data, { sessionId? })` forwarding into `/api/events` SSE (requires `events:publish`) |
| `promptReferences` | `register(spec, options?)` to register a plugin-owned prompt-reference kind validated and formatted by the shared runtime registry (disposed automatically on stop/reload) |
| `agentSession` | Privileged `agent:session` capability: `register({ mcpServers?(ctx), env?(ctx) })` adds MCP servers and environment variables to new agent sessions. Core entries come first and always win; a clashing server name is namespaced `<pluginId>-<name>`; reserved `DIRIJEN_*`, `PATH`, `HOME`, `NODE_OPTIONS`, `LD_*`/`DYLD_*` and variables core already set are refused; a contributor that throws is skipped. `ctx` holds only `{ sessionId, adapterId, cwd }`, never tokens |
| `agentTools` | Non-privileged `agent:tools` capability: `registerTool({ name, description, inputSchema, readOnly?, destructive?, timeoutMs? }, handler)` and `registerGuide(markdown, metadata?)`; canonical ids are `<pluginId>.<name>`, args validate against a bounded safe JSON-Schema subset, handlers get `{ pluginId, toolName, sessionId, workspaceId?, cwd, callId, settings, log, signal, state: { global, workspace?, session } }`, read-only tools cannot mutate state, and disposers run automatically on disable/reload/stop |
| `recipes` (`PluginRecipesAccess`) | `registerProvider(provider)`, `list({ cwd? })`, `get(id, { cwd? })` over coordination recipes; providers are disposed on stop/reload |
| `coordinationDrive` (`PluginCoordinationDrive`) | Privileged `coordination:drive` capability: open and close coordination runs, spawn participants, and message, ask, receive from and join them |
| `wire` | Structural wire metadata (`version`, `startedAt`, `cwd`, `defaultTurnTimeoutMs`, `dirijen`, `clientState`, `logBuffer`, `auth`) |
| `host` | Capability-gated host ports (`process`/env `host:process`, `fs` `host:fs`, `net` `host:net`; `clock`/`scheduler`/`ids` ungated). Ungranted ports throw `CAPABILITY_DENIED` instead of exposing host I/O. |

`v` (`valibot`) and Hono HTTP helpers (`HttpError`, `parseJsonBody`, `parseQuery`, `parseOptionalIntQuery`, `readBoundedRequestBytes`, `statusForErrorCode`, `toWireErrorResponse`, `wireErrorBody`, `DEFAULT_MAX_JSON_BYTES`) are re-exported directly from `@dirijen/web-sdk/server`. `statusForErrorCode` covers the complete wire table including `PLUGIN_FAILED` → 502 and `INTERNAL` → 500, and `createPluginApp`/`guardPluginRoute` share `toWireErrorResponse` so plugin sub-apps emit the same error envelope as the host wire. Shared path helpers (`pluginApiBase`, `pluginAssetUrl`, `PLUGIN_DIST_DIR`, `pluginDistAssetPathFromUrl`) and the declarative `PROTECTED_API_PREFIXES` / `isProtectedApiPath` registry live in the same barrel, alongside the manifest reader (`readPluginManifestResult`, `readAdapterManifestResult`, `readPackageJsonResult`).

## Server hooks and `ServerHookPipeline` (`src/server/hooks.ts`)

Handlers have signature `(payload, next) => Promise<payload>`. Calling `next(modified?)` continues the chain; returning a modified payload transforms downstream values; returning an object with cancellation semantics short-circuits where supported by the host route (or throws `HttpError`). Higher `priority` executes outermost.

- **`HOOK_SPECS` (`src/server/hook-specs.ts`) / `HookName` / `HookPayloadMap`:** Declarative table of all built-in hooks deriving `HookName` (`BuiltinHookName | \`plugin.${string}\``), `HookPayloadFor<K>`, timing (`before`/`after`/`notify`), mutability, and veto metadata. `recall.beforeInject` shares one optional-field payload contract across prompt-context and recall routes; `messages.beforeRespond` is one transform/veto contract shared by message-list and export routes.
- **`runBefore` / `runAfter` / `runNotify`:** Typed pipeline helpers that merge mutable payload fields, apply `HookVeto`/`HookVetoError` cancellation, preserve `TResult` separately from after payloads, and treat notify hooks as rewrite-free. Every host route hook site uses these helpers instead of raw `hooks.run(...)` casts.
- **Agent gate hooks (`agent.beforeLaunch`, `agent.beforePrompt`):** Run for every harness launch and every prompt or steer, including coordinator spawns and wake prompts that never pass a web route. A veto denies the action; `agent.beforePrompt` may also rewrite `text` (the user message). No hook can reach a system prompt: the protocol has none, and `plugin-system-prompt.test.ts` fails if code that sets one appears. A policy hook that throws denies the action unless it registered with `onError: 'skip'`.
- **`executeHookedOperation(options)`:** Reusable async wrapper that runs `beforeHook` (applying transforms and `{ cancel, reason }` vetoes), executes the operation, preserves the operation result, and passes the after payload through `afterHook`.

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
| `coord.beforeDispatch`, `coord.beforeWake`, `coord.beforeSettle` | Inside the coordination service: before a participant gets its brief, before a wake prompt is sent, and before a participant's result is settled |
| `coord.beforeRecipeCompile`, `coord.beforeRecipeUpsert`, `coord.afterRecipeUpsert`, `coord.beforeRecipeRemove`, `coord.afterRecipeRemove` | Recipe prompt-block compilation, saving and removal (`routes/mentions/`) |
| `delegation.created`, `delegation.settled` | Notifications for a task one chat delegated to another. `created` fires when the chat is named, with an empty `brief` until the agent hands it over. `clientState.coordination.delegations(sessionId)` reads a chat's tasks. |
| `messages.beforeRespond` | Message list response shaping (`GET /api/sessions/:id/messages`) |
| `agentTools.beforeExecute`, `agentTools.afterExecute` | Host plugin agent-tool dispatch: before can veto or rewrite `args`; after observes completion and may rewrite `result` |
| `events.onPublish` | SSE stream item publication (`GET /api/events`) |
| `plugin.<id>.<event>` | Plugin-defined namespaced custom hooks |

## Settings Validation (`src/server/settings.ts`)

`validatePluginSettings(schema, value)` validates `object` schemas (`properties` of type `string | number | integer | boolean | array`, `required`, `enum`, `additionalProperties`) both on `PATCH /api/plugins/:id/settings` and inside `PluginLifecycleManager`.
