---
plan: quieter-tool-rows
type: ui
size: medium
version: v1
status: in-review
created: 2026-12-25 14:30
updated: 2026-12-25 14:30
skills: [dirijen-execute, dirijen-frontend]
---

# Make tool-call rows consistent and quieter

> Worked example of a `ui` plan, based on a real change, shown as the reviewer sees it before approval.

## Review card

**Problem:** tool steps in a chat look different from each other, their borders are strong, and token numbers appear between them.
**After this:** every step uses one quiet card. Only a failed step draws your eye.
**Stays the same:** open and close a step, failed steps stay red, token numbers are still available.
**Size:** medium · 3 tasks · web only · needs a server restart: no
**Risk:** low. Style and visibility only; undo by reverting the change.

**Your decisions**

| ID | Question | Recommended | Other choices |
|---|---|---|---|
| `DEC-01` | Where do token numbers go? | A. Reply details only | B. Remove them · C. Smaller line in the chat |

**Look closely at:** whether the faint border is still visible enough in the dark theme.
**Assumptions:** a successful command needs no label; no error already means success.

**Reply with:** `approve`, a different choice such as `DEC-01: B`, or a comment.

## What changes

### Findings

| ID | What you see | Why it hurts | Severity | Evidence |
|---|---|---|---|---|
| `UI-01` | Tool rows use different card styles | consistency: the reader reads each one as a different thing | P2 | `[OBSERVED]` user screenshot |
| `UI-02` | A "Passed" chip on successful commands, with a strong outline | minimalist design: the normal case shouts | P2 | `[OBSERVED]` user screenshot |
| `UI-03` | A token line under steps | too technical in the middle of a conversation | P2 | `[OBSERVED]` user screenshot |

### Before / after

```text
BEFORE
┌────────────────────────────────────────────────────┐
│ $ bun run check                     [Passed] [1] ⌄ │  strong border [2]
└────────────────────────────────────────────────────┘
  Tokens: 12.4k in · 310 out                     [3]
  ✎ Edit  a-rather-long-component-name.tsx  +4 −1  ⌄    no card [2]

AFTER
┌────────────────────────────────────────────────────┐
│ $ bun run check                                  ⌄ │  faint border
└────────────────────────────────────────────────────┘
┌────────────────────────────────────────────────────┐
│ ✎ Edit  a-rather-long-component-na…       +4 −1  ⌄ │
└────────────────────────────────────────────────────┘

[1] UI-02: chip removed   [2] UI-01: one card style   [3] UI-03: line moved
```

### States

| State | After the change |
|---|---|
| Running | same spinner, faint border |
| Succeeded | no chip |
| Failed | red border and exit code, as today |
| Open | output inside the same card |
| Long content | name ends with `…`; counts and arrow stay visible |
| Phone width and touch | same card; tap target unchanged |
| Keyboard and focus | same focus ring |
| Dark theme | faint border token, checked by eye |

### Plugins

Plugin tool renderers draw inside the shared card, so they get the new border without changes `[INFERRED]`.

## Decisions

| ID | Status | Choice | Why (one line) | Since |
|---|---|---|---|---|
| `DEC-01` | Proposed | A (Recommended) | keeps the numbers, removes the noise | `v1` |

**DEC-01 · Decision · Where do token numbers go?**

```mermaid
flowchart LR
    classDef recommended fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#0d47a1
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161

    DEC01{"DEC-01<br/>Where do token numbers go?"}
    optA["A. Reply details only<br/>[Recommended]"]:::recommended
    optB["B. Remove them"]:::rejected
    optC["C. Smaller line in chat"]:::rejected

    DEC01 -->|"quiet; one click away"| optA
    DEC01 -->|"cannot check cost"| optB
    DEC01 -->|"still breaks the flow"| optC
```

## Boundaries

| Always | Ask first | Never |
|---|---|---|
| Use semantic border tokens | Changing what a tool row shows when open | Hide the failed state |

**Not doing:** new icons, new tool renderers, changes to diff layout.

## Tasks

| Task ID | Wave | Deliverable | Covers | Files / targets | Status | Verify |
|---|---|---|---|---|---|---|
| `T-01` | 1 | One card with a faint border | `UI-01` | `packages/web/src/client/transcript/transcript-block-card.tsx` | `[ ] Pending` | `bun run lint:ui` |
| `T-02` | 1 | Drop the success chip | `UI-02` | `packages/web/src/client/transcript/tool-call-block.tsx` | `[ ] Pending` | `bun run --cwd packages/web test` |
| `T-03` | 2 | Keep token lines out of the thread | `UI-03` | `packages/web/src/client/thread/transcript-segments.ts` | `[ ] Pending` | `bun run --cwd packages/web test` |

## Checks

**Automated**

- [ ] Given a successful command, when its row is drawn, then it has no status chip
- [ ] Given a turn with token data, when the thread is drawn, then no token line appears
- [ ] `bun run verify` exits 0

**You check**

- [ ] Open a chat that ran a command and an edit: both rows look alike.
- [ ] Run a command that fails: you should see a red row with the exit code.
- [ ] Open the reply's details: you should see the token numbers.
- [ ] Switch to the dark theme and to phone width: borders are visible, nothing overflows.

## Execution & sync log

Not started.

## Changelog

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |
