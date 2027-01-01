---
name: dirijen-plan
description: Plan a feature, a frontend UI/UX improvement, or a bug fix in .artifact/ so a human can approve it from the first screen and a fresh agent can execute it. Starts with a one-screen review card, then evidence, Mermaid diagrams or text wireframes, decisions, trackable tasks and checks, following Investigate → Plan → Verify → Human Review → Execute → Sync.
---

# Dirijen planning workflow

Use this skill whenever the user asks to plan a feature, change, migration, UI/UX improvement, or bug fix in the Dirijen repository.

**Core idea:** the reader decides from the first screen; the rest of the plan proves it. A plan *shows* (diagrams, wireframes, tables) and does not *talk*.

## Workflow

```mermaid
flowchart TD
    pick["1. Pick type<br/>and size"]
    look["2. Investigate<br/>(read-only)"]
    plan["3. Write plan"]
    verify["4. Verify"]
    review{"5. Human review<br/>(STOP)"}
    exec["6. Execute<br/>and sync"]

    pick --> look --> plan --> verify --> review
    verify -->|"gap or unreadable"| plan
    review -->|"changes"| plan
    review -->|"approved"| exec
    exec -->|"plan was wrong"| plan
```

## 1. Pick type and size

| Type | Use it for | Read | "Before / after" is shown as |
|---|---|---|---|
| `feature` | new capability, refactor, migration | [plan-template.md](references/plan-template.md) | Mermaid structure diagram |
| `ui` | look, layout, wording, interaction, accessibility, responsive | [ui-plan.md](references/ui-plan.md) · [example](references/examples/ui-improvement.md) | text wireframes per screen and state |
| `bugfix` | something behaves wrongly | [bugfix-plan.md](references/bugfix-plan.md) · [example](references/examples/bug-fix.md) | behaviour table and cause chain |

A visual bug is `bugfix` (find the cause first) plus the state table from `ui`. All types share the skeleton in [plan-template.md](references/plan-template.md); `ui` and `bugfix` replace only its "What changes" section.

