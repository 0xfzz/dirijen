# Built-in Dirijen App Skills

This directory is the canonical source for **built-in Dirijen app skills** — the skills Dirijen ships to end-user agents so they follow Dirijen's runtime conventions and dynamic workflow recipes.

| Skill | Purpose |
|---|---|
| [`dirijen-agent`](dirijen-agent/SKILL.md) | Teaches agents to coordinate using Dirijen's MCP `agent_*` tools and recipe skills |
| [`dirijen-participant`](dirijen-participant/SKILL.md) | The short version a spawned or attached agent gets: report, ask, read messages |
| [`dirijen-plugin`](dirijen-plugin/SKILL.md) | Teaches agents to discover and execute plugin tools within Mention or Auto grants |
| [`dirijen-openui`](dirijen-openui/SKILL.md) | Optional opt-in skill teaching agents to emit fenced `openui` UI blocks (hidden when disabled) |
| [`dirijen-recall`](dirijen-recall/SKILL.md) | Teaches agents to search and inspect prior sessions on demand with the VCC workflow |
| `dirijen-recipe-council` | Multi-round council recipe |
| `dirijen-recipe-workflow` | Workflow/DAG recipe |
| `dirijen-recipe-pair-review` | Pair-review recipe |
| `dirijen-recipe-map-reduce` | Map-reduce recipe |

Recipe skills use flat Agent Skills folders (`skills/dirijen-recipe-<name>/SKILL.md` + `references/*.md`) with `{{placeholder}}` tokens rendered at runtime from live run/role/tool-surface context. They are never copied into harness config or skill directories: sessions receive a compact `<dirijen_skills>` index on first prompt, full bodies on explicit `@recipe:<id>` mentions or bound run context, and MCP Skills resources/guide tools on demand. Custom recipes live in `user`/`workspace` tiers (`builtin < plugin < user < workspace`) and are discovered via `agent_guide({ section: 'recipe' })`; `workspace` recipes are excluded from the Turn 1 index.

> **Do not put repository maintainer skills here.** Maintainer workflows (`dirijen-plan`, `dirijen-execute`, `dirijen-frontend`) live in `.agents/skills/` and are never bundled into `@dirijen/cli` or `@dirijen/runtime`.

## Keeping bundled copies in sync

`@dirijen/runtime` bundles byte-identical recursive copies of these skills under `packages/runtime/src/skills/assets/` so published installs never depend on a repository checkout. After editing any file under `skills/`:

```bash
bun run --cwd packages/cli skills:sync
bun scripts/check-skills-sync.ts
```

`bun run check` runs `scripts/check-skills-sync.ts` automatically and fails if:

- a skill listed in `SKILL_NAMES` (`packages/runtime/src/skills/constants.ts`) is missing or differs byte-for-byte between `skills/` and `packages/runtime/src/skills/assets/` (including missing/stray `references/*.md`);
- `skills/` contains an unregistered directory or unsupported file;
- a built-in/recipe skill lacks valid YAML frontmatter whose `name` matches its folder name and has a non-empty `description`; or
- a built-in app skill appears under `.agents/skills/`, or a dev skill under `.agents/skills/` lacks valid YAML frontmatter.
