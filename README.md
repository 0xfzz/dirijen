# dirijen

> *dirijen* (Indonesian/Malay): **orchestra conductor**.

**The Dirijen Protocol** is one contract, one event stream, one session model and one
transcript for coding-agent harnesses. Claude Code, Codex, OpenCode and Antigravity
(`agy`) each speak their own dialect; Dirijen translates all of them into one shape, so a
client can drive any of them the same way.

Core knows no harness. Each harness is wrapped in its own package, and the wrapper deals
with that harness's quirks.

## Packages

| Package | Role |
|---|---|
| [`@dirijen/core`](packages/core) | The protocol: contract, lifecycle, transcript and persistence. A library with no server, no CLI and no UI. |
| [`@dirijen/exec`](packages/exec) | Wrapper-side toolkit and `defineExecAdapter` builder for stdio/NDJSON CLIs. |
| [`@dirijen/acp`](packages/acp) | Wrapper-side toolkit for harnesses that speak ACP. Not part of the protocol. |
| [`@dirijen/cli`](packages/cli) | CLI client (`dirijen`), `runOnce`, and contract conformance runner. |
| [`@dirijen/web`](packages/web) | Web chat UI (`dirijen-web`), `node:http` + SSE server, and React app. |
| [`@dirijen/adapter-claude`](packages/adapter-claude) | Wraps Claude Code. |
| [`@dirijen/adapter-codex`](packages/adapter-codex) | Wraps Codex (`codex app-server` and `codex exec`). |
| [`@dirijen/adapter-opencode`](packages/adapter-opencode) | Wraps OpenCode (`opencode acp` and `opencode run`). |
| [`@dirijen/adapter-agy`](packages/adapter-agy) | Wraps Antigravity over ACP. |
| [`@dirijen/adapter-example`](packages/adapter-example) | A minimal hand-written wrapper (`defineAdapter`), as a reference. |
| [`@dirijen/sample-web-client`](sample-web-client) | Minimal vanilla-JS UI and `node:http` reference server over `@dirijen/core`. |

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

- [`packages/core/docs/00-index.md`](packages/core/docs/00-index.md): the core docs, from concepts to operations.
- [`packages/core/docs/customization/00-index.md`](packages/core/docs/customization/00-index.md): how to write and share your own wrapper.
- [`packages/core/AGENTS.md`](packages/core/AGENTS.md): the boundary rules for core. Read it before changing core.
- [`packages/web/README.md`](packages/web/README.md): the `@dirijen/web` server, UI and interface C wire.

## Status

Prototype. The APIs are not stable.

## License

The packages under `packages/` declare MIT in their `package.json` files (`sample-web-client` and the root manifest omit a `"license"` field). A top-level `LICENSE` file has not been added yet.
