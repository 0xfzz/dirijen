# 02 — Write a TypeScript adapter (T2)

When a spec is not enough: your CLI's output needs real logic to interpret, or
it speaks a protocol that cannot be described in `rules`.

A T2 adapter is **an async generator plus three functions**. It imports only
`@dirijen/core/adapter`, so it can live in your own package and depend on core as a
library ([04](./04-package-and-share.md)).

> Prefer T1 unless you have hit a wall. ~30 lines of TypeScript beats ~70 lines of TS,
> and it is rebuildable. Come here when the mapping genuinely needs code.

---

## 1. The port, in one screen

```ts
import { defineAdapter } from '@dirijen/core/adapter';
import type { AgentEvent, RunOptions } from '@dirijen/core/adapter';

export const myAdapter = defineAdapter({
  id: 'mytool',                 // binary name, lowercased; must be a slug
  name: 'My Tool',
  auth: {                       // the compliance footer — mandatory
    allowed: ['none'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },
  capabilities: { streaming: true, resume: true },

  async probe() {               // a VALUE, never throws for "not installed"
    return { installed: true, binary: 'mytool', version: '1.0.0', auth: { state: 'unknown' } };
  },

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    /* the whole job: launch, read, yield events */
  },

  resumeArgv: (nativeId) => ['mytool', '--continue', nativeId],
});
```

`defineAdapter` stamps the contract version and fills defaults (`tier: 'T2'`,
`streaming: true`, `structured: false`, …), and fails at **import time** on an
authoring mistake (bad id, missing `run`/`probe`/`resumeArgv`).

