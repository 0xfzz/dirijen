# 04 — Package & share your adapter

A custom harness does not have to live in core. Ship it as its own package that
depends on `@dirijen/protocol` as a **library**, the way `packages/adapter-example`
does in this repo.

That is not a convenience: it is the proof the contract is real. If core ever
needed a private hook for one wrapper, an external wrapper could not exist.

---

## 1. The layout

```
my-dirijen-muse/
├─ package.json
├─ tsconfig.json
├─ dirijen.adapter.json   # optional: lets a host DISCOVER it (see §8)
├─ assets/
│  ├─ icon-light.svg
│  └─ icon-dark.svg
└─ src/
   └─ index.ts            # imports ONLY @dirijen/protocol/adapter
```

```jsonc
{
  "name": "@me/dirijen-muse",
  "version": "0.1.0",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "peerDependencies": { "@dirijen/protocol": "^0.1.0" },
  "engines": { "bun": ">=1.5.0" }
}
```

`peerDependencies` is right for a wrapper: the *host* owns the core version, and
two copies of core would mean two session stores. (For a private prototype,
`"dependencies"` with a workspace/link is fine — that is what this repo does.)

---

## 2. The core import you build against

```ts
import { defineAdapter, CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import type {
  AgentAdapter, RunOptions, AgentEvent, Model,
  AttentionRequestDraft, AttentionOutcome, Capabilities,
} from '@dirijen/protocol/adapter';
```

`@dirijen/protocol/adapter` exports `contract/*` (minus `api.ts`), `defineAdapter`,
the `AdapterCtx` interface (its implementation is `createCtx` in
`@dirijen/platform`), typed errors, and `PERMISSION_MODE_IDS` — no runtime,
no transport builders, no sessions, no store. A wrapper that needs OS/SQLite binding,
a shared normalizer, or an exec/ACP transport may also import `@dirijen/platform`,
`@dirijen/harness-kit`, `@dirijen/exec`, or `@dirijen/acp`; never import
`@dirijen/runtime` in a wrapper's `src/`, and never use any `@dirijen/protocol/src/...` deep
path. So:

- importing it can never create a cycle back into the protocol;
- you cannot reach a private hook, by construction;
- what you build works against any compatible runtime.

Do **not** import from `@dirijen/protocol/src/...`. It resolves today and breaks on the
next release; the boundary tests (`packages/protocol/test/purity.test.ts`,
`packages/runtime/test/boundaries.test.ts`) exist because that mistake is tempting.

---

## 3. Export an adapter, and a factory

```ts
// src/index.ts
import { defineAdapter } from '@dirijen/protocol/adapter';
import type { AgentEvent, RunOptions } from '@dirijen/protocol/adapter';

export interface MuseOptions {
  binary?: string;       // defaults to 'muse' — overridable for a pinned build
  argv?: string[];
}

export function createMuseAdapter(options: MuseOptions = {}) {
  const binary = options.binary ?? 'muse';
  const extra = options.argv ?? [];

  return defineAdapter({
    id: 'muse',
    name: 'Muse Code',
    homepage: 'https://example.com/muse',
    auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
    capabilities: { streaming: true, resume: true },

    async probe() { /* … */ return { installed: true, binary, version: '1.0.0', auth: { state: 'unknown' } }; },
    async *run(opts: RunOptions): AsyncIterable<AgentEvent> { /* … */ },
  });
}

/** The zero-config default, for the common case (and `--adapter` loading). */
export const museAdapter = createMuseAdapter();
export { CONTRACT_VERSION };
export default museAdapter;
```

Two exports, two audiences: `museAdapter` for "just make it work" (plus default
export for `@dirijen/cli`), and the factory for "my binary is somewhere else".

---

## 4. How a host uses it

