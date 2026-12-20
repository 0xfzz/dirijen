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
  AdapterCtx,
  AgentEvent,
  AgentSession,
  RunOptions,
  SessionLaunch,
  Usage,
} from '@dirijen/protocol/adapter';
import { DirijenError } from '@dirijen/protocol/adapter';
import type { CompactSpec } from './spec.ts';
import {
  adoptedConfigOptions,
  applyEffort,
  applyMode,
  applyModel,
  type EstablishedSession,
  establishSession,
  extraModesFromLaunchSpec,
  type HandshakeOptions,
  launchArgsForMode,
  resolveAcpArgv,
  sameLaunchArgs,
} from './transport/handshake.ts';
import { defaultMapConfigOptions, thoughtConfigOption } from './transport/protocol.ts';
import {
  type AcpProcess,
  buildPromptContent,
  initialSessionEvents,
  openAcpProcess,
  processEnded,
  streamPromptTurn,
} from './transport/turn.ts';
import { type AcpHarnessOptions, markersOf } from './transport.ts';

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
export function answeredWithin<T>(
  label: string,
  ms: number,
  exited: Promise<number>,
  work: Promise<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timeout = AbortSignal.timeout(ms);
    let settled = false;
    const onTimeout = (): void => {
      if (settled) return;
      settled = true;
      reject(new DirijenError('INVALID_STATE', `${label} did not answer in time`));
    };
    timeout.addEventListener('abort', onTimeout, { once: true });
    if (timeout.aborted) onTimeout();
    exited.then(() => {
      if (settled) return;
      settled = true;
      timeout.removeEventListener('abort', onTimeout);
      reject(new DirijenError('INVALID_STATE', `${label} failed: the harness process exited`));
    });
    work.then(
      (value) => {
        if (settled) return;
        settled = true;
        timeout.removeEventListener('abort', onTimeout);
        resolve(value);
      },
      (error: unknown) => {
        if (settled) return;
        settled = true;
        timeout.removeEventListener('abort', onTimeout);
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
  signal?: AbortSignal;
  onAbort?: () => Promise<void>;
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
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.onAbort !== undefined ? { onAbort: opts.onAbort } : {}),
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
  ctx: AdapterCtx,
  harness: AcpHarnessOptions,
  label: string,
  launch: SessionLaunch,
): Promise<AgentSession> {
  // The attention channel of the turn running now. Between turns nobody can answer.
  let attention: RunOptions['attention'] | undefined;
  const launchArgs = launchArgsForMode(harness.modeLaunchArgs, launch.permissionMode);
  const extraModes = extraModesFromLaunchSpec(harness.modeLaunchArgs);
  const proc = openAcpProcess(ctx, {
    argv: resolveAcpArgv(harness.argv, harness.modeLaunchArgs, launch.permissionMode),
    cwd: launch.cwd,
    ...(launch.env !== undefined ? { env: launch.env } : {}),
    ...(harness.onStderr !== undefined ? { onStderr: harness.onStderr } : {}),
    attention: () => attention,
    ...(harness.question !== undefined ? { question: harness.question } : {}),
    ...(harness.permissionFields !== undefined ? { permissionFields: harness.permissionFields } : {}),
    markers: markersOf(harness),
    ...(harness.taskLiveness ? { taskLiveness: harness.taskLiveness } : {}),
    ...(harness.subagents ? { subagents: harness.subagents } : {}),
    ...(harness.elicitations ? { elicitations: harness.elicitations } : {}),
    ...(harness.mapConfigOptions ? { mapConfigOptions: harness.mapConfigOptions } : {}),
  });

  const handshake: HandshakeOptions = {
    cwd: launch.cwd,
    ...(launch.resume !== undefined ? { resume: launch.resume } : {}),
    ...(launch.fork !== undefined ? { fork: launch.fork } : {}),
    ...(launch.model !== undefined ? { model: launch.model } : {}),
    ...(launch.permissionMode !== undefined ? { permissionMode: launch.permissionMode } : {}),
    ...(launch.effort !== undefined ? { effort: launch.effort } : {}),
    ...(launch.mcpServers !== undefined ? { mcpServers: launch.mcpServers } : {}),
    ...(harness.models !== undefined ? { models: harness.models } : {}),
    ...(harness.modes !== undefined ? { modes: harness.modes } : {}),
    ...(harness.forkMethod !== undefined ? { forkMethod: harness.forkMethod } : {}),
    ...(harness.modeMap !== undefined ? { modeMap: harness.modeMap } : {}),
    ...(harness.modeLaunchArgs ? { modeLaunchArgs: harness.modeLaunchArgs } : {}),
    ...(extraModes.length > 0 ? { extraModes } : {}),
    ...(harness.mapConfigOptions ? { mapConfigOptions: harness.mapConfigOptions } : {}),
    ...(harness.clientMeta ? { clientMeta: harness.clientMeta } : {}),
    ...(harness.elicitations ? { elicitation: harness.elicitations.capabilities } : {}),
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

  // The generic config options as this session knows them NOW. A model or
  // config switch answers with the refreshed list (effort levels are a
  // per-model fact), so each adoption repoints the thought option and
  // queues a replacement `config` event for the next turn to fold in.
  const mapConfigOptions = handshake.mapConfigOptions ?? defaultMapConfigOptions;
  let thoughtOption = thoughtConfigOption(established.configOptions ?? []);
  const adoptConfigOptions = (source: unknown): boolean => {
    const adopted = adoptedConfigOptions(source, mapConfigOptions);
    if (adopted === undefined) return false;
    thoughtOption = thoughtConfigOption(adopted);
    proc.queue.push({ type: 'config', options: adopted });
    return true;
  };

  /** One `session/set_config_option` round-trip, with the reply adopted. */
  const setConfigOption = async (configId: string, value: string | boolean): Promise<void> => {
    const reply = await answeredWithin(
      `config option '${configId}'`,
      CONTROL_REPLY_MS,
      proc.child.exited,
      proc.rpc.request('session/set_config_option', { sessionId, configId, value }),
    );
    if (reply.error !== undefined) {
      throw new DirijenError(
        'ADAPTER_FAILED',
        `the harness rejected config option '${configId}': ${String(reply.error.message ?? JSON.stringify(reply.error))}`,
      );
    }
    adoptConfigOptions(reply.result);
  };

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

        // An aborted turn must reach the hold loop in `streamPromptTurn`:
        // past the prompt reply it is the ONLY thing that frees a turn held
        // open for a subagent/background task (the harness already answered,
        // so its `session/cancel` may be a no-op there). The cancel
        // notification rides along when the harness declared one.
        const onAbort = async (): Promise<void> => {
          if (harness.cancel) proc.rpc.notify('session/cancel', { sessionId });
        };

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
            ...(turn.signal !== undefined ? { signal: turn.signal } : {}),
            onAbort,
          });
          return;
        }

        const content = buildPromptContent(established, turn.prompt, turn.attachments);
        yield* streamPromptTurn({
          proc,
          sessionId,
          content,
          label,
          ...(turn.signal !== undefined ? { signal: turn.signal } : {}),
          onAbort,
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
      const reply = await answeredWithin(
        `the model '${model}'`,
        CONTROL_REPLY_MS,
        proc.child.exited,
        applyModel(proc.rpc, { ...handshake, model }, sessionId),
      );
      // A model switch can change which effort levels exist; the reply's
      // refreshed options (when the harness sends them) repoint the thought
      // option before the next effort switch is addressed. A reply with no
      // refreshed options leaves the PREVIOUS model's thought option in
      // hand — drop it rather than address the next switch to it.
      if (!adoptConfigOptions(reply)) thoughtOption = undefined;
    },

    async setEffort(effort: string) {
      // No thought option advertised for the current model — or one whose
      // choices do not include this level (a selection learned under another
      // model): there is no such adjustable level to set here, so leave the
      // harness at its own default rather than failing the switch (or the
      // turn after it). A level the option does advertise but the harness
      // rejects still fails loudly, in `applyEffort`.
      if (thoughtOption === undefined) return;
      const offered = thoughtOption.choices;
      if (offered !== undefined && offered.length > 0 && !offered.some((choice) => choice.value === effort))
        return;
      await answeredWithin(
        `the thinking/effort level '${effort}'`,
        CONTROL_REPLY_MS,
        proc.child.exited,
        applyEffort(proc.rpc, sessionId, effort, thoughtOption.id),
      ).then((reply) => adoptConfigOptions(reply));
    },

    async setConfig(id: string, value: string | boolean) {
      await setConfigOption(id, value);
    },

    canSetMode: (mode: string) => sameLaunchArgs(launchArgs, launchArgsForMode(harness.modeLaunchArgs, mode)),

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
