/**
 * ACP session setup: everything between `initialize` and the first prompt.
 *
 * The order is fixed by the protocol — `initialize`, then ONE lifecycle call
 * (fork, resume, load or new), then optional model and mode switches. Each step
 * is a small function, so the sequence reads top to bottom in `establishSession`
 * and each rule is refused in one place.
 */

import { classifyResumeError } from '@dirijen/adapter-utils';
import type {
  AgentEvent,
  ConfigOption,
  McpServerSpec,
  PermissionMode,
  RunOptions,
} from '@dirijen/protocol/adapter';
import { DirijenError, ModelError } from '@dirijen/protocol/adapter';
import { Cause, Effect, Exit, Option } from 'effect';
import {
  AcpHandshakeError,
  type AcpHandshakeFailure,
  AcpModelRejectedError,
  AcpModelUnsupportedError,
  AcpResumeError,
} from '../errors.ts';
import type { ModeLaunchSpec } from '../spec.ts';
import {
  ACP_PROTOCOL_VERSION,
  type AcpModels,
  type AcpModes,
  asRecord,
  defaultMapConfigOptions,
  mcpServersToAcp,
  modesFromSession,
  type NegotiatedCapabilities,
  negotiatedCapabilities,
  type RpcMessage,
  thoughtConfigOption,
} from './protocol.ts';
import type { RpcClient } from './rpc.ts';

export interface HandshakeOptions
  extends Pick<RunOptions, 'cwd' | 'resume' | 'fork' | 'model' | 'permissionMode' | 'mcpServers' | 'effort'> {
  models?: AcpModels;
  modes?: AcpModes;
  /**
   * The spec's config-option mapper (its model/mode exclusions applied).
   * Defaults to the unfiltered ACP mapping for direct transport users.
   */
  mapConfigOptions?: (source: unknown) => ConfigOption[];
  /** An ACP extension method that branches a session, when the spec declares one. */
  forkMethod?: { method: string; params: (vars: { session: string; cwd: string }) => unknown };
  /** Our canonical mode id -> the agent's own mode id. */
  modeMap?: Record<string, string>;
  /** Per-mode CLI launch flags; modes with launch args skip `session/set_mode`. */
  modeLaunchArgs?: Readonly<Record<string, ModeLaunchSpec>> | undefined;
  /** Extra adapter-level modes (such as launch-flag modes) merged into `session.started`. */
  extraModes?: PermissionMode[];
  /** Extra `initialize.clientCapabilities._meta`, announced verbatim. */
  clientMeta?: Record<string, unknown>;
  /**
   * `initialize.clientCapabilities.elicitation`, announced when the spec serves
   * one. Announcing it is the whole opt-in: an agent asks a form only when the
   * client said it could show one.
   */
  elicitation?: Record<string, unknown>;
}

export interface EstablishedSession {
  sessionId: string;
  /** The raw `session/*` reply body, for the command catalogue. */
  result: Record<string, unknown> | undefined;
  negotiated: NegotiatedCapabilities;
  /** The model the harness is actually on, if it said. */
  activeModel: string | undefined;
  availableModels: ReturnType<NonNullable<NonNullable<AcpModels['fromHandshake']>>>['available'];
  offeredModes: PermissionMode[];
  /** Extra adapter-level modes merged into `session.started` alongside `offeredModes`. */
  extraModes?: PermissionMode[];
  currentMode: string | undefined;
  /** The generic config options (effort included), model/mode already excluded by the mapper. */
  configOptions?: ConfigOption[];
  /** The advertised thought option's id — the effort setting's wire name, when present. */
  thoughtOptionId?: string;
  /** A level was requested but this model advertises no thought option to apply it to. */
  effortUnsupported?: boolean;
}

const errorMessage = (reply: RpcMessage): string =>
  String(asRecord(reply.error)?.['message'] ?? JSON.stringify(reply.error));

