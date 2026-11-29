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
import type { AgentEvent, AgentSession, CoreCtx, RunOptions, SessionLaunch } from '@dirijen/core/adapter';
import { DirijenError } from '@dirijen/core/adapter';
import {
  applyMode,
  applyModel,
  type EstablishedSession,
  establishSession,
  type HandshakeOptions,
  sessionStartedEvent,
} from './transport/handshake.ts';
import { createInboundHandler } from './transport/inbound.ts';
import { asRecord, commandsFromAcp, promptContentFrom } from './transport/protocol.ts';
import { createRpcClient } from './transport/rpc.ts';
import { pump, turnEndEvents } from './transport/turn.ts';
import type { AcpHarnessOptions } from './transport.ts';

/** How long setup may take before the session fails to open. */
const SETUP_REPLY_MS = 30_000;
/** How long a control request (model, mode) may take before it fails. */
const CONTROL_REPLY_MS = 10_000;
/** Pause between checks of the event queue while a prompt is in flight. */
const DRAIN_INTERVAL_MS = 2;

/** The events that end a turn whose process has exited: a failure, never a clean stop. */
function processEnded(label: string): AgentEvent[] {
  return [
    { type: 'error', message: `${label} ended during a turn`, code: 'EXIT_NONZERO', fatal: true },
    { type: 'turn.completed', stopReason: 'error' },
  ];
}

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
  const [command, ...args] = harness.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'acp argv is empty');

  const env = launch.cwd ? { ...launch.env, PWD: launch.cwd } : launch.env;
  // As in `runAcp`: no `signal`, so the process is stopped by `close()` alone.
  const child = ctx.spawn(command, args, { cwd: launch.cwd, env });
  const rpc = createRpcClient((frame) => void child.write(frame));

  const queue: AgentEvent[] = [];
  // The attention channel of the turn running now. Between turns nobody can answer.
  let attention: RunOptions['attention'] | undefined;
  const handle = createInboundHandler(
    rpc,
    { attention: () => attention, question: harness.question, permissionFields: harness.permissionFields },
    (event) => queue.push(event),
  );

  // Set when the process ends: a turn must notice that, not wait for a reply that will never come.
  let exitCode: number | undefined;
  void child.exited.then((code) => {
    exitCode = code;
  });

  void pump(ctx.lines(child.stdout), handle).catch(() => undefined);
  if (harness.onStderr) {
    const onStderr = harness.onStderr;
    void (async () => {
      for await (const line of ctx.lines(child.stderr)) onStderr(line);
    })().catch(() => undefined);
  }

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
      child.exited,
      establishSession(rpc, handshake),
    );
  } catch (error) {
    await child.stop();
    throw error;
  }
  const { sessionId } = established;
  let announced = false;

  const session: AgentSession = {
    nativeId: sessionId,

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      attention = turn.attention;
      try {
        // Writing to a process that has exited would fail; the turn ends as a failure instead.
        if (exitCode !== undefined) {
          for (const event of processEnded(label)) yield event;
          return;
        }
        if (!announced) {
          // The setup's facts are reported once, on the first turn, as `runAcp` reports them.
          announced = true;
          yield sessionStartedEvent(established, launch.cwd);
          const commands = commandsFromAcp(established.result?.availableCommands);
          if (commands.length > 0) yield { type: 'commands', commands } satisfies AgentEvent;
        }

        // An inline image is a prompt capability the agent must advertise, as in `runAcp`.
        const content = promptContentFrom(turn.prompt, turn.attachments);
        if (
          !established.negotiated.promptImage &&
          content.some((block) => asRecord(block)?.type === 'image')
        ) {
          throw new DirijenError(
            'ADAPTER_FAILED',
            'this agent does not accept inline image content',
            'initialize.promptCapabilities.image is false; pass the file as a path instead.',
          );
        }

        const prompt = rpc.request('session/prompt', { sessionId, prompt: content });
        let answered = false;
        void prompt.then(() => {
          answered = true;
        });

        // Drain events as they arrive. The turn ends on the prompt's reply, once the queue is empty.
        for (;;) {
          const event = queue.shift();
          if (event) {
            yield event;
            continue;
          }
          if (answered) break;
          if (exitCode !== undefined) {
            for (const event of processEnded(label)) yield event;
            return;
          }
          await new Promise((resolve) => setTimeout(resolve, DRAIN_INTERVAL_MS));
        }

        for (const event of turnEndEvents(await prompt)) yield event;
      } finally {
        attention = undefined;
      }
    },

    async interrupt() {
      // The harness's own cancel lets it end the turn and keep the session. Without one,
      // core's grace timer closes the process, which is the fallback it was built for.
      if (harness.cancel) rpc.notify('session/cancel', { sessionId });
    },

    async setModel(model: string) {
      await answeredWithin(
        `the model '${model}'`,
        CONTROL_REPLY_MS,
        child.exited,
        applyModel(rpc, { ...handshake, model }, sessionId),
      );
    },

    async setMode(mode: string) {
      await answeredWithin(
        `the mode '${mode}'`,
        CONTROL_REPLY_MS,
        child.exited,
        applyMode(rpc, { ...handshake, permissionMode: mode }, sessionId, established.offeredModes),
      );
    },

    async close() {
      child.end();
      await child.stop();
    },
  };
  return session;
}
