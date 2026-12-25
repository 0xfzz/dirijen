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

### Terms compliance metadata

`AuthProfile.orchestratorConsumerOAuth` (`'allowed' | 'discouraged' | 'prohibited'`) is
recorded as metadata on every adapter (`src/contract/adapter.ts`) so wrappers declare their
harness policy and clients can surface it; core does not enforce or inspect prompt origins.
`tsc` (strict) runs as part of `bun run test` in the core packages and each wrapper package; plugin packages may run build/typecheck via their own scripts.

### Where the harness-specific notes went

Core ships no harness, so each harness's field notes live with its wrapper:

| Harness | Notes |
|---|---|
| OpenCode | [`@dirijen/adapter-opencode`](../../adapter-opencode/README.md) |
| Claude Code | [`@dirijen/adapter-claude`](../../adapter-claude/README.md) |
| Antigravity (over ACP) | [`@dirijen/adapter-agy`](../../adapter-agy/README.md) |
| Codex | [`@dirijen/adapter-codex`](../../adapter-codex/README.md) (`app-server` mapped; `exec` not fixture-verified) |
| Pi | [`@dirijen/adapter-pi`](../../adapter-pi/README.md) |
| Command Code | [`@dirijen/adapter-commandcode`](../../adapter-commandcode/README.md) |

Every one of those bugs is pinned by tests in its wrapper package or `@dirijen/exec`
(`checkRules`, nested `set` keys, `PWD`, zero tokens for missing optional flags), while
core's own suite pins session-id collision checks (`store.test.ts`), `behaviour`, and
`MODEL_UNSUPPORTED` against synthetic harnesses.

