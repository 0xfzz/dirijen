# 04 — Exec specs (T1, `@dirijen/exec`)

The common wrapper is **an exec spec**: plain data, describing a CLI that prints
one JSON object per line, where every "read this field" is a function.
[`@dirijen/exec`](../../exec/package.json) builds it (`defineExecAdapter`) because that
is a reusable transport toolkit rather than part of `@dirijen/protocol`. There is no
configuration language, no parser, and no path DSL: if you can write TypeScript,
you can wrap a harness, and everything is type-checked and debuggable.

```ts
import { createDirijen } from '@dirijen/runtime';
import { type ExecAdapterSpec, defineExecAdapter } from '@dirijen/exec';

const mySpec: ExecAdapterSpec = { /* … */ };

// Build an AgentAdapter with @dirijen/exec and hand it to createDirijen:
await createDirijen({ adapters: [defineExecAdapter(mySpec)] });
```

| Tier | What it is | Cost |
|---|---|---|
| **T0** | A harness that speaks a standard protocol — a wrapper-side toolkit, e.g. `@dirijen/acp`'s `defineAcpAdapter` | ~20 lines |
| **T1** | An **exec spec** for a CLI that prints one JSON object per line — `@dirijen/exec`'s `defineExecAdapter` | ~40 lines |
| **T2** | A hand-written `defineAdapter` (`@dirijen/protocol/adapter`) when the harness is too irregular for either | real code |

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

`get`, `str`, `num`, and `obj` (exported by `@dirijen/exec`) return `undefined` for
any missing link and narrow values instead of coercing — so a missing field is a
normal event, not a crash.

What the switch cost: a spec is no longer writable by someone who does not write
TypeScript. What it bought: one language, a real typechecker, real stack traces, and
one code path instead of two.

---

## 2. An exec spec, in full

```ts
import { createDirijen } from '@dirijen/runtime';
import { defineExecAdapter, type ExecAdapterSpec, get, num, str } from '@dirijen/exec';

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
};
```

Build and run it:

```ts
const dirijen = await createDirijen({ adapters: [defineExecAdapter(museSpec)] });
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

Two checks run in `defineExecAdapter()` when building the spec, so mistakes fail
loudly at adapter construction rather than mysteriously at turn 3:

| Check | Refuses |
|---|---|
| `validateSpec` | a non-slug `id`; `structured: false` without `onNoAnswer` |
| `checkRules` | an unconditional rule placed before other rules |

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
packages/adapter-claude/     Claude Code — exec + stdio control channel (long-lived session)
packages/adapter-codex/      Codex       — app-server (`createCodexAppServer`) & exec (`codexSpec`)
packages/adapter-opencode/   OpenCode    — ACP (`createOpencodeAdapter`) & exec (`opencodeSpec`)
packages/adapter-agy/        Antigravity — ACP (T0, via @dirijen/acp)
packages/adapter-pi/         Pi          — JSONL RPC (`pi --mode rpc`)
packages/adapter-commandcode/ Command Code — ACP (T0, via @dirijen/acp)
packages/adapter-example/    Example     — minimal hand-written adapter (T2)
```

`replayMapLine(spec)` (from `@dirijen/exec`) is the **pure** mapper for a spec — the
same `compileRules` path `defineExecAdapter` uses at runtime, with no context, process
or credentials. That is what fixture replay drives, so a recording proves the real
mapping and cannot drift from it ([06 — Test & ship](./customization/06-test-and-ship.md)).

Each wrapper's spec header and README record the exact CLI version it was
verified against, and the bugs that driving the real binary exposed.

---

## 9. Where to go next

- Wrap your own CLI, step by step → [customization/01](./customization/01-wrap-a-cli-in-ts.md)
- Write a bespoke adapter when a spec is not enough → [02 — A TypeScript adapter](./customization/02-write-a-typescript-adapter.md)
- Prove it correct before trusting it → [06 — Test & ship](./customization/06-test-and-ship.md)
- What real CLIs taught the protocol → [08 — Field notes](./08-field-notes.md)

