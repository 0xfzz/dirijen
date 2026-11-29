# 04 — Exec specs (T1)

The common wrapper is **an exec spec**: plain data, describing a CLI that prints
one JSON object per line, where every "read this field" is a function. Core builds
it (`defineExecAdapter`) because that is a shape, not a vendor protocol. There is no configuration language, no parser, and no path DSL: if you
can write TypeScript, you can wrap a harness, and everything is type-checked and
debuggable.

```ts
import type { ExecAdapterSpec } from '@dirijen/core/adapter';

const mySpec: ExecAdapterSpec = { /* … */ };

// Hand the spec to the runtime and let core build it with its own context:
await createDirijen({ adapterSpecs: [mySpec] });
```

| Tier | What it is | Cost |
|---|---|---|
| **T0** | A harness that speaks a standard protocol — a wrapper-side toolkit, e.g. `@dirijen/acp`'s `defineAcpAdapter` | ~20 lines |
| **T1** | An **exec spec** for a CLI that prints one JSON object per line — core's `defineExecAdapter` | ~40 lines |
| **T2** | A hand-written `defineAdapter` when the harness is too irregular for either | real code |

All three live in a **wrapper package**, never in core. This page is the T1
reference.

The tiers are diagnostics, not barriers — all three go through the same session
model, transcript, attention router and persistence.

---

## 1. Why the spec is TypeScript now

The previous design described a harness in the spec with jq-lite paths
(`.message.content[0].text`). That meant a second language, a hand-written parser,
an expression engine, and every feature implemented twice (a path vocabulary *and*
a TS path). Reading a field is now just:

```ts
set: { text: (line) => str(get(line, 'message', 'content', 0, 'text')) }
```

`get` returns `undefined` for any missing link, and `str`/`num`/`obj` narrow a value
instead of coercing it — so a missing field is a normal event, not a crash.

What the switch cost: a spec is no longer writable by someone who does not write
TypeScript. What it bought: one language, a real typechecker, real stack traces, and
one code path instead of two.

---

## 2. An exec spec, in full

```ts
import type { ExecAdapterSpec } from '@dirijen/core/adapter';

// Your own tiny readers — a few lines each, no core internals. A missing field is a
// normal event, not a crash, so `get` returns undefined and `str`/`num` narrow
// instead of coercing.
const get = (root: unknown, ...path: Array<string | number>): unknown => {
  let cursor: unknown = root;
  for (const key of path) {
    if (cursor === null || cursor === undefined) return undefined;
    cursor = (cursor as Record<string | number, unknown>)[key];
  }
  return cursor;
};
const str = (v: unknown): string | undefined =>
  typeof v === 'string' && v !== '' ? v : undefined;
const num = (v: unknown): number | undefined => (typeof v === 'number' ? v : undefined);

export const museSpec: ExecAdapterSpec = {
  id: 'muse',                       // the binary name, lowercased (a slug)
  name: 'Muse Code',
  homepage: 'https://example.com/muse',
  tier: 'T1',

  probe: {
    binary: 'muse',
    version: { args: ['--version'], regex: /(\d+\.\d+\.\d+)/ },
    auth: { kind: 'none' },         // | { kind: 'file', path } | { kind: 'env', name }
  },

  capabilities: { streaming: true, resume: true, mcp: false },

  launch: {
    argv: ['muse', 'run', '--json'],
    prompt: { via: 'stdin' },       // or { flag: '--prompt' }, or {} for positional
    resume: { flag: '--continue' },
    model: { flag: '--model' },
    addDir: { flag: '--add-dir', repeat: true },
    permissionMode: { flag: '--permission-mode' },
  },

  // Canonical mode id -> the harness's own value. This is what makes
  // `AdapterInfo.permissions.modes` real, and what `permissionMode` is mapped
  // through at launch. Omit it when the harness has no mode the transport can set:
  // the adapter then reports `[]` instead of advertising a mode that cannot work.
  permissions: {
    flag: '--permission-mode',
    modes: {
      ask: 'default',
      'accept-edits': 'acceptEdits',
      plan: 'plan',
      bypass: 'bypassPermissions',
    },
  },

  rules: [
    {
      event: 'session.started',
      when: (l) => l.type === 'init',
      set: { sessionId: (l) => str(l.session_id), cwd: (l) => str(l.cwd) },
    },
    { event: 'text.delta', when: (l) => l.type === 'message', set: { text: (l) => str(l.text) } },
    {
      event: 'turn.completed',
      when: (l) => l.type === 'done',
      set: {
        stopReason: (l) => str(l.reason) ?? 'end_turn',
        'usage.inputTokens': (l) => num(get(l, 'usage', 'in')),
      },
    },
  ],

  attention: { structured: false, onNoAnswer: 'deny' },

  auth: {
    allowed: ['none'],
    orchestratorConsumerOAuth: 'allowed',
    requiresUnmodifiedBinary: false,
  },

  resumeArgv: (nativeId) => ['muse', '--continue', nativeId],
};
```

