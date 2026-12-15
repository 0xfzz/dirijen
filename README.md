# dirijen

> *dirijen* (Indonesian/Malay): **orchestra conductor**.

**The Dirijen Protocol** is one contract, one event stream, one session model and one
transcript for coding-agent harnesses. Claude Code, Codex, OpenCode, Antigravity
(`agy`), and Pi (`pi`) each speak their own dialect; Dirijen translates all of them
into one shape, so a client can drive any of them the same way.

Core knows no harness. Each harness is wrapped in its own package, and the wrapper deals
with that harness's quirks.

## Architecture & Packages

Dependency flow across the monorepo is layered—higher layers depend only on lower contracts, never the reverse:

```mermaid
flowchart LR
  CLI["External CLIs"] --> Wrappers["Wrappers (adapter-*)"]
  Wrappers --> Toolkits["@dirijen/exec / @dirijen/acp"]
  Toolkits["@dirijen/exec / @dirijen/acp"] --> Core["@dirijen/core"]
  SDK["@dirijen/web-sdk"] --> Core
  Plugins["Plugins (plugins/*)"] --> SDK
  Clients["Clients (@dirijen/cli, @dirijen/web)"] --> Core
  Web["@dirijen/web"] -. uses .-> SDK
```

### Protocol & Toolkits

| Package | Role |
|---|---|
| [`@dirijen/core`](packages/core) | **The Dirijen Protocol:** contract types (`@dirijen/core/contract`), wrapper authoring helpers (`@dirijen/core/adapter`), session lifecycle FSM, ordered event bus, attention router & policy engine, event-log transcript projector (`project`), and atomic persistence (`createDirijen`). Zero runtime dependencies and zero harness knowledge (see [`packages/core/AGENTS.md`](packages/core/AGENTS.md)). |
| [`@dirijen/exec`](packages/exec) | **Exec wrapper toolkit** (outside core): `defineExecAdapter`, stdio/NDJSON runner (`runExec`), long-lived session support, `replayMapLine`, typed field readers, shared JSON/JSONC MCP config & redaction helpers, and `agnostic.test.ts` (enforcing zero concrete harness names in `core/src` and `exec/src`). |
| [`@dirijen/acp`](packages/acp) | **ACP wrapper toolkit** (outside core): Agent Client Protocol JSON-RPC 2.0 client, session lifecycle, model/mode/capability negotiation, and `defineAcpAdapter` builder for harnesses speaking ACP over stdio. |

### Harness Wrappers

Each adapter package owns **one** external coding-agent CLI—its flags, wire dialect mapping, capability detection, MCP discovery, and native session/history readers:

| Package | Role |
|---|---|
| [`@dirijen/adapter-claude`](packages/adapter-claude) | Wraps Claude Code (`claude -p` NDJSON + stdio control channel, long-lived sessions, native JSONL history paging, and MCP discovery). |
| [`@dirijen/adapter-codex`](packages/adapter-codex) | Wraps Codex via `codex app-server` (long-lived sessions with steer, compact, rollback, thread import, approvals) and one-shot `codex exec --json`. |
| [`@dirijen/adapter-opencode`](packages/adapter-opencode) | Wraps OpenCode via `opencode acp` (long-lived ACP sessions + v2 `configOptions`/fork/list) and one-shot `opencode run --format json`, plus MCP discovery. |
| [`@dirijen/adapter-agy`](packages/adapter-agy) | Wraps Antigravity (`agy acp`) over `@dirijen/acp`, plus SQLite native history paging and MCP config/CLI discovery. |
| [`@dirijen/adapter-pi`](packages/adapter-pi) | Wraps Pi (`pi --mode rpc` JSONL RPC) with `steer`, `abort`, `compact`, `bash`, extension UI dialogs, native JSONL history, and trusted MCP discovery. |
| [`@dirijen/adapter-example`](packages/adapter-example) | Minimal reference `T2` hand-written adapter importing only `@dirijen/core/adapter`. |

### Clients & UI

