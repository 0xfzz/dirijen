# AGENTS.md — Repository Engineering Guidelines

This file defines universal privacy, code-quality, dependency, and verification rules across the repository. For the package inventory and architecture overview, see [`README.md`](README.md).

---

## 1. Hygiene & Privacy (Strict)

- **Never commit local machine information.** Do not hardcode home directory paths (`/home/<user>`, `/Users/<user>`, `C:\Users\...`), OS usernames, personal emails, private workspace/project/tracker names, local hostnames or IPs, secrets, tokens, credentials, or local personal skill/plugin lists in source, docs, comments, tests, or fixtures.
- **Keep local runtime data gitignored.** Environment overrides, local state, caches, attachments, databases, and logs belong solely in gitignored paths (such as `.dirijen/`, `.ansambel/`, `.state/`, `.env`, `.env.*` excluding templates).
- **Use synthetic placeholders in tracked files.** Tests, docs, and captured fixtures must use neutral paths and identifiers (`/workspace`, `/tmp/...`, `/home/user/...`, `example.com`). Sanitize captured artifacts before committing.

---

## 2. Clean Code & Replaceable Architecture Principles

Write straightforward, swappable, maintainable code—never one-off, tightly coupled implementations that only happen to work:

- **Interface-First & Swappable Implementations (Ports & Adapters):** Depend on narrow, explicitly typed interfaces/ports (e.g., sliced API ports like `PaneApi`/`WorkspaceApi`, `KeyValueStorage`, `StateStore`, `FilePreviewAdapter`) rather than concrete implementations, globals (`window.localStorage`, `document`), or third-party SDK internals. Any library-specific UI engine, storage backend, viewer, or layout provider must sit behind an adapter boundary so it can be replaced cleanly while keeping the interface intact.
- **Declarative Registries Over Closed Conditionals:** Model variants (layout templates, file previewers, tool extractors, route modules) as data-driven registries (`Spec` + `Registry`) with a single uniform interpreter instead of multi-file `switch` / `if-else` trees or hardcoded JSX branches over closed string unions.
- **Plugin-First Extensibility (Open/Closed Surface):** Do not close off new features from the plugin system:
  - **Client UI:** Declare every screen region (panel, dialog, card, row, toolbar) with `defineSurface` (`bun run check:surfaces` enforces it), expose extension points via `<Slot>`, and route domain cards/previews through `<DisplayTarget>` (`DisplayAdapter`) and SDK registries so plugins can wrap, replace, or extend behavior without core edits.
  - **Server Routes & State:** Wire `ServerHookPipeline` (`hooks.run(...)`) into resource mutations/lifecycles, expose needed read-only queries on `PluginClientState` in `@dirijen/web-sdk`, and avoid closed request validation schemas when variants can be plugin-registered.
- **Small Focused Units & Low Coupling:** Keep components, services, and hooks single-purpose with shallow nesting. Extract state orchestration, debouncing, persistence sync, and viewport/gesture handling into focused hooks instead of bloated multi-concern components with 20+ props.
- **DRY & Abstraction Principle:** Avoid duplicating logic, drag/drop handlers, validation, or repeated expressions; extract one shared helper or hook.
- **KISS, YAGNI & Simplest Thing That Works:** Keep abstractions narrow and concrete rather than speculative, while ensuring boundaries remain cleanly replaceable.
- **Don't Make Me Think & Code for the Maintainer:** Prefer clear names, early returns, explicit error handling, and concise comments explaining *why* (not *what*).
- **Principle of Least Astonishment & Encapsulation:** Follow existing package contracts without hidden side effects, keep internal helpers private, and enforce strict inward dependency flow toward contracts/SDKs (`@dirijen/protocol`, `@dirijen/web-sdk`; the engine and OS/SQLite bindings live in `@dirijen/runtime`).

---

## 3. Built-in & Maintained Libraries First

Do **not** reinvent functionality from scratch when an existing standard or community library handles it cleanly:

- **Use runtime built-ins first (`bun:*` / `node:*`):** If a task can be solved with built-in APIs (`bun:sqlite`, `Bun.serve`, `Bun.build`, `node:fs/promises`, `node:path`) behind portable ports, use built-ins directly instead of adding extra dependencies, and keep zero-dependency packages strictly dependency-free.
- **Use established community libraries for complex capabilities:** Outside zero-dependency core modules, when a problem is too complex for built-ins alone, use a well-established, actively maintained, popular community library rather than building a bespoke implementation from scratch.

---

## 4. Verification

Run workspace formatting, lint, typecheck, and test checks before finishing changes:

```bash
bun run verify
```

