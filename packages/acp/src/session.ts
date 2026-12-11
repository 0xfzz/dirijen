/**
 * A long-lived ACP session: one agent process and one setup, kept across turns.
 *
 * `runAcp` ends its process when a turn ends, so every turn starts from a fresh
 * one and a model or mode switch is lost. This keeps the process instead: the
 * setup (`initialize`, then `session/new` or a resume) happens once, each `send`
 * is one `session/prompt`, and a model, mode or cancel goes to the live process.
 *
 * The protocol is the same as `runAcp`'s, so the two share the handshake, the
 * inbound handler, and the reading of a turn's end. Nothing here names a harness:
 * the spec supplies the vocabulary, as it does for a turn.
 */
import type {
  AgentEvent,
  AgentSession,
  CoreCtx,
  RunOptions,
  SessionLaunch,
  Usage,
} from '@dirijen/core/adapter';
import { DirijenError } from '@dirijen/core/adapter';
import type { CompactSpec } from './spec.ts';
import {
  applyMode,
  applyModel,
  type EstablishedSession,
  establishSession,
  type HandshakeOptions,
} from './transport/handshake.ts';
import {
  type AcpProcess,
  buildPromptContent,
  initialSessionEvents,
  openAcpProcess,
  processEnded,
  streamPromptTurn,
} from './transport/turn.ts';
import type { AcpHarnessOptions } from './transport.ts';

/** How long setup may take before the session fails to open. */
const SETUP_REPLY_MS = 30_000;
/** How long a control request (model, mode) may take before it fails. */
const CONTROL_REPLY_MS = 10_000;

/**
 * `work`, but never longer than `ms`, and never past the process's exit.
 *
 * `rpc.request` resolves only when the harness answers. A harness that hangs, or
 * dies before it answers, would otherwise hold the caller forever.
 */
function answeredWithin<T>(label: string, ms: number, exited: Promise<number>, work: Promise<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new DirijenError('INVALID_STATE', `${label} did not answer in time`)),
      ms,
    );
    timer.unref();
    exited.then(() => {
      clearTimeout(timer);
      reject(new DirijenError('INVALID_STATE', `${label} failed: the harness process exited`));
    });
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function mergePartialUsage(prev: Usage | undefined, next: Usage): Usage {
  const merged: Record<string, unknown> = { ...(prev ?? {}) };
  for (const [key, value] of Object.entries(next)) {
    if (value !== undefined) merged[key] = value;
  }
  return merged as Usage;
}

function matchesCompactCommand(prompt: string, compactPrompt: string): boolean {
  const trimmed = prompt.trim();
  const command = compactPrompt.trim();
  if (!command) return false;
  if (trimmed.toLowerCase() === command.toLowerCase()) return true;
  return (
    trimmed.slice(0, command.length).toLowerCase() === command.toLowerCase() &&
    /^\s/.test(trimmed.slice(command.length))
  );
}

/**
 * Compaction is a prompt in ACP, not a dedicated method. The harness owns the
 * lifecycle; we open the block, forward its outcome and the usage reading that
 * follows, and never turn its chat reply into an assistant turn.
 */
async function* promptCompaction(opts: {
  proc: AcpProcess;
  sessionId: string;
  compact: CompactSpec;
  label: string;
  promptText?: string;
  asTurn?: boolean;
}): AsyncIterable<AgentEvent> {
  const { proc, sessionId, compact, label } = opts;
  yield { type: 'compaction', status: 'started' };
  let reported = false;
  let failed = false;
  let hadError = false;
  let text = '';
  let heldUsage: Usage | undefined;
  let turnEnd: Extract<AgentEvent, { type: 'turn.completed' }> | undefined;

  for await (const event of streamPromptTurn({
    proc,
    sessionId,
    content: [{ type: 'text', text: opts.promptText ?? compact.prompt }],
    label,
  })) {
    if (event.type === 'compaction') {
      if (event.status === 'started') continue; // already open
      reported = true;
      if (event.status === 'failed') failed = true;
      yield event;
      continue;
    }
    if (event.type === 'usage') {
      const { type: _type, ...fields } = event;
      heldUsage = mergePartialUsage(heldUsage, fields);
      // Wait for the outcome when pre-compaction summarization usage arrives mid-prompt.
      if (!compact.holdPromptUsage || reported) yield event;
      continue;
    }
    if (event.type === 'error') {
      hadError = true;
      yield event;
      continue;
    }
    if (event.type === 'text.delta') {
      if (!event.agentId && text.length < 4096) text += event.text;
      continue;
    }
    if (event.type === 'turn.completed') {
      turnEnd = event;
    }
  }

  const stopReason = turnEnd?.stopReason ?? (hadError ? 'error' : 'end_turn');
  if (!reported && compact.fromTurn) {
    const synthesized = compact.fromTurn({
      stopReason,
      ...(heldUsage ? { usageUpdate: heldUsage } : {}),
      ...(turnEnd?.usage ? { turnUsage: turnEnd.usage } : {}),
      hadError,
      text,
    });
    if (synthesized && synthesized.length > 0) {
      for (const event of synthesized) {
        if (event.type === 'compaction' && event.status !== 'started') {
          reported = true;
          if (event.status === 'failed') failed = true;
        }
        if (event.type === 'error') hadError = true;
        yield event;
      }
    }
  }

  if (!reported) {
    failed = true;
    yield { type: 'compaction', status: 'failed' };
    if (stopReason !== 'cancelled') {
      yield { type: 'error', message: `${label} finished without reporting a compaction result` };
    }
  } else if (failed && !hadError && stopReason !== 'cancelled') {
    yield { type: 'error', message: `${label} compaction ended with stopReason '${stopReason}'` };
  }

  if (opts.asTurn) {
    yield {
      type: 'turn.completed',
      stopReason: failed ? (stopReason === 'cancelled' ? 'cancelled' : 'error') : stopReason,
      ...(turnEnd?.usage ? { usage: turnEnd.usage } : {}),
    };
  }
}

