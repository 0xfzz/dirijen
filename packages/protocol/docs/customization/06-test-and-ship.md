# 06 — Test & ship your adapter

An adapter is a **mapping**, and mappings rot silently. The rule that keeps this
package honest is C9:

> **Record your harness's real output once, replay it forever.**

This page is how, plus the checks that stop a mapping from being wrong in the first
place.

---

## 1. The pyramid

| Level | Catches | Cost |
|---|---|---|
| **conformance** (offline `C1`, `C8`, `C11`, `C19`; live/grouped checks report `skip`) | structural mistakes: no probe, bad footer, no `onNoAnswer`, inline tool binary | seconds |
| **a fake harness** | your `run()` logic, without a real CLI in CI | minutes to write |
| **a recorded fixture** | mapping drift when the CLI changes its output | one recording |
| **a live run** | process-level bugs (cwd, `PWD`, ids, EPIPE) | a real binary |
| **the agnostic guard** | vendor names leaking into generic code | automatic |

The last one is not optional in this repo — `packages/exec/test/agnostic.test.ts`
walks the AST (and checks comments) and fails if a harness name appears anywhere in
`packages/protocol/src/`, `packages/runtime/src/`, `packages/exec/src/`,
`packages/coordination/src/`, `packages/acp/src/`, `packages/harness-kit/src/`, `packages/protocol/test/`, or
`packages/runtime/test/`. It is why an adapter cannot quietly special-case itself in
the protocol or runtime.

---

## 2. Conformance first (`@dirijen/cli`)

```bash
bun packages/cli/src/cli.ts conformance muse --adapter ./muse-spec.ts
bun --cwd packages/cli run conformance -- --adapter @dirijen/adapter-claude
```

Representative output:

```
ok   C1    probe() resolves a binary and version
ok   C8    auth footer present and well-formed
ok   C11   structured adapter may ask (no onNoAnswer required)
skip C2–C5, C9 event contract and fixture replay
        needs a live run; record a fixture with `dirijen run` and commit it to test/fixtures/
skip C12–C18 attention and lifecycle
        covered by test/attention.test.ts (run `bun test`)
ok   C19   tool events carry canonical activity and no inline base64

4/4 passed, 2 skipped
```