| Package | Role |
|---|---|
| [`@dirijen/web-sdk`](packages/web-sdk) | **Web plugin & UI SDK** (dependency-inversion layer): shared wire contracts & API ports, plugin manifest/lifecycle/resolver, `ExtensionPoint`s, `ScopeTree` & `CommandBus`, `HostStore`, reactive `sdk.storage`/`sdk.settings`, `ServerHookPipeline` / `executeHookedOperation`, `ClientPluginSdk`, Unified Display IR (`DisplayRenderer`), reusable UI primitives/composites, and plugin bundler/linter (`buildPlugin`, `watchPlugin`, `lintPluginUi`). |
| [`@dirijen/cli`](packages/cli) | Terminal client (`dirijen`), `runOnce` helper, and cross-adapter contract conformance runner (`C1`–`C18`). |
| [`@dirijen/web`](packages/web) | Web chat UI (`dirijen-web`): `Bun.serve` (with `node:http` fallback) + `Hono` server hosting one `createDirijen()` instance over interface C (100 routes across 16 modules: sessions, workspaces, multi-pane layouts, git, files, attachments, logs, plugins, harnesses), plus a React + Tailwind v4 + shadcn + universal file viewer browser UI whose Settings → Harnesses screen installs, configures, reloads, and removes harnesses live. |

## Quick start

Requires Bun 1.3 or later (`@dirijen/core`, `@dirijen/exec`, `@dirijen/acp`, and `@dirijen/web-sdk` remain runtime-neutral for both Bun >= 1.3 and Node >= 22.18). TypeScript runs directly for the libraries, adapters, and CLI; `@dirijen/web` compiles its browser bundle and CSS (`bun run --cwd packages/web build`).

```bash
bun install
cp .env.example .env               # edit DIRIJEN_WEB_PASSWORD (and proxy/port settings) in .env
bun run test                       # Biome check + builds/typechecks/tests for workspaces with test scripts
bun run check                      # Biome lint and format check on packages/*/src, test, and examples
bun run --cwd packages/web build && bun run --cwd packages/web start   # http://127.0.0.1:8788
```

The wrappers drive the real CLIs, so each harness you want to use must be installed and
signed in separately. Core ships none of them.

## Bring your own harness

A harness is a *package*, not a core change: a directory with a
`dirijen.adapter.json` manifest and a module exporting `createAdapter()`. The host
discovers it at boot and can also install one at runtime — no server restart, no
static import, no entry in any host table.

```bash
bun run adapter:create "My Harness"   # scaffold ./adapters/my-harness
bun run adapter:dev  ./adapters/my-harness --watch   # validate manifest + probe binary
# then install it from the host UI: Settings → Harnesses → Install
```

The same control plane is on interface C, so a UI, a script, or a plugin all use
one path: `GET /api/adapters/catalog` lists every managed harness,
`POST /api/adapters/install` previews (`preview: true`) or installs,
`PATCH /api/adapters/:id/settings` re-configures, and enable/disable/reload/probe/
delete hot (de)register the adapter with core. The web client reads exactly this —
it renders each harness's own label, icons, and settings schema, so a harness the
host has never seen looks like a first-class citizen.

Precedence is by tier (`cli` → `workspace` → `npm` → `user` → `builtin`), so a
local BYO harness of the same id beats a shipped wrapper. `--no-default-adapters`
boots a host with zero built-ins.

## Using core

```ts
import { createDirijen } from '@dirijen/core';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapters: [createClaudeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

## Documentation

- [`AGENTS.md`](AGENTS.md): repository-wide privacy, clean-code, and dependency rules.
- [`packages/core/AGENTS.md`](packages/core/AGENTS.md): the boundary rules for core. Read it before changing core.
- [`packages/core/docs/00-index.md`](packages/core/docs/00-index.md): the core docs, from concepts to operations.
- [`packages/core/docs/customization/00-index.md`](packages/core/docs/customization/00-index.md): how to write and share your own wrapper.
- [`packages/web/README.md`](packages/web/README.md): the `@dirijen/web` server, UI and interface C wire.
- [`packages/web-sdk/README.md`](packages/web-sdk/README.md): `@dirijen/web-sdk` plugin contracts, server/client SDKs, Display IR, and UI kit.
- Workspace plugins live in [`plugins/`](plugins) (`example-stats`, `pickaxe-hammer`, `quick-prompt`, [`virtual-browser`](plugins/virtual-browser/README.md) — a host-side headless Chromium for browsing the host's localhost); scaffold new ones with `bun run plugin:create -- <id>` and run live dev rebuilds with `bun run plugin:dev -- --root plugins/<id> --watch`.
- Bring-your-own harnesses live wherever you point the host (`./adapters/<id>` is the convention); scaffold one with `bun run adapter:create -- "My Harness"` and iterate with `bun run adapter:dev -- ./adapters/my-harness --watch`.

## Status

Prototype. The APIs are not stable.

## License

The packages under `packages/` declare MIT in their `package.json` files (the root manifest omits a `"license"` field). A top-level `LICENSE` file has not been added yet.
