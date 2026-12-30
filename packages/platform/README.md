# `@dirijen/platform`

> Concrete OS, SQLite, and media-store bindings for `@dirijen/protocol`. No engine, no sessions.

`@dirijen/platform` implements the injected-I/O ports defined by `@dirijen/protocol` so the
runtime and wrappers can run against real processes, files, SQLite, and images — or against
fakes in tests. It contains zero session state and never imports `@dirijen/runtime`,
`@dirijen/web`, or any adapter; `packages/runtime/test/boundaries.test.ts` enforces that edge.

## What it provides

| Area | Key exports | Notes |
|---|---|---|
| Config & env | `STATE_DIR_NAME`, `WORKSPACE_DIR_NAME`, `LEGACY_STATE_DIR_NAME`, `APP_VERSION`, `DEFAULT_WEB_PORT`, `DEFAULT_DEV_FIXTURE_PORT`, `PLATFORM_ENV_KEYS`, `envValue`, `homeDirFromEnv`, `EnvError`, `splitListEnv`, `splitListValues`, `parseBoolEnv`, `parseIntEnv`, `parseDurationMs`, `parseTimeoutMsEnv`, `createEnvReader`, `resolveHomeDir`, `resolveStateDir`, `resolveStateDirs`, `legacyStateDirs`, `legacyStateDirFor` | Shared config/workspace/version/port/home/env helpers. `@dirijen/platform/config` is browser-safe (no `node:*` imports); `@dirijen/platform/env` adds `node:path`/`node:os` helpers. Global state/config dir precedence: explicit flag → `DIRIJEN_STATE_DIR` → `<home>/.dirijen` (`STATE_DIR_NAME`); relative flag/env/home paths resolve against supplied `cwd`. Working-directory artifacts (attachments, worktrees, workspace plugins/adapters/catalog) live under `<cwd>/.ansambel` (`WORKSPACE_DIR_NAME`). `resolveHomeDir` checks `HOME` then `USERPROFILE`, then injected fallback / `os.homedir()`. Invalid env values throw typed `EnvError` (with key/raw value). Comma lists trim/filter blanks/dedupe by default (`{ dedupe: false }` preserves duplicates). Durations accept bare numbers in the chosen unit (default `ms`) or `ms`/`s`/`m`/`h`/`d` suffixes. |
| Timeout policy | `TIMEOUT_POLICY`, `DEFAULT_GIT_TIMEOUT_MS`, `DEFAULT_GIT_MAX_BYTES`, `DEFAULT_GIT_STDERR_MAX_BYTES`, `GIT_DEFAULT_*`, `DEFAULT_COORDINATION_WORKSPACE_GIT_*`, `DEFAULT_RECIPE_TIMEOUTS`, `DEFAULT_WEB_*`, `DEFAULT_PROCESS_KILL_GRACE_MS`, `resolveTimeoutMs`, `timeoutFromEnv` | Named millisecond defaults shared across platform/coordination/web/process (with `*Seconds`/`*Bytes` names where applicable): git 4 s / 2 MiB / 64 KiB stderr; coordination workspace git 30 s / 16 MiB; recipe deadlines 5–15 s; web turn 5 min, plugin hook 15 s, auth TTLs/rate-limit window/lockout; process SIGKILL grace 2 s. `@dirijen/platform/timeouts` is pure/browser-safe. |
| OS context | `createCtx`, `createFs`, `createNodeFileSystem`, `nodeFileSystem` | Concrete `AdapterCtx`: process spawning, filesystem, env, clock, logging, and injectable `fetch`. The canonical `FileSystem` port is defined in `@dirijen/protocol`; `NodeFileSystem` implements it and `@dirijen/platform/fs` named exports stay compatible as wrappers delegating to `nodeFileSystem`. `createCtx({ env })` drives `ctx.env()`, `ctx.which`, and child env construction; child processes run in their own group with `PWD` synced to `cwd` and `SIGTERM → SIGKILL` teardown. |
| SQLite | `SqlDriver`, `SqlDatabase`, `createBunSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`, `ensureColumn`, `tableColumns` | Portable SQL contract plus the default `bun:sqlite` driver. `get()` misses normalize to `undefined`; open with `path` + options. |
| State DB bootstrap | `openStateDatabase`, `applyStateDatabasePragmas`, `applyStateSchema`, `checkpointStateDatabase`, `secureStateDatabasePermissions`, `secureStateDatabasePermissionsSync`, `StateDatabase` | Shared host bootstrap for `<stateDir>/dirijen.db`: injected `SqlDriver`/`SqlDatabase` or path/memory, shared WAL + foreign-key + busy-timeout pragmas, idempotent schema SQL + `ensureColumn` migrations, owner-only `0600` db/`-wal`/`-shm` permissions through the platform FS binding, and best-effort checkpoint + close semantics. |
| Media store | `MediaStorePort`, `createMediaStore`, `createStateMediaStore`, `createCanvasImageTranscoder`, `decodeMediaPayload`, `SAFE_MEDIA_TYPES`, `DEFAULT_MEDIA_*` caps/tuning, `ImageTranscoderOptions`, `MediaStoreOptions` | Content-addressed (`sha256`) image store rooted at `<stateDir>/media`; safe raster allowlist (PNG/JPEG/WebP/GIF/BMP), metadata stripping, named options/defaults for max edge 1600 px, 512 KiB output target, 20 MiB input cap, 256 MiB total cap, max name length 200, and transcoder quality/attempt/scale/floor tuning. `maxEdge`/`maxOutputBytes` propagate from the store to the default transcoder. `@napi-rs/canvas` is imported lazily only when a real image is transcoded. |
| JSON & atomic writes | `readJsonFile`, `readJsonFileSync`, `readJsonFrom`, `parseJsonText`, `writeJsonAtomic` | Decoder-aware JSON reads and temp-file + rename writes through the `FileSystem` port (default `nodeFileSystem`). |
| Git & workspace files | `GitRunner`, `createCliGitRunner`, `defaultGitRunner`, `createWorkspaceFsService`, `listWorkspaceFiles`, `createDirectory`, `DEFAULT_WORKSPACE_FS_LIMITS`, `DEFAULT_WORKSPACE_SKIP_DIRS`, `WorkspaceFsOptions` | Hardened git CLI execution with timeout/output caps (`stderrMaxBytes` option, default 64 KiB) and containment-checked workspace directory/file listing over the injected `FileSystem` port. Workspace index/walk caps (git 2500 ms / 4 MiB / 6000 files, walk 3000 files/dirs/depth 7, 24 cached roots, 5000 ms TTL, 200 folder rows, default/max result limits 15/50, max 6 roots) and `skipDirs` are named defaults overridable via `WorkspaceFsOptions`/`WorkspaceFsServiceOptions`; defaults preserve prior behavior. |
| Process & misc | `withSyncedPwd`, `isProcessAlive`, `processStartId`, `attachProcessLedger`, `killTrackedSpawns`, `shutdownSignals`, `sleep`, `importContainedModule`, `resolveContainedEntry` | Shared PWD env sync, unified process liveness probe (`ctx.process.isAlive` delegates to `isProcessAlive`; passing a recorded start identity rejects a reused pid), an on-disk ledger of spawned process groups that lets the next host reap trees left by a dead one, a synchronous kill of every group still running for a forced exit, the signals a host shuts down on, abortable sleep, and symlink-safe contained dynamic import. |
| Confined files & approvals | `copyContainedFile`, `readContainedFile`, `isSafeRelativePath`, `resolveFrom`, `createApprovalPins`, `CODE_TRUST_FILE`, `runShellCommand` | Copy/read that never leaves a root through paths or links, content-pinned operator approvals re-read on every check, and a process-group shell command with a deadline and bounded output. |
| Glob & randomness | `createGlobMatcher`, `globToRegExp`, `randomId`, `randomHex`, `randomToken` | Portable `*`/`?` glob compilation and cryptographically random UUID/hex/token helpers so hosts avoid direct `Bun.Glob`/`node:crypto`/`Math.random`. |

Public subpath exports: `@dirijen/platform`, `./config`, `./env`, `./fs`, `./process`, `./sleep`, `./timeouts`, `./workspace-fs`.

Workspace filesystem failures expose transport-agnostic `WorkspaceFsError.kind` (`invalid-input` | `conflict`); the legacy `code`/`status` fields remain as deprecated compatibility aliases for existing HTTP adapters. `createCliGitRunner` also accepts an injectable `env?: () => Record<string, string | undefined>` source (defaults to `process.env`) alongside `spawnFn`.

## Shared configuration, env, and timeouts

Hosts should import browser-safe constants from `@dirijen/platform/config` (also re-exported from the
package index) and Node-backed resolution helpers from `@dirijen/platform/env` or the index:

```ts
import {
  DEFAULT_WEB_PORT,
  STATE_DIR_NAME,
  resolveHomeDir,
  resolveStateDir,
  legacyStateDirs,
  createEnvReader,
  timeoutFromEnv,
} from '@dirijen/platform';

const env = process.env;
const home = resolveHomeDir(env);
const cwd = process.cwd();
const stateDir = resolveStateDir({ flag: cliFlag, env, homeDir: home, cwd });
const readOnlyCandidates = legacyStateDirs({ flag: cliFlag, env, homeDir: home, cwd });
// readOnlyCandidates === [stateDir, <stateDir sibling>/.ansambel]

const reader = createEnvReader(env);
const port = reader.int('DIRIJEN_WEB_PORT', { fallback: DEFAULT_WEB_PORT, min: 1, max: 65_535 });
const attentionTimeoutMs = timeoutFromEnv(env, 'DIRIJEN_WEB_ATTENTION_TIMEOUT_MS', 0);
```

