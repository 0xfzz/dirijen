---
"@dirijen/protocol": patch
"@dirijen/web-sdk": minor
"@dirijen/runtime": minor
"@dirijen/coordination": minor
"@dirijen/platform": patch
"@dirijen/cli": minor
"@dirijen/web": minor
---

Require explicit `@plugin:<id>` and `@recipe:<id>` composer mentions (or the `+` menu) for plugin tool grants and coordination recipe runs, with turn-scoped grants by default and an optional session pin. Unmentioned `plugin_execute` and session-scoped `plugin_guide` calls now fail closed with `PLUGIN_NOT_MENTIONED` / `PLUGIN_TOOL_NOT_AUTHORIZED`, and MCP `tools/list` descriptions stay static and neutral without injecting active plugin ids or `<dirijen_plugins>`. Removes the `orchestrator` and `swarm` recipes (built-ins are `council`, `workflow`, `pair-review`, `map-reduce`), adds tier-aware custom recipes (`builtin < plugin < user < workspace`) with `SKILL.md` + optional `recipe.json`, Settings → Recipes, `/api/plugins/agent-tools` and `/api/coordination/recipes`, pinned `coord_runs.meta` phases/digests, and `ctx.recipes`, `coordination.recipeEditor`, `coordination.recipeRunView` extension seams.
