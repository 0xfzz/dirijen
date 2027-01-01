---
plan: mention-pill-overflow
type: bugfix
size: medium
version: v1
status: in-review
created: 2026-12-25 14:30
updated: 2026-12-25 14:30
skills: [dirijen-execute, dirijen-frontend]
---

# Fix the broken mention pill in the composer

> Worked example of a `bugfix` plan, based on a real fix, shown as the reviewer sees it before approval.

## Review card

**Problem:** a long mention pill breaks: its `✕` sits outside the pill and the text cursor draws over it. Nearby actions on pills also damage the message.
**After this:** long names end with `…`, the `✕` stays inside, and typing, removing, and copying keep your message as you wrote it.
**Stays the same:** short pills, the `@` search, and what gets sent to the agent.
**Size:** medium · 4 tasks · web and web-sdk · needs a server restart: no
**Risk:** medium. The text editor is shared by every chat; a browser test guards it, and reverting is safe.

**Your decisions**

| ID | Question | Recommended | Other choices |
|---|---|---|---|
| `DEC-01` | How to keep the `✕` inside? | A. Let the pill's label shrink | B. Change all buttons · C. Clip the pill |

**Look closely at:** copy and cut, because the browser's default behaviour is replaced when a pill is selected.
**Assumptions:** removing a pill also removes the spaces right after it, and nothing else.

**Reply with:** `approve`, a different choice such as `DEC-01: B`, or a comment.

## What changes

### Reproduce

| Step | Do | You see |
|---|---|---|
| 1 | Mention an agent whose model name is long | `✕` outside the pill `[OBSERVED]` |
| 2 | Type a letter right after the pill | the pill turns into raw `@token` text `[OBSERVED]` |
| 3 | Delete the space after the pill | an empty line, and `@` search opens `[OBSERVED]` |
| 4 | Remove a pill from an indented draft | indentation collapses `[OBSERVED]` |
| 5 | Copy the pill and paste it | the mention is gone `[OBSERVED]` |

### Behaviour

| ID | When | Now (wrong) | After (expected) |
|---|---|---|---|
| `B-01` | the name is longer than the pill | `✕` is pushed out | name ends with `…`; `✕` stays inside |
| `B-02` | you type or paste against a pill | pill becomes raw text | a space keeps them apart |
| `B-03` | you delete the space after a pill | empty line, search opens | neither happens |
| `B-04` | you remove a pill | spacing changes in the whole draft | only the pill and its space go |
| `B-05` | you copy or cut a pill | the mention is lost | pasting restores it |

| ID | When | Must keep doing |
|---|---|---|
| `U-01` | the name is short | looks as it does now |
| `U-02` | you type `@` in ordinary text | opens the search |
| `U-03` | you send a message with pills | sends the same prompt |
| `U-04` | you copy text without a pill | uses the browser's normal copy |

### Cause

**DG-01 · Flow · Why the `✕` leaves the pill (`B-01`)**

```mermaid
flowchart TD
    classDef changed fill:#fff3e0,stroke:#ef6c00,stroke-width:2px,color:#e65100

    seen["✕ outside<br/>the pill"] --> wide["Content wider<br/>than the pill"]
    wide --> stuck["Label button<br/>cannot shrink"]
    stuck --> root["shrink-0 from the<br/>shared Button<br/>[Fix here]"]:::changed
```

How we know: `packages/web-sdk/src/ui/components/ui/button.tsx` puts `shrink-0` on every button, and the pill's label is one `[INFERRED]`; a browser probe measured the `✕` outside the pill `[OBSERVED]`. Ruled out: a missing width limit, since both the pill and the name already have one.

The other rows have their own causes, all in how the editor treats a pill as text:

| Rows | Cause |
|---|---|
| `B-02` | the pill is found by its token, and a letter typed against it breaks the match |
| `B-03` | the browser's placeholder line break is read as a new line; the pill's own `@` starts a search |
| `B-04` | removal tidies spaces across the whole draft |
| `B-05` | copy takes the visible label, not the token |

### Same cause elsewhere

| Place | Affected? | Action |
|---|---|---|
| Pill in the composer | yes | fix now |
| Pill in a sent message | yes, long label | fix now |
| Other fixed-width chips that hold a button | `[UNVERIFIED]` | search during `T-02` |

### Edge cases

Very long name and label · two pills side by side · pill at the start or end of the draft · `Ctrl+Backspace` · mouse `✕` must keep the cursor · phone width.

## Decisions

| ID | Status | Choice | Why (one line) | Since |
|---|---|---|---|---|
| `DEC-01` | Proposed | A (Recommended) | fixes the pill and touches no other button | `v1` |

**DEC-01 · Decision · How to keep the `✕` inside?**

```mermaid
flowchart LR
    classDef recommended fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#0d47a1
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161

    DEC01{"DEC-01<br/>How to keep ✕ inside?"}
    optA["A. Let the pill label shrink<br/>[Recommended]"]:::recommended
    optB["B. Change the shared Button"]:::rejected
    optC["C. Clip the whole pill"]:::rejected

    DEC01 -->|"local change"| optA
    DEC01 -->|"changes every button"| optB
    DEC01 -->|"hides the ✕"| optC
```

## Boundaries

| Always | Ask first | Never |
|---|---|---|
| Show each defect in a failing test first | Changing what a sent prompt contains | Change the shared `Button` for one caller |

**Not doing:** `Ctrl+Z` after removing a pill; focus after the popover's Remove button. Both are listed for a later plan.

## Tasks

| Task ID | Wave | Deliverable | Covers | Files / targets | Status | Verify |
|---|---|---|---|---|---|---|
| `T-01` | 1 | Failing browser test | `B-01`–`B-05` | `packages/web/test/composer-chips-e2e.test.ts` | `[ ] Pending` | test fails for each row |
| `T-02` | 2 | Let the label shrink | `B-01`, `U-01` | `packages/web/src/client/composer/reference-chip-view.tsx` | `[ ] Pending` | browser test |
| `T-03` | 2 | Spacing, line break, search | `B-02`, `B-03`, `U-02` | `packages/web/src/client/composer/editor/editor-dom.ts`, `packages/web/src/client/composer/mention/grammar.ts` | `[ ] Pending` | browser test |
| `T-04` | 3 | Remove, copy, and cut | `B-04`, `B-05`, `U-03`, `U-04` | `packages/web-sdk/src/contracts/prompt-reference-text.ts`, `packages/web/src/client/composer/prompt-editor.tsx` | `[ ] Pending` | browser and SDK tests |

**DG-02 · Activity · Test first, then fix**

```mermaid
flowchart LR
    T01["T-01<br/>Failing test"] --> T02["T-02<br/>Pill layout"]
    T01 --> T03["T-03<br/>Editor text rules"]
    T02 --> T04["T-04<br/>Remove and copy"]
    T03 --> T04
    T04 --> gate{"All checks<br/>pass?"}
```

## Checks

**Automated**

- [ ] `bun run --cwd packages/web build && DIRIJEN_REQUIRE_E2E=1 bun test --timeout 60000 packages/web/test/composer-chips-e2e.test.ts` passes
- [ ] `bun run verify` exits 0

**You check**

- [ ] Mention an agent with a long name: you should see `…` and the `✕` inside the pill.
- [ ] Type right after the pill: it stays a pill.
- [ ] Indent a line, add a pill, remove it: the indentation stays.
- [ ] Repeat the first step at phone width.

## Execution & sync log

Not started.

## Changelog

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |
