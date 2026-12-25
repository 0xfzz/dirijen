# 01 — Wrap a CLI in a TypeScript spec (T1)

The fast path: **one typed object**. You describe how to launch your CLI and how to
read its output; core supplies the session, transcript, attention, policy and
persistence.

We wrap a fictional CLI called **`muse`** that prints one JSON object per line. By
the end, `dirijen run muse "hello" --adapter ./muse-spec.ts` works and `muse` has a
session, a transcript and resume — from ~40 lines of TypeScript.

> The full field reference is [04 — Exec specs](../04-adapters.md). This page is the
> *process*.

---

## Step 1 — Look at what your CLI actually prints

Before writing anything, **capture real output**. This is the most important step;
every bug in the wrappers' field notes (see [08](../08-field-notes.md)) came from guessing
instead of capturing.

```bash
your-cli run --json "say hi" | head -20
```

Write down, per line, what it is and which field holds the value. You are building
this table:

| Fact | Your CLI's field | Becomes |
|---|---|---|
| session id | `l.session_id` | `session.started.sessionId` |
| a chunk of text | `l.text` when `l.type === 'message'` | `text.delta.text` |
| why the turn ended | `l.reason` when `l.type === 'done'` | `turn.completed.stopReason` |

If your CLI prints **one JSON object per line**, a spec is enough. If it needs real
logic to interpret (grouping, state, a field that means different things by type),
write a bespoke adapter instead → [02](./02-write-a-typescript-adapter.md).

---

## Step 2 — A harness to practise on

Put this on your `PATH` so it *is* the binary, exactly like a real CLI:

```bash
mkdir -p ~/bin && cat > ~/bin/muse <<'EOF'
#!/usr/bin/env bun
import { createInterface } from 'node:readline';
const args = process.argv.slice(2);
if (args.includes('--version')) { console.log('muse 1.0.0'); process.exit(0); }
const i = args.indexOf('--continue');
const resume = i >= 0 ? args[i + 1] : undefined;
const out = (o) => process.stdout.write(JSON.stringify(o) + '\n');
const sessionId = resume ?? `muse-${Math.random().toString(36).slice(2, 8)}`;
createInterface({ input: process.stdin }).on('line', (line) => {
  if (!line.trim()) return;
  out({ type: 'init', session_id: sessionId, cwd: process.cwd() });
  out({ type: 'message', text: `muse echoes: ${line.trim()}` });
  out({ type: 'done', reason: 'stop' });
  process.exit(0);
});
EOF
chmod +x ~/bin/muse && export PATH="$HOME/bin:$PATH"
printf 'hi\n' | muse run --json
```

That prints exactly three lines — the three facts from Step 1.

---

## Step 3 — Write the spec, block by block

```ts
import { type ExecAdapterSpec, str } from '@dirijen/exec';

export const museSpec: ExecAdapterSpec = {
  id: 'muse',                    // the binary name, lowercased — a slug
  name: 'Muse Code',
```

`id` must match what `which` finds, because that is how `probe` locates it.

```ts
  probe: {
    binary: 'muse',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: { kind: 'none' },      // or { kind: 'file', path } | { kind: 'env', name }
  },
```

`probe` answers *"installed, and which version?"* as a **value** — never an
exception. "Not installed" is a normal answer.

```ts
  capabilities: { streaming: true, resume: true },

  launch: {
    argv: ['muse', 'run', '--json'],
    prompt: { via: 'stdin' },
    resume: { flag: '--continue' },
    model: { flag: '--model' },
  },
```

How to launch it. `prompt: { via: 'stdin' }` pipes the prompt; `{ flag: '--prompt' }`
or `{}` (positional) are the alternatives. `resume` and `model` are only emitted
**when set** — an absent value produces zero argv tokens.

```ts
  rules: [
    {
      event: 'session.started',
      when: (l) => l.type === 'init',
      set: { sessionId: (l) => str(l.session_id), cwd: (l) => str(l.cwd) },
    },
    { event: 'text.delta', when: (l) => l.type === 'message', set: { text: (l) => str(l.text) } },
    { event: 'turn.completed', when: (l) => l.type === 'done', set: { stopReason: (l) => str(l.reason) } },
  ],
```