## 10. Spec fields — commands, modes, fork, attachments, MCP, long-lived exec sessions

A **gating** capability is derived from the spec field that makes it possible, so a
spec cannot declare `mcp: true` while providing no way to deliver a server. The
`capabilities` block is for the *descriptive* flags only (`streaming`, `resume`) —
everything else follows from what you declare here.

| Want | Declare | Enables |
|---|---|---|
| MCP servers | `launch.mcpConfig: { flag: '--mcp-config', file?: true }` | `capabilities.mcp` |
| Image/file attachments | `launch.attach: { flag: '--image', repeat: true }` | `capabilities.images` |
| Fork a session | `launch.fork: { flag: '--fork-session', bare?: true }` | `capabilities.fork` |
| Enforce a JSON Schema | `launch.outputSchema: { flag: '--json-schema', file?: 'json' \| 'text' }` | `capabilities.structuredOutput` |
| Reasoning effort | `launch.effort: { flag: '--effort' }` | `capabilities.effort` |
| A mode you can change later | `launch.permissionMode` (or `permissions.flag`) | `capabilities.modes` |
| A command catalogue | `commands: (line) => Command[] \| undefined` | `capabilities.commands` |
| Live context telemetry | `usage: (line) => Usage \| undefined` | the composer's context meter |
| Login | `login: { argv: ['mytool', 'login'] }` | `capabilities.login` |
| Static model catalogue | `models.known: [...]` (alongside or instead of `models.list`) | `adapters.models()` |
| Native sessions & history | `nativeSessions` / `nativeHistory` | `session.importable` / `session.history` |
| Long-lived stdio session | `session: ExecSessionSpec` (`promptFrame`, `control`, `setModel`, `setMode`, `interrupt`) | `session.longLived` (`openExecSession`) |
| Canonical tool activity | `tools: ToolNormalizerSpec` (from `@dirijen/harness-kit`) | normalized `activity` on `tool.call` / `tool.result` |

Also on `launch`: `cwd: { flag }` passes working directory explicitly when a CLI does
not inherit `cwd`, and `interactive: [...]` appends flags only when running
interactively or in a long-lived session. Data flags (`mcpConfig`, `outputSchema`)
accept either inline JSON or staged temp files (`file`).

### Tool normalization

`tools` maps harness-specific tool names and payloads onto the protocol's canonical
`ToolActivity` vocabulary once, in the wrapper, so clients never parse vendor shapes:

```ts
import type { ToolNormalizerSpec } from '@dirijen/harness-kit';

const tools: ToolNormalizerSpec = {
  classify: ({ name, kind }) => {
    if (name === 'list_files') return { operation: 'list', label: 'List files' };
    if (name === 'run_shell') return { operation: 'shell', label: 'Shell' };
    return kind === undefined ? undefined : { operation: kind === 'execute' ? 'shell' : kind };
  },
  describeInput: (input, classified) => {
    const record = input as Record<string, unknown> | undefined;
    const command = typeof record?.['command'] === 'string' ? record['command'] : undefined;
    return classified.operation === 'shell' && command !== undefined
      ? { subject: { type: 'command', command } }
      : {};
  },
  describeResult: (result, _input, classified) => {
    if (classified.operation !== 'read') return {};
    // Return canonical text/facts/changes or transient media content:
    // { content: [{ type: 'media', media: { mediaType: 'image/png', data, name } }] }
    return {};
  },
};
```

`classify` runs first (falling back to `kind` mapping and finally `other`);
`describeInput` / `describeResult` may add `subject`, `facts`, `changes`, `content`,
and `error`. Generic extraction already covers common path/command/query input keys,
text/diff results, unified-diff parsing, and image/media content (`extractToolContent`).
`@dirijen/exec` and `@dirijen/acp` normalize every `tool.call`/`tool.result` event with
`normalizeToolEvent` before emitting, and the runtime ingests any transient
`ToolActivityInput` media into content-addressed references before persistence. See
[`@dirijen/harness-kit`](../../harness-kit/README.md) for the full helper barrel.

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

### Live token telemetry

