# 07 — Troubleshooting

Symptom → cause → fix. Every entry here is a bug that was actually hit, most of
them while wrapping a real CLI. The long stories are in
[08 — Field notes](../08-field-notes.md) and each wrapper's README.

---

## Spec loading

**`ADAPTER_INVALID ... probe.auth`**
→ `probe.auth` accepts exactly `{ kind: 'file', path }`, `{ kind: 'env', name }`
and `{ kind: 'none' }`. `{ kind: 'none' }` takes **no** other keys.

**`ADAPTER_INVALID … rule 'turn.completed' is unreachable`**
→ An earlier `rules` entry shadows it (first-match-wins). Move the narrow rule
**above** the broad one. `checkRules` in `@dirijen/exec` refuses an unconditional
non-`drop` rule placed before later rules.

**`ADAPTER_INVALID ... onNoAnswer`**
→ Required when `attention.structured` is false. A harness that cannot ask must
declare what happens instead, or a caller waits forever on a question nobody can
answer.

**`ADAPTER_NOT_FOUND` and my adapter is ignored**
→ You did not pass it. There is no directory to drop a file into: build a spec with
`defineExecAdapter(spec)` from `@dirijen/exec` and register it with
`createDirijen({ adapters: [adapter] })` (or pass `--adapter <module>` to `dirijen`).
Check with `dirijen adapters --adapter <module>`.

**My adapter's probe says not installed, but the binary works in my shell**
→ `probe.binary` is resolved with `which`, i.e. against the **runtime's** `PATH`,
not your interactive shell's. Use a bare name that is truly on `PATH`, or an
absolute path (a path containing `/` is checked directly with `access`).

---

## Nothing happens / the turn never ends

**The turn hangs forever**
→ You never emitted `turn.completed`. Core waits for the end of the turn, not the
end of the process. Exactly one `turn.completed` per turn, always.

**The session ends as `idle` (or finished) with an empty answer**
→ Two usual causes:
1. a `text.delta` rule is shadowed by an earlier broad rule that swallows the line;
2. the text lives on a nested field you did not map. Check what was unmapped: it is
   in the transcript as `raw` blocks.

**`turn.completed` never fires even though the rule looks right**
→ Two rules share a predicate, so the first wins and the second is dead. This
exactly killed `claude` (`l.type === 'result'` used twice). Nothing refuses that
statically — predicates are functions, so there is no textual shadow to compare —
the fixture replay is what catches it.

**The session starts twice / a request is raised twice**
→ Do not both raise a request *and* map a `permission.request` event for the same
ask. In a T2 adapter, `onRequest` already raised it; yield nothing extra.

---

## Attribution: who said what

**A field that is on every line matched every line**
→ If your CLI puts that field on *every* frame, "announce the session when the
field exists" (`when: (l) => l.sessionID !== undefined`) matches everything and
swallows the turn. Map off an explicit lifecycle marker instead
(`when: (l) => l.type === 'init'`).

**One line produces two facts (turn end *and* usage)**
→ One line yields one event. Put the second fact on a dotted key in `set`, which
builds a nested object:
`set: { stopReason: (l) => l.stop, 'usage.inputTokens': (l) => l.usage?.in }`.

**Tool cards stay `in_progress` forever**
→ You mapped `tool.call` but not `tool.result`. Match the same id back. This
happened in `claude`: the output was discarded for every tool.

**Text arrives as one giant block instead of streaming**
→ Your CLI emits one final message, not deltas. That is fine (one
`text.delta`), but do not claim `streaming = true` if you never stream.

---

## Turn state is wrong

**A crashed turn reports `idle` / `unknown`**
→ Fixed. A `{ type: 'error', fatal: true }` **event** now ends the turn as `error`
→ `errored`. (Before, only a *thrown* error did, so a dying harness looked
successful.) If you still see this, you are swallowing the failure and ending the
turn cleanly — emit the fatal error instead.

**An interrupt reports `errored`, or `idle`**
→ Fixed. An aborted turn is `cancelled`, and an interrupt beats a late error. Still:
in a T2 adapter, check `opts.signal.aborted` before reporting failure, and always
`stop()` the child in `finally`.