| Size | When | What to write |
|---|---|---|
| `small` | 1–3 files, one task or two, nothing to decide | review card, the type's main table, tasks, checks. No diagram required |
| `medium` | one area, or at least one decision | all sections of the type |
| `large` | several packages, 3+ waves, or wire/data changes | all sections plus every UML diagram whose trigger matches ([selection matrix](references/uml-mermaid-cookbook.md#selection-matrix)) |

If unsure, pick the smaller size. A plan several times longer than the change is a defect.

## 2. Investigate before writing

- **Read-only.** No source edits. Temporary probes and scripts go outside the repository.
- **Reuse first.** Name the existing component, port, helper, or token before proposing a new one.
- **Label evidence.** `[OBSERVED]` seen in the running app, a test, or command output · `[INFERRED]` read from code · `[UNVERIFIED]` a guess. Never write a guess as a fact.
- **Ask only what the code cannot answer.** Everything else gets a default, written under **Assumptions** so the reader can reject it.

## 3. The review card

The first section of every plan. A reader who stops here can still approve or redirect.

```markdown
## Review card

**Problem:** one or two sentences a non-expert understands.
**After this:** what the user sees or can do.
**Stays the same:** what a reader may fear will change, but will not.
**Size:** medium · 3 tasks · web only · needs a server restart: no
**Risk:** low. How it can go wrong, and how to undo it.

**Your decisions**

| ID | Question | Recommended | Other choices |
|---|---|---|---|
| `DEC-01` | Where do token numbers go? | A. Reply details only | B. Remove them |

**Look closely at:** the 1–3 places where the author is least sure.
**Assumptions:** defaults taken without asking.

**Reply with:** `approve`, a different choice such as `DEC-01: B`, or a comment.
```

Rules:

- Fits one screen (about 30 lines). Plain words, short sentences, no file paths.
- Lists **every** open decision with a recommended choice. Nothing to decide: write "No decisions".
- From `v2`, add **Changed since your last review:** as the first line.

## 4. Write the plan

- **Path:** `.artifact/{YYYY-MM-DD}-{HHMM}-{kebab-case-name}.md`, local date and 24-hour time.
- **Frontmatter:** `plan`, `type`, `size`, `version`, `status` (`draft` · `in-review` · `approved` · `executing` · `done`), `created`, `updated`, `skills`.
- **Fixed section order** from the template, so a fresh agent with no chat history can jump to a heading.
- **Trace every ID.** Each finding (`UI-NN`) or behaviour row (`B-NN`, `U-NN`) maps to at least one task and one check.
- **Exact and binary.** Repo-relative paths, runnable commands, pass/fail checks. Split them into **Automated** (a command) and **You check** (steps in the app and what you should see).
- **No empty promises.** "TBD", "handle edge cases", or "add validation" name no decision. Say which cases and what happens.
- **Say what is left out.** The boundaries table has *Always* / *Ask first* / *Never*, plus a **Not doing** list.
- **Only non-inferable context.** Record gotchas, intent, and limits, not what the code already says.

## 5. Diagrams and wireframes

Structure and behaviour use [Mermaid](https://mermaid.js.org/); screens use ` ```text ` wireframes. Both stay plain text, so a human reads the rendered view and an agent reads the same source. Recipes: [uml-mermaid-cookbook.md](references/uml-mermaid-cookbook.md).

1. **One question per diagram**, stated in its caption: `**DG-02 · Sequence · How a tag is saved**`.
2. **One level of abstraction** per diagram. Start broad, then zoom in.
3. **5–9 nodes**; split above 12. Nest `subgraph` at most 2 levels.
4. **One shape, one meaning:** rectangle = component or task · diamond = decision · stadium = use case or start/end · cylinder = store · subroutine = reference to another diagram.
5. **Label boxes and arrows** with names, active verbs, and payloads.
6. **Color carries meaning only** (≤ 4 states), always with a border style and a text badge such as `[Recommended]`.
7. **One direction:** `LR` for pipelines, decisions, before/after; `TD` for hierarchies and execution waves.
8. **Stable IDs** (`DG-NN`, `DEC-NN`, `T-NN`) and real code names everywhere.
9. **One caption plus at most 3 sentences** of *why*. Never narrate what the arrows show.

Mermaid hygiene: native diagram types only, no `%%{init}%%` themes, quote labels with punctuation (`A["POST /tags (create)"]`), and never use `end`, `loop`, `alt`, `class`, or `default` as node IDs.

**Verify (mandatory, and after every diagram edit):**

```bash
bun .agents/skills/dirijen-plan/scripts/check-diagrams.ts .artifact/<plan>.md
```

It parses every Mermaid block and writes temporary previews to the OS temp directory (`--no-preview` for syntax only; dependencies install into the skill's own folder, never the workspace). **Open every preview** and fix small text, overlaps, clipping, or tangled arrows until each one reads at a glance.

Diagrams are never saved as images. A `ui` or visual `bugfix` plan may keep real screenshots as evidence in `.artifact/<plan-name>-shots/` (gitignored), taken with demo data.

## 6. Decisions

Every decision is a `DEC-NN` diagram plus a row in the decision log; no decision lives only in prose.

- Question as a diamond, options as nodes with the trade-off on each edge, state as `recommended`, `chosen`, `rejected`, or `superseded` with a matching badge. [Recipe](references/uml-mermaid-cookbook.md#decision-diagram).
- When taste matters (layout, wording), also show each option as a small wireframe.
- A changed decision keeps the old option as `superseded` and gets a changelog entry. Never rewrite history.

## 7. Tasks

| Task ID | Wave | Deliverable | Covers | Files / targets | Status | Verify |
|---|---|---|---|---|---|---|
| `T-01` | 1 | Short imperative title | `B-01` | `path/to/file.ts` | `[ ] Pending` | `bun test …` |

- A task is the smallest piece that can be tested and reviewed on its own.
- Status: `[ ] Pending` · `[~] In Progress` · `[x] Done` · `[-] Skipped (reason)`.
- With 4+ tasks or parallel waves, add an activity diagram that contains every `T-NN`.
- Record verified baseline counts and commands; never guess.

## 8. Review gate

Before showing the plan, check: every ID is traced, no empty promises, the review card matches the body, diagrams verified and previews opened.

Then **STOP**. In chat, give the path and the review card (not the whole plan), and ask for each open `DEC-NN` with the recommended choice first. Do not modify source files until approved, unless the user asked to "plan and execute in one go". Feedback creates a new plan version.

## 9. Execute and sync

1. Load **`dirijen-execute`** (and **`dirijen-frontend`** for any UI file).
2. After each task: flip its status, and log the command, its real output, and any deviation. "Tests pass" without output is not evidence.
3. **Stop and re-plan** when reality differs from the plan (another cause, bigger scope, a broken assumption). After **3 failed fixes** of one problem, stop and question the design with the user.
4. Done means no `T-NN` is pending or in progress, automated checks passed, and the **You check** list is handed to the user. Set `status: done`.

## 10. Changelog

Every edit after the first write adds a row (newest first) and bumps `version`. It sits at the end of the plan.

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v2` | 2026-12-25 15:10 | Changed | `DEC-01` → option B | Review: need server-side filter | `T-03`, `DG-02` |
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |

Types: `Added` · `Changed` · `Removed` · `Decided` · `Deviated` · `Synced`.

## 11. Privacy

Follow `AGENTS.md §1`: repo-relative paths and synthetic placeholders (`/workspace`, `/home/user/...`, `example.com`) in prose, diagrams, wireframes, and screenshots. No usernames, emails, or secrets.

## Sources

| Source | What this skill takes from it |
|---|---|
| [superpowers: systematic-debugging](https://github.com/obra/superpowers/blob/main/skills/systematic-debugging/SKILL.md) | cause before fix, one hypothesis at a time, stop after 3 failed fixes |
| [superpowers: writing-plans](https://github.com/obra/superpowers/blob/main/skills/writing-plans/SKILL.md) · [brainstorming](https://github.com/obra/superpowers/blob/main/skills/brainstorming/SKILL.md) | task size, no empty lines, show defaults, approval before building |
| [Kiro bugfix specs](https://kiro.dev/docs/specs/bugfix-specs/) | current / expected / unchanged behaviour |
| [HumanLayer create_plan](https://unpkg.com/humanlayer@0.17.2-npm/.claude/commands/create_plan.md) | "not doing" list, automated vs manual checks |
| [BuilderIO visual-plan](https://github.com/BuilderIO/skills/blob/main/skills/visual-plan/SKILL.md) | one wireframe per state, reuse first, open questions in one place |
| [improve-ui (tribunal-kit)](https://unpkg.com/tribunal-kit@9.2.8/.agent/skills/improve-ui/SKILL.md) | observation, basis, consequence per finding; evidence labels |
| [Spec Kit spec template](https://github.com/github/spec-kit/blob/main/templates/spec-template.md) | IDs that trace, Given/When/Then |
| [NN/g severity ratings](https://www.nngroup.com/articles/how-to-rate-the-severity-of-usability-problems/) · [heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) | how to rank and explain UI findings |
| [Claude Code best practices](https://code.claude.com/docs/en/best-practices) | a check that returns pass or fail; evidence over claims |
| [C4 model](https://c4model.com/) · [Moody, *Physics of Notations*](https://ieeexplore.ieee.org/document/5353439) | readable diagrams |
| [Keep a Changelog](https://keepachangelog.com/) · [ADR](https://adr.github.io/) | changelog and decision records |