/** A transport the agent did not advertise MUST NOT be sent: stdio is the baseline. */
function assertMcpTransports(servers: McpServerSpec[] | undefined, negotiated: NegotiatedCapabilities): void {
  for (const server of servers ?? []) {
    if (server.transport === 'stdio') continue;
    const supported = server.transport === 'http' ? negotiated.mcpHttp : negotiated.mcpSse;
    if (supported) continue;
    throw new DirijenError(
      'ADAPTER_FAILED',
      `this agent does not support MCP over '${server.transport}' (server '${server.name}')`,
      'ACP guarantees stdio only; http/sse must appear in initialize.mcpCapabilities.',
    );
  }
}

/**
 * Pick the one lifecycle call. `session/resume` restores context without
 * replaying history and `session/load` replays it, so prefer resume and use load
 * only when the agent advertises it.
 */
async function openSession(
  rpc: RpcClient,
  opts: HandshakeOptions,
  negotiated: NegotiatedCapabilities,
  mcpServers: unknown[],
): Promise<RpcMessage> {
  if (opts.fork && opts.resume) {
    throw new DirijenError(
      'ADAPTER_INVALID',
      'fork and resume are mutually exclusive',
      'A fork copies a conversation into a new one; a resume continues it.',
    );
  }
  if (opts.fork) {
    if (!opts.forkMethod) {
      throw new DirijenError(
        'ADAPTER_INVALID',
        'this ACP adapter cannot fork: ACP v1 defines no session/fork',
        'Declare a fork extension method for it, or omit the fork.',
      );
    }
    return rpc.request(opts.forkMethod.method, opts.forkMethod.params({ session: opts.fork, cwd: opts.cwd }));
  }
  if (opts.resume) {
    const method = negotiated.canResume
      ? 'session/resume'
      : negotiated.loadSession
        ? 'session/load'
        : undefined;
    if (!method) {
      throw new DirijenError(
        'ADAPTER_FAILED',
        'this agent advertises neither session/resume nor loadSession, so it cannot be resumed',
        'Start a new session instead.',
      );
    }
    const reply = await rpc.request(method, { sessionId: opts.resume, cwd: opts.cwd, mcpServers });
    if (reply.error !== undefined) {
      const classified = classifyResumeError(errorMessage(reply), opts.resume);
      if (classified) throw classified;
    }
    return reply;
  }
  return rpc.request('session/new', { cwd: opts.cwd, mcpServers });
}

/**
 * Apply the requested model with the spec's declared method. Re-sent every turn,
 * because a fresh harness process does not remember a switch (verified: some agents
 * revert to its default on session/load in a new process).
 *
 * Returns the reply result: a `session/set_config_option` switch answers with
 * the refreshed `configOptions`, and the effort levels depend on the model —
 * the caller adopts them so the thought option it drives next is this
 * model's, not the previous one's.
 */
export async function applyModel(
  rpc: RpcClient,
  opts: HandshakeOptions,
  sessionId: string,
): Promise<unknown> {
  if (!opts.model) return undefined;
  const set = opts.models?.set;
  if (!set) {
    throw new ModelError(
      'MODEL_UNSUPPORTED',
      `this harness declares no way to select a model over ACP, so '${opts.model}' cannot be applied`,
      'Declare models.set for it, or omit the model.',
    );
  }
  const reply = await rpc.request(set.method, set.params({ session: sessionId, model: opts.model }));
  if (reply.error !== undefined) {
    throw new ModelError(
      'MODEL_REJECTED',
      `the harness rejected model '${opts.model}': ${errorMessage(reply)}`,
    );
  }
  return reply.result;
}

/**
 * Apply a thinking/effort level through the thought config option the
 * harness advertised (`session/set_config_option` — the one ACP method every
 * config option shares). Returns the reply result, for the same adoption as
 * `applyModel`. A harness that advertised no thought option for this model
 * is handled by the caller BEFORE calling: there is nothing to apply to,
 * and that is a leave-it case, not an error.
 */
export async function applyEffort(
  rpc: RpcClient,
  sessionId: string,
  effort: string,
  thoughtOptionId: string,
): Promise<unknown> {
  const reply = await rpc.request('session/set_config_option', {
    sessionId,
    configId: thoughtOptionId,
    value: effort,
  });
  if (reply.error !== undefined) {
    throw new DirijenError(
      'ADAPTER_FAILED',
      `the harness rejected thinking/effort level '${effort}': ${errorMessage(reply)}`,
    );
  }
  return reply.result;
}

