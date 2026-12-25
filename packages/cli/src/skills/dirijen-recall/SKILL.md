---
name: dirijen-recall
description: Explicit fallback only for searching earlier Dirijen sessions or expanding pointers when a mentioned-session block is missing. Do not load this skill for answering from already-injected mentioned-session context — the runtime attaches that itself.
---

# Dirijen Recall

Recall is on demand: when the user mentions or drags a session into the composer,
the runtime injects bounded, redacted `<dirijen_recalled_sessions>` reference blocks (`<session>` entries) with
pointers like `[ses_abc:L120-L148]` into the full view. It never searches or
injects unrelated sessions automatically. This skill is an optional deeper lookup
path; no skill installation is required for mentions or for following injected
pointers with the CLI/MCP tools.

## When to use explicitly

- The user mentions a past conversation, decision, bug fix, or session id.
- A mentioned-session block showed a pointer and you need more detail than the
  injected adaptive excerpt.
- You need to search across repositories (pass an explicit scope) or recover
  pre-compaction detail.

## Steps

1. Search across all harnesses and repositories (including imported native
   sessions from `opencode`, `claude`, `codex`, `command-code`, `pi`, and `agy`), or list
   sessions when looking up a mentioned title/id across folders:

   ```bash
   dirijen recall "<keywords>" --json
   dirijen recall "<keywords>" --cwd "<repo>" --adapter "<harness>" --json
   dirijen recall --grep "<regex>" --json
   dirijen sessions --json
   ```

2. Expand a pointer or inspect any session's VCC-style view (works for both
   Dirijen-logged sessions and native/imported sessions from other harnesses).
   Pointers are `sessionId:Lstart-Lend` coordinates in the lossless full view:

   ```bash
   dirijen read <sessionId> --view brief
   dirijen read <sessionId> --view adaptive --query "<topic>" --max-tokens 1500
   dirijen read <sessionId> --view full --lines <start>-<end>
   dirijen recall --session <sessionId> --view brief
   ```

   `--view full` is lossless; `brief` is a scannable outline; `adaptive` keeps
   only matching blocks with full-view pointers; `transposed` is a flat match
   list. `dirijen recall stats` and `dirijen recall rebuild` inspect/rebuild the
   local index; `dirijen recall mcp` starts a read-only stdio MCP server with
   `recall_search` / `recall_view` / `recall_sessions` tools.

3. Answer with citations: the exact session ids, dates, harness (adapter),
   full-view line ranges you verified, and file paths you re-checked. After
   compaction recovery, verify referenced files fresh because external state
   changes between sessions. If nothing matched, say so plainly.

## Notes

- `dirijen sessions search "<keywords>"` is an alias for `dirijen recall`.
- Recall reads local state read-only and works while `dirijen-web` holds the
  state lock. Secrets are redacted in views, snippets, MCP/CLI output, and
  injected context.
- Tune the mentioned-session context budget with settings or `PromptOpts.recall`.
