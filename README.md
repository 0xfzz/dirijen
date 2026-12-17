# dirijen

> *dirijen* (Indonesian/Malay): **orchestra conductor**.

**The Dirijen Protocol** is one contract, one event stream, one session model and one
transcript for coding-agent harnesses. Claude Code, Codex, OpenCode, Antigravity
(`agy`), and Pi (`pi`) each speak their own dialect; Dirijen translates all of them
into one shape, so a client can drive any of them the same way.

The protocol knows no harness, and neither does the runtime engine. Each harness is
wrapped in its own package, and the wrapper deals with that harness's quirks.

## Architecture & Packages

Dependency flow across the monorepo is layered—higher layers depend only on lower contracts, never the reverse:

```mermaid
flowchart TB
  subgraph L0["Layer 0 — Pure Contract (Zero I/O, Zero State, Zero Deps)"]
    protocol["@dirijen/protocol"]
  end

  subgraph L05["Layer 0.5 — Platform & Shared Adapter Utils"]
    platform["@dirijen/platform"]
    utils["@dirijen/adapter-utils"]
  end

  subgraph L1["Layer 1 — Harness Wrapper Toolkits & Adapters"]
    exec["@dirijen/exec"]
    acp["@dirijen/acp"]
    adapters["@dirijen/adapter-*"]
  end

  subgraph L2["Layer 2 — Execution Engine (Harness-Agnostic)"]
    runtime["@dirijen/runtime"]
  end

  subgraph L3["Layer 3 — Products, UI & Plugins"]
    sdk["@dirijen/web-sdk"]
    cli["@dirijen/cli"]
    web["@dirijen/web"]
    plugins["plugins/*"]
  end

  platform --> protocol
  utils --> protocol
  utils --> platform
  exec --> protocol
  exec --> platform
  exec --> utils
  acp --> protocol
  acp --> platform
  acp --> utils
  adapters --> protocol
  adapters -. optional .-> platform
  adapters -. optional .-> utils
  adapters -. optional .-> exec
  adapters -. optional .-> acp

  runtime --> protocol
  runtime --> platform

  sdk --> protocol
  plugins --> sdk
  cli --> protocol
  cli --> runtime
  cli --> exec
  web --> protocol
  web --> runtime
  web --> exec
  web --> sdk
```

### Protocol & Toolkits

| Package | Role |
|---|---|
| [`@dirijen/protocol`](packages/protocol) | **The Dirijen Protocol — pure contract (Layer 0):** contract types (`Dirijen`, `Session`, `AgentAdapter`, …), constants (`CONTRACT_VERSION`, `AGENT_EVENT_TYPES`, `ATTENTION_KINDS`, `PERMISSION_MODE_IDS`), branded-id guards, typed errors, pure helpers (`defineAdapter`, `normalizeLaunchEnv`, `withLaunchEnv`, `mergeMcpStatus`, `toAttentionOptionKind`, `isCommandName`, `toDirijenEvent`), and the `AdapterCtx` *interface*. Zero I/O, zero state, zero dependencies — `src/` typechecks with `"types": []` (see [`packages/protocol/test/purity.test.ts`](packages/protocol/test/purity.test.ts)). Wrapper authors use `@dirijen/protocol/adapter`; consumers use `@dirijen/protocol` (see [`packages/protocol/AGENTS.md`](packages/protocol/AGENTS.md)). |
| [`@dirijen/platform`](packages/platform) | **Concrete OS & SQLite bindings (Layer 0.5):** `createCtx` (concrete `AdapterCtx` over Node/Bun), `SqlDriver`/`SqlDatabase`/`SqlStatement` port, and runtime-portable SQLite drivers (`createBunSqliteDriver`, `createNodeSqliteDriver`, `createDefaultSqlDriver`, `openSqlDatabase`). Depends only on `@dirijen/protocol`. |
| [`@dirijen/adapter-utils`](packages/adapter-utils) | **Transport-neutral adapter helpers (Layer 0.5):** typed JSON readers (`get`, `str`, `num`, `obj`, `isRecord`), async `EventQueue`, stdio `startJsonRpcStdioTransport` / `createCoreCliRunner`, `capabilitiesFor`/`attentionFor`/`probeWith`/`loginWith`, `mcpStatusesFromRecord`/`readJsonConfig`, `discoverCommandsFromSources`, `uniqueModels`, `permissionModesFrom`, `pageNewestFirst`, and shared `BaseSpec` types. Depends only on `@dirijen/protocol` and `@dirijen/platform`. |
| [`@dirijen/runtime`](packages/runtime) | **Execution engine (Layer 2, harness-agnostic):** `createDirijen`/`createDirijenReadOnly`, session lifecycle FSM, turn loop, ordered event bus (ring-buffered, per-session indexed), attention router & policy engine, event-log transcript projector (`project`, incremental), SQLite persistence & FTS5 session search/recall (read-only concurrent observers), secret redaction (`redactSecrets`), convenience re-exports of `@dirijen/platform`, and benchmarks/demo (`bun run --cwd packages/runtime bench`, `bun run --cwd packages/runtime demo`). Depends only on `@dirijen/protocol` and `@dirijen/platform`; zero harness knowledge (see [`packages/runtime/AGENTS.md`](packages/runtime/AGENTS.md)). |
| [`@dirijen/exec`](packages/exec) | **Exec wrapper toolkit:** `defineExecAdapter`, stdio/NDJSON runner (`runExec`), long-lived session support, `replayMapLine`, argv launch builders, pattern-matching stream rules, and `agnostic.test.ts` (enforcing zero concrete harness names in `protocol/src`, `runtime/src`, and `exec/src`). |
| [`@dirijen/acp`](packages/acp) | **ACP wrapper toolkit:** Agent Client Protocol JSON-RPC 2.0 client, session lifecycle, model/mode/capability negotiation, and `defineAcpAdapter` builder for harnesses speaking ACP over stdio. Built directly on `@dirijen/protocol`, `@dirijen/platform`, and `@dirijen/adapter-utils`. |