- **Global config/state root:** default is `<home>/.dirijen` (`STATE_DIR_NAME`); `DIRIJEN_STATE_DIR` and `--state-dir` override it (flag first), with relative values resolved against `cwd`.
- **Workspace directory:** project-local artifacts (attachments, worktrees, workspace plugins/adapters/catalog) live under `<cwd>/.ansambel` (`WORKSPACE_DIR_NAME`). `LEGACY_STATE_DIR_NAME` remains as a deprecated alias for compatibility helpers (`legacyStateDirs` / `legacyStateDirFor`). See `resolveStateDir` docs for exact precedence.
- **Home:** `homeDirFromEnv` is deterministic (`HOME` then `USERPROFILE`, trimmed); pass an explicit
  fallback (or use `resolveHomeDir`) when neither is set. On POSIX `HOME` is the primary variable;
  on Windows `USERPROFILE` is the standard path and `HOME` still wins if explicitly set.
- **Env validation:** `parseBoolEnv`, `parseIntEnv`, `parseDurationMs`/`parseTimeoutMsEnv`, and
  `createEnvReader` throw `EnvError` (with `key`/`rawValue`) on invalid values instead of silently
  coercing; missing/blank values return the caller's fallback. `splitListEnv`/`splitListValues`
  trim, drop empty entries, preserve order, and dedupe by default.
- **Timeouts:** all durations are milliseconds unless named `*Seconds`/`*Bytes`. `TIMEOUT_POLICY`
  groups git, coordination workspace/recipe, web, and process defaults; `resolveTimeoutMs` validates
  explicit options and `timeoutFromEnv` parses env overrides (bare numbers use the selected unit,
  default `ms`; suffixes `ms/s/m/h/d` are accepted). `GIT_DEFAULT_TIMEOUT_MS`/`GIT_DEFAULT_MAX_BYTES`
  remain exported from `git.ts` for compatibility and point at `DEFAULT_GIT_*` in `timeouts.ts`.