A package exports a constructed `AgentAdapter` (from `defineAdapter`, `@dirijen/exec`'s
`defineExecAdapter`, or `@dirijen/acp`'s `defineAcpAdapter`) or a spec for callers to
build; the host passes constructed adapters:

```ts
import { createDirijen } from '@dirijen/runtime';
import { defineExecAdapter } from '@dirijen/exec';
import { museSpec } from '@me/dirijen-muse';

const dirijen = await createDirijen({ adapters: [defineExecAdapter(museSpec)] });
```

That is it. The adapter appears in `dirijen.adapters.list()` with `source: 'user'`,
and works with `sessions`, `attention`, `policy`, `messages`, the CLI — everything.

If you would rather keep construction inside your package (to inject a binary path,
say), export a factory returning the adapter or spec and let the host call it:

```ts
export const museAdapter = createMuseAdapter({ binary: '/opt/muse/bin/muse' });
```

## 5. Working on the two packages together

In this repo, Bun **workspaces** do the linking:

```jsonc
// package.json (repository root)
{ "workspaces": ["packages/*", "plugins/*"] }
```

which creates `node_modules/@dirijen/protocol -> ../../packages/protocol`. So
`packages/adapter-example` imports `@dirijen/protocol/adapter` **by package name**, gets
the real resolution, and `packages/runtime/test/third-party-adapter.test.ts` asserts the whole thing:

```ts
import { exampleAdapter, CONTRACT_VERSION as ADAPTER_CONTRACT } from '@dirijen/adapter-example';
import { createDirijen } from '@dirijen/runtime';
import { CONTRACT_VERSION } from '@dirijen/protocol';

assert.equal(ADAPTER_CONTRACT, CONTRACT_VERSION);   // same contract on both sides
const dirijen = await createDirijen({ adapters: [exampleAdapter] });
```

The same pattern outside a monorepo:

```bash
bun link ../my-dirijen-muse      # or: "dependencies": { "@me/dirijen-muse": "file:../…" }
```

---

## 6. Versioning against the contract

`CONTRACT_VERSION` is the contract's **major**, not your package version. Core
refuses an adapter whose major it does not know (`CONTRACT_MISMATCH`) rather than
guessing — so the failure is loud and early, not a corrupted stream at turn 3.

So:

| Change you make | Signals |
|---|---|
| a new event type or a renamed field | a **contract** major bump — coordinate with core |
| your own adapter internals | your package's own semver |
| a new capability (`images`, `selectModel`, …) | no bump; capabilities are additive and optional |

Practical rule: set `peerDependencies` to the core major you built against, and
re-export `CONTRACT_VERSION` (as the example does) so a host can assert the two
sides agree.

---

## 7. Checklist before you publish

- [ ] Imports only `@dirijen/protocol/adapter` (grep for `@dirijen/protocol/src` — there should be none)
- [ ] `id` is a lowercase slug matching the binary name
- [ ] `auth` footer is filled in truthfully (it is mandatory)
- [ ] `probe()` returns a value for "not installed", never throws
- [ ] `run()` always ends with exactly one `turn.completed`, or a `fatal` error
- [ ] `opts.signal` stops your child, and `finally` stops it too
- [ ] `structured` matches reality, and `onNoAnswer` is declared if it cannot ask
- [ ] `conformance` passes, and a recorded fixture replays
      ([06](./06-test-and-ship.md))
- [ ] `README` states the harness version it was verified against
- [ ] if it ships `dirijen.adapter.json`, `id` matches the adapter id and the
      icons exist inside the package ([§8](#8-ship-a-byo-harness-manifest-discovery-install))

---

## 8. Ship a BYO harness: manifest, discovery, install

A host (the CLI, the web server, any embedder using the harness control plane) finds
harnesses **by directory**, not by an import in host code. All it needs is a
manifest beside the module:

```jsonc
// dirijen.adapter.json
{
  "id": "muse",
  "displayName": "Muse Code",
  "description": "Drives Muse over NDJSON.",
  "contractVersion": 2,
  "entry": "./src/index.ts",          // or ./dist/index.js
  "homepage": "https://example.com/muse",
  "icons": { "light": "./assets/icon-light.svg", "dark": "./assets/icon-dark.svg" },
  "settingsSchema": {                  // rendered by the host as a settings form
    "type": "object",
    "properties": {
      "binary": { "type": "string", "title": "Executable path" },
      "extraArgs": { "type": "array", "items": { "type": "string" }, "title": "Extra argv" }
    },
    "additionalProperties": false
  }
}
```

The module must export `createAdapter(options)` — the host calls it with the
settings the user saved (`binary`, `extraArgs`, and any of your own keys). A default
export is accepted as a fallback.

### Discovery roots and precedence

```
cli  →  workspace  →  user / npm  →  plugin  →  builtin
```

`cli` is an explicit `--adapter <path|package>`; `workspace` is
`<cwd>/adapters` and `<cwd>/.ansambel/adapters`; `user` is `~/.dirijen/adapters` (where UI
installs land) and `npm` is an installed `node_modules/@dirijen/adapter-*` (tied with user
at the same rank); `plugin` is a harness contributed by a plugin; `builtin` is the
installed/workspace wrappers discovered by convention. A higher-precedence tier wins the
same id (`cli` outranks `workspace`, which outranks `user`/`npm`), so a local BYO harness
overrides an installed wrapper of the same id.

### Install at runtime (no restart)

Putting the manifest on disk is enough for the next boot. To install into a
*running* host, use the control plane — the HTTP API and the UI call the same
routes (the CLI lists adapters, it does not install them):

```bash
bun run adapter:dev ./my-dirijen-muse              # validate the manifest + probe the binary
# then: Settings → Harnesses → Install, and paste ./my-dirijen-muse
```

```http
POST /api/adapters/install {"source":"./my-dirijen-muse","preview":true}   # nothing written
POST /api/adapters/install {"source":"./my-dirijen-muse"}                  # installed + registered live
GET  /api/adapters/catalog                                                 # every managed harness
PATCH /api/adapters/muse/settings {"settings":{"binary":"/opt/muse/bin/muse"}}
POST /api/adapters/muse/reload      # re-import after editing code/icons
POST /api/adapters/muse/disable     # unregister from core, keep the files
DELETE /api/adapters/muse           # uninstall
```

Each mutation runs through the host's `ServerHookPipeline`, so a plugin can veto or
rewrite an install exactly like it can a plugin install.

### Scaffold and iterate

```bash
bun run adapter:create "Muse Code"        # ./adapters/muse-code
bun run adapter:dev ./adapters/muse-code --watch
```

`adapter:dev` reads the same manifest the host reads, imports the same entry, calls
`createAdapter()` the same way, and runs `probe()` — reporting manifest/id
mismatches, a missing `onNoAnswer`, or an uninstalled binary in about a second,
instead of at install time inside a running host.