### Harness Wrappers

Each adapter package owns **one** external coding-agent CLI—its flags, wire dialect mapping, capability detection, MCP discovery, and native session/history readers:

| Package | Role |
|---|---|
| [`@dirijen/adapter-claude`](packages/adapter-claude) | Wraps Claude Code (`claude -p` NDJSON + stdio control channel, long-lived sessions, native JSONL history paging, and MCP discovery). |
| [`@dirijen/adapter-codex`](packages/adapter-codex) | Wraps Codex via `codex app-server` (long-lived sessions with steer, compact, rollback, thread import, approvals) and one-shot `codex exec --json`. |
| [`@dirijen/adapter-opencode`](packages/adapter-opencode) | Wraps OpenCode via `opencode acp` (long-lived ACP sessions + v2 `configOptions`/fork/list) and one-shot `opencode run --format json`, plus MCP discovery. |
| [`@dirijen/adapter-agy`](packages/adapter-agy) | Wraps Antigravity (`agy acp`) over `@dirijen/acp`, plus SQLite native history paging and MCP config/CLI discovery. |
| [`@dirijen/adapter-pi`](packages/adapter-pi) | Wraps Pi (`pi --mode rpc` JSONL RPC) with `steer`, `abort`, `compact`, `bash`, extension UI dialogs, native JSONL history, and trusted MCP discovery. |
| [`@dirijen/adapter-example`](packages/adapter-example) | Minimal reference `T2` hand-written adapter importing only `@dirijen/protocol/adapter`. |

### Clients & UI

| Package | Role |
|---|---|
| [`@dirijen/web-sdk`](packages/web-sdk) | **Web plugin & UI SDK** (dependency-inversion layer): shared wire contracts & API ports, plugin manifest/lifecycle/resolver, `ExtensionPoint`s, `ScopeTree` & `CommandBus`, `HostStore`, reactive `sdk.storage`/`sdk.settings`, `ServerHookPipeline` / `executeHookedOperation`, `ClientPluginSdk`, Unified Display IR (`DisplayRenderer`), reusable UI primitives/composites, and plugin bundler/linter (`buildPlugin`, `watchPlugin`, `lintPluginUi`). |
| [`@dirijen/cli`](packages/cli) | Terminal client (`dirijen`), `runOnce` helper, and cross-adapter contract conformance runner (`C1`–`C18`). Includes cross-session recall (`dirijen recall <keywords>`, `dirijen read <id> --compact --query …`), and `dirijen skills install` for the portable recall skill in [`.agents/skills/`](.agents/skills) — state-only commands read local state read-only, even while `dirijen-web` holds the state lock. |
| [`@dirijen/web`](packages/web) | Web chat UI (`dirijen-web`): `Bun.serve` (with `node:http` fallback) + `Hono` server hosting one `createDirijen()` instance over interface C (100 routes across 16 modules: sessions, workspaces, multi-pane layouts, git, files, attachments, logs, plugins, harnesses), plus a React + Tailwind v4 + shadcn + universal file viewer browser UI whose Settings → Harnesses screen installs, configures, reloads, and removes harnesses live. |

## Quick start

Requires Bun 1.3 or later (`@dirijen/protocol`, `@dirijen/runtime`, `@dirijen/exec`, `@dirijen/acp`, and `@dirijen/web-sdk` remain runtime-neutral for both Bun >= 1.3 and Node >= 22.18). TypeScript runs directly for the libraries, adapters, and CLI; `@dirijen/web` compiles its browser bundle and CSS (`bun run --cwd packages/web build`).

```bash
bun install
cp .env.example .env               # edit DIRIJEN_WEB_PASSWORD (and proxy/port settings) in .env
bun run test                       # Biome check + builds/typechecks/tests for workspaces with test scripts
bun run check                      # Biome lint and format check on packages/*/src, test, and examples
bun run --cwd packages/web build && bun run --cwd packages/web start   # http://127.0.0.1:8788
```

