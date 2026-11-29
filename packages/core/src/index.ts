/**
 * `@dirijen/core` — interface B, the public entrypoint of the Dirijen Protocol.
 *
 * This is the ONLY path a client should import (a web UI, an IDE, your scripts,
 * an orchestrator). Wrapper authors import `@dirijen/core/adapter` instead.
 *
 * > One contract, one event stream, one session model, one transcript — whatever
 * > harness is underneath. Core knows no harness; wrappers do.
 *
 * No server, no listeners, no UI. If you want HTTP, that is `@dirijen/web`'s job,
 * and it is built entirely on what is exported here.
 */

import type { RunOnce, RunResult } from './contract/api.ts';
import { assistantText } from './core/transcript.ts';
import { createDirijen } from './runtime.ts';

export type {
  AdapterInfo,
  AgentAdapter,
  Attachment,
  AuthProfile,
  AuthState,
  Capabilities,
  McpServerSpec,
  Model,
  PermissionMode,
  ProbeResult,
  RunOptions,
} from './contract/adapter.ts';

// The consumer-facing types. Deliberately re-exported so a consumer never needs
// a deep import (rule R1, ch. 7 §7.4).
export type {
  AttentionFilter,
  CreateSession,
  Decision,
  Dirijen,
  DirijenOptions,
  ForkOptions,
  LoginResult,
  Message,
  MessageOpts,
  PolicyIntent,
  Prompt,
  PromptOpts,
  RunOnce,
  RunResult,
  Session,
  SessionFilter,
  Turn,
  Workspace,
} from './contract/api.ts';
export type {
  Acceptance,
  AttentionCapabilities,
  AttentionKind,
  AttentionOption,
  AttentionOutcome,
  AttentionRequest,
} from './contract/attention.ts';
export type { Command, CommandInput } from './contract/commands.ts';
export { commandIn, formatCommand, isCommandName, parseCommand } from './contract/commands.ts';
export type {
  AgentEvent,
  AgentEventType,
  DirijenEvent,
  EventFilter,
  PlanStep,
  RuntimeEvent,
  StreamItem,
  Usage,
} from './contract/events.ts';
export { AGENT_EVENT_TYPES } from './contract/events.ts';
export type { HarnessState } from './contract/state.ts';
export { CONTRACT_VERSION } from './contract/version.ts';
export { formatOscStatus } from './core/status-osc.ts';
export { project } from './core/transcript.ts';
export { createDirijen } from './runtime.ts';

/**
 * The one-shot convenience: create, prompt, collect, close.
 *
 * This is what a script or CI reaches for, and it is also the shape of the
 * "seam test" — everything here is interface B.
 */
export async function runOnce(opts: RunOnce): Promise<RunResult> {
  const dirijen = await createDirijen({
    adapters: opts.adapters,
    adapterSpecs: opts.adapterSpecs,
    stateDir: opts.stateDir,
    interactive: false,
    onNoAnswer: opts.onNoAnswer ?? 'deny',
  });

  try {
    const session = await dirijen.sessions.create({
      adapterId: opts.adapterId,
      cwd: opts.cwd,
      model: opts.model,
      permissionMode: opts.permissionMode,
      addDirs: opts.addDirs,
      onNoAnswer: opts.onNoAnswer ?? 'deny',
    });

    if (opts.policyFile) await dirijen.policy.load(opts.policyFile);

    const turn = await dirijen.sessions.prompt(session.id, opts.prompt, {
      signal: opts.signal,
      interactive: false,
      timeoutMs: opts.timeoutMs,
    });

    const messages = await dirijen.sessions.messages(session.id);
    const finished = await dirijen.sessions.get(session.id);

    return {
      sessionId: session.id,
      nativeId: finished.nativeId,
      text: assistantText(messages) || turn.text,
      stopReason: turn.stopReason ?? 'unknown',
      state: finished.state,
      messages,
      events: await dirijen.events.agentHistory({ sessionId: session.id }),
    };
  } finally {
    await dirijen.close();
  }
}
