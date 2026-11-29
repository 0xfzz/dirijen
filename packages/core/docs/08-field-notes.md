# 08 — Field notes

> *Normalization bugs hide behind fixtures, and process-level bugs hide behind unit
> tests. Every bug below was invisible to reading the code and to the unit tests,
> and obvious the moment a real binary ran.*

These are the lessons from driving real CLIs that belong to the **protocol**,
because they were bugs in core, not in any one wrapper.

---

## Cross-cutting

### EPIPE killed the process

Writing to a child that had already exited raised an **async stream `'error'`**,
which no `try`/`catch` around `write()` can catch — it took down the whole test
runner.

**Fix:** `spawn` attaches a stdin error handler and guards the write.

### Orphaned processes

Abort and `close()` originally left grandchildren running (a harness that spawns a
shell, or a language server). Fixed with process groups — see
[07 §3](./07-operations.md#3-process-guarantees-no-orphans).

### The compliance refusal crashed instead of refusing

`core/sessions.ts` had `` `...`/trimEnd() `` — a string divided by an undefined
function — in the *message* of the compliance refusal. A wrapper that sets
`orchestratorConsumerOAuth: 'prohibited'` met `runOnce()`, which always sets
`machineGenerated: true`, so the refusal on exactly the rule it existed to enforce
threw `ReferenceError: trimEnd is not defined`.

**Fix:** the typo, plus 3 tests, plus making `npm test` run `tsc` (which had never
run — there was a `tsconfig.json` but no `typescript` dependency, so the code had
**never been typechecked**; `tsc` found 10 real errors, this one among them).

### Where the harness-specific notes went

Core ships no harness, so each harness's field notes live with its wrapper:

| Harness | Notes |
|---|---|
| OpenCode | [`@dirijen/adapter-opencode`](../../adapter-opencode/README.md) |
| Claude Code | [`@dirijen/adapter-claude`](../../adapter-claude/README.md) |
| Antigravity (over ACP) | [`@dirijen/adapter-agy`](../../adapter-agy/README.md) |
| Codex | [`@dirijen/adapter-codex`](../../adapter-codex/README.md) (not fixture-verified) |

Every one of those bugs is now pinned by a test **in that wrapper's package**;
the generic fixes they forced (`checkRules`, nested `set` keys, the store's
session-id check, `PWD`, zero tokens for a missing optional value, the
`behaviour` field, `MODEL_UNSUPPORTED`) are pinned by core's own tests against
synthetic harnesses.

