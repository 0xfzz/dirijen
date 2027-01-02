/**
 * Preloaded by `bun test` (see the `bunfig.toml` files). Radix UI decides once,
 * when first imported, whether there is a DOM, and our tests create theirs
 * later. A browser always has one, so let Radix see one while its helper loads.
 */
const host = globalThis as { window?: unknown };
if (host.window === undefined) {
  host.window = { document: { createElement: () => undefined } };
  await import('@radix-ui/utils/dom');
  delete host.window;
}
