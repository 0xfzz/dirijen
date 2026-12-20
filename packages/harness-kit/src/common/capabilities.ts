/** Capabilities and attention, DERIVED from the spec field that makes each one possible. */
import type { AgentAdapter } from '@dirijen/protocol/adapter';
import type { AttentionSpec, LoginSpec } from '../spec.ts';

/** Structural slice of launch flags inspected when deriving adapter capabilities. */
export interface LaunchCapabilitiesInput {
  argv?: readonly string[];
  prompt?: unknown;
  mcpConfig?: unknown;
  attach?: unknown;
  fork?: unknown;
  permissionMode?: unknown;
  outputSchema?: unknown;
  effort?: unknown;
}

/**
 * The derived capability set.
 *
 * Gating flags are computed from the spec field that MAKES THEM POSSIBLE and are
 * applied LAST, so a spec cannot declare `mcp: true` while providing no way to
 * deliver an MCP server. Only the descriptive flag (`streaming`) and `resume`
 * may be overridden — they describe the transport, not an action, so there is
 * nothing to refuse and nothing to drift.
 *
 * This derives an EXEC spec's capabilities. A wrapper with its own protocol
 * starts from this and sets the gating flags its protocol delivers natively.
 */
export interface CapabilityInput {
  capabilities?: Partial<AgentAdapter['capabilities']>;
  launch?: LaunchCapabilitiesInput;
  commands?: unknown;
  listCommands?: unknown;
  login?: LoginSpec;
  /** The mode map. Its PRESENCE is what makes a mode switchable at all. */
  permissions?: { flag?: string; modes: Record<string, string> };
}

export function capabilitiesFor(
  spec: CapabilityInput,
  opts: { selectModel: boolean },
): AgentAdapter['capabilities'] {
  const launch = spec.launch;
  return {
    // Descriptive: what the transport is, not what it will do on request.
    streaming: true,
    resume: true,
    ...spec.capabilities,
    // Gating: derived, so "declared" and "implemented" cannot disagree.
    mcp: launch?.mcpConfig !== undefined,
    images: launch?.attach !== undefined,
    selectModel: opts.selectModel,
    commands: spec.commands !== undefined || spec.listCommands !== undefined,
    fork: launch?.fork !== undefined,
    // A mode is switchable when the spec MATCHES modes and has a way to send one:
    // a launch flag or a standalone `permissions.flag`. Keyed off the flag, not
    // the map: a map with no way to deliver it would make `setMode` refuse a mode
    // the spec appears to offer.
    modes: launch?.permissionMode !== undefined || spec.permissions?.flag !== undefined,
    // An exec harness is one process per turn with no cancel request to send.
    cancel: false,
    structuredOutput: launch?.outputSchema !== undefined,
    effort: launch?.effort !== undefined,
    login: spec.login !== undefined,
  };
}

export function attentionFor(attention: AttentionSpec | undefined): AgentAdapter['attention'] {
  const structured = attention?.structured === true;
  const kinds = attention?.kinds ?? ['permission'];
  const outcomes: AgentAdapter['attention']['outcomes'] = structured
    ? [
        'selected',
        ...(kinds.includes('question') ? (['answers'] as const) : []),
        ...(kinds.includes('form') ? (['submitted'] as const) : []),
        'approved',
        'rejected',
        'cancelled',
        'timed_out',
        'deferred',
      ]
    : [];
  return {
    structured,
    kinds,
    outcomes,
    persistence: attention?.persistence ?? 'none',
    policyBinding: attention?.policyBinding ?? false,
    policyIntercept: attention?.policyIntercept ?? structured,
  };
}
