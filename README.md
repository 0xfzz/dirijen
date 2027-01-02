![Dirijen](assets/dirijen-icon.svg)

# dirijen

> *dirijen* (Indonesian/Malay): **orchestra conductor**.

Dirijen lets one app talk to many coding-agent harnesses through a single, consistent interface. Claude Code, Codex, OpenCode, Antigravity (`agy`), Pi (`pi`), and Command Code all work differently under the hood; Dirijen wraps each one so your client can create sessions, send prompts, stream events, and read transcripts the same way.

Each harness has its own small adapter package. The rest of Dirijen doesn't need to know which harness is behind a session. Tool calls are normalized once at each wrapper boundary into a harness-neutral `ToolActivity` shape, and inline image results become content-addressed media references before persistence — so transcripts render consistently across harnesses without parsing vendor payloads in clients.

## What's inside

| Package | What it does |
|---|---|
| [`@dirijen/protocol`](packages/protocol) | The shared contract and types every other package depends on. No I/O or runtime logic. |
| [`@dirijen/platform`](packages/platform) | OS, SQLite, and media-store bindings for Bun. |
| [`@dirijen/harness-kit`](packages/harness-kit) | Shared transport-neutral toolkit for harness adapters and toolkits (probe, event queue, JSON-RPC stdio, MCP, integrations, commands). |
| [`@dirijen/exec`](packages/exec) | The exec (NDJSON/stdio) wrapper builder and adapter helper toolkit. |
| [`@dirijen/acp`](packages/acp) | The Agent Client Protocol (ACP) toolkit for wrapper authors. |
| [`@dirijen/plugin-annotation`](packages/plugin-annotation) | Optional image-annotation toolkit for plugins (geometry, history, canvas editor, prompt serialization). |
| [`@dirijen/runtime`](packages/runtime) | The engine: sessions, turns, events, attention requests, transcript projection, tool-media ingestion, persistence, search, and recall. |
| [`@dirijen/coordination`](packages/coordination) | Composable multi-agent coordination primitives (participant, mailbox, journal, broker, authority, workspace, watch, attention bridge, agent catalog). |
| [`@dirijen/adapter-*`](packages) | One wrapper per harness, such as Claude Code, Codex, OpenCode, Antigravity, Pi, and Command Code. |
| [`@dirijen/cli`](packages/cli) | The `dirijen` terminal client, one-shot runner, conformance runner, and unified stdio MCP server (`dirijen mcp`). |
| [`@dirijen/web`](packages/web) | A browser chat UI and HTTP/SSE server built on the runtime. |
| [`@dirijen/web-sdk`](packages/web-sdk) | SDK for building web plugins and UI extensions. |

## Quick start

Requirements: Bun 1.5 or later, and whichever coding-agent CLIs you want to use installed and signed in.

```bash
bun install
cp .env.example .env     # set DIRIJEN_WEB_PASSWORD and any server settings
bun run --cwd packages/web build
bun run --cwd packages/web start   # open http://127.0.0.1:8788
```

## Develop

```bash
bun install      # also turns on the git hooks
bun run doctor   # what this machine is missing, and how to fix it
bun run dev      # development copy on http://127.0.0.1:8789
```

`bun run dev` keeps its state and built files under `.state/dev/`, so it leaves an app you already run alone. It rebuilds the client when client or UI kit sources change (reload the page), and restarts the server when server sources change. Plugins have their own watcher: `bun run plugin:dev` (see [`packages/web-sdk`](packages/web-sdk/README.md)). It has no login and listens on loopback only. Agents still use your real home directory for their logins; for a fully separate copy, run `HOME=/tmp/dirijen-dev-home bun run dev`.

| When | Run | Covers |
|---|---|---|
| While editing | `bun run test:changed` | tests affected by uncommitted changes |
| Before a push (the hook runs it) | `bun run check`, `bun run typecheck`, `bun run test:fast` | everything except the web tests |
| Before calling work done | `bun run verify` | check, typecheck, all tests |
| After changing code a formal model covers | `bun run formal:affected` | needs Node 26; see [`FORMAL.md`](FORMAL.md) |

Work on a branch, open a pull request, and merge once `ci-ok` is green. CI runs in stages: static checks, typecheck and a dependency audit (`bun run check:deps`) first, then the tests on Linux, macOS and Windows, with the formal models alongside; `ci-ok` summarizes them all. Every night it runs all formal models, the coverage floors, and the dependency audit. After raising a package's coverage, record it with `bun run test:coverage:strict <package> --write-baseline`.