Setup, the dev server, and what the git hooks and CI run are in [`CONTRIBUTING.md`](CONTRIBUTING.md#develop).

Formal verification models live under `packages/*/formal/*.tla.ts` and `plugins/*/formal/*.tla.ts`. After changing code, run `bun run formal:affected` (Node 26 required) and update any model that `bun run check` reports as stale; never accept a review you did not do or weaken a rule to pass. `bun run formal` runs every model. See [`FORMAL.md`](FORMAL.md).

Follow any package-level `AGENTS.md` and `README.md` instructions when working inside a specific workspace package.

### Skills separation

- **Built-in app skills (`skills/`):** Canonical end-user skills (`dirijen-agent`, `dirijen-participant`, `dirijen-plugin`, `dirijen-recall`) synced verbatim into `packages/runtime/src/skills/assets/` via `bun run --cwd packages/cli skills:sync`. See [`skills/README.md`](skills/README.md).
- **When to load:** before changing code, look at the files involved, then load `dirijen-execute`; also load `dirijen-frontend` for any `.tsx` or `.css` file.
- **Maintainer dev skills (`.agents/skills/`, linked from `.claude/skills/`):** Repository workflow skills only — never bundled into `@dirijen/cli`:
  - `dirijen-plan` — plans for features, UI/UX improvements, and bug fixes (`.artifact/YYYY-MM-DD-HHMM-name.md`): a one-screen review card, Mermaid diagrams or text wireframes, diagrammed decisions, readability verification, human review before execution, and a mandatory plan changelog.
  - `dirijen-execute` — 5-layer quality gate (static/smell, `tsc`, unit, `fast-check`, `tla-ts`) and commit/changeset rules.
  - `dirijen-frontend` — design system, `@dirijen/web-sdk/ui` primitives, 100% gallery coverage, motion/theme parity, extensibility, and client boundaries.

`scripts/check-skills-sync.ts` enforces this split and byte-identical runtime bundling during `bun run check`.

### Commits & per-package SemVer

- **Conventional Commits:** Every commit must follow `<type>(<scope>): <subject>` (enforced locally by `.githooks/commit-msg` and on pull requests in CI via `scripts/check-commit-msg.ts`). Scopes match `packages/*` / `plugins/*` directory names or curated cross-cutting scopes (`repo`, `ci`, `deps`, `docs`, `formal`, `skills`, `plugins`, `adapters`, `release`).
- **Independent package versioning (`@changesets/cli`):** Publishable `@dirijen/*` packages version independently; demo/internal packages stay in `.changeset/config.json#ignore`. Add a `.changeset/<slug>.md` file for user-facing changes (or run `bun run changeset`), preview with `bun run version:status`, and apply bumps/changelogs with `bun run version:packages`. Never hand-edit `package.json#version` or use bare `"*"` for internal `@dirijen/*` dependencies (`scripts/check-versions.ts` enforces `"workspace:^"`).
- **Wire versions stay separate:** `CONTRACT_VERSION` and `HOST_API_VERSION` track wire compatibility independently of package release SemVer.

## 5. Documentation

Every code directory (package, plugin, app) has a `README.md`; keep documentation scannable for
both humans and AI agents, and truthful against the current tree.

- **One canonical home per fact.** Root `README.md` is the human front door (what/why, quick
  start, navigation). `AGENTS.md` files are the agent-facing rules and boundaries. Package
  `README.md` files cover purpose, public surface, quick start, tests, and links. Deep reference
  lives in `docs/` behind an index; choose the right Diátaxis role (tutorial, how-to, reference,
  explanation) and link instead of duplicating.
- **Progressive disclosure.** Lead with a one-paragraph purpose and quick start; use sentence-case
  headings, short paragraphs, tables/bullets for lookups, and outbound links for depth. One
  primary job per page; no walls of stale prose.
- **Verify claims against source.** Commands, paths, scripts, APIs, and counts must match the
  current code. Update docs in the same change as behavior, and recheck relative links/anchors.
  Prefer wording that will not rot over exhaustive counters when a source pointer is clearer.
- **Examples stay synthetic.** Use neutral placeholders (`/workspace`, `/home/user/...`,
  `example.com`), never local machine paths, usernames, emails, private project names, or
  secrets.

External conventions this repository follows: [Diátaxis](https://diataxis.fr/), [AGENTS.md](https://agents.md/),
[llms.txt-style Markdown indexes](https://llmstxt.org/) (docs indexes here serve the same
progressive-disclosure purpose), and the [Google](https://developers.google.com/style) /
[Microsoft](https://learn.microsoft.com/en-us/style-guide/scannable-content/) developer style
guides.
