/**
 * Resolve host-owned `@dirijen/web-sdk` imports for plugin server modules.
 *
 * Plugin server bundles externalize `@dirijen/web-sdk/*` so every plugin shares
 * the host's single SDK instance (and its `HttpError`/registry identities).
 * Workspace plugins resolve that specifier through the repository's
 * `node_modules`, but a user-tier plugin installed under `~/.dirijen/plugins`
 * has no package tree to resolve against. Register an idempotent Bun runtime
 * resolver that points SDK specifiers at the host's own resolved modules before
 * any plugin server entry is dynamically imported.
 */
import { fileURLToPath } from 'node:url';
import { embeddedPackages } from '@dirijen/platform/embedded';

const HOST_SDK_SPECIFIER = /^@dirijen\/web-sdk(?:\/.*)?$/;

let registered = false;

export function registerHostSdkModuleResolver(): void {
  if (registered) return;
  registered = true;
  if (typeof Bun === 'undefined' || typeof Bun.plugin !== 'function') return;

  Bun.plugin({
    name: 'dirijen-web-sdk-resolver',
    setup(build) {
      // In a compiled program the SDK is built in: hand out that copy, so the
      // host and plugins loaded from disk share one `HttpError` and registry.
      for (const [specifier, load] of embeddedPackages()) {
        build.module(specifier, async () => ({ exports: await load(), loader: 'object' }));
      }
      build.onResolve({ filter: HOST_SDK_SPECIFIER }, (args) => {
        try {
          return { path: fileURLToPath(import.meta.resolve(args.path)) };
        } catch {
          // Not a host SDK subpath this host can resolve; fall through to normal resolution.
          return undefined;
        }
      });
    },
  });
}
