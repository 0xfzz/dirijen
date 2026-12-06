/**
 * The ACP transport (ch. 8 §8.6) — JSON-RPC 2.0 over stdio.
 *
 * This is the channel that makes **asking** work. exec-NDJSON is one-way: the
 * harness can print, but it has nowhere to ask. ACP is bidirectional, so
 * `session/request_permission` can arrive mid-turn and be answered, which is
 * exactly what attention needs (ch. 9 §9.2).
 *
 * Verified against a real ACP agent — the recorded frames, including a genuine
 * `session/request_permission`, live with that agent's wrapper
 * (`@dirijen/adapter-agy`, test/fixtures/acp-agy-permission.ndjson).
 *
 * Only the subset we need is implemented. Any `sessionUpdate` we do not recognise
 * becomes `raw`, never a crash (ch. 8 §8.3.1).
 *
 * Layout: `transport/protocol.ts` (pure wire mappers), `transport/rpc.ts`
 * (request/response matching), `transport/handshake.ts` (session setup),
 * `transport/inbound.ts` (agent frames).
 * This file is only the turn loop and the process lifecycle.
 */

import type { AgentEvent, CoreCtx, RunOptions } from '@dirijen/core/adapter';
import { DirijenError } from '@dirijen/core/adapter';
import { establishSession, type HandshakeOptions, sessionStartedEvent } from './transport/handshake.ts';
import { createInboundHandler } from './transport/inbound.ts';
import {
  type AcpPermissionFields,
  type AcpQuestion,
  asRecord,
  commandsFromAcp,
  promptContentFrom,
  type RpcMessage,
} from './transport/protocol.ts';
import { createRpcClient } from './transport/rpc.ts';
import { pump, turnEndEvents } from './transport/turn.ts';

// The wire vocabulary stays importable from here, so callers need not know the layout.
export * from './transport/protocol.ts';

/** How long a cancelled turn may take to unwind before the tree is stopped. */
const CANCEL_GRACE_MS = 2000;
/** Pause between drains of the event queue while the prompt is in flight. */
const DRAIN_INTERVAL_MS = 2;

/** The events that end a turn whose process has exited: a failure, never a clean stop. */
function processEnded(): AgentEvent[] {
  return [
    { type: 'error', message: 'the ACP agent ended during a turn', code: 'EXIT_NONZERO', fatal: true },
    { type: 'turn.completed', stopReason: 'error' },
  ];
}

export interface AcpRunOptions
  extends RunOptions,
    Pick<HandshakeOptions, 'models' | 'modes' | 'forkMethod' | 'modeMap'> {
  /** e.g. `['mytool', 'acp']`. */
  argv: string[];
  /** How this harness expresses a decision question; absent means it asks none. */
  question?: AcpQuestion | null;
  /** Where permission fields live; absent means ACP-standard fields. */
  permissionFields?: AcpPermissionFields;
  /**
   * Send `session/cancel` on abort and let the harness unwind, instead of only
   * killing the process tree. Declared by the spec (`capabilities.cancel`).
   */
  cancel?: boolean;
  /** Receives each line the harness writes to stderr. */
  onStderr?: (line: string) => void;
}

/** What a harness is, as the transport needs it: the same for a turn and for a session. */
export type AcpHarnessOptions = Pick<
  AcpRunOptions,
  | 'argv'
  | 'question'
  | 'permissionFields'
  | 'cancel'
  | 'onStderr'
  | 'models'
  | 'modes'
  | 'forkMethod'
  | 'modeMap'
>;

/**
 * Wait for a request to settle, but never longer than `ms`.
 *
 * Used after `session/cancel`: a harness SHOULD answer the prompt promptly, but
 * one that ignores the cancel must not hold the turn open, so the timer wins.
 */
async function waitForUnwind(promise: Promise<RpcMessage> | undefined, ms: number): Promise<void> {
  if (!promise) return;
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      promise.then(
        () => undefined,
        () => undefined,
      ),
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, ms);
        timer.unref();
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Run one turn over ACP.
 *
 * The sequence is fixed by the protocol: `initialize` → `session/new` (or
 * `session/load` when resuming) → `session/prompt`, with agent→client requests
 * arriving in between.
 */
