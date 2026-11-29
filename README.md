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
| [`@dirijen/core`](packages/core) | The protocol: contract, lifecycle, transcript and persistence. A library with no server and no UI. |
| [`@dirijen/acp`](packages/acp) | A wrapper-side toolkit for harnesses that speak ACP. Not part of the protocol. |
| [`@dirijen/adapter-claude`](packages/adapter-claude) | Wraps Claude Code. |
| [`@dirijen/adapter-codex`](packages/adapter-codex) | Wraps Codex. |
| [`@dirijen/adapter-opencode`](packages/adapter-opencode) | Wraps OpenCode. |
| [`@dirijen/adapter-agy`](packages/adapter-agy) | Wraps Antigravity over ACP. |
| [`@dirijen/adapter-example`](packages/adapter-example) | A minimal hand-written wrapper, as a reference. |
| [`@dirijen/sample-web-client`](sample-web-client) | A chat UI and `node:http` server that uses core through its public interface only. |

## Quick start

Requires Node 22.18 or later (TypeScript runs directly; there is no build step).

```bash
npm install
npm test                           # typecheck and tests for every workspace
npm run check                      # Biome lint and format check on packages/
node sample-web-client/server.ts   # then open http://127.0.0.1:8788
```

The wrappers drive the real CLIs, so each harness you want to use must be installed and
signed in separately. Core ships none of them.

## Using core

```ts
import { createDirijen } from '@dirijen/core';
import { claudeSpec } from '@dirijen/adapter-claude';

const dirijen = await createDirijen({ adapterSpecs: [claudeSpec] });
const session = await dirijen.sessions.create({ adapterId: 'claude', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'explain src/index.ts');
console.log(turn.text);
await dirijen.close();
```

## Documentation

- [`packages/core/docs/00-index.md`](packages/core/docs/00-index.md): the core docs, from concepts to operations.
- [`packages/core/docs/customization/`](packages/core/docs/customization): how to write and share your own wrapper.
- [`packages/core/AGENTS.md`](packages/core/AGENTS.md): the boundary rules for core. Read it before changing core.

## Status

Prototype. The APIs are not stable.

## License

The packages declare MIT in their `package.json` files. A top-level `LICENSE` file has not
been added yet.
