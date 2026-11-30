# 04 — Package & share your adapter

A custom harness does not have to live in core. Ship it as its own package that
depends on `@dirijen/core` as a **library**, the way `packages/adapter-example`
does in this repo.

That is not a convenience: it is the proof the contract is real. If core ever
needed a private hook for one wrapper, an external wrapper could not exist.

---

## 1. The layout

```
my-dirijen-muse/
├─ package.json
├─ tsconfig.json
└─ src/
   └─ index.ts          # imports ONLY @dirijen/core/adapter
```

```jsonc
{
  "name": "@me/dirijen-muse",
  "version": "0.1.0",
  "type": "module",
  "exports": { ".": "./src/index.ts" },
  "peerDependencies": { "@dirijen/core": "^0.1.0" },
  "engines": { "node": ">=22.18" }
}
```

`peerDependencies` is right for a wrapper: the *host* owns the core version, and
two copies of core would mean two session stores. (For a private prototype,
`"dependencies"` with a workspace/link is fine — that is what this repo does.)

---

## 2. The only import you are allowed

```ts
import { defineAdapter, CONTRACT_VERSION } from '@dirijen/core/adapter';
import type {
  AgentAdapter, RunOptions, AgentEvent, Model,
  AttentionRequestDraft, AttentionOutcome, Capabilities,
} from '@dirijen/core/adapter';
```

`@dirijen/core/adapter` exports `contract/*` (minus `api.ts`), `defineAdapter`,
`CoreCtx`/`createCtx`, typed errors, and `PERMISSION_MODE_IDS` — no runtime,
no transport builders, no sessions, no store. So:

- importing it can never create a cycle back into core;
- you cannot reach a private hook, by construction;
- what you build works against any compatible core.

Do **not** import from `@dirijen/core/src/...`. It resolves today and breaks on the
next release; the boundary test (`test/boundaries.test.ts`) exists because that
mistake is tempting.

---

## 3. Export an adapter, and a factory

```ts
// src/index.ts
import { defineAdapter } from '@dirijen/core/adapter';
import type { AgentEvent, RunOptions } from '@dirijen/core/adapter';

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
import { createDirijen } from '@dirijen/core';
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

In this repo, npm **workspaces** do the linking:

```jsonc
// package.json (repository root)
{ "workspaces": ["packages/*", "sample-web-client"] }
```

which creates `node_modules/@dirijen/core -> ../../packages/core`. So
`packages/adapter-example` imports `@dirijen/core/adapter` **by package name**, gets
the real resolution, and `test/third-party-adapter.test.ts` asserts the whole thing:

```ts
import { exampleAdapter, CONTRACT_VERSION as ADAPTER_CONTRACT } from '@dirijen/adapter-example';
import { createDirijen, CONTRACT_VERSION } from '@dirijen/core';

assert.equal(ADAPTER_CONTRACT, CONTRACT_VERSION);   // same contract on both sides
const dirijen = await createDirijen({ adapters: [exampleAdapter] });
```

The same pattern outside a monorepo:

```bash
npm link ../my-dirijen-muse      # or: "dependencies": { "@me/dirijen-muse": "file:../…" }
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

- [ ] Imports only `@dirijen/core/adapter` (grep for `core/src` — there should be none)
- [ ] `id` is a lowercase slug matching the binary name
- [ ] `auth` footer is filled in truthfully (it is mandatory)
- [ ] `probe()` returns a value for "not installed", never throws
- [ ] `run()` always ends with exactly one `turn.completed`, or a `fatal` error
- [ ] `opts.signal` stops your child, and `finally` stops it too
- [ ] `structured` matches reality, and `onNoAnswer` is declared if it cannot ask
- [ ] `conformance` passes, and a recorded fixture replays
      ([06](./06-test-and-ship.md))
- [ ] `README` states the harness version it was verified against