**The turn ends as `idle`, but the session should be `blocked`**
→ Your turn-ending ask is marked `blocking` (or `behaviour` is missing). Set
`behaviour: 'turn-ending'` on the attention draft. See
[03 §4](./03-attention-in-your-harness.md#4-blocking-vs-turn-ending).

**The session is `blocked` mid-turn and `prompt()` throws `INVALID_STATE`**
→ A *blocking* ask keeps the turn running; you cannot submit a new prompt on top of
it. Answer the outstanding request instead.

---

## Attention

**`POLICY_REQUIRED: adapter 'x' cannot ask a human, and no policy was supplied`**
→ Your adapter is `structured: false` and the session had no `onNoAnswer` and no
policy. Pass `onNoAnswer: 'deny'` at `create()`, or load a policy. Silence is not an
answer.

**A `permission_request` line became a `raw` block instead of a request**
→ Your adapter is declared `structured: false`, so core refuses to deliver it (C11)
rather than pretend. If the harness *can* ask, set `structured: true` and implement
`onRequest` (TS) / `attention: { structured: true }` (spec).

**A policy never matches my permission**
→ Policy matches on `meta`. If the command/tool is not in `meta: { tool, command,
path }`, a `command = "git *"` rule cannot fire. Use
`dirijen policy explain --kind permission --command "…"` to see why.

**`git *` approved something destructive**
→ It cannot, now. A wildcard *allow* rule refuses any command containing
`; & | $ \` < >`, a newline or a backslash, and any path with `..`. Only an exact
literal rule may allow a compound command. See [05 §6](../05-lifecycle-and-attention.md#6-the-policy-engine).

---

## Models

**`MODEL_UNSUPPORTED`**
→ The adapter declares no way to select a model. Add `launch: { model: { flag: '--model' } }`
(exec), `models: { set: ... }` (ACP), or `capabilities: { selectModel: true }` in TS.
Core refuses rather than silently ignoring the model.

**`MODEL_UNKNOWN` but I know the model exists**
→ Your `parse` does not capture it. Real ids can contain spaces
(`omniroute/aihorde/AAM XL`). Test the `parse` against real output — a stricter
reader silently dropped 113 of 2075 models.

**The model is selected but the turn runs the default (ACP)**
→ The switch does not survive a new process (`agy` reverts on `session/load`).
Core re-sends `models.set` every turn; if you implement `set` yourself, do the
same.

**`session.activeModel` is not what I selected**
→ By design: `activeModel` is what the harness **reported**, `model` is what you
selected. If they differ, the harness is aliasing or overriding — which is exactly
why both are recorded. A changed selection clears the report until the next turn
reports again, so an "Active: older-model" notice never outlives the switch.

---

## Processes

**A harness process survives `close()`**
→ In a T2 adapter you own the child. `opts.signal` and a `finally { stop() }` are
not optional. With grandchildren, spawn `detached: true` and kill the group
(`process.kill(-pid)`). Spec-built adapters get this via `@dirijen/exec`'s
`spawnExecChild` / `AdapterCtx.spawn` (which also sets `PWD` to match `cwd`).

**The process died with an `EPIPE` / `write EPIPE`**
→ You wrote to a child that had already exited. Attach
`child.stdin.on('error', () => undefined)` — the error is delivered as an **async
event**, so no `try`/`catch` around `write()` sees it.

**My CLI reads the wrong directory**
→ `@dirijen/platform`'s `AdapterCtx.spawn` / `createCtx().spawn` sets `PWD` to
match a non-empty `cwd` (via the shared `withSyncedPwd` helper). If you spawn
children directly with `node:child_process` instead of `AdapterCtx.spawn`,
`spawn({ cwd })` only changes the working directory and leaves the inherited
`PWD` pointing at the *parent's* directory; set `PWD` yourself (or call
`withSyncedPwd(env, cwd)`). Real bug, found in `opencode`.

**A one-shot run continued an old conversation**
→ Session-id collisions. Core now checks a new id against the store, but if your
harness generates sequential ids per process (`ses_1`), pass `opts.resume` through
faithfully and never invent an id from a counter.

---

## Everything else

**The typecheck fails after my change**
→ `bun run test` runs `tsc --strict` first, by design. It is not noise: the first time it
ran it found a crash in the compliance path.

**A test passes locally but the suite flakes**
→ Look for an unawaited flush or a shared `stateDir`. One runtime per `stateDir`
(`STATE_LOCKED`); use `mkdtemp()` per test. (A real flake here was two snapshot
writes sharing a temp filename in the same millisecond — fixed.)

**I want to see what actually happened**
→ `dirijen read <id>` for the transcript, or subscribe to everything:
`for await (const item of dirijen.events.subscribe({ sessionId }))`. Unmapped frames
are the `raw` blocks — that is the fastest way to find the field you missed.