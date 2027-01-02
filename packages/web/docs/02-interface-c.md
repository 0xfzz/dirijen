# 02 — Interface C (HTTP + SSE)

Interface C maps `@dirijen/protocol` (`Dirijen`) and client-owned ergonomics onto HTTP + SSE routes under `/api/*` using Hono modules in `src/server/routes/*.ts` assembled by `src/server/wire.ts`.

## Wire Parity Contract

`test/wire-parity.test.ts` statically inspects `src/server/routes/**/*.ts` and asserts:

1. **156 routes total** (no duplicates): 87 built-in routes (including session search/recall/view, pointer, recall settings/rebuild, OpenUI settings, tool-media reads at `GET /api/media/:id`, and the single-request boot snapshot `GET /api/bootstrap`) + 15 platform plugin-control routes (`routes/plugins.ts` and `routes/mentions/plugin-auto-routes.ts`) + 19 harness control-plane/adapter routes (`routes/adapters.ts`, including built-in integration status/install) + 35 coordination routes (`routes/coordination*.ts` and `routes/mentions/coordination-recipes-routes.ts`).
2. **Mechanical mapping:** Core-backed routes delegate directly to `dirijen.<ns>.<method>`, except explicitly exempted client-owned routes (`/api/health`, `/api/auth/*`, `/api/fs/*`, `/api/workspaces*`, `/api/panes*`, `/api/attachments*`, `/api/media/:id`, `/api/logs*`, `/api/sessions/:id/draft`, `/api/prompts/history`, `/api/recall/config`, `/api/settings/openui`) and `/api/plugins/*`. Harness control routes call the host's harness manager, and coordination routes call the coordination service.
3. **Zero deep core imports:** Route and wire modules import only from `@dirijen/protocol`.

`POST /api/sessions/:id/prompt` returns **`202 Accepted`** as soon as the turn begins; turn deltas and completion arrive asynchronously on `/api/events`.

## Route Inventory (by module)

