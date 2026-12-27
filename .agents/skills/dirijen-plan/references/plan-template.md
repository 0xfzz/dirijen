# Plan template

Copy into `.artifact/{YYYY-MM-DD}-{HHMM}-{name}.md`. Keep the section order — agents navigate by these headings. Delete diagram sections whose trigger does not match (see the UML selection matrix in `SKILL.md`); never delete the always-required ones. After drafting, run `bun .agents/skills/dirijen-plan/scripts/check-diagrams.ts .artifact/<plan>.md` and visually inspect every temporary preview until all diagrams are clean and readable — no PNG files are stored in `.artifact/`.

````markdown
---
plan: add-session-tags
version: v1
status: in-review        # draft | in-review | approved | executing | done
created: 2026-12-25 14:30
updated: 2026-12-25 14:30
skills: [dirijen-execute, dirijen-frontend]
---

# Add session tags

## Changelog

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |

## Overview

<!-- ≤ 5 sentences: what changes, why it matters, what success looks like. -->

## Glossary

| Term | Meaning |
|---|---|

## Boundaries

| Always | Ask first | Never |
|---|---|---|
| Follow `dirijen-execute` gate | Adding a dependency | Touch `packages/protocol` wire types |

## Before / after

**DG-01 · Component · What changes in tag persistence (before vs after)**

```mermaid
flowchart LR
    classDef added fill:#e8f5e9,stroke:#2e7d32,stroke-width:2px,color:#1b5e20
    classDef removed fill:#ffebee,stroke:#c62828,stroke-dasharray:5 5,color:#b71c1c

    subgraph Before["Before"]
        bA["Web client"] -->|"reads/writes"| bB[("localStorage")]:::removed
    end
    subgraph After["After"]
        aA["Web client"] -->|"POST /tags"| aB["Server route"]:::added
        aB -->|"SQL"| aC[("SQLite")]:::added
    end
```

## Design

<!-- One block per matching UML type. Caption line stating the question, Mermaid diagram, ≤ 3 sentences. -->

**DG-02 · Sequence · How a tag is validated and saved**

```mermaid
sequenceDiagram
    autonumber
    participant UI as Web client
    participant API as Server route
    UI->>API: POST /sessions/:id/tags
    API-->>UI: 201 Created
```

## Decisions

| ID | Status | Choice | Why (one line) | Since |
|---|---|---|---|---|
| `DEC-01` | Proposed | A (Recommended) | … | `v1` |

**DEC-01 · Decision · Where do tags persist?**

```mermaid
flowchart LR
    classDef recommended fill:#e3f2fd,stroke:#1565c0,stroke-width:2px,color:#0d47a1
    classDef rejected fill:#f5f5f5,stroke:#757575,stroke-dasharray:5 5,color:#616161

    DEC01{"DEC-01<br/>Where do tags persist?"}
    optA["A. SQLite table<br/>[Recommended]"]:::recommended
    optB["B. Client localStorage"]:::rejected

    DEC01 -->|"queryable; needs migration"| optA
    DEC01 -->|"not shared across devices"| optB
```

## Master progress tracker

| Task ID | Wave | Deliverable | Files / targets | Status | Verify |
|---|---|---|---|---|---|
| `T-01` | 1 | … | `path/to/file.ts` | `[ ] Pending` | `bun test …` |

## Execution waves

**DG-0N · Activity · Execution order and verification gate**

```mermaid
flowchart TD
    startNode(("Start")) --> T01["T-01<br/>Deliverable"] --> gate{"bun run verify<br/>green?"}
    gate -->|"yes"| doneNode((("Done")))
    gate -->|"no"| T01
```

## Acceptance criteria

- [ ] `bun run verify` exits 0
- [ ] <binary, observable outcome per task>

## Review questions

1. `DEC-01`: accept option A (Recommended)?

## Execution & sync log

<!-- Append per task: Task ID, command, trimmed output, deviations. -->
````

## Section checklist for agents

| Section | Required | Machine hook |
|---|---|---|
| Frontmatter | Always | `version`, `status`, `skills` |
| Changelog | Always | newest-first rows; `version` matches frontmatter |
| Overview, Glossary, Boundaries | Always | — |
| Before / after | Always | `DG-01` with `subgraph Before` and `subgraph After` |
| Design | Per matrix | `DG-NN` captions with Mermaid blocks |
| Decisions | Always (may be "none") | `DEC-NN` table row **and** diagram |
| Master progress tracker | Always | `T-NN` + status token |
| Execution waves | Always | activity diagram containing every `T-NN` |
| Acceptance criteria | Always | checkboxes, binary |
| Review questions | While `status: in-review` | one per open `DEC-NN` |
| Execution & sync log | From `status: executing` | per-task entries |