`usage` is the third side-band hook, beside `commands` and `mcp`, and it exists for
the same shape of problem: the line that carries a reading already means something
else. A line yields exactly **one** primary event, so a harness that reports this
request's prompt size on every assistant frame has nowhere to put it in `rules`
without dropping the text or the tool call beside it.

```ts
usage: (line) => {
  // What THIS request was handed: the window's occupancy right now.
  if (line.type === 'assistant') {
    const tokens = promptTokensOf(line.message.usage);
    return tokens === undefined ? undefined : { contextTokens: tokens };
  }
  // The window SIZE belongs to the model, and often arrives only at the turn's end.
  if (line.type === 'result') {
    const window = contextWindowOf(line);
    return window === undefined ? undefined : { contextWindow: window };
  }
  return undefined;
},
```

Three rules make it useful rather than noisy:

1. **Report it live.** A reading mapped only onto the turn's final line lands after
   the turn is over, so a long multi-step turn shows a frozen meter while the window
   fills. Emit on every frame that carries one.
2. **Send partial readings.** The two figures are often reported at different times;
   core merges what arrives, so `{ contextTokens }` now and `{ contextWindow }` at
   the end compose into one reading.
3. **Omit what the harness did not report.** A zero is a measurement, `undefined` is
   "not reported". Sending `{ contextWindow: undefined }` reads as a deliberate erasure
   to a naive merge — core drops absent fields for you, but do not send them.

An unmapped frame still reports telemetry: the side-band hooks run for every parsed
line, including the ones that fall through to `raw`.

### Modes, cancel and fork over another protocol

A per-turn exec harness applies mode via a launch flag, interrupts by stopping the
process tree, and forks via a flag or subcommand (while an exec spec with `session:`
drives them in-band over stdin control frames). A wrapper whose protocol speaks ACP
(`session/set_mode`, `session/cancel`, `session/fork`) declares that in `@dirijen/acp`
instead. See [`@dirijen/acp`](../../acp/README.md).

---

## 11. Session-scoped MCP delivery matrix

`RunOptions.mcpServers` (and the long-lived `SessionLaunch.mcpServers` subset) is an
in-memory per-session surface. Adapters deliver it through the harness's session
protocol or a staged launch payload; they never edit the user's or project's
persistent harness config. The runtime gates host-injected specs on
`adapter.capabilities.mcp === true` (`packages/runtime/src/sessions/session/mcp-surface.ts`);
adapters that cannot deliver MCP advertise `false` and ignore session specs
(fail-closed, DC-5).

| Adapter (default transport) | `capabilities.mcp` | Session delivery path | Persistent config writes |
|---|---|---|---|
| `claude` (exec + stdio control) | `true` (derived from `launch.mcpConfig: { flag: '--mcp-config', file: 'json' }` in `packages/adapter-claude/src/claude.ts`) | `packages/exec/src/adapters/exec-session.ts` stages `{ mcpServers: ... }` JSON under `ctx.tmpDir()`, passes `--mcp-config <path>`, and removes it on close; one-shot `exec.ts` stages/removes the same way | None; `~/.claude.json` and `<cwd>/.mcp.json` are read-only discovery sources (`claude-mcp.ts`) |
| `opencode` (default ACP, `opencode acp`) | `true` (`acpCapabilities` in `packages/acp/src/define.ts` sets `mcp: true`; stdio transports are guaranteed) | `packages/acp/src/session.ts` forwards `launch.mcpServers` into the handshake; `handshake.ts` sends `mcpServers` in `session/new` / `session/load` after transport negotiation (`transport/protocol.ts`) | None (`opencode-mcp.ts` is discovery/legacy integration only; the exec spec has no launch MCP flag and reports `false`) |
| `agy` (ACP) | `true` (same `defineAcpAdapter`/`acpCapabilities` path; `agy.ts` also declares the capability) | Same ACP handshake path as OpenCode | None; `agy-mcp.ts` only reads/updates persistent config for explicit integration commands |
| `commandcode` (ACP) | `true` (same `defineAcpAdapter`/`acpCapabilities` path; `commandcode.ts` also declares the capability) | Same ACP handshake path as OpenCode | None |
| `codex` app-server (default) | `true` | `packages/adapter-codex/src/app-server-session.ts` maps `launch.mcpServers` through `codexThreadMcpConfig` (`src/codex-app-server-pure.ts`) into `config.mcp_servers` on `thread/start`, `thread/resume`, and `thread/fork`; live status uses `mcpServerStatus/list` with `threadId` | None; Codex merges the thread override over user `config.toml` in memory. The one-shot `codexSpec` (`codex exec`) has no launch MCP flag and stays `capabilities.mcp: false` |
| `pi` (RPC, `pi --mode rpc`) | `true` | `packages/adapter-pi/src/pi-session-setup.ts` appends `--extension <src/pi-session-mcp-extension.ts>` when `launch.mcpServers` has entries; `src/pi-session.ts` passes the mapped specs (`src/pi-session-mcp.ts`) as JSON in `DIRIJEN_PI_MCP_SERVERS`, and the extension calls `pi.registerMcpServer()` for each server (`exposure: 'direct'`) in memory | None; session launches never write `${agentDir}/mcp.json` or `<cwd>/.pi/mcp.json` |

