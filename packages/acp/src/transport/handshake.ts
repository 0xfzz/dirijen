/**
 * ACP session setup: everything between `initialize` and the first prompt.
 *
 * The order is fixed by the protocol — `initialize`, then ONE lifecycle call
 * (fork, resume, load or new), then optional model and mode switches. Each step
 * is a small function, so the sequence reads top to bottom in `establishSession`
 * and each rule is refused in one place.
 */
import type { AgentEvent, McpServerSpec, PermissionMode, RunOptions } from '@dirijen/core/adapter';
import { DirijenError, ModelError } from '@dirijen/core/adapter';
import { classifyResumeError } from '@dirijen/exec';
import {
  ACP_PROTOCOL_VERSION,
  type AcpModels,
  type AcpModes,
  asRecord,
  mcpServersToAcp,
  modesFromSession,
  type NegotiatedCapabilities,
  negotiatedCapabilities,
  type RpcMessage,
} from './protocol.ts';
import type { RpcClient } from './rpc.ts';

export interface HandshakeOptions
  extends Pick<RunOptions, 'cwd' | 'resume' | 'fork' | 'model' | 'permissionMode' | 'mcpServers'> {
  models?: AcpModels;
  modes?: AcpModes;
  /** An ACP extension method that branches a session, when the spec declares one. */
  forkMethod?: { method: string; params: (vars: { session: string; cwd: string }) => unknown };
  /** Our canonical mode id -> the agent's own mode id. */
  modeMap?: Record<string, string>;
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
  currentMode: string | undefined;
}

const errorMessage = (reply: RpcMessage): string =>
  String(asRecord(reply.error)?.message ?? JSON.stringify(reply.error));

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
 */
export async function applyModel(rpc: RpcClient, opts: HandshakeOptions, sessionId: string): Promise<void> {
  if (!opts.model) return;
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

/** The `session.started` event for an established session: its id, cwd, models and modes. */
export function sessionStartedEvent(established: EstablishedSession, cwd: string): AgentEvent {
  const { activeModel, availableModels, offeredModes, currentMode } = established;
  return {
    type: 'session.started',
    sessionId: established.sessionId,
    cwd,
    ...(activeModel ? { model: activeModel } : {}),
    ...(availableModels.length > 0 ? { availableModels } : {}),
    ...(offeredModes.length > 0
      ? { modes: { ...(currentMode ? { current: currentMode } : {}), available: offeredModes } }
      : {}),
  } satisfies AgentEvent;
}

export async function establishSession(rpc: RpcClient, opts: HandshakeOptions): Promise<EstablishedSession> {
  const init = await rpc.request('initialize', {
    protocolVersion: ACP_PROTOCOL_VERSION,
    clientCapabilities: {
      fs: { readTextFile: true, writeTextFile: true },
      // ACP compaction updates are ID-addressed and replayable; opting in gives
      // us real start/outcome frames instead of a vendor-specific info marker.
      session: { compaction: {} },
    },
  });
  const negotiated = negotiatedCapabilities(init.result);
  assertMcpTransports(opts.mcpServers, negotiated);

  const reply = await openSession(rpc, opts, negotiated, mcpServersToAcp(opts.mcpServers));
  const result = asRecord(reply.result);
  const sessionId = String(result?.sessionId ?? opts.resume ?? opts.fork ?? '');
  if (!sessionId) throw new DirijenError('ADAPTER_FAILED', 'ACP session could not be established');

  const offered = opts.models?.fromHandshake?.(reply.result) ?? { available: [] };
  await applyModel(rpc, opts, sessionId);

  // The modes the agent offers, in ITS vocabulary: the only honest source, since
  // our canonical ids (`ask`, `bypass`) are not ones an agent will accept.
  const offeredModes = modesFromSession(result?.modes);
  await applyMode(rpc, opts, sessionId, offeredModes);
  const rawCurrent = asRecord(result?.modes)?.currentModeId;

  return {
    sessionId,
    result,
    negotiated,
    activeModel: opts.model ?? offered.current,
    availableModels: offered.available,
    offeredModes,
    currentMode: typeof rawCurrent === 'string' ? rawCurrent : undefined,
  };
}
