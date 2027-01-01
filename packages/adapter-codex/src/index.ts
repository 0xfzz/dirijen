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
import { withModelWindows } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  normalizeLaunchEnv,
  withLaunchEnv,
} from '@dirijen/protocol/adapter';
import { createCodexAppServer } from './app-server.ts';
import { readCodexModelWindows } from './codex-model-windows.ts';
import { codexDescriptor } from './descriptor.ts';

export {
  APP_SERVER_ARGV,
  approvalDraft,
  createCodexAppServer,
  decisionFor,
  eventsFromNotification,
} from './app-server.ts';
export { CODEX_PROBE_AUTH, codexSpec, parseCodexLoginStatus } from './codex.ts';
export { messagesFromCodexThread } from './codex-history.ts';

export interface CodexAdapterOptions extends AdapterLaunchOptions {
  /** Optional `CODEX_HOME` path to isolate Codex credentials, config, and threads. */
  codexHome?: string;
}

/** BYOH factory: the long-lived app-server adapter, with the host's launch settings. */
export function createAdapter(options: CodexAdapterOptions = {}): AgentAdapter {
  const binary = options.binary ?? codexDescriptor.binary;
  const argv = [binary, ...codexDescriptor.appServerArgs, ...(options.extraArgs ?? [])];
  const ctx = options.ctx ?? createCtx({ quiet: true });
  const adapter = withModelWindows(createCodexAppServer({ argv, ctx }), (env) =>
    readCodexModelWindows(ctx, env),
  );
  const baseEnv = normalizeLaunchEnv(options.env);
  const codexHome = options.codexHome?.trim();
  const env = codexHome ? { ...baseEnv, [codexDescriptor.configDir.envVar]: codexHome } : baseEnv;
  return withLaunchEnv(adapter, Object.keys(env).length > 0 ? env : undefined);
}

export default createAdapter();