/**
 * Start the harness process and set the session up. The returned handle keeps the
 * process until `close()`.
 *
 * @param label the spec's name, for messages a person reads.
 */
export async function openAcpSession(
  ctx: CoreCtx,
  harness: AcpHarnessOptions,
  label: string,
  launch: SessionLaunch,
): Promise<AgentSession> {
  // The attention channel of the turn running now. Between turns nobody can answer.
  let attention: RunOptions['attention'] | undefined;
  const proc = openAcpProcess(ctx, {
    argv: harness.argv,
    cwd: launch.cwd,
    env: launch.env,
    onStderr: harness.onStderr,
    attention: () => attention,
    question: harness.question,
    permissionFields: harness.permissionFields,
    compactionMarker: harness.compact?.marker,
  });

  const handshake: HandshakeOptions = {
    cwd: launch.cwd,
    resume: launch.resume,
    fork: launch.fork,
    model: launch.model,
    permissionMode: launch.permissionMode,
    mcpServers: launch.mcpServers,
    models: harness.models,
    modes: harness.modes,
    forkMethod: harness.forkMethod,
    modeMap: harness.modeMap,
  };

  let established: EstablishedSession;
  try {
    established = await answeredWithin(
      `${label} session setup`,
      SETUP_REPLY_MS,
      proc.child.exited,
      establishSession(proc.rpc, handshake),
    );
  } catch (error) {
    await proc.child.stop();
    throw error;
  }
  const { sessionId } = established;
  const compact = harness.compact;
  let announced = false;

  const session: AgentSession = {
    nativeId: sessionId,

    async bootstrap() {
      if (announced) return [];
      announced = true;
      return initialSessionEvents(established, launch.cwd);
    },

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      attention = turn.attention;
      try {
        // Writing to a process that has exited would fail; the turn ends as a failure instead.
        if (proc.exitCode() !== undefined) {
          for (const event of processEnded(label)) yield event;
          return;
        }
        if (!announced) {
          // The setup's facts are reported once, on the first turn, as `runAcp` reports them.
          announced = true;
          for (const event of initialSessionEvents(established, launch.cwd)) yield event;
        }

        if (
          compact &&
          (!turn.attachments || turn.attachments.length === 0) &&
          matchesCompactCommand(turn.prompt, compact.prompt)
        ) {
          yield* promptCompaction({
            proc,
            sessionId,
            compact,
            label,
            promptText: turn.prompt.trim(),
            asTurn: true,
          });
          return;
        }

        const content = buildPromptContent(established, turn.prompt, turn.attachments);
        yield* streamPromptTurn({
          proc,
          sessionId,
          content,
          label,
        });
      } finally {
        attention = undefined;
      }
    },

    async interrupt() {
      // The harness's own cancel lets it end the turn and keep the session. Without one,
      // core's grace timer closes the process, which is the fallback it was built for.
      if (harness.cancel) proc.rpc.notify('session/cancel', { sessionId });
    },

    async setModel(model: string) {
      await answeredWithin(
        `the model '${model}'`,
        CONTROL_REPLY_MS,
        proc.child.exited,
        applyModel(proc.rpc, { ...handshake, model }, sessionId),
      );
    },

    async setMode(mode: string) {
      await answeredWithin(
        `the mode '${mode}'`,
        CONTROL_REPLY_MS,
        proc.child.exited,
        applyMode(proc.rpc, { ...handshake, permissionMode: mode }, sessionId, established.offeredModes),
      );
    },

    ...(compact ? { compact: () => promptCompaction({ proc, sessionId, compact, label }) } : {}),

    async close() {
      proc.child.end();
      await proc.child.stop();
    },
  };
  return session;
}