The wrappers drive the real CLIs, so each harness you want to use must be installed and
signed in separately. Neither the protocol nor the runtime ships any of them.

## Bring your own harness

A harness is a *package*, not a protocol change: a directory with a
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
delete hot (de)register the adapter with the runtime. The web client reads exactly this —
it renders each harness's own label, icons, and settings schema, so a harness the
host has never seen looks like a first-class citizen.

Precedence is by tier (`cli` → `workspace` → `npm` → `user` → `builtin`), so a
local BYO harness of the same id beats a shipped wrapper. `--no-default-adapters`
boots a host with zero built-ins.

## Using the runtime

Running sessions in a host app (CLI, web server, script) goes through the engine:

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapters: [createClaudeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

Writing a wrapper depends only on the pure contract, plus the concrete OS context
when it needs to spawn processes:

```ts
import { defineAdapter } from '@dirijen/protocol/adapter';
import { createCtx } from '@dirijen/platform';
import type { Dirijen, Session } from '@dirijen/protocol';
```

## Session recall

Dirijen Recall 2.0 is on demand and skill-independent: a session learns about
another same-harness or cross-harness session only when the user mentions or drags
that session into the composer. The runtime resolves the explicit `@session:`
reference and attaches bounded, redacted, delimited reference context with stable
pointers like `[ses_abc:L120-L148]`; it never searches or injects unrelated prior
sessions automatically. The user-visible prompt stays clean, and the transcript
records a `recall.applied` annotation for the mentioned session. Tune the context
budget with `PromptOpts.recall`, `DirijenOptions.recall`, or the web Recall
settings.

Views are VCC-style dynamic projections over the normalized transcript IR sharing
one full-view line coordinate system: `full` (lossless), `brief` (scannable
outline), `adaptive` (query-focused blocks with pointers), and `transposed`
(flat role-tagged matches). `sessions.view()` / `sessions.resolvePointer()` and
CLI `dirijen read <id> --view … --grep … --lines … --max-tokens …` expand
pointers; `sessions.search()` supports keyword FTS and safe regex grep; the
index covers streamed assistant text, tool metadata, diffs and errors, with a
versioned rebuild (`dirijen recall rebuild`). The read-only MCP server
(`dirijen recall mcp`) exposes `recall_search`, `recall_view`, and
`recall_sessions` without requiring any installed skill.

The web composer understands `@session:` mentions and sidebar drags; both become
explicit context references and are the only way a prompt recalls another
session. The `@session:` picker pins the focused session as an Active option.
Every session action menu also offers **Mention in active session** to inject a
reference into the focused composer without switching chats. `dirijen skills install` remains an optional
fallback, and Settings → Tools is the generic built-in tool manager: it checks
each loaded harness for shipped skills, MCP servers, and future integration
kinds and installs or updates them globally in user-level harness configs. View
semantics are modeled on the Apache-2.0 [VCC](https://github.com/lllyasviel/VCC)
reference (see [`NOTICE`](NOTICE)).

## Documentation

- [`AGENTS.md`](AGENTS.md): repository-wide privacy, clean-code, and dependency rules.
- [`packages/protocol/AGENTS.md`](packages/protocol/AGENTS.md): the boundary rules for the protocol. Read it before changing the contract.
- [`packages/protocol/docs/00-index.md`](packages/protocol/docs/00-index.md): the protocol docs, from concepts to operations.
- [`packages/protocol/docs/customization/00-index.md`](packages/protocol/docs/customization/00-index.md): how to write and share your own wrapper.
- [`packages/runtime/AGENTS.md`](packages/runtime/AGENTS.md): the boundary rules for the runtime engine.
- [`packages/web/README.md`](packages/web/README.md): the `@dirijen/web` server, UI and interface C wire.
- [`packages/web-sdk/README.md`](packages/web-sdk/README.md): `@dirijen/web-sdk` plugin contracts, server/client SDKs, Display IR, and UI kit.
- Workspace plugins live in [`plugins/`](plugins) (`example-stats`, `pickaxe-hammer`, `quick-prompt`, [`virtual-browser`](plugins/virtual-browser/README.md) — a host-side headless Chromium for browsing the host's localhost); scaffold new ones with `bun run plugin:create -- <id>` and run live dev rebuilds with `bun run plugin:dev -- --root plugins/<id> --watch`.
- Bring-your-own harnesses live wherever you point the host (`./adapters/<id>` is the convention); scaffold one with `bun run adapter:create -- "My Harness"` and iterate with `bun run adapter:dev -- ./adapters/my-harness --watch`.

## Status

Prototype. The APIs are not stable.

## License

The packages under `packages/` declare MIT in their `package.json` files (the root manifest omits a `"license"` field). A top-level `LICENSE` file has not been added yet.
