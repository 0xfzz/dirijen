# Built-in Dirijen App Skills

This directory is the canonical source for **built-in Dirijen app skills** — the skills Dirijen ships to end-user workspaces and harnesses so AI agents follow Dirijen's runtime conventions.

| Skill | Purpose |
|---|---|
| [`dirijen-agent`](dirijen-agent/SKILL.md) | Teaches agents to coordinate using `dirijen agent` primitives |
| [`dirijen-recall`](dirijen-recall/SKILL.md) | Teaches agents to search and inspect prior sessions on demand |

> **Do not put repository maintainer skills here.** Maintainer workflows (`dirijen-plan`, `dirijen-execute`, `dirijen-frontend`) live in `.agents/skills/` and are never bundled into `@dirijen/cli` or installed into user projects.

## Keeping bundled copies in sync

`@dirijen/cli` bundles copies of these skills under `packages/cli/src/skills/` so published installs never depend on a repository checkout. After editing any file under `skills/`:

```bash
bun run --cwd packages/cli skills:sync
bun scripts/check-skills-sync.ts
```

`bun run check` runs `scripts/check-skills-sync.ts` automatically and fails if:

- a skill listed in `SKILL_NAMES` (`packages/cli/src/cli/skills-resource.ts`) is missing or differs byte-for-byte between `skills/` and `packages/cli/src/skills/`;
- `skills/` contains an unregistered directory; or
- a built-in app skill appears under `.agents/skills/`, or a dev skill under `.agents/skills/` lacks valid YAML frontmatter.