/** The mapped options a reply result carries, or `undefined` when it carries none. */
export function adoptedConfigOptions(
  source: unknown,
  map: (source: unknown) => ConfigOption[],
): ConfigOption[] | undefined {
  return Array.isArray(asRecord(source)?.['configOptions']) ? map(source) : undefined;
}

/**
 * Translate our canonical mode id through the spec's map and validate it against
 * the modes the agent actually offers. Re-sent every turn for the same reason as
 * models: a fresh process starts back on the harness's default mode.
 */
export async function applyMode(
  rpc: RpcClient,
  opts: HandshakeOptions,
  sessionId: string,
  offered: PermissionMode[],
): Promise<void> {
  if (!opts.permissionMode) return;
  // Modes backed by CLI launch flags (`--dangerously-skip-permissions`) are
  // already active on the spawned process; sending `session/set_mode` with a
  // mapped fallback (such as `auto`) would downgrade the process out of bypass.
  if (launchArgsForMode(opts.modeLaunchArgs, opts.permissionMode).length > 0) return;
  const set = opts.modes?.set;
  if (!set) {
    throw new DirijenError(
      'ADAPTER_INVALID',
      `this harness accepts no ACP mode change, so '${opts.permissionMode}' cannot be applied`,
      'Declare modes.set for it, or omit permissionMode.',
    );
  }
  const modeId = opts.modeMap?.[opts.permissionMode] ?? opts.permissionMode;
  if (offered.length > 0 && !offered.some((mode) => mode.id === modeId)) {
    throw new DirijenError(
      'INVALID_STATE',
      `this agent has no mode '${modeId}'`,
      `It offers: ${offered.map((mode) => mode.id).join(', ')}.`,
    );
  }
  const reply = await rpc.request(set.method, set.params({ session: sessionId, mode: modeId }));
  if (reply.error !== undefined) {
    throw new DirijenError('ADAPTER_FAILED', `the harness rejected mode '${modeId}': ${errorMessage(reply)}`);
  }
}

/** Launch flags declared for `permissionMode`, or empty when none apply. */
export function launchArgsForMode(
  modeLaunchArgs: Readonly<Record<string, ModeLaunchSpec>> | undefined,
  permissionMode: string | undefined,
): readonly string[] {
  if (!modeLaunchArgs || !permissionMode) return [];
  return modeLaunchArgs[permissionMode]?.args ?? [];
}

/** Base ACP argv plus any per-mode launch flags not already present in `baseArgv`. */
export function resolveAcpArgv(
  baseArgv: readonly string[],
  modeLaunchArgs: Readonly<Record<string, ModeLaunchSpec>> | undefined,
  permissionMode: string | undefined,
): string[] {
  const extra = launchArgsForMode(modeLaunchArgs, permissionMode);
  if (extra.length === 0) return [...baseArgv];
  return [...baseArgv, ...extra.filter((flag) => !baseArgv.includes(flag))];
}

