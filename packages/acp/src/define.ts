/**
 * `defineAcpAdapter` — wrap a harness that speaks ACP (JSON-RPC 2.0 over stdio).
 *
 * ACP is a channel where a harness can **ask mid-turn**, which is what makes
 * attention real. The question vocabulary, the permission field paths and the
 * model handshake are all functions on the spec, so the transport holds zero
 * harness vocabulary.
 *
 * This builder lives OUTSIDE core on purpose: the Dirijen Protocol does not know
 * ACP exists. A wrapper that chooses ACP uses this; core only sees the
 * `AgentAdapter` it returns.
 */

import { assembleAdapter, capabilitiesFor, validateSpec } from '@dirijen/harness-kit';
import { createCtx } from '@dirijen/platform';
import type { AdapterCtx, AgentAdapter, AgentEvent, RunOptions } from '@dirijen/protocol/adapter';
import { modelsFromHandshakeSpec } from './models.ts';
import { openAcpSession } from './session.ts';
import type { AcpAdapterSpec } from './spec.ts';
import { configOptionsFromAcp } from './transport/protocol.ts';
import { type AcpHarnessOptions, runAcp } from './transport.ts';

/**
 * The capabilities an ACP harness has, starting from core's exec derivation.
 *
 * ACP delivers MCP servers (`session/new.mcpServers`), images (content blocks)
 * and commands (`available_commands_update`) natively, so no launch flag is
 * needed for them. Fork is claimed only when the spec names an extension method:
 * ACP v1 has no `session/fork`, and claiming it "by protocol" would be a lie.
 */
export function acpCapabilities(spec: AcpAdapterSpec): AgentAdapter['capabilities'] {
  const base = capabilitiesFor(
    {
      ...(spec.capabilities !== undefined ? { capabilities: spec.capabilities } : {}),
      ...(spec.login !== undefined ? { login: spec.login } : {}),
      ...(spec.permissions !== undefined ? { permissions: spec.permissions } : {}),
    },
    { selectModel: spec.models?.set !== undefined },
  );
  return {
    ...base,
    mcp: true,
    images: true,
    commands: true,
    fork: spec.fork !== undefined,
    compact: spec.compact !== undefined,
    // A mode map is deliverable in-band once the spec names the switch method,
    // or at launch via `modeLaunchArgs`.
    modes: base.modes || spec.modes !== undefined || spec.modeLaunchArgs !== undefined,
    // The transport delivers an effort level through the thought config
    // option (`session/set_config_option`) whenever the harness advertises
    // one, so the claim is the spec's to make: it knows whether its harness
    // offers adjustable thinking levels at all. A model that advertises
    // none simply has the level left unapplied, never a failed turn.
    effort: base.effort || spec.capabilities?.effort === true || (spec.effortLevels?.length ?? 0) > 0,
    // Same reasoning for generic config: the transport implements
    // `set_config_option` for every ACP harness, but the capability is
    // claimed only where the spec declares its harness advertises options.
    config: base.config === true || spec.capabilities?.config === true,
    cancel: spec.cancel !== false,
  };
}

/** What the transport needs from a spec, built once per adapter. */
function harnessFor(spec: AcpAdapterSpec, cancel: boolean, ctx: AdapterCtx): AcpHarnessOptions {
  const set = spec.models?.set;
  const timeouts = spec.timeouts;
  const transportLimits = spec.limits?.transport;
  return {
    argv: spec.argv,
    // Declared by the harness, so the transport never learns a vendor's shape.
    question: spec.attention?.question ? { map: spec.attention.question } : null,
    ...(spec.attention?.permission !== undefined ? { permissionFields: spec.attention.permission } : {}),
    // From the DERIVED capability, so the flag and the behaviour cannot drift apart.
    cancel,
    ...(timeouts?.setupMs !== undefined ? { setupTimeoutMs: timeouts.setupMs } : {}),
    ...(timeouts?.controlMs !== undefined ? { controlTimeoutMs: timeouts.controlMs } : {}),
    ...(timeouts?.cancelGraceMs !== undefined ? { cancelGraceMs: timeouts.cancelGraceMs } : {}),
    ...(timeouts?.taskPollMs !== undefined ? { taskPollMs: timeouts.taskPollMs } : {}),
    ...(timeouts?.compactTextMaxChars !== undefined
      ? { compactTextMaxChars: timeouts.compactTextMaxChars }
      : {}),
    ...(timeouts?.holds !== undefined ? { holds: timeouts.holds } : {}),
    ...(transportLimits?.killGraceMs !== undefined ? { killGraceMs: transportLimits.killGraceMs } : {}),
    ...(transportLimits?.lineCleanupTimeoutMs !== undefined
      ? { lineCleanupTimeoutMs: transportLimits.lineCleanupTimeoutMs }
      : {}),
    ...(spec.modes ? { modes: spec.modes } : {}),
    ...(spec.modeLaunchArgs ? { modeLaunchArgs: spec.modeLaunchArgs } : {}),
    ...(spec.fork ? { forkMethod: spec.fork } : {}),
    ...(spec.compact ? { compact: spec.compact } : {}),
    ...(spec.permissions ? { modeMap: spec.permissions.modes } : {}),
    ...(spec.markers ? { markers: spec.markers } : {}),
    ...(spec.markersFor ? { markersFor: spec.markersFor } : {}),
    ...(spec.taskLiveness ? { taskLiveness: spec.taskLiveness } : {}),
    // The spec's exclusions ride the mapper: an option the spec already
    // drives as the model or the mode must not reappear as generic config.
    mapConfigOptions: (source: unknown) =>
      configOptionsFromAcp(source, {
        excludeModel: spec.models?.session !== undefined || spec.models?.set !== undefined,
        excludeMode: spec.modes?.set !== undefined,
      }),
    ...(spec.subagents ? { subagents: spec.subagents } : {}),
    ...(spec.elicitations ? { elicitations: spec.elicitations } : {}),
    ...(spec.clientMeta ? { clientMeta: spec.clientMeta } : {}),
    ...(spec.tools ? { tools: spec.tools } : {}),
    models: {
      fromHandshake: (result) => modelsFromHandshakeSpec(spec.models?.session, result),
      ...(set
        ? {
            set: {
              method: set.method,
              params: (vars: { session: string; model: string }) => set.params(vars),
            },
          }
        : {}),
    },
    onStderr: (line) => ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
  };
}

export function defineAcpAdapter(spec: AcpAdapterSpec, deps: { ctx?: AdapterCtx } = {}): AgentAdapter {
  validateSpec(spec);
  const ctx = deps.ctx ?? createCtx();

  const capabilities = acpCapabilities(spec);
  const harness = harnessFor(spec, capabilities.cancel === true, ctx);

  return assembleAdapter(spec, {
    ctx,
    capabilities,
    defaultTier: 'T0',
    async *run(opts: RunOptions): AsyncIterable<AgentEvent> {
      yield* runAcp(ctx, { ...opts, ...harness });
    },
    // One agent process kept across turns: setup once, a prompt per turn, live switches.
    openSession: (launch) => openAcpSession(ctx, harness, spec.name, launch),
  });
}
