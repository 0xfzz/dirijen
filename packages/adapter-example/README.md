# @dirijen/adapter-example

> A minimal hand-written (`T2`) third-party wrapper whose external imports come only from `@dirijen/protocol/adapter`.

This package demonstrates the boundary rule: every external import uses the public `@dirijen/protocol/adapter` entrypoint, never internal `packages/protocol/src/` paths or wrapper toolkits. Package-local modules (such as `src/descriptor.ts`) are fine; the adapter never touches host I/O, spawns processes, or reads environment variables.

## Use it

```ts
import { createDirijen } from '@dirijen/runtime';
import { createExampleAdapter } from '@dirijen/adapter-example';

const dirijen = await createDirijen({ adapters: [createExampleAdapter()] });
const session = await dirijen.sessions.create({ adapterId: 'example', cwd: process.cwd() });
const turn = await dirijen.sessions.prompt(session.id, 'hello');
console.log(turn.text);
await dirijen.close();
```

`createAdapter({ binary, extraArgs, env })` is the BYOH entry point used by the CLI and host
settings. `dirijen.adapter.json` declares the same identity and `binary` / `extraArgs` / `env`
settings; `EXAMPLE_DESCRIPTOR` (`src/descriptor.ts`) is the source of truth in code and
`test/descriptor.test.ts` asserts manifest parity.

`run()` is deterministic and I/O-free: it echoes `[binary extraArgs...] prompt`, reports the
fixed `0.0.1` probe version, and yields the fixed four-event turn shape
(`session.started`, `text.delta`, `usage`, `turn.completed`).

From the CLI conformance runner:

```bash
bun run --cwd packages/cli conformance -- --adapter @dirijen/adapter-example
```

## Tests

```bash
bun run test
```

Covers the boundary scan (`test/ctx-boundary.test.ts`), manifest/descriptor parity, and
property tests for the pure turn/probe shape.
