---
name: dirijen-plan
description: Write diagram-first, human-reviewable and agent-parseable implementation plans in .artifact/ using Mermaid-authored UML diagrams, diagrammed decisions, readability verification, and a mandatory plan changelog, following Plan → Verify → Human Review → Execute → Sync Document.
---

# Dirijen planning workflow

Use this skill whenever the user asks to plan a feature, change, migration, or multi-step fix in the Dirijen repository.

**Core idea:** a plan *shows*, it does not *talk*. Structure, behavior, and decisions are drawn as UML diagrams written in [Mermaid](https://mermaid.js.org/); prose is limited to captions and short rationale. Because Mermaid renders natively in Markdown viewers *and* stays plain text in the file, humans review the rendered diagram directly while every AI agent (with or without image support) reads and diffs the exact same source. No PNG files are saved into `.artifact/`.

## Workflow

```mermaid
flowchart LR
    plan["1. Plan<br/>(write .artifact file)"]
    verify["2. Verify & inspect<br/>(check-diagrams.ts)"]
    review{"3. Human review<br/>(STOP)"}
    exec["4. Execute<br/>(dirijen-execute)"]
    sync["5. Sync document<br/>(tracker + changelog)"]

    plan --> verify --> review
    verify -->|"syntax error or<br/>unreadable layout"| plan
    review -->|"approved"| exec
    review -->|"changes requested<br/>(new changelog entry)"| plan
    exec --> sync
    sync -->|"next task"| exec
```

## 1. Output path

```text
.artifact/{YYYY-MM-DD}-{HHMM}-{kebab-case-plan-name}.md
```

Use local date and 24-hour time (for example `.artifact/2026-12-25-1430-add-session-tags.md`). Keep all diagrams inline as ` ```mermaid ` fenced blocks — do not commit or link `.png` files in `.artifact/`.

## 2. How to explain clearly with diagrams

Apply evidence-based visual communication rules ([C4 model](https://c4model.com/), Daniel Moody's [*Physics of Notations*](https://ieeexplore.ieee.org/document/5353439), Miller's Law, and Paivio's Dual Coding Theory) to every diagram:

1. **Answer one question per diagram (maps, not blueprints).** Every diagram has one job — e.g. *"What changes before vs after?"* or *"How does approval flow?"*. State that question in the caption (`**DG-02 · Sequence · How a tag is validated and saved**`). Never dump unrelated concerns onto one canvas.
2. **Keep one level of abstraction per diagram.** Do not mix end-users, HTTP routes, SQLite columns, and helper functions in one view. Start broad (Before / After or Component), then zoom into Sequence, State, Class, or ER diagrams separately (progressive disclosure).
3. **Respect cognitive limits (7 ± 2 chunks).** Aim for **5–9 primary nodes** and treat **12 nodes** as a hard split threshold. Keep `subgraph` nesting to **at most 2 levels** — deeper nesting cramps labels in Mermaid.
4. **One shape = one meaning (semiotic clarity & graphic economy).** Reuse the same shape mapping across the entire plan:
   - rectangle `["..."]` = component, module, or task
   - diamond `{"..."}` = decision or branch
   - stadium `(["..."])` = use case or start/end
   - cylinder `[("...")]` = persistent store / database
   - subroutine `[["..."]]` = reference to another diagram (`ref DG-04`)
5. **Dual-code every box and arrow.** Pair visual structure with concrete, scannable text:
   - Nodes state **Name + Role or Tech** when helpful (e.g., `"StateStore<br/>(bun:sqlite)"`).
   - Arrows carry an **active verb + payload/trigger** (e.g., `"POST /tags"`, `"on timeout"`, `"reads via port"`). Leave an arrow unlabeled only when it is a plain sequential step.
6. **Use color for meaning, never decoration.** Limit semantic classes to ≤ 4 states (decisions: `chosen`, `recommended`, `rejected`, `superseded`; diffs: `added`, `changed`, `removed`). Always pair color with **border style** (solid vs dashed) and a **text badge** (`[Chosen]`, `[Recommended]`, `[Superseded v2]`) so colorblind readers and dark/light themes read it identically.
7. **Pick one reading direction.** Use `LR` (left-to-right) for pipelines, decisions, and before/after comparisons; use `TD` (top-to-bottom) for hierarchies, execution waves, and package layering.
8. **Integrate across diagrams with stable IDs.** Reuse exact IDs (`DG-NN`, `DEC-NN`, `T-NN`) and real code/package names across diagrams and tables so readers never mentally translate between views.
9. **Prose budget.** Overview ≤ 5 sentences. Every other section: one caption line per diagram plus at most 3 sentences explaining *why* (never narrating what the arrows already show). Use tables for lookups.

## 3. Mermaid hygiene & readability verification (mandatory)

1. **Standard Mermaid syntax only.** Prefer diagram types supported natively in GitHub and VS Code (`flowchart`, `sequenceDiagram`, `classDiagram`, `stateDiagram-v2`, `erDiagram`, `gantt`). Do not add global `%%{init: ...}%%` theme overrides so light and dark Markdown viewers stay readable.
2. **Avoid parser traps.**
   - Quote every label containing punctuation (`( ) : / ? ! [ ]`): `A["POST /tags (create)"]`, `A -->|"yes (valid)"| B`. Escape literal double quotes as `#quot;`.
   - Never use reserved keywords as node IDs (`end`, `loop`, `alt`, `opt`, `par`, `break`, `subgraph`, `class`, `default`). Use `done`, `finish`, or `endNode`.
   - For complex crossing edges in a flowchart, add `---` / `config: { layout: elk }` frontmatter *only* after checking whether splitting the diagram is cleaner.
3. **Run the self-contained verifier before the review gate** (and after every diagram edit):
   ```bash
   bun .agents/skills/dirijen-plan/scripts/check-diagrams.ts .artifact/<plan>.md
   ```
   The script lives independently inside `.agents/skills/dirijen-plan/scripts/` (its own `package.json` and `bun.lock`, auto-installed locally on first run — never add its packages to the repo workspace). It parses every ` ```mermaid ` block with official Mermaid, checks geometry and clipping heuristics, and writes **temporary** preview renders into the OS temp directory (never into `.artifact/`). Pass `--no-preview` for pure syntax/geometry validation.
4. **Visually recheck until readable (mandatory loop).** Open every temporary preview image printed by `check-diagrams.ts` and verify:
   - **Legible text at normal zoom:** nothing shrunk tiny by an overly wide or tall layout.
   - **Zero overlaps or clipping:** no label collides with arrows, borders, subgraph titles, or another node, and no text/axis wraps or cuts off.
   - **Clear visual flow:** reading direction is obvious at a glance; no tangled arrow spaghetti.
   - **Every `REVIEW` hint addressed:** resolve width, height, aspect ratio, node-count (> 12), or clipping warnings unless inspection proves the layout is genuinely clear.
   If *any* diagram is hard to read, refine the Mermaid source (shorten labels, flip `LR` ↔ `TD`, split into two diagrams, or reduce nesting), re-run `check-diagrams.ts`, and re-inspect until every diagram is clean and readable.

## 4. UML selection matrix

All 14 UML diagram types ([GeeksforGeeks UML introduction](https://www.geeksforgeeks.org/system-design/unified-modeling-language-uml-introduction/)) mapped to Dirijen triggers. Use every type whose trigger matches the change, and none that do not. Copy-ready Mermaid recipes live in [references/uml-mermaid-cookbook.md](references/uml-mermaid-cookbook.md).

| Family | Diagram | Mermaid type | Draw it when the plan… | Required? |
|---|---|---|---|---|
| Behavioral | **Activity** | `flowchart TD` | has execution waves, a multi-step algorithm, or branching logic | **Always** (execution waves) |
| Behavioral | **Use case** | `flowchart LR` | adds or changes what a user, agent, or plugin can do | When user-visible capability changes |
| Behavioral | **Sequence** | `sequenceDiagram` | adds or changes a request flow, hook pipeline, protocol message, or async turn | When ≥ 2 components exchange messages |
| Behavioral | **State machine** | `stateDiagram-v2` | touches an FSM, lifecycle, lease, queue, or anything with a `formal/*.tla.ts` model | When state transitions change |
| Behavioral | **Communication** | `flowchart LR` | needs to show *who links to whom* with numbered message order more than timing | Instead of sequence for wide, shallow fan-out |
| Behavioral | **Timing** | `gantt` | depends on timeouts, debounce, polling intervals, TTLs, or ordering windows | When a duration or deadline is part of correctness |
| Behavioral | **Interaction overview** | `flowchart TD` | strings several sequence diagrams together behind decisions | When ≥ 3 sequence diagrams exist |
| Structural | **Class** | `classDiagram` | adds or changes interfaces, ports, adapters, `Spec` + `Registry` types | When a type contract changes |
| Structural | **Object** | `classDiagram` | needs a concrete example instance (fixture, config, wire payload) | When an example clarifies a class diagram |
| Structural | **Component** | `flowchart LR` | changes package boundaries, ports/adapters wiring, or plugin slots | When dependencies between modules change |
| Structural | **Composite structure** | `flowchart LR` | changes the internal parts/ports of one component (e.g. a server's hook pipeline) | When internals of a single unit are rewired |
| Structural | **Package** | `flowchart TD` | moves files between packages or changes `@dirijen/*` import direction | When layering or workspace dependencies change |
| Structural | **Deployment** | `flowchart LR` | changes processes, runtimes, ports, files on disk, or CLI/server/browser topology | When runtime topology changes |
| Structural | **Profile** | `classDiagram` | introduces new stereotypes/vocabulary (plugin manifest kinds, new `Spec` families) | Rare; only for new extension vocabulary |
| Data (non-UML) | **ER** | `erDiagram` | changes a SQLite schema, migration, or persisted record shape | When persisted data shape changes |

**Always required in every plan:** one **Before / After** structural diagram (using `subgraph Before` and `subgraph After`), one **Activity** diagram for execution waves, and one **Decision** diagram per decision.

## 5. Decisions are diagrams

Every decision — open or settled — is a `DEC-NN` decision diagram plus one row in the **Decision log** table. No decision exists only in prose.

- Draw the question as a diamond `{"..."}`, each option as a node with its trade-off on the edge, and mark state with semantic classes (`chosen`, `recommended`, `rejected`, `superseded`) plus a text badge (`[Chosen]`, `[Recommended]`, `[Rejected]`, `[Superseded vN]`).
- Open decisions mark one option `recommended` and are listed in the review gate questions.
- When a decision changes, keep the old option as `superseded`, add the new choice, and write a changelog entry. Never silently rewrite history.

Template: [references/uml-mermaid-cookbook.md#decision-diagram](references/uml-mermaid-cookbook.md#decision-diagram).

## 6. Plan changelog (mandatory)

Every edit to a plan after its first write — scope change, review feedback, decision flip, deviation during execution, status sync — adds a changelog entry and bumps `version` in the frontmatter. Format follows [Keep a Changelog](https://keepachangelog.com/) types, newest first:

| Version | Time | Type | Change | Why | Affects |
|---|---|---|---|---|---|
| `v2` | 2026-12-25 15:10 | Changed | `DEC-01` → option A | Review: need server-side filter | `DEC-01`, `T-03`, `DG-02` |
| `v1` | 2026-12-25 14:30 | Added | Initial plan | — | all |

Types: `Added` · `Changed` · `Removed` · `Decided` · `Deviated` · `Synced`. Pure tracker status flips may be batched into one `Synced` entry per execution wave.

## 7. Agent-friendly structure

The plan is a contract for a fresh agent session with zero chat history:

- **YAML frontmatter** with `plan`, `version`, `status` (`draft` · `in-review` · `approved` · `executing` · `done`), `created`, `updated`, and `skills` (for example `[dirijen-execute, dirijen-frontend]`).
- **Fixed section order** (see the template) so agents can jump to headings without guessing.
- **Exact paths and commands.** Every task lists repo-relative files and a runnable verification command; acceptance criteria are binary (pass/fail), never "looks clean".
- **Only non-inferable context.** Do not restate what an agent can read from the code; record gotchas, boundaries, and intent.
- **Three-tier boundaries:** *Always* / *Ask first* / *Never* table instead of free-form non-goals.

Full skeleton: [references/plan-template.md](references/plan-template.md).

## 8. Trackability contract

Every deliverable appears in the **Master progress tracker**:

| Task ID | Wave | Deliverable | Files / targets | Status | Verify |
|---|---|---|---|---|---|
| `T-01` | 1 | Short imperative title | `path/to/file.ts` | `[ ] Pending` | `bun test ...` |

- Status tokens: `[ ] Pending` | `[~] In Progress` | `[x] Done` | `[-] Skipped (reason)`.
- Every `T-NN` appears as a node in the execution-wave activity diagram.
- Record verified baseline counts/commands accurately; never guess.

## 9. Hard review gate

After writing the plan, running `check-diagrams.ts`, and passing the visual readability recheck on every preview, **STOP**. Ask the human to review the plan and answer every open `DEC-NN` (offer the `recommended` option first). Do not modify repository source files until approved, unless the user explicitly requested "plan and execute in one go". Applying review feedback is a new changelog version (re-run `check-diagrams.ts` + readability recheck on any changed diagrams).

## 10. Sync-back protocol (during and after execution)

1. Load and follow **`dirijen-execute`** (and **`dirijen-frontend`** if any UI file is touched).
2. As each task finishes, update the plan immediately:
   - flip its tracker status (`[ ]` → `[~]` → `[x]` or `[-]`);
   - append exact verification output and deviations to the **Execution & sync log**;
   - if reality diverged from a diagram, update the Mermaid source, re-run `check-diagrams.ts` + visual readability recheck, and add a `Deviated` changelog entry.
3. Never report the plan complete while any `T-NN` is `[ ] Pending` or `[~] In Progress`; set `status: done` and add a final `Synced` entry.

## 11. Privacy rule

Follow `AGENTS.md §1`: use repo-relative paths and synthetic placeholders (`/workspace`, `/home/user/...`, `example.com`) in prose *and* in diagram labels. Never put local OS usernames, private emails, or secrets in plan documents.

## References

| Topic | Source | Used for |
|---|---|---|
| UML diagram catalogue | [GeeksforGeeks — UML introduction](https://www.geeksforgeeks.org/system-design/unified-modeling-language-uml-introduction/) | The 14 UML diagram types and their purpose |
| UML specification | [OMG UML 2.5.1](https://www.omg.org/spec/UML/2.5.1/About-UML) | Canonical notation when in doubt |
| Mermaid syntax | [Mermaid docs](https://mermaid.js.org/intro/) · [Flowchart](https://mermaid.js.org/syntax/flowchart.html) · [Sequence](https://mermaid.js.org/syntax/sequenceDiagram.html) · [Class](https://mermaid.js.org/syntax/classDiagram.html) · [State](https://mermaid.js.org/syntax/stateDiagram.html) · [ER](https://mermaid.js.org/syntax/entityRelationshipDiagram.html) · [Gantt](https://mermaid.js.org/syntax/gantt.html) | Syntax for every diagram and GitHub compatibility |
| Explaining with diagrams | [C4 model (Simon Brown)](https://c4model.com/) · [Visualizing Software Architecture](https://simonbrown.je/) | Maps-not-blueprints, abstraction levels, self-describing labels, progressive disclosure |
| Visual notation science | [Daniel Moody — *The "Physics" of Notations* (IEEE TSE, 2009)](https://ieeexplore.ieee.org/document/5353439) | Semiotic clarity, perceptual discriminability, semantic transparency, cognitive integration, dual coding, graphic economy, manageable complexity |
| Cognitive limits & dual coding | [Miller's Law (7 ± 2)](https://en.wikipedia.org/wiki/The_Magical_Number_Seven,_Plus_or_Minus_Two) · [Paivio's Dual Coding Theory](https://en.wikipedia.org/wiki/Dual-coding_theory) | Node-count ceilings, chunking, pairing shapes with concrete labels |
| Decision records | [ADR](https://adr.github.io/) · [MADR](https://adr.github.io/madr/) | Decision log fields and status lifecycle |
| Changelog format | [Keep a Changelog](https://keepachangelog.com/) | Changelog entry types and ordering |
| Agent-readable docs | [AGENTS.md](https://agents.md/) · [llms.txt](https://llmstxt.org/) · [Anthropic — context engineering](https://www.anthropic.com/engineering/effective-context-engineering-for-ai-agents) · [GitHub — spec-driven development](https://github.blog/ai-and-ml/generative-ai/spec-driven-development-with-ai-get-started-with-a-new-open-source-toolkit/) | Frontmatter, stable IDs, fixed sections, non-inferable context, binary acceptance |
| Human-scannable docs | [Diátaxis](https://diataxis.fr/) · [Microsoft — scannable content](https://learn.microsoft.com/en-us/style-guide/scannable-content/) | Progressive disclosure, short sections, tables |
| Local verification tool | [`mermaid`](https://www.npmjs.com/package/mermaid) · [`playwright-core`](https://www.npmjs.com/package/playwright-core) | Skill-local `scripts/check-diagrams.ts` (syntax parse + geometry/clipping check + temporary visual preview) |