| Module | Routes (`METHOD /path`) |
|---|---|
| `adapters.ts` (19) | `GET /api/adapters`, `GET /api/adapters/catalog`, `POST /api/adapters/install`, `GET /api/adapters/integrations`, `POST /api/adapters/integrations/install`, `GET /api/adapters/:id`, `GET /api/adapters/:id/models`, `GET /api/adapters/:id/quota`, `GET /api/adapters/:id/native`, `GET /api/adapters/:id/commands`, `GET /api/adapters/:id/mcp`, `POST /api/adapters/:id/login`, `POST /api/adapters/:id/enable`, `POST /api/adapters/:id/disable`, `POST /api/adapters/:id/reload`, `POST /api/adapters/:id/probe`, `PATCH /api/adapters/:id/settings`, `DELETE /api/adapters/:id`, `GET /api/adapters/:id/assets/:file{.+}` |
| `attachments.ts` (3) | `POST /api/attachments`, `GET /api/attachments/:id`, `DELETE /api/attachments/:id` |
| `attention.ts` (2) | `GET /api/attention`, `POST /api/attention/:requestId/answer` |
| `auth.ts` (4) | `GET /api/auth/status`, `POST /api/auth/login`, `POST /api/auth/refresh`, `POST /api/auth/logout` |
| `bootstrap.ts` (1) | `GET /api/bootstrap` (one-response boot snapshot: `info` + `sessions` + `workspaces` + `panes`, each part identical to its own endpoint) |
| `coordination.ts` (26) | `GET /api/coordination/catalog`, `POST /api/coordination/catalog/recommend`, `GET/PUT/DELETE /api/coordination/catalog/:id`, `GET /api/coordination/participants`, `GET /api/coordination/participants/:id`, `GET /api/coordination/participants/:id/diff`, `POST /api/coordination/participants/:id/cancel`, `POST /api/coordination/participants/:id/integrate`, `GET/POST /api/coordination/runs`, `GET/PATCH /api/coordination/runs/:rootId`, `POST /api/coordination/runs/:rootId/close`, `POST /api/coordination/runs/:rootId/adopt`, `POST /api/coordination/runs/:rootId/events`, `GET /api/coordination/sessions/:sessionId/run`, `GET /api/coordination/runs/:rootId/state`, `GET/PUT/DELETE /api/coordination/runs/:rootId/state/:key`, `GET /api/coordination/journal`, `GET /api/coordination/messages`, `POST /api/coordination/messages/:id/reply`, `POST /api/coordination/send` |
| `coordination-budget-routes.ts` (2) | `GET /api/coordination/runs/:rootId/budget`, `PUT /api/coordination/runs/:rootId/budget` |
| `coordination-delegation-routes.ts` (3) | `GET /api/coordination/delegations`, `POST /api/coordination/delegations`, `POST /api/coordination/delegations/:id/cancel` |
| `mentions/coordination-recipes-routes.ts` (4) | `GET /api/coordination/recipes`, `GET/PUT/DELETE /api/coordination/recipes/:id` |
| `events.ts` (3) | `GET /api/events`, `GET /api/logs`, `GET /api/logs/stream` |
| `media.ts` (1) | `GET /api/media/:id` (auth-protected, immutable content-addressed tool media) |
| `openui.ts` (2) | `GET /api/settings/openui`, `PUT /api/settings/openui` |
| `panes.ts` (5) | `GET /api/panes`, `GET /api/panes/:id`, `POST /api/panes`, `PATCH /api/panes/:id`, `DELETE /api/panes/:id` |
| `plugins.ts` (14) | `GET /api/plugins`, `GET /api/plugins/bootstrap`, `GET /api/plugins/agent-tools`, `POST /api/plugins/install`, `POST /api/plugins/reorder`, `POST /api/plugins/:id/enable`, `POST /api/plugins/:id/disable`, `POST /api/plugins/:id/reload`, `PATCH /api/plugins/:id/settings`, `GET /api/plugins/:id/kv`, `PUT /api/plugins/:id/kv`, `DELETE /api/plugins/:id/kv`, `DELETE /api/plugins/:id`, `GET /api/plugins/:id/assets/:file{.+}` |
| `mentions/plugin-auto-routes.ts` (1) | `PUT /api/plugins/:id/agent-mode` |
| `policy.ts` (3) | `POST /api/policy/explain`, `POST /api/policy`, `POST /api/policy/load` |
| `recall.ts` (6) | `GET /api/sessions/:id/view`, `POST /api/sessions/:id/recall/preview`, `POST /api/sessions/:id/pointer`, `GET /api/recall/config`, `PUT /api/recall/config`, `POST /api/recall/rebuild` |
| `session-controls.ts` (16) | `POST /api/sessions/:id/model`, `POST /api/sessions/:id/mode`, `POST /api/sessions/:id/effort`, `POST /api/sessions/:id/config`, `GET /api/sessions/:id/commands`, `GET /api/sessions/:id/mcp`, `POST /api/sessions/:id/compact`, `POST /api/sessions/:id/rollback`, `POST /api/sessions/:id/rename`, `POST /api/sessions/:id/archive`, `POST /api/sessions/:id/workspace`, `POST /api/sessions/:id/shell`, `POST /api/sessions/:id/tasks/:taskId/stop`, `POST /api/sessions/:id/seen`, `POST /api/sessions/:id/interrupt`, `POST /api/sessions/:id/steer` |
| `session-files.ts` (4) | `GET /api/sessions/:id/files`, `GET /api/sessions/:id/files/read`, `GET /api/sessions/:id/files/search`, `GET /api/sessions/:id/files/download` |
| `session-git.ts` (5) | `GET /api/sessions/:id/git/context`, `GET /api/sessions/:id/git/history`, `GET /api/sessions/:id/git/status`, `GET /api/sessions/:id/git/patch`, `GET /api/sessions/:id/git/blob` |
| `session-messages.ts` (8) | `POST /api/sessions/:id/prompt`, `GET /api/sessions/:id/messages`, `GET /api/sessions/:id/history`, `GET /api/sessions/:id/export`, `GET /api/sessions/:id/draft`, `PUT /api/sessions/:id/draft`, `DELETE /api/sessions/:id/draft`, `GET /api/prompts/history` |
| `sessions.ts` (12) | `GET /api/sessions`, `POST /api/sessions`, `POST /api/sessions/resume-latest`, `POST /api/sessions/resume-native`, `GET /api/sessions/search`, `GET /api/sessions/:id/recall`, `GET /api/sessions/:id`, `DELETE /api/sessions/:id`, `POST /api/sessions/:id/close`, `POST /api/sessions/:id/fork`, `POST /api/sessions/:id/prepare`, `POST /api/sessions/:id/resume` |
| `system.ts` (5) | `GET /api/health`, `GET /api/info`, `GET /api/fs/dirs`, `POST /api/fs/dirs`, `GET /api/fs/files` |
| `workspaces.ts` (7) | `GET /api/workspaces`, `GET /api/workspaces/:id`, `POST /api/workspaces`, `PATCH /api/workspaces/:id`, `DELETE /api/workspaces/:id`, `POST /api/workspaces/:id/worktrees`, `DELETE /api/workspaces/:id/worktrees` |

