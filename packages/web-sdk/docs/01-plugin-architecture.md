# 01 — Plugin architecture

Both `@dirijen/web` and external plugins depend on `@dirijen/web-sdk` rather than on each other (dependency inversion). Every plugin shares the same manifest contract, deterministic load-order resolution, capability checks, and lifecycle state machine.

## Manifest (`src/plugins/manifest.ts`)

Plugins declare metadata in `dirijen.plugin.json` (or under the `"dirijen"` key of `package.json`), optionally typed with `defineDirijenPlugin()`:

| Field | Required | Description |
|---|---|---|
| `id` | Yes | Unique URL-safe ID matching `^[a-z0-9][a-z0-9-]*$` |
| `displayName` | Yes | Human-readable title |
| `apiVersion` | Yes | Target semver range checked against host API version (`*`, `^x.y.z`, `~x.y.z`, `>=x.y.z`, or exact `x.y.z`) |
| `layer` | No | `'kernel' \| 'builtin' \| 'harness' \| 'user' \| 'override'` (default inferred from discovery source) |
| `priority` | No | Signed integer tie-breaker within a layer (higher runs outermost) |
| `requires`, `after`, `before` | No | Hard (`requires`) and soft (`after`/`before`) ordering edges |
| `server`, `client`, `styles` | No | Entry paths relative to plugin root |
| `capabilities` | No | Declared `PluginCapability[]` requested from the host |
| `settingsSchema` | No | JSON-Schema object subset validated at settings save & boot (`validatePluginSettings`) |

## Capabilities

| Capability | Authorizes |
|---|---|
| `display:translate`, `ui:slots`, `ui:override`, `ui:pages`, `composer:providers`, `theme:register` | Browser UI, slot, override, composer, theme, and display registrations |
| `wire:routes` | Mounting Hono routes/middleware under `/api/plugins/<id>` |
| `wire:override` | Mounting routes/middleware **before** built-in core routes (built-in `/api/plugins/*` and `/api/auth/*` remain protected) |
| `hooks:core` | Subscribing to `ServerHookPipeline` lifecycle hooks |
| `harness:provider` | Registering custom `HarnessProvider` instances via `ctx.harness.registerProvider` |
| `db:own-tables` | Accessing raw SQLite database (`ctx.db`) beyond `PluginScopedDb` |
| `events:publish` | Publishing custom stream events to `/api/events` via `ctx.events.publish` |

## Discovery & Load-Order Resolution (`src/plugins/resolver.ts`)

1. The host scans 4 precedence tiers (highest precedence wins on duplicate IDs): `builtin` &rarr; CLI `--plugin` / `DIRIJEN_WEB_PLUGIN_DIRS` &rarr; workspace (`./plugins`, `./.dirijen/plugins`) &rarr; user (`~/.dirijen/plugins`).
2. `resolvePluginOrder()` orders plugins purely from manifest data without executing plugin code:
   - Layer rank tiers (`LAYER_RANK`: `kernel: 0`, `builtin: 1`, `harness: 2`, `user: 3`, `override: 4`).
   - Kahn topological sort over `requires` (hard) and `after` / `before` (soft).
   - Stable tie-break: `(layerRank, -priority, id)`.
3. Quarantine isolation: missing hard dependencies or cycles mark only affected plugins as `status: 'error'` while remaining plugins continue booting.

## Lifecycle FSM (`src/plugins/lifecycle.ts`)

`PluginLifecycleManager` enforces legal transitions with `assertTransition(from, to)` (`409 INVALID_STATE` on illegal edges) and persists state via `PluginLifecycleStore`:

- **States:** `discovered`, `validated`, `resolved`, `initialized`, `starting`, `active`, `degraded`, `stopping`, `disabled`, `unloaded`, `error`.
- **Boot sequence (`boot()`):** Runs `onLoad(ctx)` then `onStart(ctx)` in resolved order. In `--safe-mode`, plugins with `layer !== 'builtin'` are skipped.
- **Fault containment:** Any error thrown by `onLoad` or `onStart` transitions only that plugin to `error` (`lastError` recorded) without aborting other plugins.
- **Runtime control:** `enable(id)` re-validates `safeMode`, `apiVersion`, and `requires` before booting; `disable(id)` invokes `onStop(ctx)` and tears down host routes/hooks; `unload(id)` removes runtime state and transitions to `unloaded`.
