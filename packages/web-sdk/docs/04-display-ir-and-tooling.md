# 04 — Display IR & tooling

## Unified Display IR (`@dirijen/web-sdk/display` + `ui/runtime`)

Plugins render rich, theme-consistent content across host surfaces without re-implementing layout, badges, collapsibles, or error containment by emitting declarative `DisplayUnit` trees from a `DisplayTranslator`.

- **Domains (`DisplayDomain`):** `'transcript.block'`, `'transcript.message'`, `'attention.request'`, `'file.preview'`, `'git.change'`, `'tool.change'`, `'sidebar.session'`, `'sidebar.workspace'`, `'inspector.section'`, `'settings.harness'`, `'settings.plugin'`, `'log.entry'`, `'coordination.participant'`, `'coordination.message'`, `'coordination.run'`, `'coordination.state'`, `'coordination.channel'`, `'coordination.workspace'`, and custom `'plugin.<name>'`.
- **Surfaces (`DisplaySurface`):** `'transcript'`, `'attention'`, `'inspector'`, `'sidebar'`, `'file-preview'`, `'modal'`, `'toast'`, `'status-bar'`, `'crew-stage'`, `'crew-dock'`.
- **Translator Chain (`DisplayAdapter`):** Translators filter by `domains`, `kinds`, `surfaces`, and optional `match(input)`, sort by `priority` descending then `id` ascending (`orderTranslators`), and receive `(input, next, sdk)`. Calling `next(modified?)` delegates down the chain (default priority `0` belongs to built-in host translators). Inside `SessionPane`, `@dirijen/web`'s `DisplaySessionProvider` enriches `input.context.session` when omitted. Any throwing translator or `match` predicate is reported to the adapter/runtime error hook (with `pluginId` when known) and falls through to the next link so rendering degrades safely.
- **`DisplayUnit` & `DisplayNode`:**
  - Envelope: `title`, `subtitle`, `tone` (`'neutral' | 'info' | 'success' | 'warning' | 'danger'`), `collapsible`, `badge`, `body`, `actions` (invoking `onSelect(ctx)`), `meta`.
  - Nodes: built-in `'text'`, `'markdown'`, `'code'`, `'diff'`, `'facts'`, `'table'`, `'status'`, `'card'`, `'group'`, `'media'` (`image | audio | video | pdf`), and `'custom'` escape hatch `(ctx: DisplayRenderContext) => ReactNode`. `DisplayNodeTypeMap` is declaration-augmentable and `DisplayNodeRendererRegistry` (`createDisplayNodeRendererRegistry`) registers/overrides renderers keyed by node type, including plugin-defined `plugin.*` surfaces; registrations report errors with `pluginId`.
- **Renderer (`DisplayRenderer`):** Renders any `DisplayUnit` with `{ enhancers, nodeRenderers, onError }` props (falling back to the owning runtime context). Per-renderer/per-runtime enhancer isolation is preserved; node renderers resolve through the registry (built-ins included), and translator/node/action errors report through `onError`/`reportError` while wrapping `'custom'`/enhancer paths in `<PluginErrorBoundary>`.

## Authoring & Build Tooling (`@dirijen/web-sdk/dev`)

### Scaffolding (`scripts/create-plugin.mjs`)

From the repository root:

```bash
bun run plugin:create -- <plugin-id>
```

Scaffolds a starter TSX/TS plugin in `plugins/<plugin-id>/` (or `--dir <path>`) from `packages/web-sdk/template/` (`package.json`, `tsconfig.json`, `components.json`, `.oxlintrc.json`, `build.mjs`, `src/{server.ts,client.tsx,shared.ts,styles.css}`). The plugin `id` is slugified/validated for the package name; existing files are never overwritten (write-if-absent); template configs use package-relative paths instead of monorepo-relative `../../packages` references; dependency ranges come from workspace manifests. The generated `dirijen.apiVersion` range and `dirijen.id`/package name are derived from raw display names and the shared `CONTRACT_VERSION` (`HOST_API_VERSION`/`DEFAULT_PLUGIN_API_RANGE`), so scaffolds stay in sync with the host without manual edits. The scaffold validates its output through the shared manifest reader. A plugin's CSS build also scans every dependency that declares `"dirijenStyleSource": "<dir>"` in its own `package.json` (`src/dev/style-sources.ts`; the path must stay inside that package), so shared UI libraries need no host stylesheet entry. Run it with `--dir` outside this repository and the generated `package.json` links the SDK folder of the host that ran the scaffold (`"@dirijen/web-sdk": "link:<that folder>"`, since the package is not published) and marks the SDK peer optional, because the host supplies the SDK to every plugin at runtime; inside the repository it keeps the workspace version range. Installing, building and typechecking such a folder all pass (the scaffold's own `build` and `typecheck` scripts). The starter server hook uses scoped KV (`ctx.scopedDb.get`/`set`) and requests only non-privileged capabilities (`display:translate`, `ui:slots`, `storage:kv`).

