# Plan template

The skeleton for every plan. Copy it into `.artifact/{YYYY-MM-DD}-{HHMM}-{name}.md` and keep the section order. Only **What changes** depends on the type:

| Type | What goes in "What changes" |
|---|---|
| `feature` | the block below |
| `ui` | the blocks in [ui-plan.md](ui-plan.md) |
| `bugfix` | the blocks in [bugfix-plan.md](bugfix-plan.md) |

After drafting, run `bun .agents/skills/dirijen-plan/scripts/check-plan.ts .artifact/<plan>.md` and open every preview.

````markdown
---
plan: add-session-tags
type: feature            # feature | ui | bugfix
size: medium             # small | medium | large
version: v1
status: in-review        # draft | in-review | approved | executing | done
created: 2026-12-25 14:30
updated: 2026-12-25 14:30
skills: [dirijen-execute, dirijen-frontend]
---

# Add session tags

## Review card

**Problem:** you cannot group or find related sessions.
**After this:** you can tag a session and filter the list by tag.
**Stays the same:** session order and search.
**Size:** medium · 3 tasks · web and runtime · needs a server restart: yes
**Risk:** low. A new table; removing the feature leaves sessions untouched.

**Your decisions**

| ID | Question | Recommended | Other choices |
|---|---|---|---|
| `DEC-01` | Where are tags saved? | A. On the server | B. In the browser |

**Look closely at:** the migration on an existing database.
**Assumptions:** tag names are case-insensitive.

**Reply with:** `approve`, a different choice such as `DEC-01: B`, or a comment.

## What changes

**DG-01 · Component · Where tags live, before and after**

```mermaid
flowchart LR
    classDef added fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px,color:#1b5e20
    classDef removed fill:#ffebee,stroke:#c62828,stroke-dasharray:5 5,color:#b71c1c

    subgraph Before["Before"]
        bA["Web client"] -->|"reads/writes"| bB[("localStorage<br/>[Removed]")]:::removed
    end
    subgraph After["After"]
        aA["Web client"] -->|"POST /tags"| aB["Server route<br/>[Added]"]:::added
        aB -->|"SQL"| aC[("SQLite<br/>[Added]")]:::added
    end
```

<!-- Then one block per UML type whose trigger matches: caption, diagram, ≤ 3 sentences. -->

## Decisions

| ID | Status | Choice | Why (one line) | Since |
|---|---|---|---|---|
| `DEC-01` | Proposed | A (Recommended) | tags must follow you across devices | `v1` |

**DEC-01 · Decision · Where are tags saved?**

```mermaid
flowchart LR
    classDef recommended fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#0d47a1
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161

    DEC01{"DEC-01<br/>Where are tags saved?"}
    optA["A. SQLite table<br/>[Recommended]"]:::recommended
    optB["B. Browser storage"]:::rejected

    DEC01 -->|"shared; needs migration"| optA
    DEC01 -->|"one device only"| optB
```

## Boundaries

| Always | Ask first | Never |
|---|---|---|
| Follow the `dirijen-execute` gate | Adding a dependency | Change `packages/protocol` wire types |

**Not doing:** tag colours, bulk tagging.

## Tasks

| Task ID | Wave | Deliverable | Covers | Files / targets | Status | Verify |
|---|---|---|---|---|---|---|
| `T-01` | 1 | … | `DG-01` | `path/to/file.ts` | `[ ] Pending` | `bun test …` |

<!-- With 4+ tasks or parallel waves, add an activity diagram containing every T-NN. -->

## Checks

**Automated**

- [ ] `bun run verify` exits 0

**You check**

- [ ] Open a session, add the tag `review`, reload: the tag is still there.

## Execution & sync log

<!-- Per task: Task ID, command, trimmed real output, deviations. -->

## Changelog

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |
````

## Section checklist

| Section | Required | Machine hook |
|---|---|---|
| Frontmatter | Always | `type`, `size`, `version`, `status`, `skills` |
| Review card | Always | every open `DEC-NN` listed |
| What changes | Always | type-specific IDs (`DG-NN`, `UI-NN`, `B-NN`, `U-NN`) |
| Decisions | When there is one | `DEC-NN` table row; diagram when 3+ options or linked decisions |
| Boundaries | `medium` and `large` | includes **Not doing** |
| Tasks | Always | `T-NN`, **Covers**, status token |
| Checks | Always | **Automated** and **You check** checkboxes |
| Execution & sync log | From `executing` | per-task entries |
| Changelog | Always, last | newest first; `version` matches frontmatter |

A glossary may follow the review card when the plan needs terms the reader may not know.
