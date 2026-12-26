# Kanban Board (`kanban`)

Project-based global Kanban boards shared between humans and coding agents across all Dirijen sessions.

## What it does

- **Projects:** Each project has its own board (columns, tasks, revision counter, and `<KEY>-N` task IDs such as `WEB-1` or `KB-1`). The active project is the default target for agents when they omit `projectId`.
- **Global persistence:** Workspace state lives in `plugin_kv` under `scope = 'global'`, `key = 'projects'`. Legacy single-board data (`key = 'board'`) is migrated into the `default` (`KB`) project. Closing or deleting any session never deletes projects or tasks.
- **Two-way live sync:** Human edits via `/api/plugins/kanban/*` and agent tool calls via `plugin_execute` both emit `plugin.kv.updated` SSE events, updating open browser views without polling or reload.
- **Safe concurrent edits:** Every board mutation increments that project's `revision`. Pass `expectedRevision` from `board_get` (or the HTTP API) to fail safely with `VERSION_CONFLICT` when another actor edited the project first.
- **No privileged capabilities:** Declares only `ui:contribute`, `commands:register`, `storage:kv`, `wire:routes`, `events:publish`, and `agent:tools`.

## UI surfaces

| Surface | Access |
|---|---|
| Full Kanban page | `/kanban`, sidebar footer menu (**Kanban board**), command palette (**Open Kanban board**), or `mod+shift+k` |
| Right inspector panel | **Kanban** panel tab (compact vertically stacked view) |
| Project switcher & management | Project select + actions menu (**New project**, **Edit project**, **Delete project**) in both the page toolbar and panel header. Switching projects updates the active/default project for agents. |

Cards support desktop drag-and-drop and an accessible action menu (**Edit task**, **Move to → …**, **Archive/Restore**, **Delete**).

## Agent tools (`agent:tools`)

| Tool | Read-only | Purpose |
|---|---|---|
| `project_list` | Yes | List global projects (`id`, `name`, `key`, counts, revision, default flag) |
| `project_create` | No | Create a project with its own board (`name`, optional `key`, `description`, `setDefault`) |
| `project_update` | No | Rename, edit description, or mark a project default |
| `project_delete` | No | Delete a project and its tasks (cannot delete the last project) |
| `board_get` | Yes | Return a project's columns (counts/WIP flags), revision, and filtered tasks |
| `task_get` | Yes | Fetch one task by id (`KB-1`, `WEB-3`), auto-finding its project |
| `task_create` | No | Create a task in a project (`<KEY>-N`) |
| `task_update` | No | Edit title, description, priority, labels, assignee, or archived status |
| `task_move` | No | Move a task to another column or reorder within its column |
| `task_delete` | No | Permanently delete a task |
| `column_upsert` | No | Create, rename, reorder, or update tone/WIP limit of a column in a project |
| `column_delete` | No | Delete a column and migrate any existing tasks to `moveTasksTo` |

Omitting `projectId` targets the active/default project; task tools auto-resolve the owning project from `taskId` when possible.

## HTTP routes (`/api/plugins/kanban/*`)

- `GET /projects` — active project id, summaries, and full workspace state
- `POST /projects` — create project (`name`, optional `key`, `id`, `description`, `setDefault`)
- `PATCH /projects/:projectId` — rename, edit description, or `setDefault: true`
- `DELETE /projects/:projectId` — delete project (last remaining project rejected)
- `GET /board` — current (or `?projectId=`/key) project board view
- `POST /tasks`
- `PATCH /tasks/:id`
- `POST /tasks/:id/move`
- `DELETE /tasks/:id`
- `PUT /columns`
- `POST /columns/restore-defaults`
- `DELETE /columns/:id`

## Commands

```bash
bun run --cwd plugins/kanban typecheck
bun run --cwd plugins/kanban build
bun run --cwd plugins/kanban test
```
