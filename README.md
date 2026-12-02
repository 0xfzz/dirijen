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
  Toolkits --> Core["@dirijen/core"]
  Clients["Clients (@dirijen/cli, @dirijen/web, sample-web-client)"] --> Core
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
| [`@dirijen/cli`](packages/cli) | Terminal client (`dirijen`), `runOnce` helper, and cross-adapter contract conformance runner (`C1`–`C18`). |
| [`@dirijen/web`](packages/web) | Web chat UI (`dirijen-web`): `node:http` + `Hono` server hosting one `createDirijen()` instance over interface C + client-state/workspaces/git/files/attachments/logs routes, plus React + Tailwind v4 + shadcn browser UI. |
| [`@dirijen/sample-web-client`](sample-web-client) | Minimal vanilla-JS UI and `node:http` SSE reference client built solely on `@dirijen/core` with zero build step. |

## Quick start

Requires Node 22.18 or later. TypeScript runs directly for the libraries, adapters, CLI and `sample-web-client`; `@dirijen/web` compiles its browser bundle and CSS (`npm --prefix packages/web run build`).

```bash
npm install
npm test                           # Biome check + builds/typechecks/tests for workspaces with test scripts
npm run check                      # Biome lint and format check on packages/*/src, test, and examples
npm --prefix packages/web run build && npm --prefix packages/web start   # http://127.0.0.1:8788
node sample-web-client/server.ts   # minimal vanilla-JS client on http://127.0.0.1:8788
```

The wrappers drive the real CLIs, so each harness you want to use must be installed and
signed in separately. Core ships none of them.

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

## Status

Prototype. The APIs are not stable.

## License

The packages under `packages/` declare MIT in their `package.json` files (`sample-web-client` and the root manifest omit a `"license"` field). A top-level `LICENSE` file has not been added yet.