What you must produce, per turn, is the same 13-event vocabulary a spec
compiles to ([03 §2](../03-adapter-contract.md#2-the-13-frozen-agentevent-types)):

| Must | Event |
|---|---|
| exactly once, first, non-empty id | `session.started` |
| any amount | `text.delta`, `thinking.delta`, `tool.call`, `tool.result`, `plan`, `usage` |
| exactly once, last | `turn.completed` (`stopReason`) |
| anything unmappable | `raw` |
| a failure | `error` (`fatal: true`) |

---

## 2. A complete adapter

This is the same `muse` CLI from [01](./01-wrap-a-cli-in-ts.md), but wrapped in
TypeScript instead of a spec. **Verified running**, including resume and
interrupt.

```ts
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { defineAdapter } from '@dirijen/core/adapter';
import type { AgentEvent, RunOptions } from '@dirijen/core/adapter';

interface MuseLine {
  type?: string;
  session_id?: string;
  cwd?: string;
  model?: string;
  text?: string;
  reason?: string;
}

export const museAdapter = defineAdapter({
  id: 'muse',
  name: 'Muse Code',
  auth: { allowed: ['none'], orchestratorConsumerOAuth: 'allowed', requiresUnmodifiedBinary: false },
  capabilities: { streaming: true, resume: true },

  async probe() {
    return { installed: true, binary: 'muse', version: '1.0.0', auth: { state: 'unknown' } };
  },

  async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
    const argv = ['run', '--json'];
    if (opts.resume) argv.push('--continue', opts.resume);
    if (opts.model) argv.push('--model', opts.model);

    const child = spawn('muse', argv, { cwd: opts.cwd, env: { ...process.env, ...opts.env } });

    // Owning the process (§6): stop the child when the turn is aborted.
    const stop = () => {
      if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
    };
    opts.signal?.addEventListener('abort', stop, { once: true });

    // A child that exits first makes this write raise EPIPE as an async 'error'
    // event, which no try/catch around write() can catch. Guard it.
    child.stdin.on('error', () => undefined);
    child.stdin.end(`${opts.prompt}\n`);

    let completed = false;
    try {
      for await (const line of createInterface({ input: child.stdout })) {
        if (!line.trim()) continue;

        let parsed: MuseLine;
        try {
          parsed = JSON.parse(line) as MuseLine;
        } catch {
          yield { type: 'raw', transport: 'exec', payload: line };
          continue;
        }

        switch (parsed.type) {
          case 'init':
            yield {
              type: 'session.started',
              sessionId: parsed.session_id ?? '',
              cwd: parsed.cwd,
              ...(parsed.model ? { model: parsed.model } : {}),
            };
            break;
          case 'message':
            if (parsed.text) yield { type: 'text.delta', text: parsed.text };
            break;
          case 'done':
            completed = true;
            yield { type: 'turn.completed', stopReason: parsed.reason ?? 'end_turn' };
            break;
          default:
            yield { type: 'raw', transport: 'exec', payload: parsed };
        }
      }

      // The loop can end without a turn end (crash, closed pipe). Say so.
      if (!completed) yield { type: 'error', message: 'muse exited without finishing the turn', fatal: true };
    } finally {
      opts.signal?.removeEventListener('abort', stop);
      stop();
    }
  },

  resumeArgv: (nativeId) => ['muse', '--continue', nativeId],
});
```

---

## 3. Reading the example

**`session.started` is first and carries the id.** Core stores it as
`session.nativeId`, which is what `resume()` later passes back as `opts.resume`.
An empty id fails C2 and breaks resume.

**`turn.completed` is exactly once.** Derive `stopReason` from your harness's own
word (`stop`, `end_turn`, `length`) — do not invent one. Core uses it to decide
`done` vs `errored` vs `cancelled`.

**`raw` is not a failure.** It is the honest place for anything you did not map, so
an unmapped frame shows up in the transcript instead of crashing the turn.

**JSON.parse is per line, in a try/catch.** A CLI that prints a banner line
(`"Loading…"`) must not kill the turn.

---

## 4. Errors: event vs throw

There are two ways to fail, and they are **not** interchangeable:

| You want | Do |
|---|---|
| "the turn failed, but the session lives" | `yield { type: 'error', message, fatal: true }` |
| "the adapter itself broke" | `throw` |

A **`fatal: true` event** ends the turn as `error` → session `errored`, and the
message is kept in `session.error`. A **throw** does the same *and* is treated as a
bug in your adapter (it is logged). Never swallow an error and end the turn
cleanly: the session would report success.

```ts
// BAD: the turn "succeeds" and the failure vanishes
if (!completed) return;

// GOOD: the turn failed, visibly
if (!completed) yield { type: 'error', message: 'no turn end', fatal: true };
```

---

## 5. Both kinds of callback: `probe` and `resumeArgv`

```ts
async probe(): Promise<ProbeResult>
```

Return `{ installed: false, reason }` when the binary is missing — **do not
throw**. `dirijen adapters` renders this. Include a real `version` if you can
parse one (conformance C1 wants a parseable version).

```ts
resumeArgv(nativeId: string): string[]
```

The argv that continues a session. Element 0 must be a **bare command name**
(`muse`, not `/usr/bin/muse`), ≤64 elements, ≤8 KiB. It is what `sessions.resume`
records on the session, and it is what a shell or another tool can replay.

> `resume()` itself does not relaunch: it bumps the generation and returns the
> session to `idle`. The continuation happens on the **next `prompt()`**, which
> passes `resume: session.nativeId` to your `run()`. So `opts.resume` is your
> signal to continue; `resumeArgv` is for the record.

---

## 6. Owning the process

This is the one place T2 is **more work** than T1. A spec's process is spawned
by core, which gives it a process group, `SIGTERM → SIGKILL`, and no orphans
([07 §3](../07-operations.md#3-process-guarantees-no-orphans)). A T2 adapter spawns
its own child, so it must honour `opts.signal` itself.

```ts
const stop = () => {
  if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
};
opts.signal?.addEventListener('abort', stop, { once: true });
try {
  /* … the turn … */
} finally {
  opts.signal?.removeEventListener('abort', stop);
  stop();                      // also stops it on a normal/error end
}
```

If your harness spawns grandchildren (a shell, a language server), kill the whole
group, not just the direct child:

```ts
const child = spawn(bin, argv, { cwd, detached: true });      // new process group
const stopGroup = () => {
  try { process.kill(-child.pid!, 'SIGTERM'); } catch { /* already gone */ }
};
```

Guidance that matters:

- **Guard `child.stdin` with an `'error'` handler.** A child that exits first makes
  `write()` raise an **async** `'error'` event that no `try`/`catch` around the
  write can catch — it once took down the whole test runner.
- **Always `stop()` in `finally`**, so a thrown error or an early `return` does not
  leak a process.
- **Set `PWD` to `cwd`** if your CLI resolves its project root from the
  environment. `spawn({ cwd })` changes the working directory but leaves the
  inherited `PWD` pointing at *your* directory — a real bug found in `opencode`
  ([08](../08-field-notes.md)).

---

## 7. Registering it

```ts
import { createDirijen } from '@dirijen/core';
import { museAdapter } from './muse-adapter.ts';

const dirijen = await createDirijen({ adapters: [museAdapter] });
```

`adapters: [...]` registers with `source: 'user'`. Core ships no adapter of its
own, so there is nothing to clash with except other wrappers the client installs.

A non-structured adapter (the default) needs an answer policy at `create`:

```ts
await dirijen.sessions.create({ adapterId: 'muse', cwd, onNoAnswer: 'deny' });
// otherwise: POLICY_REQUIRED — a harness that cannot ask must not be left waiting
```

Or make it able to ask: [03 — Attention](./03-attention-in-your-harness.md).

---

## 8. Checking it

```bash
node src/cli.ts conformance muse     # C1–C18 (C1 for probe, C8 for the footer, …)
```

Then lock it down with a replay test so a future refactor cannot silently change
the mapping: [06 — Test & ship](./06-test-and-ship.md). Models:
[05 — Model selection](./05-add-model-selection.md).