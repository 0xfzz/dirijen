/**
 * Guard clauses: the refusals a session makes BEFORE any process is spawned.
 *
 * Every function here is pure — an adapter value and a request go in, a typed
 * error or nothing comes out. No closure state, so each one is unit-testable
 * without a runtime.
 */

import type { AgentAdapter, EffortLevel } from '../../contract/adapter.ts';
import type { CreateSession, PromptOpts, Session } from '../../contract/api.ts';
import { DirijenError, InvalidStateError, ModelError } from '../errors.ts';
import { PROMPTABLE_STATES } from '../fsm.ts';

/**
 * The gating capabilities — each one is REFUSED somewhere in this module.
 *
 * `commands` and `login` are deliberately absent: they are descriptive. A
 * command catalogue is read (`sessions.commands()`), never requested, and login
 * is refused by the runtime where it is actually implemented. Listing them here
 * would imply a check that does not exist.
 */
export type GatingCapability = 'mcp' | 'images' | 'fork' | 'modes' | 'structuredOutput' | 'effort';

/**
 * Refuse work the adapter declared it cannot do.
 *
 * This is the other half of a gating capability being a promise: the flag says
 * no, and the call fails with a typed error instead of silently dropping the
 * value. Without this, `capabilities` is decoration that lies to a UI.
 */
export function requireCapability(adapter: AgentAdapter, flag: GatingCapability, feature: string): void {
  if (adapter.capabilities[flag] !== false) return;
  throw new DirijenError(
    'INVALID_STATE',
    `adapter '${adapter.id}' cannot ${feature}`,
    `Its capabilities.${flag} is false, so the value would be silently ignored.`,
  );
}

export type DeclaredCapability = 'compact' | 'rollback' | 'config' | 'shell' | 'tasks';

/**
 * A session operation that must be DECLARED, not merely unrefused: `compact` and
 * `rollback` are not implied by anything else, so an adapter that does not say
 * `true` has not promised them.
 */
export function requireDeclared(adapter: AgentAdapter, flag: DeclaredCapability, feature: string): void {
  if (adapter.capabilities[flag] === true) return;
  throw new DirijenError(
    'INVALID_STATE',
    `adapter '${adapter.id}' cannot ${feature}`,
    `capabilities.${flag} is not true for this harness.`,
  );
}

/** A model was requested on an adapter that has no way to apply it. */
export function assertSelectable(adapter: AgentAdapter, model: string): void {
  if (adapter.capabilities.selectModel !== false) return;
  throw new ModelError(
    'MODEL_UNSUPPORTED',
    `'${adapter.name}' declares no way to select a model, so '${model}' would be silently ignored`,
    'Declare how in its wrapper (a launch model flag, or an in-band switch), or omit the model.',
  );
}

/**
 * The mode ids this adapter can actually be put into.
 *
 * Prefers what the HARNESS reported (its own mode list, learned at session
 * setup) over the spec's declared map, because the agent's own list is the one
 * it will accept. Anything we never learned falls back to the declaration.
 */
export function knownModes(adapter: AgentAdapter, session?: Session): string[] {
  const learned = session?.availableModes.map((mode) => mode.id) ?? [];
  if (learned.length > 0) return learned;
  return adapter.permissionModes?.().map((mode) => mode.id) ?? [];
}

/** A mode the adapter does not offer is refused here, not at the next turn. */
export function assertKnownMode(adapter: AgentAdapter, mode: string, session?: Session): void {
  const known = knownModes(adapter, session);
  if (known.length === 0 || known.includes(mode)) return;
  throw new DirijenError(
    'INVALID_STATE',
    `'${mode}' is not a mode '${adapter.name}' offers`,
    `Known modes: ${known.join(', ')}.`,
  );
}

/**
 * The thinking/effort levels this session can actually be put into.
 *
 * Prefers what the HARNESS reported for the current model (learned from its
 * thought config option at session setup) over the adapter's statically
 * declared list, because levels are a per-model fact for most harnesses:
 * the learned list is the one the current model will accept. The declared
 * list is the fallback for harnesses whose levels are fixed (a launch flag).
 */
export function knownEfforts(adapter: AgentAdapter, session?: Session): EffortLevel[] {
  const learned = session?.availableEfforts ?? [];
  if (learned.length > 0) return learned;
  return adapter.effortLevels?.() ?? [];
}

/** An effort level neither list offers is refused here, not at the next turn. */
export function assertKnownEffort(adapter: AgentAdapter, effort: string, session?: Session): void {
  const known = knownEfforts(adapter, session).map((level) => level.id);
  if (known.length === 0 || known.includes(effort)) return;
  throw new DirijenError(
    'INVALID_STATE',
    `'${effort}' is not a thinking/effort level '${adapter.name}' offers${session ? ' for this model' : ''}`,
    `Known levels: ${known.join(', ')}.`,
  );
}

/**
 * Everything about a new session that is a launch-time fact, so a session that
 * cannot honour it never exists.
 */
export function assertLaunchable(adapter: AgentAdapter, init: CreateSession): void {
  if (init.model) assertSelectable(adapter, init.model);
  if (init.mcpServers && init.mcpServers.length > 0) {
    requireCapability(adapter, 'mcp', 'connect to MCP servers');
  }
  if (init.permissionMode !== undefined) {
    requireCapability(adapter, 'modes', 'switch autonomy mode');
    assertKnownMode(adapter, init.permissionMode);
  }
  if (init.effort !== undefined) {
    requireCapability(adapter, 'effort', 'take a thinking/effort level');
    // No session exists yet, so only the statically declared levels can be
    // checked; per-model levels are learned at setup and checked there.
    assertKnownEffort(adapter, init.effort);
  }
}

/**
 * Per-turn extras are refused before any state change, so a capability the
 * adapter lacks is a clean rejection rather than a turn that runs while quietly
 * dropping the schema, the files or the effort level.
 */
export function assertTurnOptions(adapter: AgentAdapter, opts: PromptOpts, session?: Session): void {
  if (opts.attachments && opts.attachments.length > 0) {
    requireCapability(adapter, 'images', 'accept attachments');
  }
  if (opts.outputSchema !== undefined) {
    requireCapability(adapter, 'structuredOutput', 'enforce an output schema');
  }
  if (opts.effort !== undefined) {
    requireCapability(adapter, 'effort', 'take an effort level');
    // A per-turn level is explicit, so it is checked against the levels the
    // current model is known to offer — the same refusal `setEffort` makes —
    // instead of reaching the harness to be rejected mid-turn. An unknown
    // catalogue (nothing learned or declared yet) stays permissive.
    assertKnownEffort(adapter, opts.effort, session);
  }
}

/**
 * Is a new prompt legal right now?
 *
 * `blocked` means a turn is waiting on a human. Prompting is only legal when
 * that turn is gone (a turn-ending ask left the question behind); otherwise the
 * turn is still in flight and the caller must interrupt.
 */
export function assertPromptable(session: Session, turnInFlight: boolean): void {
  if (!PROMPTABLE_STATES.includes(session.state)) {
    throw new InvalidStateError(
      session.state,
      'working (a turn is already in flight — interrupt it, or wait)',
    );
  }
  if (session.state === 'blocked' && turnInFlight) {
    throw new InvalidStateError(
      'blocked',
      'a turn is in flight and waiting on a question — answer it, or interrupt',
    );
  }
}
