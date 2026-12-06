/**
 * `@dirijen/web-sdk/client` — the reusable browser runtime.
 *
 * Organized into four sub-layers:
 *   - `api/`     — segmented interface-C REST & SSE client ports
 *   - `runtime/` — HTTP transport, error formatting, storage, viewport & shell state
 *   - `plugins/` — browser plugin SDK context & extension registries (no React)
 *   - `hooks/`   — React hooks, exported from the stable `@dirijen/web-sdk/client/hooks`
 *                  barrel so this entrypoint remains React-component-free for
 *                  headless tests. React bindings live at
 *                  `@dirijen/web-sdk/client/plugins/react`.
 */
export * from './api/index.ts';
export * from './plugins/index.ts';
export * from './runtime/index.ts';