export async function* runAcp(
  ctx: CoreCtx,
  opts: AcpRunOptions,
): AsyncIterable<AgentEvent> & { nativeId?: string } {
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'acp argv is empty');

  const env = opts.cwd ? { ...opts.env, PWD: opts.cwd } : opts.env;
  // Deliberately NO `signal`: `ctx.spawn` would SIGTERM the whole tree the instant
  // the caller aborts, racing — and beating — the `session/cancel` we are about to
  // send. The abort is handled in the turn loop and the `finally`, which send
  // cancel, wait out the grace, and only then stop the tree.
  const child = ctx.spawn(command, args, { cwd: opts.cwd, env });
  const rpc = createRpcClient((frame) => void child.write(frame));
  // Set when the process ends: a turn must notice that, not wait for a reply that will
  // never come. `rpc.request` settles only when the agent answers, so a child that dies
  // mid-turn would otherwise leave the drain loop polling forever.
  let exited = false;
  void child.exited.then(() => {
    exited = true;
  });
  const queue: AgentEvent[] = [];
  const handle = createInboundHandler(
    rpc,
    { attention: () => opts.attention, question: opts.question, permissionFields: opts.permissionFields },
    (event) => queue.push(event),
  );

  // Visible to the `finally`, the only place that can be sure an abort has
  // stopped mattering. Hoisted because the block that assigns them is not the one
  // that reads them.
  let promptPromise: Promise<RpcMessage> | undefined;
  let cancelSent = false;
  let cancelRequested: () => void = () => {};
  const onAbort = (): void => cancelRequested();
  opts.signal?.addEventListener('abort', onAbort, { once: true });

  /** Ask the agent to cancel and let it unwind, bounded — only when declared. */
  const politeCancel = async (): Promise<void> => {
    if (!opts.cancel) return;
    cancelRequested();
    await waitForUnwind(promptPromise, CANCEL_GRACE_MS);
  };

  try {
    // The reader runs for the life of the child and is deliberately not awaited:
    // the turn ends on the prompt RESPONSE, and `child.stop()` in the `finally`
    // closes stdout. Swallowing keeps a stdout that dies mid-frame from becoming
    // an unhandled rejection.
    void pump(ctx.lines(child.stdout), handle).catch(() => undefined);
    if (opts.onStderr) {
      void (async () => {
        for await (const line of ctx.lines(child.stderr)) opts.onStderr?.(line);
      })();
    }

    const established = await establishSession(rpc, opts);
    const { sessionId, negotiated } = established;

    // From here an abort is answerable, because we know which session to cancel.
    cancelRequested = (): void => {
      if (!opts.cancel || cancelSent) return;
      cancelSent = true;
      rpc.notify('session/cancel', { sessionId });
    };

    yield sessionStartedEvent(established, opts.cwd);

    // The catalogue rides on the setup RESPONSE as well as on
    // `available_commands_update`, so a client can paint its palette at once.
    const commands = commandsFromAcp(established.result?.availableCommands);
    if (commands.length > 0) yield { type: 'commands', commands } satisfies AgentEvent;

    // An inline `image` block is a prompt capability the agent must advertise; a
    // `resource_link` is baseline. Refuse rather than send a block it will drop.
    const content = promptContentFrom(opts.prompt, opts.attachments);
    if (!negotiated.promptImage && content.some((block) => asRecord(block)?.type === 'image')) {
      throw new DirijenError(
        'ADAPTER_FAILED',
        'this agent does not accept inline image content',
        'initialize.promptCapabilities.image is false; pass the file as a path instead.',
      );
    }
    const prompt = rpc.request('session/prompt', { sessionId, prompt: content });
    promptPromise = prompt;

    // Drain events as they arrive. The loop ends when the prompt response lands
    // AND the queue is empty, so a chunk emitted just before it is never dropped.
    let promptDone = false;
    void prompt.then(() => {
      promptDone = true;
    });

    for (;;) {
      if (opts.signal?.aborted) {
        // `throwIfAborted` still ends this generator, so the caller records
        // `cancelled` whatever the harness answers.
        await politeCancel();
        opts.signal.throwIfAborted();
      }
      const event = queue.shift();
      if (event) {
        yield event;
        continue;
      }
      if (promptDone) break;
      if (exited) {
        for (const event of processEnded()) yield event;
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, DRAIN_INTERVAL_MS));
    }

    for (const event of turnEndEvents(await prompt)) yield event;

    child.end();
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    // Every exit path — completion, abort, a thrown handshake error — stops the
    // whole tree and waits for it; ACP agents are long-lived servers, so without
    // this an aborted turn leaves one running per prompt. An abort asks the
    // harness to cancel FIRST (ch. 9 §9.4): `session/cancel` lets it drop the turn
    // and keep its session, where a SIGTERM would kill a server only asked to stop.
    if (opts.signal?.aborted) await politeCancel();
    await child.stop();
  }
}