### Codex app-server decision (verified, implemented)

The Codex app-server protocol's generated bindings (`codex app-server generate-ts`,
codex-cli `0.162.1`) expose an optional `config?: Record<string, JsonValue>` on
`ThreadStartParams`, `ThreadResumeParams`, and `ThreadForkParams`. Verified against
that CLI with an isolated synthetic `CODEX_HOME`:

- `thread/start` with `config: { mcp_servers: { <name>: { command, args, env } } }`
  connects the injected stdio server and exposes its tools; HTTP/SSE specs map to
  `{ url }`.
- Codex merges the thread override with existing `mcp_servers` from the user
  `config.toml` (existing servers stay available; same-name thread entries win) and
  `config.toml` bytes remain unchanged. No MCP config marker is persisted into the
  `CODEX_HOME` state/rollout files.
- `mcpServerStatus/list` with `threadId` reports thread-scoped servers, so the
  adapter queries live status with the thread id.

`packages/adapter-codex/test/session-mcp.test.ts` pins the capability declaration,
the exact `config.mcp_servers` payload for start/resume/fork, the thread-scoped status
request, and byte-for-byte untouched user/project `config.toml` files.

### Pi RPC decision (implemented, extension registration)

Pi's RPC command catalogue (`pi --mode rpc`, verified against Pi `1.10.0`) has no
command to register MCP servers for a session; Pi's built-in MCP support reads
persistent `${agentDir}/mcp.json` and trusted `<cwd>/.pi/mcp.json`
(`src/pi-mcp.ts`, matching Pi's MCP documentation). Extensions register servers
for one process with `pi.registerMcpServer()`, so the adapter ships
`packages/adapter-pi/src/pi-session-mcp-extension.ts` and launches Pi with
`--extension <path>` whenever `launch.mcpServers` has entries.
`pi-session-mcp.ts` maps the specs (stdio/HTTP entries; legacy `sse` and
incomplete specs are skipped; `exposure: 'direct'`) and `pi-session.ts` passes
them to the extension as JSON in `DIRIJEN_PI_MCP_SERVERS`; the extension calls
`pi.registerMcpServer()` during load, which connects the server for that Pi
process only and is never saved to `mcp.json`. A staged temporary agent
directory (`--agent-dir` / `PI_CODING_AGENT_DIR`) is not needed: that directory
owns `auth.json`, `settings.json`, `models.json`, `trust.json`, extensions,
skills, and prompts, so isolating it would shadow the user's credentials and
configuration. User and project `mcp.json` stay untouched, and Pi builds without
`registerMcpServer` fail open (the session still starts without MCP).
`packages/adapter-pi/test/session-mcp.test.ts` pins the capability, the
extension launch argv/env payload, in-memory registration and fail-open
behavior, and byte-for-byte untouched user/project `mcp.json` files.
