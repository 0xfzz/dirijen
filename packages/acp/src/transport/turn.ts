/**
 * Shared ACP process lifecycle and turn-streaming helpers used by both one-shot
 * turns (`transport.ts`) and long-lived sessions (`session.ts`).
 */
import type { AgentEvent, Attachment, Child, CoreCtx, RunOptions } from '@dirijen/core/adapter';
import { DirijenError } from '@dirijen/core/adapter';
import { createEventQueue, type EventQueue, isRecord, obj } from '@dirijen/exec';
import { type EstablishedSession, sessionStartedEvent } from './handshake.ts';
import { createInboundHandler } from './inbound.ts';
import {
  type AcpPermissionFields,
  type AcpQuestion,
  type CompactionMarker,
  commandsFromAcp,
  promptContentFrom,
  type RpcMessage,
} from './protocol.ts';
import { createRpcClient, type RpcClient } from './rpc.ts';

/** Parse each stdout line as a frame and hand it on; a torn or foreign line is skipped. */
export async function pump(
  lines: AsyncIterable<string>,
  handle: (message: RpcMessage) => Promise<void>,
): Promise<void> {
  for await (const line of lines) {
    if (!line.trim()) continue;
    let message: RpcMessage;
    try {
      message = JSON.parse(line) as RpcMessage;
    } catch {
      continue;
    }
    await handle(message);
  }
}

const count = (value: unknown): number | undefined => (typeof value === 'number' ? value : undefined);

/**
 * The events that end a turn, from the reply to its `session/prompt`.
 *
 * A JSON-RPC error is a failed turn, never a clean stop: reading it as `end_turn`
 * would report a failure as success.
 */
export function turnEndEvents(reply: RpcMessage): AgentEvent[] {
  if (reply.error !== undefined) {
    const message = String(obj(reply.error)?.message ?? JSON.stringify(reply.error));
    return [
      { type: 'error', message: `the harness failed the turn: ${message}`, fatal: true },
      { type: 'turn.completed', stopReason: 'error' },
    ];
  }
  const body = obj(reply.result);
  const usage = obj(body?.usage);
  return [
    {
      type: 'turn.completed',
      stopReason: String(body?.stopReason ?? 'end_turn'),
      usage: usage
        ? {
            inputTokens: count(usage.inputTokens),
            outputTokens: count(usage.outputTokens),
            cachedInputTokens: count(usage.cachedReadTokens),
          }
        : undefined,
    },
  ];
}

/** The events that end a turn whose process has exited: a failure, never a clean stop. */
export function processEnded(label: string): AgentEvent[] {
  return [
    { type: 'error', message: `${label} ended during a turn`, code: 'EXIT_NONZERO', fatal: true },
    { type: 'turn.completed', stopReason: 'error' },
  ];
}

/** Build the initial `session.started` and optional `commands` events for an established session. */
export function initialSessionEvents(established: EstablishedSession, cwd: string): AgentEvent[] {
  const events: AgentEvent[] = [sessionStartedEvent(established, cwd)];
  const commands = commandsFromAcp(established.result?.availableCommands);
  if (commands.length > 0) events.push({ type: 'commands', commands });
  return events;
}

/** Build `session/prompt` content blocks and enforce advertised inline-image capability. */
export function buildPromptContent(
  established: EstablishedSession,
  prompt: string,
  attachments: Attachment[] | undefined,
): unknown[] {
  const content = promptContentFrom(prompt, attachments);
  if (
    !established.negotiated.promptImage &&
    content.some((block) => isRecord(block) && block.type === 'image')
  ) {
    throw new DirijenError(
      'ADAPTER_FAILED',
      'this agent does not accept inline image content',
      'initialize.promptCapabilities.image is false; pass the file as a path instead.',
    );
  }
  return content;
}