Commits follow Conventional Commits, and user-facing changes need a changeset (`bun run changeset`; preview with `bun run version:status`). The rules are in [`AGENTS.md`](AGENTS.md).

## Using the runtime

```ts
import { createDirijen } from '@dirijen/runtime';
import { createClaudeAdapter } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapters: [createClaudeAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

## Session recall

Recall happens only when you ask for it. Mention a past session with `@session:` or drag it into the composer, and Dirijen attaches a compact summary of that session to your prompt. It works across the same harness and other supported harnesses, and it never injects unrelated sessions automatically.

Every Dirijen-launched session gets a memory-only, session-scoped MCP surface (`dirijen mcp`) plus on-demand built-in and dynamic recipe skills — no harness skill installation or global config changes are required. Recall MCP tools follow the VCC workflow: the lossless `full` view is authoritative, brief/adaptive/transposed views and compact summaries are scoped/lossy, and you verify files fresh and cite exact `sessionId:line-range` pointers.

```bash
dirijen recall "auth refresh bug"
dirijen read <session-id> --view full --lines 120-148 --context-lines 4
dirijen mcp                    # session-scoped stdio MCP server (agent_*, recall_*, plugin_*, skills)
dirijen recall mcp             # deprecated read-only recall alias
```

Settings → Tools was removed; legacy global copies of Dirijen-owned skills are cleaned up safely on host startup without touching user-modified files.

## Bring your own harness

A custom harness is a small package with a `dirijen.adapter.json` manifest and an adapter module. You can scaffold one and install it from the host UI without restarting the server:

```bash
bun run adapter:create "My Harness"
bun run adapter:dev ./adapters/my-harness --watch
```

Then open **Settings → Harnesses → Install**.

## Plugins

Workspace plugins live under [`plugins/`](plugins), including `aquarium`, `example-stats`, `pickaxe-hammer`, `pull-request`, `quick-prompt`, `virtual-android`, and `virtual-browser`. See the [plugin index](plugins/README.md) for the full list and common commands. Scaffold a new one with:

```bash
bun run plugin:create -- <id>
bun run plugin:dev -- --root plugins/<id> --watch
```

## Documentation map

| Area | Start here |
|---|---|
| Architecture | [`ARCHITECTURE.md`](ARCHITECTURE.md) — how the pieces fit together, with diagrams |
| Protocol & concepts | [`packages/protocol/README.md`](packages/protocol/README.md), [`docs/00-index.md`](packages/protocol/docs/00-index.md), [`packages/protocol/AGENTS.md`](packages/protocol/AGENTS.md) |
| Runtime & OS bindings | [`packages/runtime/README.md`](packages/runtime/README.md), [`packages/runtime/AGENTS.md`](packages/runtime/AGENTS.md), [`packages/platform/README.md`](packages/platform/README.md) |
| Web host & UI | [`packages/web/README.md`](packages/web/README.md), [`packages/web/docs/00-index.md`](packages/web/docs/00-index.md) |
| Plugins & SDK | [`packages/web-sdk/README.md`](packages/web-sdk/README.md), [`packages/web-sdk/docs/00-index.md`](packages/web-sdk/docs/00-index.md), [`plugins/README.md`](plugins/README.md), [`packages/plugin-annotation/README.md`](packages/plugin-annotation/README.md) |
| Multi-agent coordination | [`packages/coordination/README.md`](packages/coordination/README.md), [`docs/00-index.md`](packages/coordination/docs/00-index.md) |
| Built-in app skills | [`skills/README.md`](skills/README.md) — end-user built-in and dynamic recipe skills bundled into `@dirijen/runtime` (maintainer dev skills live in `.agents/skills/`) |
| Verification & contribution | [`FORMAL.md`](FORMAL.md) (TLA-ts models, bounds, violation workflow), [`AGENTS.md`](AGENTS.md) (engineering & docs rules) |

For prompt-block consumers, `@dirijen/protocol/prompt-block` is the browser-safe builder/parser
(`@dirijen/runtime/prompt-block` is a compatibility re-export).

## Status

Prototype. APIs may change.

## License

[MIT](LICENSE).
