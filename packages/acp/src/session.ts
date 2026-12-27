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

import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import type {
  AdapterCtx,
  AgentEvent,
  AgentSession,
  RunOptions,
  SessionLaunch,
  Usage,
} from '@dirijen/protocol/adapter';
import { DirijenError } from '@dirijen/protocol/adapter';
import { Duration, Effect } from 'effect';
import type { AcpHoldTimeouts, CompactSpec } from './spec.ts';
import {
  applyEffort,
  applyMode,
  applyModel,
  type EstablishedSession,
  establishSession,
  extraModesFromLaunchSpec,
  type HandshakeOptions,
  launchArgsForMode,
  sameLaunchArgs,
} from './transport/handshake.ts';
import {
  createConfigAdoption,
  defaultMapConfigOptions,
  replyErrorMessage,
  thoughtOptionOffers,
} from './transport/protocol.ts';
import {
  type AcpProcess,
  buildPromptContent,
  initialSessionEvents,
  openAcpProcess,
  processEnded,
  streamPromptTurn,
  type TurnTiming,
  turnTiming,
} from './transport/turn.ts';
import { type AcpHarnessOptions, processOptionsFromHarness } from './transport.ts';

/** How long setup may take before the session fails to open. */
export const DEFAULT_SETUP_REPLY_MS = 30_000;
/** How long a control request (model, mode) may take before it fails. */
export const DEFAULT_CONTROL_REPLY_MS = 10_000;
/** Max compaction reply text chars retained for fromTurn synthesis. */
export const DEFAULT_COMPACT_TEXT_MAX_CHARS = 4_096;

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
  const workEffect = Effect.tryPromise({
    try: () => work,
    catch: (error) => error,
  });
  const exitEffect = Effect.promise(() => exited).pipe(
    Effect.andThen(
      Effect.fail(new DirijenError('INVALID_STATE', `${label} failed: the harness process exited`)),
    ),
  );
  const timeoutEffect = Effect.sleep(Duration.millis(Math.max(0, ms))).pipe(
    Effect.andThen(Effect.fail(new DirijenError('INVALID_STATE', `${label} did not answer in time`))),
  );
  return Effect.runPromise(Effect.raceFirst(Effect.raceFirst(workEffect, exitEffect), timeoutEffect));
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
  timing: TurnTiming;
  holds?: AcpHoldTimeouts;
  compactTextMaxChars?: number;
}): AsyncIterable<AgentEvent> {
  const { proc, sessionId, compact, label } = opts;
  const textMaxChars = Math.max(0, Math.floor(opts.compactTextMaxChars ?? DEFAULT_COMPACT_TEXT_MAX_CHARS));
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
    ...(opts.holds !== undefined ? { holds: opts.holds } : {}),
    timing: opts.timing,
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
      if (!event.agentId && text.length < textMaxChars) {
        text += event.text.slice(0, textMaxChars - text.length);
      }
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
  const timing = turnTiming(ctx.clock);
  const setupTimeoutMs = resolveTimeoutMs(harness.setupTimeoutMs, DEFAULT_SETUP_REPLY_MS);
  const controlTimeoutMs = resolveTimeoutMs(harness.controlTimeoutMs, DEFAULT_CONTROL_REPLY_MS);
  const compactTextMaxChars = Math.max(
    0,
    Math.floor(harness.compactTextMaxChars ?? DEFAULT_COMPACT_TEXT_MAX_CHARS),
  );
  const holds = harness.holds;
  const launchArgs = launchArgsForMode(harness.modeLaunchArgs, launch.permissionMode);
  const extraModes = extraModesFromLaunchSpec(harness.modeLaunchArgs);
  const proc = openAcpProcess(
    ctx,
    processOptionsFromHarness(harness, {
      argv: harness.argv,
      ...(launch.permissionMode !== undefined ? { permissionMode: launch.permissionMode } : {}),
      ...(launch.cwd !== undefined ? { cwd: launch.cwd } : {}),
      ...(launch.env !== undefined ? { env: launch.env } : {}),
      attention: () => attention,
    }),
  );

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
      setupTimeoutMs,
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
  const adoption = createConfigAdoption(mapConfigOptions, established.configOptions ?? []);
  const adoptConfigOptions = (source: unknown): boolean => {
    const adopted = adoption.adopt(source);
    if (adopted === undefined) return false;
    proc.queue.push({ type: 'config', options: adopted });
    return true;
  };

  /** One `session/set_config_option` round-trip, with the reply adopted. */
  const setConfigOption = async (configId: string, value: string | boolean): Promise<void> => {
    const reply = await answeredWithin(
      `config option '${configId}'`,
      controlTimeoutMs,
      proc.child.exited,
      proc.rpc.request('session/set_config_option', { sessionId, configId, value }),
    );
    if (reply.error !== undefined) {
      throw new DirijenError(
        'ADAPTER_FAILED',
        `the harness rejected config option '${configId}': ${replyErrorMessage(reply.error)}`,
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
            timing,
            ...(holds !== undefined ? { holds } : {}),
            compactTextMaxChars,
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
          ...(holds !== undefined ? { holds } : {}),
          timing,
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
        controlTimeoutMs,
        proc.child.exited,
        applyModel(proc.rpc, { ...handshake, model }, sessionId),
      );
      // A model switch can change which effort levels exist; the reply's
      // refreshed options (when the harness sends them) repoint the thought
      // option before the next effort switch is addressed. A reply with no
      // refreshed options leaves the PREVIOUS model's thought option in
      // hand — drop it rather than address the next switch to it. The
      // refreshed list is RETURNED so core folds and publishes it now,
      // rather than queuing it silently until the next turn.
      const adopted = adoption.adopt(reply);
      if (adopted === undefined) {
        adoption.dropThought();
        return [];
      }
      return [{ type: 'config', options: adopted } satisfies AgentEvent];
    },

    async setEffort(effort: string) {
      // No thought option advertised for the current model — or one whose
      // choices do not include this level (a selection learned under another
      // model): there is no such adjustable level to set here, so leave the
      // harness at its own default rather than failing the switch (or the
      // turn after it). A level the option does advertise but the harness
      // rejects still fails loudly, in `applyEffort`.
      const thoughtOption = adoption.thoughtOption;
      if (thoughtOption === undefined || !thoughtOptionOffers(thoughtOption, effort)) return;
      await answeredWithin(
        `the thinking/effort level '${effort}'`,
        controlTimeoutMs,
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
        controlTimeoutMs,
        proc.child.exited,
        applyMode(proc.rpc, { ...handshake, permissionMode: mode }, sessionId, established.offeredModes),
      );
    },

    ...(compact
      ? {
          compact: () =>
            promptCompaction({
              proc,
              sessionId,
              compact,
              label,
              timing,
              ...(holds !== undefined ? { holds } : {}),
              compactTextMaxChars,
            }),
        }
      : {}),

    async close() {
      // Keep child shutdown unconditional: a failing background-handler close must
      // not leave the ACP process tree running after the session is closed.
      try {
        await proc.closeBackground?.();
      } finally {
        proc.child.end();
        await proc.child.stop();
      }
    },
  };
  return session;
}
