/**
 * `@dirijen/core/adapter` — the surface a WRAPPER imports.
 *
 * A wrapper translates one harness into the Dirijen Protocol. It lives in its own
 * package and imports only this module, so it cannot depend on anything another
 * wrapper could not:
 *
 * ```ts
 * // my-wrapper/index.ts  — a separate package
 * import { defineAdapter, CONTRACT_VERSION } from '@dirijen/core/adapter';
 * import type { AgentAdapter, RunOptions, AgentEvent } from '@dirijen/core/adapter';
 *
 * export default defineAdapter({
 *   id: 'mine',
 *   name: 'Mine',
 *   tier: 'T2',
 *   async *run(opts) { … },
 * });
 * ```
 *
 * Two halves:
 *   - the **contract** (types, the version, `defineAdapter`) — what every
 *     wrapper must satisfy;
 *   - a **toolkit** of harness-neutral building blocks (the exec spec builder,
 *     fixture replay, a process/fs context, nested reads, typed errors). Using it
 *     is optional; nothing in it knows any harness or any vendor protocol.
 */

export * from './contract/adapter.ts';
export * from './contract/adapter-spec.ts';
export * from './contract/attention.ts';
export * from './contract/commands.ts';
export * from './contract/events.ts';
export * from './contract/message.ts';
export * from './contract/state.ts';
export * from './contract/version.ts';

import type { AgentAdapter, Capabilities } from './contract/adapter.ts';
import type { AttentionCapabilities } from './contract/attention.ts';
import { CONTRACT_VERSION } from './contract/version.ts';

/** Defaults an adapter may omit. Everything required is required. */
export interface AdapterDefinition
  extends Omit<AgentAdapter, 'contract' | 'capabilities' | 'attention' | 'tier'> {
  /** Defaults to `T2`: a hand-written adapter is by definition not a manifest. */
  tier?: AgentAdapter['tier'];
  /** Defaults to a streaming, non-MCP adapter. */
  capabilities?: Partial<Capabilities>;
  /** Defaults to "cannot ask", which is the safe direction to fail. */
  attention?: Partial<AttentionCapabilities>;
}

const CAPABILITY_DEFAULTS: Capabilities = {
  streaming: true,
  resume: false,
  mcp: false,
  images: false,
  // Absent-by-default gating flags: an adapter author opts IN by declaring the
  // spec field that makes them true, so nothing is advertised that does not work.
  commands: false,
  fork: false,
  modes: false,
  cancel: false,
  structuredOutput: false,
  effort: false,
  login: false,
};

const ATTENTION_DEFAULTS: AttentionCapabilities = {
  structured: false,
  kinds: [],
  outcomes: [],
  persistence: 'none',
  policyBinding: false,
  policyIntercept: false,
};

/**
 * Declare an adapter.
 *
 * A thin, typed constructor: it stamps the contract version and fills the
 * capability/attention defaults so an adapter author writes only what makes their
 * harness different. Errors here are authoring mistakes, and are worth failing
 * loudly at import time rather than at the first turn.
 */
export function defineAdapter(definition: AdapterDefinition): AgentAdapter {
  if (!definition.id || !/^[a-z0-9][a-z0-9-]*$/.test(definition.id)) {
    throw new Error(
      `defineAdapter: 'id' must be a lowercase slug (got ${JSON.stringify(definition.id)}) — ` +
        'it is the binary name, lowercased (e.g. "mytool", not "MyTool CLI")',
    );
  }
  if (typeof definition.run !== 'function') {
    throw new Error(`defineAdapter(${definition.id}): 'run' is required`);
  }
  if (typeof definition.probe !== 'function') {
    throw new Error(`defineAdapter(${definition.id}): 'probe' is required`);
  }
  if (typeof definition.resumeArgv !== 'function') {
    throw new Error(`defineAdapter(${definition.id}): 'resumeArgv' is required`);
  }

  const attention = { ...ATTENTION_DEFAULTS, ...definition.attention };
  // An adapter that cannot ask must say what happens instead, or a structured
  // caller would wait forever (ch. 9 §9.3).
  if (!attention.structured && definition.onNoAnswer === undefined) {
    // Not fatal: the session may still pass an answer, and it will. But a
    // structured:false adapter with no default is a foot-gun worth naming.
    attention.outcomes = [];
  }

  return {
    ...definition,
    contract: CONTRACT_VERSION,
    tier: definition.tier ?? 'T2',
    capabilities: { ...CAPABILITY_DEFAULTS, ...definition.capabilities },
    attention,
    auth: definition.auth,
  };
}

// --- the toolkit: harness-neutral building blocks for wrapper authors --------

export { pageNewestFirst } from './adapters/common/history-page.ts';
export {
  attachmentPaths,
  attentionFor,
  buildLaunch,
  type CapabilityInput,
  capabilitiesFor,
  checkResumeArgv,
  checkRules,
  compileRules,
  type Launch,
  loginWith,
  mcpServerConfig,
  modelsWith,
  probeWith,
  pushArg,
  stageJsonFile,
  validateSpec,
} from './adapters/common.ts';
export { type BuilderDeps, defineExecAdapter } from './adapters/exec.ts';
export { REPLAY_ATTENTION, replayMapLine } from './adapters/replay.ts';
export { type Child, type CoreCtx, type CtxOptions, createCtx, type SpawnOpts } from './core/ctx.ts';
export { AdapterInvalidError, DirijenError, type DirijenErrorCode, ModelError } from './core/errors.ts';
export { get, num, obj, str } from './data/get.ts';
export { uniqueModels } from './data/models-spec.ts';
export { CANONICAL_PERMISSION_MODES, permissionModesFrom } from './data/permissions.ts';
export { type ExecOptions, runExec } from './transport/exec.ts';
