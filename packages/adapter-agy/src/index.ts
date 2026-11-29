/**
 * `@dirijen/adapter-agy` — wraps Antigravity (`agy`) for the Dirijen Protocol.
 *
 * `agy` is driven over ACP. That is this wrapper's choice, made with the
 * `@dirijen/acp` toolkit; core does not know ACP exists. Pass the adapter to
 * `createDirijen({ adapters: [createAgyAdapter()] })`, or load it from the CLI
 * with `--adapter @dirijen/adapter-agy`.
 */
import { defineAcpAdapter } from '@dirijen/acp';
import type { AgentAdapter, CoreCtx } from '@dirijen/core/adapter';
import { agySpec } from './agy.ts';

export { agySpec, questionFromUpdate } from './agy.ts';

/** The `agy` adapter. Pass a context to share the runtime's logging or fakes. */
export const createAgyAdapter = (deps: { ctx?: CoreCtx } = {}): AgentAdapter =>
  defineAcpAdapter(agySpec, deps);

export default createAgyAdapter();
