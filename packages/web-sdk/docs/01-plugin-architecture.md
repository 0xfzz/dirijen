# 01 — Plugin architecture

Both `@dirijen/web` and external plugins depend on `@dirijen/web-sdk` rather than on each other (dependency inversion). Every plugin shares the same manifest contract, deterministic load-order resolution, capability checks, lifecycle state machine, and generalized extension primitives (`ExtensionPoint`, `ScopeTree`, `CommandBus`, `HostStore`). Built-in host features self-host on those same extension primitives at `layer: 'builtin', priority: 0`.

## Manifest (`src/plugins/manifest.ts`)

Plugins declare metadata in `dirijen.plugin.json` (optional `{ manifest }` wrapper) or under the `"dirijen"` key of `package.json`, optionally typed with `defineDirijenPlugin()`. Host discovery, `@dirijen/web-sdk/dev` watch, the dev/adapter scripts, and scaffolding all read manifests through the shared `src/plugins/manifest-reader.ts` reader, which also accepts adapter manifests from `dirijen.adapter.json` (optional `{ manifest }` wrapper), `package.json#dirijenAdapter`, or an adapter-shaped `package.json#dirijen`:

| Field | Required | Description |
|---|---|---|
| `id` | Yes | Unique URL-safe ID matching `^[a-z0-9][a-z0-9-]*$` |
| `displayName` | Yes | Human-readable title |
| `description` | No | One-line summary of the plugin |
| `version` | No | Plugin version; discovery fills it from `package.json#version` when omitted |
| `apiVersion` | Yes | Target semver range checked against host API version (`*`, `^x.y.z`, `~x.y.z`, `>=x.y.z`, or exact `x.y.z`) |
| `layer` | No | `'kernel' \| 'builtin' \| 'harness' \| 'user' \| 'override'` (default inferred from discovery source) |
| `priority` | No | Signed integer tie-breaker within a layer (higher runs outermost) |
| `requires`, `after`, `before` | No | Hard (`requires`) and soft (`after`/`before`) ordering edges |
| `server`, `client`, `styles` | No | Entry paths relative to plugin root; `client`/`styles` assets must resolve inside `dist/` |
| `capabilities` | No | Declared `PluginCapability[]` requested from the host |
| `settingsSchema` | No | JSON-Schema object subset validated at settings save & boot (`validatePluginSettings`) |
| `agent` | No | `{ claims, useWhen, avoidWhen? }`: the job the plugin does for an agent (`claims` such as `tasks.board`) and one-line cards. Requires `agent:tools`. Only a plugin with this block can be switched to **Auto** (usable without an `@plugin:` mention); at most one Auto plugin may hold a claim. Validated by `agentManifestProblems` |

## Capabilities (`src/plugins/manifest.ts` & `src/plugins/trust.ts`)

`hasGrantedCapability(granted, required)` evaluates both domain-level capabilities and backwards-compatible granular names:

| Capability | Authorizes |
|---|---|
| `ui:contribute` | Generalized UI contribution surfaces — aliases `ui:slots`, `ui:pages`, `composer:providers`, `display:translate`, and action menu/bar items |
| `commands:register` | Registering/intercepting commands (`sdk.commands`) and global keybindings (`sdk.keybindings`) |
| `storage:kv` | Reading/writing scoped server KV (`global` / `workspace:<id>` / `session:<id>`) via `/api/plugins/:id/kv` and `sdk.storage` (requires `storage:kv` explicitly; `wire:routes` is not a substitute) |
| `ui:override`, `theme:register` | Wrapping/replacing `<Overridable>` targets and registering themes/CSS layers |
| `wire:routes` | Mounting Hono routes/middleware under `/api/plugins/<id>` |
| `events:publish` | Publishing custom stream events to `/api/events` via `ctx.events.publish` |
| `wire:override` *(privileged)* | Mounting routes/middleware **before** built-in core routes (the declarative protected-prefix registry blocks `/api/auth`, `/api/plugins`, `/api/adapters`, and `/api/coordination`); granted only to trusted sources |
| `hooks:core` *(privileged)* | Subscribing to `ServerHookPipeline` core lifecycle hooks; granted only to trusted sources |
| `harness:provider` *(privileged)* | Registering custom `HarnessProvider` instances via `ctx.harness.registerProvider`; granted only to trusted sources |
| `db:own-tables` *(privileged)* | Running custom SQLite migrations (`scopedDb.migrate`) or accessing raw `ctx.db`; granted only to trusted sources |
| `agent:tools` | Registering agent-callable tools and guides (`ctx.agentTools`) with only this plugin's scoped state |
| `agent:session` *(privileged)* | Adding MCP servers and environment variables to new agent sessions (`ctx.agentSession`) |
| `coordination:drive` *(privileged)* | Opening coordination runs and spawning agents (`ctx.coordinationDrive`), which spends the user's model budget |
| `host:process`, `host:fs`, `host:net` *(privileged)* | Host process, filesystem and network ports (`ctx.host`) |

## Generalized Extension Primitives (`shared/` + `client/plugins/`)

Instead of per-widget escape hatches, Dirijen organizes host extensibility around six primitives shared by built-ins (`layer: 'builtin', priority: 0`) and plugins (`layer: 'user'`, etc.):