## SSE Streaming (`events.ts`)

Both `GET /api/events` (core session events + plugin-published events from `src/server/plugins/events.ts`) and `GET /api/logs/stream` follow the same framing rules:

- Events omit an SSE `event:` header and encode `type` inside the JSON `data:` payload so clients do not drop new event types.
- `id:` carries `seq` (for `/api/events`) or log entry `id` (for `/api/logs/stream`).
- Backfill-then-follow honors `Last-Event-ID` or `?since=` / `?afterId=` cleanly without gaps or duplicates.
- `: connected` is emitted on open followed by `: ping` heartbeats every 15 s.

## Plugin Routing & Safe Mode

- **Dynamic dispatch:** `wire.ts` mounts plugin routes and middleware via dynamic dispatch backed by `PluginManager`, allowing runtime `POST /api/plugins/:id/enable` and `POST /api/plugins/:id/disable` to activate or tear down plugin endpoints without rebooting.
- **Route precedence:**
  - `wire:routes` mounts under `/api/plugins/<id>/*` after core routes.
  - `wire:override` (when granted) runs **before** built-in core routes, while built-in `/api/plugins/*` control-plane and `/api/auth/*` endpoints remain protected from plugin interception.
- **`GET /api/plugins/bootstrap`:** Supports `?safeMode=1` (returns only `layer === 'builtin'` client plugins via `clientUrl`/`stylesUrl`) and includes a cache-busting `rev` computed from plugin load order plus the manifest-derived client/style asset `mtime-size` values.
- **`POST /api/plugins/:id/reload` & live SSE sync:** Re-bundles/reloads client/server state (when safe) and broadcasts `plugin.lifecycle` events over `/api/events` (triggered on enable, disable, install, reorder, and reload) so open browser sessions hot-swap plugins without page refresh.
- **`GET/PUT/DELETE /api/plugins/:id/kv`:** Exposes capability-gated (`storage:kv`) scoped KV persistence (`global`, `workspace:<id>`, `session:<id>`) backed by SQLite `plugin_kv`, emitting `plugin.kv.updated` SSE events so zero-server client plugins persist state without custom routes.
- **`POST /api/plugins/install`:** Supports `{ path, overwrite?, preview?: true }` (a local folder) or `{ package, overwrite?, preview?: true }` (a package already installed on the host, resolved from the host's own `node_modules`; nothing is downloaded and no install script runs). Exactly one of `path` or `package` is required; a `path` that names no folder on the host is read as a package name, as for harness installs. `preview` inspects the manifest and capabilities without persisting changes. Either way the plugin is copied into the user plugin folder and gets the `user` layer, whatever its manifest claims.