`bun run adapter:create "My Harness" [--dir <path>]` derives `contractVersion` from `CONTRACT_VERSION`, peer dependency ranges/engine fields from workspace package manifests, writes its tsconfig from `packages/web-sdk/scripts/templates/adapter-tsconfig.json`, and writes only absent files (write-if-absent). Both dev scripts (`dev-plugin.mjs`, `dev-adapter.mjs`) and `watchPlugin` resolve manifests through the shared reader: plugins accept `dirijen.plugin.json` or `package.json#dirijen`, and harnesses accept `dirijen.adapter.json`, `package.json#dirijenAdapter`, or an adapter-shaped `package.json#dirijen`.

### Bundler (`buildPlugin(options?)`) & Live Watch (`watchPlugin` / `plugin:dev`)

Uses `Bun.build` (behind `BundlerPort`) to compile plugin server and browser artifacts cleanly:

1. **Server bundle** (`src/server.ts` &rarr; `dist/server.js`): Optional when the plugin has no server entrypoint; ESM targeting Bun with host packages externalized.
2. **Client bundle** (`src/client.tsx` &rarr; `dist/client.js`): Bundles plugin client code as browser ESM while rewriting bare React imports, `@phosphor-icons/react/lib/context`, and every browser-safe subpath declared in `@dirijen/web-sdk`'s `package.json` `exports` map (all subpaths except `./server` and `./dev`) to read from `globalThis.__DIRIJEN_HOST__.resolve(...)` via the bundler's host-module shim (`src/dev/bundler.ts`) — keeping the strict CSP (`script-src 'self'`) intact without browser import maps or duplicate React copies.
3. **Standalone Tailwind CSS & layer wrapping (`dist/styles.css`)**: Compiles Tailwind v4 utility classes used across plugin `.ts`/`.tsx` files against `@dirijen/web-sdk/styles/plugin-tokens.css` (plus any custom `src/styles.css`), emitting `@layer dirijen-plugins { ... }` into `dist/styles.css` even when the plugin has no `src/styles.css` of its own.
4. **Live watch (`bun run plugin:dev -- --root plugins/<plugin-id> --watch [--server http://127.0.0.1:8788]`):** Runs `watchPlugin(...)` via `scripts/dev-plugin.mjs` to rebuild on file changes and optionally `POST /api/plugins/:id/reload` on a running `@dirijen/web` dev server, triggering live hot-swap over SSE without reloading `@dirijen/web`.

### UI Linter (`lintPluginUi(root)`)

Uses the TypeScript 7.1 modular AST API (`typescript/sync` to create one disposable `API` instance per lint run, `typescript/ast`, and `typescript/ast/is`) to check every `.ts`/`.tsx` file under the plugin root (falling back to the regex rules when `typescript` is unavailable):

- Forbids non-Phosphor icon imports (`lucide-react`, `@heroicons/react`, `react-icons`, `@radix-ui/react-icons`), raw HTML controls (`button`, `input`, `select`, `option`, `textarea`, `label`, `dialog`, `details`, `summary`, `hr`), raw `<div role="alert">`, raw `<svg>` UI icons (non-icon custom artwork explicitly tagged with `data-slot="custom-graphic"` is allowed), and hardcoded hex/`rgb()` color literals in styling props / `cn()` arguments (never flagging prose strings, URLs, or documentation literals).
- Enforces `cn()` usage and `data-slot="..."` on plugin primitives.