/** True when two launch-flag lists contain the exact same ordered tokens. */
export function sameLaunchArgs(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Mode entries advertised by `modeLaunchArgs` so they remain selectable after handshake. */
export function extraModesFromLaunchSpec(
  modeLaunchArgs: Readonly<Record<string, ModeLaunchSpec>> | undefined,
): PermissionMode[] {
  if (!modeLaunchArgs) return [];
  return Object.entries(modeLaunchArgs).map(([id, entry]) => ({
    id,
    name: entry.name ?? id,
    ...(entry.detail ? { detail: entry.detail } : {}),
  }));
}

/** Merge adapter-level launch modes onto the harness's offered ACP modes without duplicating IDs. */
function mergeSessionModes(
  offered: PermissionMode[],
  extra: readonly PermissionMode[] | undefined,
): PermissionMode[] {
  if (!extra || extra.length === 0) return offered;
  const seen = new Set(offered.map((mode) => mode.id));
  const merged = [...offered];
  for (const mode of extra) {
    if (!seen.has(mode.id)) {
      seen.add(mode.id);
      merged.push(mode);
    }
  }
  return merged;
}

/** The `session.started` event for an established session: its id, cwd, models and modes. */
export function sessionStartedEvent(established: EstablishedSession, cwd: string): AgentEvent {
  const { activeModel, availableModels, offeredModes, extraModes, currentMode } = established;
  const modes = offeredModes.length > 0 ? mergeSessionModes(offeredModes, extraModes) : [];
  return {
    type: 'session.started',
    sessionId: established.sessionId,
    cwd,
    ...(activeModel ? { model: activeModel } : {}),
    ...(availableModels.length > 0 ? { availableModels } : {}),
    ...(modes.length > 0
      ? { modes: { ...(currentMode ? { current: currentMode } : {}), available: modes } }
      : {}),
  } satisfies AgentEvent;
}

function handshakeFailureToError(error: AcpHandshakeFailure): Error {
  switch (error._tag) {
    case 'AcpHandshakeError':
      if (error.cause instanceof DirijenError) return error.cause;
      return new DirijenError(
        'ADAPTER_FAILED',
        error.cause instanceof Error ? error.cause.message : String(error.cause),
      );
    case 'AcpResumeError':
      if (error.cause instanceof DirijenError) return error.cause;
      return new DirijenError(
        'ADAPTER_FAILED',
        error.cause instanceof Error ? error.cause.message : String(error.cause),
      );
    case 'AcpModelUnsupportedError':
      if (error.cause instanceof ModelError) return error.cause;
      return new ModelError(
        'MODEL_UNSUPPORTED',
        error.cause instanceof Error ? error.cause.message : String(error.cause),
      );
    case 'AcpModelRejectedError':
      if (error.cause instanceof ModelError) return error.cause;
      return new ModelError(
        'MODEL_REJECTED',
        error.cause instanceof Error ? error.cause.message : String(error.cause),
      );
  }
}

/** Effect pipeline for ACP session setup; expected failures stay typed. */
export function establishSessionEffect(
  rpc: RpcClient,
  opts: HandshakeOptions,
): Effect.Effect<EstablishedSession, AcpHandshakeFailure> {
  return Effect.gen(function* () {
    const init = yield* Effect.tryPromise({
      try: () =>
        rpc.request('initialize', {
          protocolVersion: ACP_PROTOCOL_VERSION,
          clientCapabilities: {
            fs: { readTextFile: true, writeTextFile: true },
            // ACP compaction updates are ID-addressed and replayable; opting in gives
            // us real start/outcome frames instead of a vendor-specific info marker.
            session: { compaction: {} },
            // A form channel: only when this wrapper declared how to show one, because
            // the agent blocks on the answer.
            ...(opts.elicitation ? { elicitation: opts.elicitation } : {}),
            // Extensions the wrapper's spec asked for, in the agent's own vocabulary.
            ...(opts.clientMeta ? { _meta: opts.clientMeta } : {}),
          },
        }),
      catch: (cause) => new AcpHandshakeError({ phase: 'initialize', cause }),
    });
    const negotiated = negotiatedCapabilities(init.result);
    yield* Effect.try({
      try: () => {
        assertMcpTransports(opts.mcpServers, negotiated);
      },
      catch: (cause) => new AcpHandshakeError({ phase: 'initialize', cause }),
    });

    const reply = yield* Effect.tryPromise({
      try: () => openSession(rpc, opts, negotiated, mcpServersToAcp(opts.mcpServers)),
      catch: (cause) =>
        opts.resume || opts.fork
          ? new AcpResumeError({ phase: opts.fork ? 'fork' : 'resume', cause })
          : new AcpHandshakeError({ phase: 'openSession', cause }),
    });
    const result = asRecord(reply.result);
    const sessionId = String(result?.['sessionId'] ?? opts.resume ?? opts.fork ?? '');
    if (!sessionId) {
      return yield* Effect.fail(
        new AcpHandshakeError({
          phase: 'openSession',
          cause: new DirijenError('ADAPTER_FAILED', 'ACP session could not be established'),
        }),
      );
    }

    const offered = opts.models?.fromHandshake?.(reply.result) ?? { available: [] };

    // The generic config options, with the spec's exclusions. The thought
    // option among them is this model's effort setting: its id is what every
    // later effort switch is addressed to, and a model switch may repoint it.
    const map = opts.mapConfigOptions ?? defaultMapConfigOptions;
    let configOptions = map(reply.result);
    let thoughtOption = thoughtConfigOption(configOptions);
    const adopt = (source: unknown): void => {
      const adopted = adoptedConfigOptions(source, map);
      if (adopted !== undefined) {
        configOptions = adopted;
        thoughtOption = thoughtConfigOption(adopted);
      }
    };

    const modelReply = yield* Effect.tryPromise({
      try: () => applyModel(rpc, opts, sessionId),
      catch: (cause) => {
        const model = opts.model ?? '';
        return cause instanceof ModelError && cause.code === 'MODEL_UNSUPPORTED'
          ? new AcpModelUnsupportedError({ model, cause })
          : new AcpModelRejectedError({ model, cause });
      },
    });
    adopt(modelReply);
    if (opts.model !== undefined && adoptedConfigOptions(modelReply, map) === undefined) {
      // The switch answered with no refreshed options (some harnesses answer
      // `{}`): the thought option still in hand describes the PREVIOUS model —
      // its id and levels may not exist on this one. Drop it rather than
      // address the effort switch to a stale option; a later
      // `config_options_update` re-teaches it when the harness sends one.
      thoughtOption = undefined;
      configOptions = configOptions.filter((option) => option.category !== 'thought');
    }

    // Effort after model: which levels exist is a property of the model just
    // applied. No thought option advertised — or one whose choices do not
    // include the requested level (a selection learned under another model) —
    // means this model has no such adjustable level here: leave it (flagged
    // for a notice), never fail the turn. A level the option DOES advertise
    // but the harness rejects still fails setup loudly, in `applyEffort`.
    let effortUnsupported = false;
    if (opts.effort !== undefined) {
      const offeredLevels = thoughtOption?.choices;
      const notOffered =
        offeredLevels !== undefined &&
        offeredLevels.length > 0 &&
        !offeredLevels.some((choice) => choice.value === opts.effort);
      const effortOptionId = thoughtOption?.id;
      const effort = opts.effort;
      if (effortOptionId !== undefined && !notOffered) {
        const effortResult = yield* Effect.tryPromise({
          try: () => applyEffort(rpc, sessionId, effort, effortOptionId),
          catch: (cause) => new AcpHandshakeError({ phase: 'effort', cause }),
        });
        adopt(effortResult);
      } else {
        effortUnsupported = true;
      }
    }

    // The modes the agent offers, in ITS vocabulary: the only honest source, since
    // our canonical ids (`ask`, `bypass`) are not ones an agent will accept.
    const offeredModes = modesFromSession(result?.['modes']);
    yield* Effect.tryPromise({
      try: () => applyMode(rpc, opts, sessionId, offeredModes),
      catch: (cause) => new AcpHandshakeError({ phase: 'mode', cause }),
    });
    const rawCurrent = asRecord(result?.['modes'])?.['currentModeId'];

    return {
      sessionId,
      result,
      negotiated,
      activeModel: opts.model ?? offered.current,
      availableModels: offered.available,
      offeredModes,
      ...(opts.extraModes && opts.extraModes.length > 0 ? { extraModes: opts.extraModes } : {}),
      currentMode: typeof rawCurrent === 'string' ? rawCurrent : undefined,
      configOptions,
      ...(thoughtOption?.id !== undefined ? { thoughtOptionId: thoughtOption.id } : {}),
      effortUnsupported,
    };
  });
}

export async function establishSession(rpc: RpcClient, opts: HandshakeOptions): Promise<EstablishedSession> {
  const exit = await Effect.runPromiseExit(establishSessionEffect(rpc, opts));
  if (Exit.isSuccess(exit)) return exit.value;
  const expected = Cause.findErrorOption(exit.cause);
  if (Option.isSome(expected)) throw handshakeFailureToError(expected.value);
  throw Cause.squash(exit.cause);
}