This is the heart: *if `when` matches, emit `event` with these fields.* Three rules,
three facts. **First match wins**, so narrow rules go first (and `checkRules` refuses
an unconditional rule that is not last).

```ts
  attention: { structured: false, onNoAnswer: 'deny' },
```

`muse` has no approval channel, so it cannot ask (`structured: false`).
`onNoAnswer` is **required** in that case: core applies it immediately rather than
hanging. If your CLI *can* ask mid-turn, see [03](./03-attention-in-your-harness.md).

```ts
  auth: {
    allowed: ['none'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },
};
```

The **compliance footer** is mandatory on every adapter (`capabilities.resume: true` +
`launch.resume` tell `@dirijen/exec` how to continue sessions across turns).

---

## Step 4 — Build, register, and run

```ts
import { createDirijen } from '@dirijen/runtime';
import { defineExecAdapter } from '@dirijen/exec';
import { museSpec } from './muse-spec.ts';

const dirijen = await createDirijen({ adapters: [defineExecAdapter(museSpec)] });

const info = await dirijen.adapters.get('muse');
console.log(info.probe?.installed, info.probe?.version);   // true 1.0.0

const session = await dirijen.sessions.create({
  adapterId: 'muse',
  cwd: process.cwd(),
  onNoAnswer: 'deny',            // required: it cannot ask
});

const turn = await dirijen.sessions.prompt(session.id, 'hello');
console.log(turn.text);          // "muse echoes: hello"
console.log(turn.stopReason);    // "stop"
console.log(await dirijen.sessions.messages(session.id));
await dirijen.close();
```

That drove the whole stack: probe → launch → NDJSON → `rules` → FSM → transcript.

---

## Step 5 — Resume

The second prompt on a session passes `resume: session.nativeId`, so core appends
`--continue <id>`:

```ts
await dirijen.sessions.prompt(session.id, 'again');
// the harness sees: muse run --json --continue muse-a1b2c3
```

---

## Step 6 — The rules that bite

1. **First match wins.** A broad rule above a narrow one *eats* it. Narrow first.
2. **One line = one event.** A second fact on the same line goes on a nested key:
   `set: { stopReason: …, 'usage.inputTokens': (l) => num(get(l, 'usage', 'in')) }`.
3. **Do not match on "this field exists"** if your CLI puts that field on every
   line — it matches everything. Match an explicit marker (`l.type === 'init'`).
4. **`drop` known noise** so `raw` stays meaningful for what you have not mapped.

Anything unmapped becomes a `raw` block in the transcript — never dropped, never a
crash. That is also the fastest way to find the field you missed.

### Tool activity

`tool.call` / `tool.result` events already receive a generic canonical `activity` from
`kind` and `locations`. If your CLI names tools or shapes inputs differently, add a
`tools: ToolNormalizerSpec` (from `@dirijen/harness-kit`) to the spec with `classify`
and optional `describeInput` / `describeResult` so the UI gets the right operation,
subject, facts, file changes, and content. Image results use transient
`{ type: 'media', media: { mediaType, data, name? } }` content; the runtime compresses
and stores it as a media reference before persistence. Full reference:
[04 §10](../04-adapters.md#tool-normalization).

---

## Step 7 — Checks and proof

`@dirijen/exec`'s `defineExecAdapter` validates a spec when building the adapter,
so a mistake fails loudly, naming the field. Then (using `@dirijen/cli`):

```bash
dirijen conformance muse --adapter ./muse-spec.ts
# or from repo root:
bun packages/cli/src/cli.ts conformance muse --adapter ./muse-spec.ts
```

And lock down the mapping with a recorded fixture so a future refactor cannot
silently change it → [06 — Test & ship](./06-test-and-ship.md).

If your harness can ask for permission or a choice, continue to
[03 — Attention](./03-attention-in-your-harness.md). If a spec cannot express your
CLI, write the adapter by hand → [02](./02-write-a-typescript-adapter.md).