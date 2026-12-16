# @dirijen/adapter-example

> A minimal hand-written (`T2`) third-party wrapper importing only `@dirijen/protocol/adapter`.

This package demonstrates the boundary rule: every import comes from the public `@dirijen/protocol/adapter` entrypoint, never from internal `packages/protocol/src/` paths or wrapper toolkits.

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

From the CLI conformance runner:

```bash
bun run --cwd packages/cli conformance -- --adapter @dirijen/adapter-example
```
