/**
 * `@dirijen/adapter-agy` — wraps Antigravity (`agy`) for the Dirijen Protocol.
 *
 * `agy` is driven over ACP. That is this wrapper's choice, made with the
 * `@dirijen/acp` toolkit; core does not know ACP exists. Pass the adapter to
 * `createDirijen({ adapters: [createAgyAdapter()] })`, or load it from the CLI
 * with `--adapter @dirijen/adapter-agy`.
 *
 * `createAdapter(options)` is the BYOH entry point every adapter package
 * implements: it accepts the neutral launch settings a host exposes (executable
 * path, extra argv, env) and returns a ready `AgentAdapter`.
 */
import { type AcpAdapterSpec, defineAcpAdapter } from '@dirijen/acp';
import {
  type AdapterLaunchOptions,
  type AgentAdapter,
  type CoreCtx,
  withLaunchEnv,
} from '@dirijen/core/adapter';
import { agySpec } from './agy.ts';
import { listAgyConversations } from './agy-sessions.ts';

export { agySpec, questionFromUpdate } from './agy.ts';

/** The `agy` adapter. Pass a context to share the runtime's logging or fakes. */
export const createAgyAdapter = (deps: { ctx?: CoreCtx } = {}): AgentAdapter =>
  defineAcpAdapter(agySpec, deps);

/** The spec with the caller's launch settings folded in. */
function agySpecFor(options: AdapterLaunchOptions): AcpAdapterSpec {
  const binary = options.binary ?? agySpec.argv[0] ?? 'agy';
  const extra = options.extraArgs ?? [];
  if (binary === agySpec.argv[0] && extra.length === 0) return agySpec;
  return {
    ...agySpec,
    argv: [binary, ...agySpec.argv.slice(1), ...extra],
    probe: { ...agySpec.probe, binary },
    ...(options.binary ? { nativeSessions: (opts) => listAgyConversations({ ...opts, binary }) } : {}),
  };
}

/** BYOH factory: one adapter, configured by the host's launch settings. */
export function createAdapter(options: AdapterLaunchOptions = {}): AgentAdapter {
  const adapter = defineAcpAdapter(agySpecFor(options), options.ctx ? { ctx: options.ctx } : {});
  return withLaunchEnv(adapter, options.env);
}

export default createAdapter();
