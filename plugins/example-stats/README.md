# Example Stats (`example-stats`)

A small reference workspace plugin that demonstrates the plugin SDK surfaces most plugins need
without a lot of code: a server module with a scoped DB migration and a core hook, a client
module with a Display IR translator, and a slot contribution.

This is a **sample/reference** plugin (`manifest` layer `user`, priority `100`), not a product
feature. Use it as a template for wiring `display:translate`, `ui:slots`, `hooks:core`, and
`db:own-tables` together.

## What it does

Manifest: [`dirijen.plugin.json`](./dirijen.plugin.json) — capabilities
`display:translate`, `ui:slots`, `hooks:core`, `db:own-tables`.

- **Server (`src/server.ts`):**
  - `onLoad(ctx)` runs a `ctx.scopedDb.migrate(1, …)` that creates the plugin-owned
    `example_stats` table through `scopedDb`.
  - `onStart(ctx)` registers a pass-through `session.beforePrompt` hook via
    `ctx.hooks.use(...)` (requires `hooks:core`).
  - `onStop` is a no-op; the host unmounts plugin hooks automatically.
- **Client (`src/client.tsx`):**
  - `activate(sdk)` registers a Display IR translator for the `plugin.example-stats` domain. A
    plugin payload like `{ value: 42 }` translates into a facts card with title **Example Stats**
    and a `value` row (missing value falls back to `0`).
  - Registers a `<Badge>Stats ready</Badge>` slot item in `composer.actions.right` (order `10`)
    that renders only when the slot context has `showStats === true`.
  - Returns a disposer that unregisters both contributions.

## Build & verify

From the repo root:

```bash
bun run --cwd plugins/example-stats typecheck
bun run --cwd plugins/example-stats build   # dist/server.js, dist/client.js, dist/styles.css
bun run --cwd plugins/example-stats test    # manifest/id + slot-context parity tests
bun run plugin:dev -- --root plugins/example-stats --watch
```

This package declares `build`, `typecheck`, and `test` scripts. `dist/` holds built artifacts
referenced by the manifest; rebuild after editing `src/`. The plugin id lives in
`src/shared.ts` (`PLUGIN_ID`) and slot payloads are decoded through the shared
`@dirijen/web-sdk` slot-context parser.

## Related docs

- [`plugins/README.md`](../README.md): workspace plugin index and common commands
- [`@dirijen/web-sdk` docs](../../packages/web-sdk/docs/00-index.md): manifest, capabilities,
  Display IR, server hooks, client SDK, and plugin bundling
- [`04 — Display IR & tooling`](../../packages/web-sdk/docs/04-display-ir-and-tooling.md)
- [`03 — Client SDK & UI kit`](../../packages/web-sdk/docs/03-client-sdk-and-ui.md)
