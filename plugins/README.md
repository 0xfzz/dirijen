# Workspace plugins

First-party Dirijen Web plugins live here as Bun workspaces (`plugins/*` in the root
`package.json`). Each plugin is a self-contained package with a `dirijen.plugin.json` manifest
and, when applicable, a `README.md` covering behavior, settings, and verification.

| Plugin | README | What it does |
|---|---|---|
| `aquarium` | [`aquarium/README.md`](./aquarium/README.md) | Miniature interactive aquarium in the composer backdrop (`composer.backdrop` slot), with feeding and shared state. |
| `example-stats` | [`example-stats/README.md`](./example-stats/README.md) | Reference plugin showing scoped DB migration, a core hook, a Display IR translator, and a slot badge. |
| `kanban` | [`kanban/README.md`](./kanban/README.md) | Project-based global Kanban boards shared between humans (`/kanban` + inspector panel) and agents (`agent:tools`), synced live via SSE. |
| `pickaxe-hammer` | [`pickaxe-hammer/README.md`](./pickaxe-hammer/README.md) | Animated pickaxe/cracks overlay on running sessions or sidebar rows until turns finish. |
| `pull-request` | [`pull-request/README.md`](./pull-request/README.md) | Opens a GitHub pull request for a session branch through `gh` after you confirm it, and shows its checks. |
| `quick-prompt` | [`quick-prompt/README.md`](./quick-prompt/README.md) | Customizable quick-prompt chips above the composer with scoped storage and prefill/send actions. |
| `virtual-android` | [`virtual-android/README.md`](./virtual-android/README.md) | Host-local Android mirror via `adb` + scrcpy server protocol, with device controls and annotated screenshot attachments. |
| `virtual-browser` | [`virtual-browser/README.md`](./virtual-browser/README.md) | Headless-Chromium browser on the Dirijen host, streamed to `/browser` and an inspector panel, with annotations. |

Adding a plugin here touches nothing outside `plugins/<id>/`: packages named `@dirijen-plugins/*` are matched by one glob in `.changeset/config.json#ignore`, so they never need a per-plugin changeset entry.

## Common commands

Run from the repo root (or use `--cwd plugins/<id>` for single-plugin operations):

```bash
bun run plugin:create -- <id>                 # scaffold a new plugin from packages/web-sdk/template
bun run plugin:dev -- --root plugins/<id> --watch
                                              # rebuild on change + hot-reload a running host
                                              # optional: --server http://127.0.0.1:8788
bun run --cwd plugins/<id> typecheck
bun run --cwd plugins/<id> build              # dist/server.js, dist/client.js, dist/styles.css
bun run --cwd plugins/<id> test               # where the plugin defines test files
```

Plugin manifest fields, lifecycle, capabilities, scoped storage, and extension points are
documented in [`@dirijen/web-sdk`](../packages/web-sdk/README.md) and its
[docs index](../packages/web-sdk/docs/00-index.md). The host discovers workspace plugins under `plugins/` and
`.ansambel/plugins/`, `--plugin` roots, and global user plugins under `~/.dirijen/plugins`, and the
`/plugins` manager page in [`@dirijen/web`](../packages/web/README.md) handles install,
settings, enable/disable, and live reload.

Plugins outside the host bundle and `~/.dirijen` (including `.ansambel/plugins/` and `--plugin`
roots) load only after you approve them by starting the server once with `--trust-local-code`;
changing their files requires approving again.
