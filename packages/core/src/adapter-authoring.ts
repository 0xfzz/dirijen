/**
 * `@dirijen/core/adapter` — the surface a WRAPPER imports.
 *
 * A wrapper translates one harness into the Dirijen Protocol. It lives in its own
 * package and imports this module for the protocol contract, `defineAdapter`,
 * typed errors, and the `CoreCtx` I/O interface. Protocol-specific wrapper
 * toolkits live outside core (`@dirijen/exec`, `@dirijen/acp`, …).
 */

export * from './contract/adapter.ts';
export * from './contract/attention.ts';
export * from './contract/commands.ts';
export * from './contract/events.ts';
export * from './contract/mcp.ts';
export * from './contract/message.ts';
export * from './contract/sql.ts';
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
  // behavior that makes them true, so nothing is advertised that does not work.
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

  const attention = { ...ATTENTION_DEFAULTS, ...definition.attention };
  if (!attention.structured && definition.onNoAnswer === undefined) {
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

export {
  type ByteStream,
  type Child,
  type CoreCtx,
  type CtxOptions,
  createCtx,
  type ProcessSignal,
  type SpawnOpts,
} from './core/ctx.ts';
export { AdapterInvalidError, DirijenError, type DirijenErrorCode, ModelError } from './core/errors.ts';
export {
  createBunSqliteDriver,
  createDefaultSqlDriver,
  createNodeSqliteDriver,
  openSqlDatabase,
} from './core/sqlite-driver.ts';
export { type CanonicalPermissionModeId, PERMISSION_MODE_IDS } from './data/permissions.ts';
