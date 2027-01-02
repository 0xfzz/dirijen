# 03 — Security & operations

## Authentication & HTTP Hardening

Implemented in `src/server/auth.ts`, `src/server/security-headers.ts`, and `src/server/wire.ts`:

- **Fail-closed startup:** `server.ts` refuses to start unless a passphrase (`--password`, `--password-file`, `--token`) is configured. `--no-auth` is allowed **only** on loopback binds (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`, `localhost`).
- **`--no-auth` still vets requests:** the `Host` header must name loopback (or an entry in `DIRIJEN_WEB_ALLOWED_HOSTS`), which blocks DNS rebinding, and browser mutations must be same-origin, which blocks cross-site requests. It does not protect against other processes or users on the same machine.
- **Local code needs approval:** plugin and adapter entries run inside the server process with its full privileges. Packages outside the bundled resources and `~/.dirijen` (workspace `./plugins`, `./.ansambel/{plugins,adapters}`, `--plugin`, `--adapter-dir`, and their env variables) are not loaded until you review them and start once with `--trust-local-code`. Approval pins a content hash in `~/.dirijen/code-trust.json`, so any change to the package needs approval again. The flag has no environment variable, so a workspace `.env` cannot set it. The hash covers the package folder, not code it imports from elsewhere. A `plugin:dev` / `adapter:dev` watch loop changes files on purpose, so keep the flag on that development server.
- **Worktree config needs approval:** `.dirijen/worktree.json` names commands, so it is pinned the same way. `--trust-local-code` approves the file of the repository the host was started from, as it is at startup, and prints what it allows; later changes need a restart. Details: [workspace provisioning](../../coordination/docs/03-storage-and-catalog.md#environment-provisioning-dirijenworktreejson).
- **Integration runs your git hooks:** participant work is committed under your identity and `commit.gpgSign`, and repository hooks run on the merged tree, so hooks that run tests or package scripts execute participant code. Changes to the hooks themselves are refused. `--skip-integration-hooks` (flag only) turns hooks off.
- **Passphrase verification:** Passphrases are derived with `scrypt` (`N=16384, r=8, p=1`, 64-byte key) and checked using `timingSafeEqual` at `POST /api/auth/login`. Raw passphrases are never accepted on other routes or in URL query parameters.
- **Short-lived JWT + rotating refresh families:**
  - Access tokens are `HS256` JWTs (`hono/jwt`), 900 s default TTL (`DIRIJEN_WEB_ACCESS_TTL_SECONDS`).
  - Refresh tokens are opaque `drj_rt_*` secrets stored SHA-256 hashed in SQLite (`auth_families`), single-use rotated on `POST /api/auth/refresh`; reuse of a retired refresh token revokes the entire session family immediately.
- **Transport & CSRF:**
  - Browsers receive `HttpOnly` cookies (`dirijen_at` `SameSite=Lax` on `/api`, `dirijen_rt` `SameSite=Strict` on `/api/auth`, `Secure` under HTTPS / `--trust-proxy`).
  - Cookie-authenticated mutations require same-origin / `Sec-Fetch-Site` validation; multi-tab refreshes serialize via Web Locks + `BroadcastChannel`.
  - Non-browser API callers may request `tokenDelivery: 'json'` on login and send `Authorization: Bearer <token>`.
- **Rate limiting & headers:** Sliding-window per-IP and global login rate limiting (`429 RATE_LIMITED`; an attempt counts while its password is being checked, so a burst gets no extra guesses), unknown `/api/*` routes gated by auth middleware before 404 resolution, strict CSP (`script-src 'self'`, `frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and `Cache-Control: no-store` on `/api/*` and on missing-asset 404s (a transient deploy-window 404 must never be edge-cached). Behind Cloudflare, the strict CSP intentionally blocks Cloudflare's automatic Web Analytics beacon — disable automatic setup for this hostname in the Cloudflare dashboard if the console noise matters; the app does not depend on it.
- **Atomic shell publish:** production builds emit into `public.staging-<pid>` and swap it into `public/` wholesale (`build.mjs` `publishStaged`), so a rebuild against a running server never opens a window where `app.js`/`index.html` are half-deleted. A failed (or over-budget) build leaves the previous complete shell serving.
- **File containment:** Static serving (`src/server/static.ts`) is strictly confined to `public/` using `realpath` containment checks (`src/server/files/fs-safety.ts`). Session file paths use platform-safe `path.relative`/separator containment (`src/server/files/files-policy.ts`), and attachment reads/removes are confined to explicit allowed roots: the state `<stateDir>/attachments` directory plus any persisted session-workspace `ATTACHMENT_WORKSPACE_DIR` root from `@dirijen/web-sdk/contracts` (currently `.ansambel/attachments`, the legacy workspace attachment directory; the canonical state root remains `.dirijen`).

## Tool Media & Offline Cache Hygiene

- **Runtime ingestion:** tool events (`tool.call` / `tool.result` / `tool.progress`) are normalized by the adapter and then passed through runtime media ingestion before the bus, SQLite log, or SSE. Inline image payloads are transcoded (safe raster allowlist only: PNG/JPEG/WebP/GIF/BMP; metadata stripped; max edge 1600px; target ≤512 KiB), content-addressed by SHA-256 under `<stateDir>/media`, and replaced with `ToolMediaRef` metadata. Raw `input`/`result`/`output` fields are defense-in-depth redacted so inline base64/data URLs never persist or stream.
- **Bounded media store:** `@dirijen/platform` `MediaStorePort` (`createStateMediaStore`) enforces input/output caps and a 256 MiB total budget with deduplication/eviction; `@napi-rs/canvas` is loaded lazily only when real images are processed (tests inject a fake `ImageTranscoderPort`).
- **Media route:** `GET /api/media/:id` (`src/server/routes/media.ts`) requires the normal `/api/*` auth middleware, serves only known content-addressed ids with `X-Content-Type-Options: nosniff`, `Content-Security-Policy: default-src 'none'; sandbox`, `Content-Disposition: inline`, and `Cache-Control: private, max-age=31536000, immutable` (ids are content hashes).
- **Offline cache:** browser transcript seeds pass through `sanitizeMessagesForCache` (`src/client/thread/offline-sanitize.ts`) which strips full data URLs, embedded base64 screenshot URLs, and ≥512-char base64 strings while preserving `mediaId` references and truncating oversized strings/arrays. `OFFLINE_CACHE_SCHEMA_VERSION` is `2`, invalidating legacy cache entries that stored raw payloads. Markdown export renders media refs as links rather than inline bytes.

## Persistence (`<stateDir>/dirijen.db`)

`src/server/state/sqlite-db.ts` initializes WAL-mode SQLite (`SqlDatabase` via `bun:sqlite`, `foreign_keys = ON`, `0o600` file permissions) with tables:

| Table | Purpose |
|---|---|
| `workspaces` | Workspace containers (`id`, `name`, `created_at`) |
| `panes` | Saved multi-pane groups (`id`, `name`, `session_ids`, `settings`, timestamps) |
| `session_meta` | Per-session workspace ownership, `seen`, `unread_turn`, `archived`, `custom_title`, `title_source`, auth snapshot, prompt attachments |
| `prompt_drafts` | Per-session unsent text & references |
| `prompt_history` | Workspace/session prompt history |
| `auth_config`, `auth_families` | JWT signing secret and rotating refresh-token families |
| `attachments` | Uploaded attachment metadata, stored path, and explicit workspace root |
| `prompt_requests` | Each prompt request id with its state, so a retried request is not run twice |
| `web_settings` | Host-wide settings saved as JSON (for example the OpenUI toggle) |
| `plugins` | Discovered/installed plugin registry (`source_type`, `source_path`, `version`, `enabled`, `load_order`, `priority_override`, `granted_caps_json`, `status`, `last_error`) |
| `plugin_settings` | Schema-validated per-plugin settings JSON |
| `plugin_migrations` | Versioned plugin migration ledger (`plugin_id`, `version`, `applied_at`) |
| `plugin_kv` | Scoped per-plugin KV (`global`, `workspace:<id>`, `session:<id>`), exposed to server plugins via `ctx.db` and `storage:kv`-granted client plugins via `/api/plugins/:id/kv` |
| `adapter_harnesses` | Managed harness registry (`id`, `source_type`, `source_path`, `enabled`, `settings_json`, probe/status metadata) |

Core stores sessions, attention requests, and the event log in `core_*` tables inside the same file, and `@dirijen/coordination` stores runs, participants, messages, events, leases, workspaces, catalog, and shared state in `coord_*` tables (`coord_runs`, `coord_participants`, `coord_messages`, `coord_events`, `coord_leases`, `coord_workspaces`, `coord_catalog`, `coord_state`, `coord_budgets`, `coord_usage_cursors`, `coord_delegations`).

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
| `--trust-local-code` | — (flag only) | `false` | Approve local plugins/adapters and the repository's `.dirijen/worktree.json` at their current contents (see below) |
| `--skip-integration-hooks` | — (flag only) | `false` | Integrate participant work without git hooks |
| `--run-token-budget` | — (flag only) | unlimited | Tokens each coordination run may spend; [details](../../coordination/docs/06-spend-budgets.md) |
| `--run-cost-budget` | — (flag only) | unlimited | USD each coordination run may spend, with the same rules |
| — | `DIRIJEN_WEB_PLUGIN_HOOK_TIMEOUT_MS` | `15000` | Longest a plugin lifecycle hook may run |
| — | `DIRIJEN_WEB_ALLOWED_HOSTS` | — | Extra `Host` names accepted with `--no-auth` (comma-separated) |
| `--safe-mode` | `DIRIJEN_WEB_SAFE_MODE` | `false` | Boot only the trusted bundled `builtin` plugin tier; workspace/user plugins stay skipped |
| `--web-root` | — | `packages/web/public` | Folder of built client files to serve; command line only |
| `--plugin` | `DIRIJEN_WEB_PLUGIN_DIRS` | — | Additional plugin directory / root (repeatable CLI flag or comma-separated env var) |
| `--adapter` | `DIRIJEN_ADAPTERS` | — | Additional adapter module/specifier (repeatable CLI flag or comma-separated env var) |
| `--adapter-dir` | `DIRIJEN_WEB_ADAPTER_DIRS` | — | Additional adapter directory / root (repeatable CLI flag or comma-separated env var) |
| `--no-default-adapters` | `DIRIJEN_WEB_NO_DEFAULT_ADAPTERS` | `false` | Skip the builtin discovery scope |
| `--env-file` | — | auto `.env` | Load a specific env file (`process.loadEnvFile`) |
| `--state-dir` | `DIRIJEN_STATE_DIR` | `<home>/.dirijen` | Global SQLite & config directory (relative flag/env values resolve against `cwd`; project-local artifacts and attachments live under `<cwd>/.ansambel`) |
| `--attention-timeout` | `DIRIJEN_WEB_ATTENTION_TIMEOUT_MS` | `0` (wait) | Deny an unanswered ask after this many milliseconds (`--turn-timeout` / `DIRIJEN_WEB_TURN_TIMEOUT_MS` are deprecated aliases) |

Additional auth env vars (`DIRIJEN_WEB_ACCESS_TTL_SECONDS`, `DIRIJEN_WEB_REFRESH_TTL_SECONDS`, `DIRIJEN_WEB_MAX_SESSION_SECONDS`, `DIRIJEN_WEB_RATE_LIMIT_MAX_PER_IP`, `DIRIJEN_WEB_RATE_LIMIT_MAX_GLOBAL`, `DIRIJEN_WEB_RATE_LIMIT_WINDOW_MS`, `DIRIJEN_WEB_RATE_LIMIT_LOCKOUT_MS`) are configured in `server.ts`.

Host-shipped resources (bundled plugins, builtin skills, builtin harness adapters) resolve from explicit programmatic options (`hostResources`, `builtinPluginsDir`, `builtinAdapterDirs`), a `dirijen.host.json` manifest, or package-relative packaged/workspace layouts; `DIRIJEN_HOST_RESOURCES`, `DIRIJEN_WEB_BUILTIN_PLUGINS_DIR`, `DIRIJEN_WEB_SKILLS_DIR`, and `DIRIJEN_WEB_BUILTIN_ADAPTER_DIRS` override those paths.

## Verification

```bash
bun run check                                       # Biome lint/format + shadcn/gallery lint + strict/guard scripts
bun run --cwd packages/web lint                     # shadcn AST lint + gallery check + Biome
bun run --cwd packages/web build && bun run --cwd packages/web typecheck
bun run --cwd packages/web bench                    # Bundle, server, SSE, engine, memory & browser benchmarks
bun test --timeout 60000 packages/web/test/e2e.test.ts   # Run individual node:test / Chromium CDP suites (DIRIJEN_REQUIRE_E2E=1)
```