- **Workspace overrides:** `DEFAULT_WORKSPACE_FS_LIMITS` and `DEFAULT_WORKSPACE_SKIP_DIRS` name every
  workspace walker/index cap; pass `skipDirs` or any cap on `createWorkspaceFsService` to override per
  service. `skipDirs` replaces the default list (dot-directories remain hidden).

## Shared state database bootstrap

Runtime, coordination, and web hosts should open `dirijen.db` through `openStateDatabase` so pragmas, migrations, and permissions stay identical:

```ts
import { join } from 'node:path';
import { openStateDatabase } from '@dirijen/platform';

const handle = openStateDatabase({
  path: join(stateDir, 'dirijen.db'), // omit / pass ':memory:' for in-memory
  driver, // optional injected SqlDriver; defaults to bun:sqlite
  schemaSql: MY_SCHEMA_SQL,
  steps: [{ kind: 'column', table: 'session_meta', column: 'auth_snapshot_json', definition: 'TEXT' }],
  pragmas: { pageSize: 8192 }, // merges over shared defaults
  optimize: true, // best-effort PRAGMA optimize after migration
});
const db = handle.db;
// After WAL writes if you need one-shot sidecar hardening:
handle.ensureSidecarPermissions();
// Close: best-effort wal_checkpoint(TRUNCATE), closes owned DB, re-hardens permissions.
await handle.closeAsync(); // async FS-port chmod; handle.close() is the sync variant
```

Default pragmas: `journal_mode=WAL`, `foreign_keys=ON`, `busy_timeout=5000`, `synchronous=NORMAL`, `temp_store=MEMORY`, 64 MiB journal/mmap caps. Writable file opens create the parent directory (`0700`) and tighten `db`/`-wal`/`-shm` to `0600`; `readonly: true` skips pragmas, schema/migrations, and permissions; an injected `db` is migrated when writable but never closed/chmodded. Pass `lenientPragmas: true` for drivers that ignore unsupported pragmas. For runtime/web hosts wiring `AdapterCtx.fs` or `nodeFileSystem`, the async helper `secureStateDatabasePermissions(dbPath, fs)` shares the same suffix list; `openStateDatabase` itself takes a narrow sync `StateDatabaseFs` (satisfied by `nodeFileSystem`) plus optional `chmodIfExists` for `closeAsync()`.

## Quick start

```ts
import {
  createCtx,
  createStateMediaStore,
  openSqlDatabase,
} from '@dirijen/platform';

const ctx = createCtx();
const db = openSqlDatabase('/workspace/.dirijen/dirijen.db');
const media = createStateMediaStore('/workspace/.dirijen');
```

Hosts usually get these bindings indirectly through `@dirijen/runtime` (which re-exports
`createCtx`, `openSqlDatabase`, and the SQLite drivers for convenience). Wrappers and toolkits
that need files, git, or process helpers import `@dirijen/platform` directly; browser code should
stay off the Node-backed surface and import only `@dirijen/platform/config` (or
`@dirijen/platform/timeouts`) for shared constants/helpers.

## Relationship to other packages

- [`@dirijen/protocol`](../protocol/README.md) defines `AdapterCtx` and `SqlDriver`; this package
  supplies the concrete implementations.
- [`@dirijen/runtime`](../runtime/README.md) depends on platform for its OS/SQLite defaults and
  uses `MediaStorePort` during tool-event ingestion (`<stateDir>/media`).
- [`@dirijen/harness-kit`](../harness-kit/README.md), [`@dirijen/exec`](../exec/README.md), and
  [`@dirijen/acp`](../acp/README.md) reuse its process/fs helpers.
- No harness names live here; tests inject fakes so the entire engine can run with no processes
  and no real filesystem.

## Tests & formal models

```bash
bun run typecheck   # strict TypeScript
bun run test        # typecheck + config/env/timeouts, ctx, fs port contract, json, media, module loader, SQL, state database, workspace fs + overrides, fast-check properties
```

Bounded TLA-ts models live under [`formal/`](./formal); see
[`formal/README.md`](./formal/README.md).
