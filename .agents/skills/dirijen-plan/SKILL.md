---
name: dirijen-plan
description: Write human-readable, trackable implementation plans in .artifact/ following Plan → Human Review → Execute → Sync Document.
---

# Dirijen Planning Workflow

Use this skill whenever the user asks to plan a feature, change, migration, or multi-step fix in the Dirijen repository.

## Workflow

```text
1. Plan (write .artifact/YYYY-MM-DD-HHMM-name.md)
   → 2. Human Review (STOP and wait for approval)
   → 3. Execute (follow dirijen-execute)
   → 4. Sync Document (update tracker, log, deviations)
```

## 1. Output path

Always write the plan to:

```text
.artifact/{YYYY-MM-DD}-{HHMM}-{kebab-case-plan-name}.md
```

Use local date and 24-hour time (for example `.artifact/2026-12-25-1430-add-session-tags.md`).

## 2. Human-first clarity (assume zero prior context)

Write so a reader who has never opened the touched files can understand the plan in two minutes:

1. **Plain-English overview** — 3 to 5 short sentences covering *what* is changing, *why* it matters, and *what success looks like*.
2. **Glossary** — a small table defining any domain terms, tools, or repo-specific concepts used in the plan.
3. **Before/after diagram or concrete example** — use a concise Mermaid diagram or input/output example instead of dense prose.
4. **Non-goals & safety boundaries** — list explicitly what will **not** be touched.

## 3. Zero-miss trackability contract

Every deliverable must appear in a **Master Progress Tracker** table near the top of the document:

| Task ID | Area | Deliverable | Files / Targets | Status | Verification Command |
|---|---|---|---|---|---|
| `T-01` | Example | Short imperative title | `path/to/file.ts` | `[ ] Pending` | `bun test ...` |

Rules:
- Status tokens: `[ ] Pending` | `[~] In Progress` | `[x] Done` | `[-] Skipped (reason)`
- Put open design choices in a dedicated **Decision Checkpoints** section with explicit `(Recommended)` defaults.
- Record verified baseline counts/commands accurately; never guess.

## 4. Hard review gate

After writing the plan file, **STOP** and ask the human to review the plan and confirm open decisions. Do not modify repository source files until approved (unless the user explicitly requested "plan and execute in one go").

## 5. Sync-back protocol (during and after execution)

When executing a plan:
1. Load and follow **`dirijen-execute`** (and **`dirijen-frontend`** if any UI file is touched).
2. As each task finishes, immediately update the plan document:
   - flip its status in the Master Progress Tracker (`[ ]` → `[~]` → `[x]` or `[-]`);
   - append exact verification command output and any deviations/follow-ups to **Execution & Sync Log**.
3. Never report the plan complete while any Task ID remains `[ ] Pending` or `[~] In Progress`.

## 6. Privacy rule

Follow `AGENTS.md §1`: use repo-relative paths and synthetic placeholders (`/workspace`, `/home/user/...`, `example.com`). Never put local OS usernames, private emails, or secrets in plan documents.
