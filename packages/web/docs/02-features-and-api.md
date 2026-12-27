# 02 — Features & API (explicit mentions, custom recipes, extension seams)

This document covers the operator-facing plugin/recipe mention contract, the
HTTP endpoints backing it, and the extension seams for custom recipe editors
and run visualizers. For the full route inventory, see
[02 — Interface C](./02-interface-c.md); for the client design system, see
[04 — UI & design system](./04-ui-and-design-system.md).

## Explicit composer mentions

Plugins and coordination recipes are opt-in. Plain prose, recalled sessions,
and file/diff excerpts never grant plugin execution or preload a recipe.

| Mention | Effect | Scope |
|---|---|---|
| `@plugin:<id>` (or composer `+` → Plugin) | Grants the plugin's `agent:tools` for the prompt and emits `<dirijen_plugin_mentions>`. | Current turn by default; optional session pin via the mention chip. |
| `@recipe:<id>` (or composer `+` → Recipe) | Binds one coordination recipe to the session run and preloads `dirijen-recipe-<id>`. | One recipe per prompt; reuses a matching active run, rolls over closed/stale-idle runs, and returns `409 ACTIVE_RECIPE_RUN` when live workers or pending asks exist. |
| `@spawn:` / `@agent:` / plain `@` | Delegation targets and workspace files only; no recipe and no plugin grant. | — |

The composer compiles mentions into server-validated `references[]`. The
server is the sole authority for grants and recipe binding:

- `PluginExecutionGrantStore` maintains `activeTurn`, `queuedTurns`, and
  `sessionPins`. Queued mentions stay invisible to the active turn until their
  queued `prompt.submitted` event; grants roll back on prompt submission failure and are evicted
  across all sessions when a plugin is disabled or reloaded.
- Session-scoped MCP `plugin_guide({ plugin })` and `plugin_execute` fail
  closed with `PLUGIN_NOT_MENTIONED` or `PLUGIN_TOOL_NOT_AUTHORIZED` and a
  `nextStep` instructing the agent not to probe unmentioned plugins.
- MCP `tools/list` descriptions for `plugin_guide` and `plugin_execute` are
  permanently static and neutral (no active plugin ids, no `<dirijen_plugins>`
  block). Spawned child workers do not implicitly inherit parent grants.
- Spoofed `<dirijen_plugin_mentions>`, `<dirijen_recipe_mention>`, and
  `<dirijen_coordination_mentions>` blocks inside untrusted excerpts are
  neutralized before prompt assembly.

## Built-in and custom recipes

Built-in recipes are `council`, `workflow`, `pair-review`, and `map-reduce`;
`orchestrator` and `swarm` are removed. Custom recipes live in `user`
(`<stateDir>/recipes/<id>/`) and `workspace`
(`<cwd>/<STATE_DIR_NAME>/recipes/<id>/`) tiers with strict precedence
`builtin < plugin < user < workspace`. Built-in ids are reserved and read-only
(clone to a new slug to customize).

Each custom recipe folder contains `SKILL.md` (frontmatter + live
`{{placeholder}}` tokens), optional `recipe.json` sidecar (`kind`,
`schemaVersion`, `data`), and up to eight `references/*.md` files. Workspace
recipes are excluded from the Turn 1 `<dirijen_skills>` index, visibly badged
in the UI, and capped below `frontier` for `defaultMaxCostTier`.

At run start, `coord_runs.meta` pins `recipePhases`, `recipeInitialPhase`,
`recipeVersion`, `skillDigest`, and `viewerKind` so mid-run edits or deletes
never break an active run. MCP `agent_guide({ section: 'recipe' })` serves the
live available-recipes index over SEP-2640; Crew phase labels are generic
(`recipe.<name>.<event>` plus `data.phase` / `data.wave`).

## Settings → Recipes

The **Recipes** settings section (`coordinationRecipes`) provides tier filters,
clone/edit/delete, a visual phase editor with live `{{placeholder}}`
validation, and a compiled prompt-block preview. Attempting to edit a reserved
built-in id is rejected; saving a `400 INVALID_BODY` (>1 recipe),
`404 RECIPE_NOT_FOUND`, or `409 ACTIVE_RECIPE_RUN` surfaces actionable
guidance (including one-click *Close active run*) without killing live
workers.

## HTTP endpoints

All endpoints sit behind the auth/CSRF middleware in `wire.ts`.

| Endpoint | Contract |
|---|---|
| `GET /api/plugins/agent-tools` | Returns `{ plugins }` from the host `agent:tools` dispatcher with no `sessionId` (composer picker only; never exposes grants to MCP callers). `503 INVALID_STATE` when the dispatcher is unavailable. |
| `GET /api/coordination/recipes` | Lists recipes with optional `?cwd=` and `?scope=builtin\|plugin\|user\|workspace`; returns `{ recipes }`. |
| `GET /api/coordination/recipes/:id` | Returns `{ recipe }` including `phases`, `initialPhase`, `skillDigest`, `viewerKind`, `body`, and `references`; `404 RECIPE_NOT_FOUND` for unknown ids. |
| `PUT /api/coordination/recipes/:id` | Creates/updates a custom recipe in `?scope=user\|workspace` (default `user`) via `coord.beforeRecipeUpsert` / `coord.afterRecipeUpsert` hooks; enforces reserved ids, symlink/traversal rejection, placeholder allowlist, and size/count caps. |
| `DELETE /api/coordination/recipes/:id` | Removes a custom recipe in the requested scope via `coord.beforeRecipeRemove` / `coord.afterRecipeRemove` hooks. |
| `GET /api/coordination/runs/:sessionId/run` | Resolves the active recipe run first, else the latest, carrying pinned `meta` phases/digests/viewer kind. |

Additional hooks: `coord.beforeRecipeCompile` on prompt context compilation.
Custom recipes survive compaction because the live skill context is rebuilt
from `RecipeRegistry`, while in-flight runs keep their pinned run metadata.

## Extension seams

Plugins extend the recipe system without core edits:

- **Server:** `ctx.recipes.registerProvider(provider)`, `list()`, and `get()`
  in `@dirijen/web-sdk/server` bridge `RecipeProvider` implementations into
  `RecipeRegistry` (`plugin` tier).
- **Client:** `coordination.recipeEditor` (`RecipeEditorSpec`) renders a
  declarative editor inside Settings → Recipes for recipes matched by
  `supports(recipe)`; `coordination.recipeRunView` (`RecipeRunViewSpec`) renders
  a live run visualizer in the Crew / Agents panel for a given `viewerKind`.
  Both are capability-gated (`ui:contribute`) extension points and sit behind
  `<Overridable>` / `<Slot>` boundaries so core panes stay pluggable.
- **Persistence:** `recipe.json` carries a schema-versioned graph/document
  payload alongside `SKILL.md` so future Workflow Canvas or Council Graph
  builders can persist state without changing core routes.
