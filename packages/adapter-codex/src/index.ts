/**
 * `@dirijen/adapter-codex` — wraps Codex for the Dirijen Protocol.
 *
 * Two wrappers, for two ways to drive Codex:
 *   - `createAdapter()` / `createCodexAppServer()` — `codex app-server`, one
 *     long-lived thread per session: steer, interrupt, compaction, rollback and
 *     native import. This is the package's default export.
 *   - `codexSpec` — `codex exec`, one process per turn. Kept as a named export for
 *     explicit one-shot callers; its event shapes are not fixture-verified.
 *
 * The default export used to be `codexSpec`, so a generic `--adapter
 * @dirijen/adapter-codex` silently loaded the DEGRADED one-shot wrapper. The BYOH
 * contract fixes that: `default` is always the full-featured adapter.
 */
import { type AdapterLaunchOptions, type AgentAdapter, withLaunchEnv } from '@dirijen/core/adapter';
import { APP_SERVER_ARGV, createCodexAppServer } from './app-server.ts';
import { codexSpec } from './codex.ts';

export {
  APP_SERVER_ARGV,
  approvalDraft,
  createCodexAppServer,
  decisionFor,
  eventsFromNotification,
} from './app-server.ts';
export { codexSpec };

/** BYOH factory: the long-lived app-server adapter, with the host's launch settings. */
export function createAdapter(options: AdapterLaunchOptions = {}): AgentAdapter {
  const binary = options.binary ?? APP_SERVER_ARGV[0] ?? 'codex';
  const argv = [binary, ...APP_SERVER_ARGV.slice(1), ...(options.extraArgs ?? [])];
  const adapter = createCodexAppServer({
    argv,
    ...(options.ctx ? { ctx: options.ctx } : {}),
  });
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