Drop it in and it runs:

```ts
const dirijen = await createDirijen({ adapterSpecs: [museSpec] });
const session = await dirijen.sessions.create({ adapterId: 'muse', cwd, onNoAnswer: 'deny' });
console.log((await dirijen.sessions.prompt(session.id, 'hi')).text);
```

---

## 3. `rules` — the heart

Each rule is *"if `when` matches this line, emit `event` with these fields"*.
**First match wins**, and one line yields exactly **one** event. Three rules above
cover three facts.

| Field | Notes |
|---|---|
| `event` | an `AgentEvent` type, `'raw'`, or `'drop'` |
| `when` | `(line) => boolean`; omit to match every line (put such a rule last) |
| `set` | field → reader; return `undefined` to skip the field. A dotted key (`'usage.inputTokens'`) builds a nested object |

Consequences worth internalising:

1. **Narrow rules first.** A broad rule above a narrow one swallows it. `checkRules`
   refuses the one case it can prove: an unconditional rule that is not `drop` and
   is not last. Everything else is caught by [fixture replay](./customization/06-test-and-ship.md).
2. **One line = one event.** If a line carries two facts (a turn end *and* that
   step's tokens), the second rides on a nested key rather than being dropped.
3. **`drop` known noise** (hooks, heartbeats, rate-limit notices) so `raw` stays
   meaningful for what you have *not* mapped.
4. **Anything unmapped becomes `raw`** — never dropped, never a crash.

---

## 4. `launch` — argv and stdin

```ts
launch: {
  argv: ['mytool', '-p', '--output-format', 'stream-json'],   // element 0 = bare command
  prompt: { via: 'stdin', format: 'json' },                    // raw text (default) or a JSON envelope
  resume: { value: 'resume' },                                 // a literal subcommand, not a flag
  model: { flag: '--model' },
  addDir: { flag: '--add-dir', repeat: true },
  extra: [],
}
```

A value that is **absent emits zero tokens**. This is not a detail: a dangling
`--model` once ate `--add-dir`'s value, and the CLI reported *"unrecognized model
(--add-dir)"* (see the Claude wrapper's field notes).

---

## 5. `attention` — asking, or declaring you cannot

```ts
attention: {
  structured: false,          // can this CLI deliver a request mid-turn?
  onNoAnswer: 'deny',         // REQUIRED when structured is false
  kinds: ['permission'],
  policyBinding: true,        // a native allow/deny config exists
}
```

Rules core enforces:

- `structured: false` **must** declare `onNoAnswer` (checked by `validateSpec`, and
  by conformance C11) — a harness that cannot ask must not be left waiting;
- a `structured: false` adapter may **never** emit a request; an attempted
  `permission_request` becomes `raw`.

An exec harness asks either with a `permission_request` line (core's own NDJSON
convention) or over a **control channel** on its own pipes (`control: ControlSpec`
— an ask frame on stdout, our answer as a frame on stdin). Either way the vendor
vocabulary is a function in the wrapper's spec, never in the transport. A wrapper
whose harness asks over another protocol (ACP) declares its readers in that
protocol's spec instead.

`behaviour: 'turn-ending'` means the harness asks and **finishes** the turn (the
answer is the next turn); omitting it means **blocking** (the answer resumes this
turn). Getting this wrong hangs a turn or loses a question — see
[05 — Lifecycle & attention](./05-lifecycle-and-attention.md#4-blocking-vs-turn-ending).

---

## 6. `models` — listing and switching

```ts
models: {
  // run a command and parse its stdout yourself
  list: { args: ['models'], parse: (stdout) => stdout.split('\n').map((id) => ({ id: id.trim() })) },
}
```

Whether a model is selectable is **derived**: an exec spec with a `launch.model`
flag. (A wrapper whose protocol reports and switches models in-band, such as ACP,
extends `models` in its own spec.) Otherwise a requested model is refused
(`MODEL_UNSUPPORTED`) rather than silently ignored. Detail:
[06 — Models](./06-models.md).

---

## 7. Validation

Three checks run when the adapter is built, so a mistake fails loudly at load
rather than mysteriously at turn 3:

| Check | Refuses |
|---|---|
| `validateSpec` | a non-slug `id`; `structured: false` without `onNoAnswer` |
| `checkRules` | an unconditional rule placed before other rules |
| `checkResumeArgv` | `resumeArgv` that is not bare-command-first, >64 elements, or >8 KiB (C6) |

`AdapterInvalidError` (`code: 'ADAPTER_INVALID'`) names the offending field:

```
adapters.muse.attention.onNoAnswer: required when attention.structured is false —
a harness that cannot ask must deny or pre-authorise
```

---

## 8. Real wrappers built this way

Core ships none. These live in their own packages, next to their fixtures and
field notes:

```
packages/adapter-claude/     Claude Code — exec (T1) + a stdio control channel
packages/adapter-codex/      Codex       — exec (T1)
packages/adapter-opencode/   OpenCode    — exec (T1)
packages/adapter-agy/        Antigravity — ACP (T0, via @dirijen/acp)
```

`replayMapLine(spec)` (from `@dirijen/core/adapter`) is the **pure** mapper for a spec — the same `compileRules`
path `defineExecAdapter` uses at runtime, with no context, process or credentials.
That is what fixture replay drives, so a recording proves the real mapping and
cannot drift from it ([06 — Test & ship](./customization/06-test-and-ship.md)).

Each wrapper's spec header and README record the exact CLI version it was
verified against, and the bugs that driving the real binary exposed.

---

## 9. Where to go next

- Wrap your own CLI, step by step → [customization/01](./customization/01-wrap-a-cli-in-ts.md)
- Write a bespoke adapter when a spec is not enough → [02 — A TypeScript adapter](./customization/02-write-a-typescript-adapter.md)
- Prove it correct before trusting it → [06 — Test & ship](./customization/06-test-and-ship.md)
- What real CLIs taught the protocol → [08 — Field notes](./08-field-notes.md)

## 10. New spec fields — commands, modes, fork, attachments, MCP

A **gating** capability is derived from the spec field that makes it possible, so a
spec cannot declare `mcp: true` while providing no way to deliver a server. The
`capabilities` block is for the *descriptive* flags only (`streaming`, `resume`) — everything else follows from what you declare here.

| Want | Declare | Enables |
|---|---|---|
| MCP servers | `launch.mcpConfig: { flag: '--mcp-config' }` | `capabilities.mcp` |
| Image/file attachments | `launch.attach: { flag: '--image', repeat: true }` | `capabilities.images` |
| Fork a session | `launch.fork: { flag: '--fork-session' }` | `capabilities.fork` |
| Enforce a JSON Schema | `launch.outputSchema: { flag: '--json-schema' }` | `capabilities.structuredOutput` |
| Reasoning effort | `launch.effort: { flag: '--effort' }` | `capabilities.effort` |
| A mode you can change later | `launch.permissionMode` (or `permissions.flag`) | `capabilities.modes` |
| A command catalogue | `commands: (line) => Command[] \| undefined` | `capabilities.commands` |
| Login | `login: { argv: ['mytool', 'login'] }` | `capabilities.login` |

Data flags (`mcpConfig`, `outputSchema`) are serialized for you: the value handed to
the CLI is JSON, because you hold a typed value and the CLI takes a string.

### Commands

`commands` is a **hook, not a rule**. The same line often carries the session id AND
the catalogue (an init line often does), and `rules` is first-match-wins — so
folding commands into a rule would have swallowed one or the other. Return the
catalogue when the line advertises it, `undefined` otherwise:

```ts
commands: (line) => {
  if (line.type !== 'system' || line.subtype !== 'init') return undefined;
  const names = line.slash_commands;
  if (!Array.isArray(names)) return undefined;
  return names.map((name) => ({ name: String(name), description: '' }));
},
```

A catalogue is a **replacement list**, never a delta. Invoking a command is ordinary
prompt text (`/name input`) — there is no second execution path, so `prompt()`
remains the only way to start work. A name containing whitespace is dropped, because
`/name rest` could never parse it back.

Do not invent a description. If the harness gives names only, descriptions stay
empty rather than guessed.

### Modes, cancel and fork over another protocol

An exec harness is one process per turn: a mode is a launch flag, an interrupt
stops the process tree, and fork is a flag or subcommand. A wrapper whose
protocol can do these **in-band** (ACP's `session/set_mode`, `session/cancel`, an
extension method for fork) declares that in its own spec. See
[`@dirijen/acp`](../../acp/README.md).
