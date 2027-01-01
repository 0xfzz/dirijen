/**
 * Shared `AgentAdapter` assembly for spec-driven transport builders.
 *
 * Exec and ACP builders differ only in how they derive capabilities and wire
 * `run`/`openSession`; every neutral field and optional spec hook is mapped
 * once here so a new adapter surface cannot be added to one builder and missed
 * by the other.
 */
import type { AdapterCtx, AgentAdapter } from '@dirijen/protocol/adapter';
import { CONTRACT_VERSION } from '@dirijen/protocol/adapter';
import { permissionModesFrom } from '../data/permissions.ts';
import type { BaseSpec } from '../spec.ts';
import { reconcileToolHistoryBlock } from '../tools/mappers.ts';
import { attentionFor } from './capabilities.ts';
import { loginWith, modelsWith, probeWith } from './probe.ts';

export interface AssembleAdapterOptions {
  readonly ctx: AdapterCtx;
  /** Transport-derived capability set. */
  readonly capabilities: AgentAdapter['capabilities'];
  /** Tier used when the spec does not declare one (exec defaults T1, ACP T0). */
  readonly defaultTier: NonNullable<AgentAdapter['tier']>;
  readonly run: AgentAdapter['run'];
  readonly openSession?: AgentAdapter['openSession'];
}

/**
 * Map a `BaseSpec` plus transport wiring onto a complete `AgentAdapter`.
 *
 * Optional spec hooks are spread once, only when declared, so a caller cannot
 * silently expose a method the spec never provided.
 */
export function assembleAdapter(spec: BaseSpec, opts: AssembleAdapterOptions): AgentAdapter {
  const { ctx, capabilities, defaultTier, run, openSession } = opts;
  const models = modelsWith(ctx, spec.probe, spec.models, spec.limits);
  const login = spec.login ? loginWith(ctx, spec.login, undefined, undefined, spec.limits) : undefined;

  const tools = spec.tools;
  return {
    contract: CONTRACT_VERSION,
    id: spec.id,
    name: spec.name,
    ...(spec.description ? { description: spec.description } : {}),
    ...(spec.homepage !== undefined ? { homepage: spec.homepage } : {}),
    tier: spec.tier ?? defaultTier,
    capabilities,
    auth: spec.auth,
    attention: attentionFor(spec.attention),
    ...(spec.usageProfile !== undefined ? { usageProfile: spec.usageProfile } : {}),
    ...(spec.attention?.onNoAnswer !== undefined ? { onNoAnswer: spec.attention.onNoAnswer } : {}),
    permissionModes: () => permissionModesFrom(spec.permissions?.modes),
    effortLevels: () => spec.effortLevels ?? [],
    probe: probeWith(ctx, spec.probe, spec.auth, spec.limits),
    ...(models ? { models } : {}),
    ...(login !== undefined ? { login } : {}),
    run,
    ...(openSession !== undefined ? { openSession } : {}),
    ...(spec.nativeHistory ? { readNativeHistory: spec.nativeHistory } : {}),
    ...(tools ? { normalizeToolBlock: (block) => reconcileToolHistoryBlock(block, tools) } : {}),
    ...(spec.nativeSessions ? { listNativeSessions: spec.nativeSessions } : {}),
    ...(spec.mcpServers ? { listMcpServers: spec.mcpServers } : {}),
    ...(spec.listCommands ? { listCommands: spec.listCommands } : {}),
    ...(spec.inspectIntegrations ? { inspectIntegrations: spec.inspectIntegrations } : {}),
    ...(spec.installIntegration ? { installIntegration: spec.installIntegration } : {}),
  };
}