1. **`ExtensionPoint<TSpec, TContext>` (`src/shared/extension-registry.ts`):** Unified reactive registry backing overlay pages (`ui.page`), sidebar tabs (`sidebar.view`), inspector panels (`inspector.panel`), file previewers (`file.previewer`), completion providers (`input.completionProvider`), pane templates (`pane.template`), session filters/sorts, composer interceptors, thread event folders, themes, and server transcript markdown formatters (`transcript.markdownFormatter`). Higher-priority registrations override matching IDs cleanly and restore underneath on dispose.
2. **Hierarchical `ScopeTree` & `ScopedCapabilityRegistry` (`src/client/plugins/scope-tree.ts`):** `<ScopeProvider>` propagates `{ workspaceId, paneId, paneSlotIndex, sessionId, surface }` and focus transitions down React trees so capabilities (`TextBufferCapabilityToken`, `TranscriptViewportCapabilityToken`, `PaneGridCapabilityToken`, `InspectorCapabilityToken`) resolve strictly to the active or targeted pane instead of broadcasting globally.
3. **`HostStore` & ambient React context (`src/client/plugins/host-store.ts`, `react-context.ts`):** Read-only reactive client projection (`sdk.store`, `useHostStore`) plus automatically mounted `<PluginProvider sdk={sdk}>` (`usePluginSdk()`, `useScope()`) across all plugin UI entrypoints.
4. **Declarative `<ActionBar>` & `<ActionMenuItems>` (`actions.ts`, `plugin-actions.tsx`):** Menu and toolbar locations populated cleanly by `CommandDefinition`s (`sdk.actions.contribute`).
5. **Isomorphic reactive `PluginStorageAccess` & `PluginSettingsAccess` (`storage.ts`):** Synchronizes SQLite `plugin_settings` and `plugin_kv` with SSE (`plugin.settingsUpdated`, `plugin.kv.updated`) so pure-UI stateful plugins need no `server.ts`.
6. **Standalone packaging & live SSE lifecycle:** `buildPlugin()` compiles plugin TSX Tailwind v4 utilities into `dist/styles.css` (`@layer dirijen-plugins`), shims all browser `@dirijen/web-sdk/*` subpaths and shared Phosphor `IconContext`, and `plugin.lifecycle` SSE + `?rev=<hash>` cache-busting enable hot load/unload across open tabs.

## Discovery & Load-Order Resolution (`src/plugins/resolver.ts`)

1. The host scans 4 precedence tiers (highest precedence wins on duplicate IDs): `builtin` (host-shipped bundled plugins, trusted `builtin` source tier) &rarr; CLI `--plugin` / `DIRIJEN_WEB_PLUGIN_DIRS` &rarr; workspace (`./plugins`, `./.ansambel/plugins`) &rarr; user (`~/.dirijen/plugins`). A workspace/user manifest cannot promote itself into `builtin`. Discovery is not permission to run: `@dirijen/web` loads packages outside its bundle and `~/.dirijen` only after [operator approval](../../web/docs/03-security-and-ops.md).
2. `resolvePluginOrder()` orders plugins purely from manifest data without executing plugin code:
   - Layer rank tiers (`LAYER_RANK`: `kernel: 0`, `builtin: 1`, `harness: 2`, `user: 3`, `override: 4`).
   - Kahn topological sort over `requires` (hard) and `after` / `before` (soft).
   - Stable tie-break: `(layerRank, -priority, id)`.
3. Quarantine isolation: missing hard dependencies or cycles mark only affected plugins as `status: 'error'` while remaining plugins continue booting.

## Lifecycle FSM (`src/plugins/lifecycle.ts`)

`PluginLifecycleManager` enforces legal transitions with `assertTransition(from, to)` (`409 INVALID_STATE` on illegal edges) and persists state via `PluginLifecycleStore`:

- **States:** `discovered`, `validated`, `resolved`, `initialized`, `starting`, `active`, `degraded`, `stopping`, `disabled`, `unloaded`, `error`.
- **Boot sequence (`boot()`):** Runs `onLoad(ctx)` then `onStart(ctx)` in resolved order. In `--safe-mode`, only plugins discovered from the trusted host-shipped `builtin` source tier are booted; workspace/user plugins (even with a manifest declaring `layer: 'builtin'`) are skipped.
- **Shared activation guards:** `assertActivatable(plugin, options)` (with `activationExclusion`) centralizes safe-mode, `apiVersion`, and `requires` checks for boot, `enable()`, and `registerPlugin()`; `isRunning(entry)` is the single running-state predicate. Missing/inactive requirements quarantine enabled plugins (`error`) and reject `enable()` without mutating state.
- **Fault containment:** Any error thrown by `onLoad` or `onStart` transitions only that plugin to `error` (`lastError` recorded) without aborting other plugins.
- **Runtime control:** `enable(id)` re-validates `safeMode`, `apiVersion`, and `requires` before booting; `disable(id)` invokes `onStop(ctx)` and tears down host routes/hooks/formatters; `unload(id)` removes runtime state and transitions to `unloaded`.
- **Asset URLs/rev:** plugin client/style URLs come from the manifest entry paths via shared `pluginApiBase`/`pluginAssetUrl` helpers (`src/plugins/plugin-paths.ts`); bootstrap revisions stat those manifest-derived paths rather than fixed `dist/client.js` names.