A check that needs a live harness reports an honest **skip**, never a silent pass —
and the count excludes the skips, so a green `4/4` never hides work that did not run.
Full list: [03 §6](../03-adapter-contract.md#6-conformance-dirijencli).

> Pass wrapper modules explicitly with `--adapter <module>` or
> `DIRIJEN_ADAPTERS=<module>,...` (or call `runConformance(dirijen, adapterId)` /
> `createDirijen` in-process with your constructed adapters).

---

## 3. A fake harness (for your `run()`)

For a T2 adapter, test the generator against a script, not a real CLI. This is the
pattern `packages/runtime/test/harness/fake-agent.mjs` uses: a **real child process** and a temp
directory, no mocking library.

```ts
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createDirijen } from '@dirijen/runtime';
import { museAdapter } from './muse-adapter.ts';

test('muse: a turn produces text and ends', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'muse-'));
  const dirijen = await createDirijen({ adapters: [museAdapter], stateDir: join(dir, 'state') });
  try {
    const session = await dirijen.sessions.create({
      adapterId: 'muse',
      cwd: dir,
      onNoAnswer: 'deny',            // required: it cannot ask
    });

    const turn = await dirijen.sessions.prompt(session.id, 'hello');
    assert.equal(turn.stopReason, 'stop');          // your harness's own word
    assert.match(turn.text, /echoes: hello/);
    assert.ok((await dirijen.sessions.get(session.id)).nativeId, 'session id was captured');

    const messages = await dirijen.sessions.messages(session.id);
    assert.deepEqual(messages.map((m) => m.role), ['user', 'assistant']);
  } finally {
    await dirijen.close();
    await rm(dir, { recursive: true, force: true });
  }
});
```

Test the unhappy paths too — they are the ones that lie:

```ts
// the CLI dies mid-turn: the turn must be `error`, not a silent success
assert.equal(turn.stopReason, 'error');
assert.equal((await dirijen.sessions.get(id)).state, 'errored');

// an interrupt must be `cancelled`, not `errored`
await dirijen.sessions.interrupt(id);
assert.equal((await pending).stopReason, 'cancelled');
```

Both of those were **real bugs**: a fatal `error` *event* and a user interrupt each
left the turn looking completed. Fixed, and `packages/runtime/test/smoke.test.ts` now pins it.

---

## 4. A recorded fixture (for the mapping)

This is the highest-value test. **Verified recipe:**

**1. Capture real output.** Run your CLI once, save its stdout verbatim:

```bash
muse run --json "hi" > test/fixtures/muse-run.ndjson
```

(The repo's fixtures are exactly this — genuine stdout, saved unedited. No
recorder command exists yet; `tee`/`>` is the recorder.)

**2. Write a replay agent** — it pretends to be your CLI:

```js
#!/usr/bin/env bun
// test/harness/replay.mjs
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const lines = readFileSync(process.argv[2], 'utf8').trim().split('\n');
createInterface({ input: process.stdin }).on('line', () => {
  process.stdout.write(lines.join('\n') + '\n');
  process.exit(0);
});
```

**3. Point a copy of your spec at it (using `@dirijen/exec`):**

```ts
import { defineExecAdapter } from '@dirijen/exec';

// The same spec, with only argv swapped for the replay agent.
const replaySpec = {
  ...museSpec,
  id: 'muse-replay',
  launch: { ...museSpec.launch, argv: ['bun', REPLAY, FIXTURE] },
};
```

**4. Assert the turn** — through the **public API**, so the whole stack is covered:

```ts
const dirijen = await createDirijen({ adapters: [defineExecAdapter(replaySpec)], stateDir: dir });
const session = await dirijen.sessions.create({ adapterId: 'muse-replay', cwd: dir, onNoAnswer: 'deny' });
const turn = await dirijen.sessions.prompt(session.id, 'hello');

assert.match(turn.text, /muse echoes: hi/);
assert.equal(turn.stopReason, 'stop');
```

Verified: the replayed turn produces `"muse echoes: hi" | stop` with no real CLI
installed. (Wrapper fixture tests also assert line-by-line normalization with
`replayMapLine(spec)` from `@dirijen/exec`.)

### Why a replay, and not just a unit test

Because it runs the **real** path: the real transport, the real `mapLine`, the real
FSM, the real transcript. A fixture test cannot drift from production the way a
parallel "parse this line" unit test can. When your CLI's output changes, this test
goes red *before* a user sees a blank reply.

> For ACP there is `packages/adapter-agy/test/harness/acp-replay-agent.mjs` (and
> `packages/adapter-opencode/test/harness/acp-replay-agent.mjs`), which replay
> `{ dir, frame }` lines and rewrite response ids to the live request's id.

---

## 5. A live smoke run

Fixtures cannot catch process-level bugs. Run the real binary at least once:

```bash
bun packages/cli/src/cli.ts adapters --adapter ./muse-spec.ts
bun packages/cli/src/cli.ts run muse "hello" --adapter ./muse-spec.ts
bun packages/cli/src/cli.ts run muse "hello" --adapter ./muse-spec.ts --json
```

Every process bug in [08](../08-field-notes.md) — wrong `PWD`, a colliding session
id, a dangling flag, EPIPE — was invisible to fixtures and obvious here.

---

## 6. The CI shape

```bash
bun run test      # tsc --strict first, then bun test
```

`bun run test` runs the **typecheck before the tests**, on purpose: the code had never
been typechecked once, and the very first `tsc` run found ten real errors, including
a crash in one of the guard clauses. A green test run over untyped code is not green.

Everything in this package's suite runs **offline**: fake harnesses, replay agents,
and recorded fixtures. No credentials, no network, no installed CLI required.

---

## 7. Shipping checklist

**Correctness**
- [ ] conformance passes (no unexpected skips for your tier)
- [ ] a recorded fixture replays through the real transport
- [ ] a fake harness covers: success, fatal error → `errored`, interrupt → `cancelled`
- [ ] unmappable output becomes `raw`, never a crash
- [ ] `session.started` is first, non-empty; `turn.completed` exactly once

**Process**
- [ ] `opts.signal` kills the child; `finally` kills it too
- [ ] no orphan after `interrupt` / `close` (`pgrep` is empty)
- [ ] `child.stdin` has an `'error'` handler (EPIPE)
- [ ] `PWD` matches `cwd` if the CLI reads it

**Honesty**
- [ ] `structured` matches reality; `onNoAnswer` declared if it cannot ask
- [ ] `selectModel` matches reality (or a launch flag / `models.set` exists)
- [ ] `session.started.model` is the **reported** model, not the requested one
- [ ] the auth footer is truthful
- [ ] the README names the harness version you verified against

---

## 8. Publishing

Package layout, peer dependencies and the contract-version rule are in
[04 — Package & share](./04-package-and-share.md). Common mistakes that will make
your adapter misbehave are collected in
[07 — Troubleshooting](./07-troubleshooting.md).