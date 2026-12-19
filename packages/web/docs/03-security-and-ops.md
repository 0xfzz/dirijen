# 03 — Security & operations

## Authentication & HTTP Hardening

Implemented in `src/server/auth.ts`, `src/server/security-headers.ts`, and `src/server/wire.ts`:

- **Fail-closed startup:** `server.ts` refuses to start unless a passphrase (`--password`, `--password-file`, `--token`) is configured. `--no-auth` is allowed **only** on loopback binds (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`, `localhost`).
- **Passphrase verification:** Passphrases are derived with `scrypt` (`N=16384, r=8, p=1`, 64-byte key) and checked using `timingSafeEqual` at `POST /api/auth/login`. Raw passphrases are never accepted on other routes or in URL query parameters.
- **Short-lived JWT + rotating refresh families:**
  - Access tokens are `HS256` JWTs (`hono/jwt`), 900 s default TTL (`DIRIJEN_WEB_ACCESS_TTL_SECONDS`).
  - Refresh tokens are opaque `drj_rt_*` secrets stored SHA-256 hashed in SQLite (`auth_families`), single-use rotated on `POST /api/auth/refresh`; reuse of a retired refresh token revokes the entire session family immediately.
- **Transport & CSRF:**
  - Browsers receive `HttpOnly` cookies (`dirijen_at` `SameSite=Lax` on `/api`, `dirijen_rt` `SameSite=Strict` on `/api/auth`, `Secure` under HTTPS / `--trust-proxy`).
  - Cookie-authenticated mutations require same-origin / `Sec-Fetch-Site` validation; multi-tab refreshes serialize via Web Locks + `BroadcastChannel`.
  - Non-browser API callers may request `tokenDelivery: 'json'` on login and send `Authorization: Bearer <token>`.
- **Rate limiting & headers:** Sliding-window per-IP and global login rate limiting (`429 RATE_LIMITED`), unknown `/api/*` routes gated by auth middleware before 404 resolution, strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/api/*` and on missing-asset 404s (a transient deploy-window 404 must never be edge-cached). Behind Cloudflare, the strict CSP intentionally blocks Cloudflare's automatic Web Analytics beacon — disable automatic setup for this hostname in the Cloudflare dashboard if the console noise matters; the app does not depend on it.
- **Atomic shell publish:** production builds emit into `public.staging-<pid>` and swap it into `public/` wholesale (`build.mjs` `publishStaged`), so a rebuild against a running server never opens a window where `app.js`/`index.html` are half-deleted. A failed (or over-budget) build leaves the previous complete shell serving.
- **File containment:** Static serving (`src/server/static.ts`) is strictly confined to `public/` using `realpath` containment checks (`src/server/files/fs-safety.ts`).

## Persistence (`<stateDir>/dirijen.db`)

`src/server/state/sqlite-db.ts` initializes WAL-mode SQLite (`SqlDatabase` via `bun:sqlite`, `foreign_keys = ON`, `0o600` file permissions) with tables:

| Table | Purpose |
|---|---|
| `workspaces` | Workspace containers (`id`, `name`, `created_at`) |
| `panes` | Saved multi-pane groups (`id`, `name`, `session_ids`, `settings`, timestamps) |
| `session_meta` | Per-session workspace ownership, `seen`, `unread_turn`, `archived`, `custom_title`, `title_source`, prompt attachments |
| `prompt_drafts` | Per-session unsent text & references |
| `prompt_history` | Workspace/session prompt history |
| `auth_config`, `auth_families` | JWT signing secret and rotating refresh-token families |
| `attachments` | Uploaded attachment metadata and session ownership |
| `plugins` | Discovered/installed plugin registry (`source_type`, `source_path`, `version`, `enabled`, `load_order`, `priority_override`, `granted_caps_json`, `status`, `last_error`) |
| `plugin_settings` | Schema-validated per-plugin settings JSON |
| `plugin_migrations` | Versioned plugin migration ledger (`plugin_id`, `version`, `applied_at`) |
| `plugin_kv` | Scoped per-plugin KV (`global`, `workspace:<id>`, `session:<id>`), exposed to server plugins via `ctx.db` and `storage:kv`-granted client plugins via `/api/plugins/:id/kv` |
| `adapter_harnesses` | Managed harness registry (`id`, `source_type`, `source_path`, `enabled`, `settings_json`, probe/status metadata) |

Core stores sessions, attention requests, and the event log in `core_*` tables inside the same file, and `@dirijen/coordination` stores runs, participants, messages, events, leases, workspaces, catalog, and shared state in `coord_*` tables (`coord_runs`, `coord_participants`, `coord_messages`, `coord_events`, `coord_leases`, `coord_workspaces`, `coord_catalog`, `coord_state`).

## Configuration & CLI Flags

`server.ts` loads `.env` via `process.loadEnvFile` (checking cwd, `packages/web`, then repo root, or explicit `--env-file`).

| Flag | Env var | Default | Description |
|---|---|---|---|
| `--port` | `DIRIJEN_WEB_PORT` | `8788` | Listening TCP port |
| `--host` | `DIRIJEN_WEB_HOST` | `127.0.0.1` | Bind host |
| `--password` / `--token` | `DIRIJEN_WEB_PASSWORD` / `DIRIJEN_WEB_TOKEN` | — | Login passphrase |
| `--password-file` | `DIRIJEN_WEB_PASSWORD_FILE` | — | Read passphrase from file |
| `--no-auth` | `DIRIJEN_WEB_NO_AUTH` | `false` | Disable auth (loopback only) |
| `--trust-proxy` | `DIRIJEN_WEB_TRUST_PROXY` | `false` | Honor `X-Forwarded-*` proxy headers |
| `--safe-mode` | `DIRIJEN_WEB_SAFE_MODE` | `false` | Boot only `layer === 'builtin'` plugins |
| `--plugin` | `DIRIJEN_WEB_PLUGIN_DIRS` | — | Additional plugin directory / root (repeatable CLI flag or comma-separated env var) |
| `--adapter` | `DIRIJEN_ADAPTERS` | — | Additional adapter module/specifier (repeatable CLI flag or comma-separated env var) |
| `--adapter-dir` | `DIRIJEN_WEB_ADAPTER_DIRS` | — | Additional adapter directory / root (repeatable CLI flag or comma-separated env var) |
| `--no-default-adapters` | `DIRIJEN_WEB_NO_DEFAULT_ADAPTERS` | `false` | Boot with zero built-in adapters |
| `--env-file` | — | auto `.env` | Load a specific env file (`process.loadEnvFile`) |
| `--state-dir` | `DIRIJEN_STATE_DIR` | `<cwd>/.dirijen` | SQLite & attachment state directory |
| `--turn-timeout` | `DIRIJEN_WEB_TURN_TIMEOUT_MS` | `300000` | Turn stall timeout in milliseconds |

Additional auth env vars (`DIRIJEN_WEB_ACCESS_TTL_SECONDS`, `DIRIJEN_WEB_REFRESH_TTL_SECONDS`, `DIRIJEN_WEB_MAX_SESSION_SECONDS`, `DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP`, `DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL`, `DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS`, `DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS`) are configured in `server.ts`.

## Verification

```bash
bun run check                                       # Biome lint + format across workspaces
bun run --cwd packages/web lint                     # shadcn AST lint + gallery check + Biome
bun run --cwd packages/web build && bun run --cwd packages/web typecheck
bun run --cwd packages/web bench                    # Bundle, server, SSE, engine, memory & browser benchmarks
bun test --timeout 60000 packages/web/test/e2e.test.ts   # Run individual node:test / Chromium CDP suites (DIRIJEN_REQUIRE_E2E=1)
```