export interface AcpProcessOptions {
  argv: string[];
  cwd?: string;
  env?: Record<string, string>;
  onStderr?: (line: string) => void;
  attention: () => RunOptions['attention'] | undefined;
  question?: AcpQuestion | null;
  permissionFields?: AcpPermissionFields;
  compactionMarker?: CompactionMarker;
}

export interface AcpProcess {
  readonly child: Child;
  readonly rpc: RpcClient;
  readonly queue: EventQueue<AgentEvent>;
  exitCode(): number | undefined;
}

/**
 * Spawn an ACP child process and wire its stdout/stderr pumps, JSON-RPC client,
 * inbound handler, and wake-based event queue.
 */
export function openAcpProcess(ctx: CoreCtx, opts: AcpProcessOptions): AcpProcess {
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'acp argv is empty');

  const env = opts.cwd ? { ...opts.env, PWD: opts.cwd } : opts.env;
  // Deliberately NO `signal`: `ctx.spawn` would SIGTERM the whole tree the instant
  // the caller aborts, racing `session/cancel`. Stopping the tree happens explicitly.
  const child = ctx.spawn(command, args, { cwd: opts.cwd, env });
  const rpc = createRpcClient((frame) => void child.write(frame));
  const queue = createEventQueue<AgentEvent>();

  let exitCode: number | undefined;
  void child.exited.then((code) => {
    exitCode = code;
    rpc.rejectAll('the ACP agent exited');
    queue.wake();
  });

  const handle = createInboundHandler(
    rpc,
    {
      attention: opts.attention,
      question: opts.question,
      permissionFields: opts.permissionFields,
      compactionMarker: opts.compactionMarker,
      log: ctx.log,
    },
    (event) => queue.push(event),
  );

  void pump(ctx.lines(child.stdout), handle)
    .catch(() => undefined)
    .finally(() => {
      rpc.rejectAll('the ACP agent stdout closed');
      queue.wake();
    });

  void (async () => {
    for await (const line of ctx.lines(child.stderr)) {
      if (opts.onStderr) opts.onStderr(line);
      else ctx.log.debug({ msg: 'acp stderr', line });
    }
  })().catch(() => undefined);

  return {
    child,
    rpc,
    queue,
    exitCode: () => exitCode,
  };
}

export interface StreamPromptOptions {
  proc: AcpProcess;
  sessionId: string;
  content: unknown[];
  label: string;
  signal?: AbortSignal;
  onPromptPromise?: (promise: Promise<RpcMessage>) => void;
  onAbort?: () => Promise<void>;
}

/** Send `session/prompt` and yield events via the wake-based queue until the turn completes. */
export async function* streamPromptTurn(opts: StreamPromptOptions): AsyncIterable<AgentEvent> {
  const { proc, sessionId, content, label, signal, onPromptPromise, onAbort } = opts;
  const prompt = proc.rpc.request('session/prompt', { sessionId, prompt: content });
  onPromptPromise?.(prompt);

  let promptReply: RpcMessage | undefined;
  let promptError: unknown;
  let promptSettled = false;

  void prompt.then(
    (reply) => {
      promptReply = reply;
      promptSettled = true;
      proc.queue.wake();
    },
    (error: unknown) => {
      promptError = error;
      promptSettled = true;
      proc.queue.wake();
    },
  );

  for (;;) {
    if (signal?.aborted) {
      await onAbort?.();
      signal.throwIfAborted();
    }
    const event = proc.queue.shift();
    if (event) {
      yield event;
      continue;
    }
    if (promptSettled) {
      if (promptReply !== undefined) {
        for (const endEvent of turnEndEvents(promptReply)) yield endEvent;
      } else if (proc.exitCode() !== undefined || promptError !== undefined) {
        for (const endEvent of processEnded(label)) yield endEvent;
      }
      return;
    }
    if (proc.exitCode() !== undefined) {
      for (const endEvent of processEnded(label)) yield endEvent;
      return;
    }
    await proc.queue.wait(signal);
  }
}
