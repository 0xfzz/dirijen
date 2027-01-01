/**
 * Shared ACP process lifecycle and turn-streaming helpers used by both one-shot
 * turns (`transport.ts`) and long-lived sessions (`session.ts`).
 */

import {
  createEventQueue,
  type EventQueue,
  isRecord,
  obj,
  spawnStdioProcess,
  startLineReader,
  type ToolNormalizerSpec,
} from '@dirijen/harness-kit';
import type {
  AdapterCtx,
  AgentEvent,
  Attachment,
  Child,
  ConfigOption,
  RunOptions,
} from '@dirijen/protocol/adapter';
import { DirijenError } from '@dirijen/protocol/adapter';
import type * as Clock from 'effect/Clock';
import type { ElicitationSpec, SubagentChannelSpec, TaskLivenessSpec } from '../spec.ts';
import { decodeRpcMessage } from './envelope.ts';
import { type EstablishedSession, sessionStartedEvent } from './handshake.ts';
import { createInboundHandler } from './inbound.ts';
import {
  type AcpPermissionFields,
  type AcpQuestion,
  commandsFromAcp,
  promptContentFrom,
  type RpcMessage,
  replyErrorMessage,
} from './protocol.ts';
import { createRpcClient, type RpcClient } from './rpc.ts';
import type { UpdateMarker } from './updates.ts';

/** Parse each stdout line as a frame and hand it on; a torn or foreign line is skipped. */
export async function pump(
  lines: AsyncIterable<string>,
  handle: (message: RpcMessage) => Promise<void>,
): Promise<void> {
  for await (const line of lines) {
    if (!line.trim()) continue;
    const message = decodeRpcMessage(line);
    if (!message) continue;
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
    const message = replyErrorMessage(reply.error);
    return [
      { type: 'error', message: `the harness failed the turn: ${message}`, fatal: true },
      { type: 'turn.completed', stopReason: 'error' },
    ];
  }
  const body = obj(reply.result);
  const usage = obj(body?.['usage']);
  const inputTokens = usage ? count(usage['inputTokens']) : undefined;
  const outputTokens = usage ? count(usage['outputTokens']) : undefined;
  const cachedInputTokens = usage ? count(usage['cachedReadTokens']) : undefined;
  const cacheWriteTokens = usage ? count(usage['cachedWriteTokens']) : undefined;
  const reasoningTokens = usage ? count(usage['thoughtTokens']) : undefined;
  return [
    {
      type: 'turn.completed',
      stopReason: String(body?.['stopReason'] ?? 'end_turn'),
      // `totalTokens` is deliberately not carried: agents sum it differently
      // (some include cached reads, some do not), and the window reading comes
      // from `usage_update`, not from this per-turn tally.
      ...(usage
        ? {
            usage: {
              ...(inputTokens !== undefined ? { inputTokens } : {}),
              ...(outputTokens !== undefined ? { outputTokens } : {}),
              ...(cachedInputTokens !== undefined ? { cachedInputTokens } : {}),
              ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
              ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
            },
          }
        : {}),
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

/**
 * Build the initial events for an established session: `session.started`, the
 * command catalogue, the generic config options (effort included, model and
 * mode already carried by `session.started`), and — when a level was asked
 * for but the current model advertises none — a notice saying so instead of
 * silently running at the default.
 */
export function initialSessionEvents(established: EstablishedSession, cwd: string): AgentEvent[] {
  const events: AgentEvent[] = [sessionStartedEvent(established, cwd)];
  const commands = commandsFromAcp(established.result?.['availableCommands']);
  if (commands.length > 0) events.push({ type: 'commands', commands });
  const configOptions = established.configOptions ?? [];
  if (configOptions.length > 0) events.push({ type: 'config', options: configOptions });
  if (established.effortUnsupported) {
    events.push({
      type: 'notice',
      level: 'warning',
      code: 'EFFORT_UNSUPPORTED',
      message: 'this model does not offer thinking/effort levels, so the requested level was not applied',
    });
  }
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
    content.some((block) => isRecord(block) && block['type'] === 'image')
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
  /** Vendor `session/update` vocabulary, applied on top of ACP's own handlers. */
  markers?: UpdateMarker[];
  /** Optional liveness probe for background tasks without structured finish frames. */
  taskLiveness?: TaskLivenessSpec;
  /** Override liveness poll interval (ms); defaults to taskLiveness.pollMs or 1000. */
  taskPollMs?: number;
  /** How the harness reports child (subagent) sessions, when it runs any. */
  subagents?: SubagentChannelSpec;
  /** How the harness asks for a filled form mid-turn, when it does. */
  elicitations?: Pick<ElicitationSpec, 'ask'>;
  /** The spec's config-option mapper, for `config_options_update` frames. */
  mapConfigOptions?: (source: unknown) => ConfigOption[];
  /** Optional per-harness tool activity mapper. */
  tools?: ToolNormalizerSpec;
  /** Optional Effect clock for deterministic request timeouts. */
  clock?: Clock.Clock;
  /** Optional grace period forwarded to ctx.spawn tree termination. */
  killGraceMs?: number;
  /** Optional line-reader cleanup timeout (ms). */
  lineCleanupTimeoutMs?: number;
}

export interface AcpProcess {
  readonly child: Child;
  readonly rpc: RpcClient;
  readonly queue: EventQueue<AgentEvent>;
  exitCode(): number | undefined;
  /** Child sessions the harness opened and has not closed yet. */
  openSubagents(): string[];
  /** Stop tracking children (a turn gave up waiting for them, so they must not hold the next turn open). */
  forgetSubagents(agentIds: readonly string[]): void;
  /** Background tasks (backgrounded shells) the harness opened and has not closed yet, oldest first. */
  openTasks(): string[];
  /** Stop tracking background tasks (a turn gave up waiting for them, so they must not hold the next turn open). */
  forgetTasks(taskIds: readonly string[]): void;
  /** Open tasks whose tracked OS process has already exited (when `taskLiveness` is configured). */
  deadTasks?(): string[];
  /** Polling interval for `deadTasks()`, or `undefined` when no open task has a tracked PID. */
  taskPollMs?(): number | undefined;
  /** Cancel and await tracked inbound question dispatches. */
  closeBackground?(): Promise<void>;
}

/**
 * Spawn an ACP child process and wire its stdout/stderr pumps, JSON-RPC client,
 * inbound handler, and wake-based event queue.
 */
export function openAcpProcess(ctx: AdapterCtx, opts: AcpProcessOptions): AcpProcess {
  const spawned = spawnStdioProcess(ctx, {
    argv: opts.argv,
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
    emptyArgvMessage: 'acp argv is empty',
    onStderr: (line) => {
      if (opts.onStderr) opts.onStderr(line);
      else ctx.log.debug({ msg: 'acp stderr', line });
    },
    // Deliberately NO `signal`: `ctx.spawn` would SIGTERM the whole tree the instant
    // the caller aborts, racing `session/cancel`. Stopping the tree happens explicitly.
  });
  const { child } = spawned;
  const rpc = createRpcClient((frame) => void child.write(frame), {
    ...(opts.clock !== undefined ? { clock: opts.clock } : {}),
  });
  const queue = createEventQueue<AgentEvent>();
  const openSubagents = new Set<string>();
  const openTasks = new Set<string>();
  const taskPids = new Map<string, number>();
  const taskLiveness = opts.taskLiveness;
  const taskPollMs = opts.taskPollMs ?? taskLiveness?.pollMs ?? DEFAULT_TASK_POLL_MS;
  const onTaskUpdate = taskLiveness
    ? (update: Record<string, unknown>): void => {
        try {
          const found = taskLiveness.pidFromUpdate(update);
          if (!found || !openTasks.has(found.taskId)) return;
          if (typeof found.pid === 'number' && Number.isSafeInteger(found.pid) && found.pid > 0) {
            taskPids.set(found.taskId, found.pid);
          }
        } catch (error) {
          ctx.log.debug({ msg: 'acp task pid extraction failed', error: String(error) });
        }
      }
    : undefined;

  let exitCode: number | undefined;
  let closeBackground: () => Promise<void> = async () => {};
  void child.exited.then((code) => {
    exitCode = code;
    rpc.rejectAll('the ACP agent exited');
    queue.wake();
    void closeBackground();
  });

  const handle = createInboundHandler(
    rpc,
    {
      attention: opts.attention,
      ...(opts.question !== undefined ? { question: opts.question } : {}),
      ...(opts.permissionFields !== undefined ? { permissionFields: opts.permissionFields } : {}),
      ...(opts.markers !== undefined ? { markers: opts.markers } : {}),
      ...(opts.subagents !== undefined ? { subagents: opts.subagents } : {}),
      ...(opts.elicitations ? { elicitations: opts.elicitations } : {}),
      ...(opts.mapConfigOptions ? { mapConfigOptions: opts.mapConfigOptions } : {}),
      ...(opts.tools ? { tools: opts.tools } : {}),
      ...(onTaskUpdate ? { onTaskUpdate } : {}),
      log: ctx.log,
    },
    (event) => {
      // A marker that recognised a completion wake may not carry the task id
      // in its frame (the harness's wake text names the output, not the
      // shell). An id-less finish resolves to the oldest task still open;
      // with none open it is dropped, never queued as an anonymous finish.
      let resolved = event;
      if (resolved.type === 'task.finished' && resolved.taskId === '') {
        const oldest = openTasks.values().next().value as string | undefined;
        if (oldest === undefined) return;
        resolved = { ...resolved, taskId: oldest };
      }
      trackSubagent(openSubagents, resolved);
      trackTask(openTasks, resolved);
      if (resolved.type === 'task.finished' && resolved.taskId !== '') taskPids.delete(resolved.taskId);
      queue.push(resolved);
    },
  );

  closeBackground = () => handle.close();
  startLineReader({
    ctx,
    stream: child.stdout,
    label: 'acp',
    name: 'stdout',
    ...(opts.lineCleanupTimeoutMs !== undefined ? { cleanupTimeoutMs: opts.lineCleanupTimeoutMs } : {}),
    onLine: async (line) => {
      if (!line.trim()) return;
      const message = decodeRpcMessage(line);
      if (!message) return;
      await handle(message);
    },
    onError: () => undefined,
    onEnd: () => {
      rpc.rejectAll('the ACP agent stdout closed');
      queue.wake();
      void closeBackground();
    },
  });

  return {
    child,
    rpc,
    queue,
    exitCode: () => exitCode,
    openSubagents: () => [...openSubagents],
    forgetSubagents: (agentIds) => {
      for (const agentId of agentIds) openSubagents.delete(agentId);
    },
    openTasks: () => [...openTasks],
    forgetTasks: (taskIds) => {
      for (const taskId of taskIds) {
        openTasks.delete(taskId);
        taskPids.delete(taskId);
      }
    },
    deadTasks: () => {
      if (!taskLiveness || taskPids.size === 0) return [];
      const dead: string[] = [];
      for (const taskId of openTasks) {
        const pid = taskPids.get(taskId);
        if (pid === undefined) continue;
        let alive = true;
        try {
          alive = taskLiveness.isAlive(pid);
        } catch (error) {
          ctx.log.debug({ msg: 'acp task liveness probe failed', error: String(error) });
        }
        if (!alive) dead.push(taskId);
      }
      return dead;
    },
    taskPollMs: () => {
      if (!taskLiveness) return undefined;
      for (const taskId of openTasks) {
        if (taskPids.has(taskId)) return taskPollMs;
      }
      return undefined;
    },
    closeBackground: () => closeBackground(),
  };
}

/**
 * Keep the open-child set current from the events themselves.
 *
 * Tracking the EVENTS rather than the wire frames is what lets a child be
 * recognised however the wrapper maps it: the transport only needs the two
 * lifecycle events every mapping already produces.
 */
function trackSubagent(open: Set<string>, event: AgentEvent): void {
  if (event.type === 'subagent.started') open.add(event.agentId);
  else if (event.type === 'subagent.finished') open.delete(event.agentId);
}

/** The same event-driven tracking for background tasks, so a wrapper's mapping is all the transport needs. */
function trackTask(open: Set<string>, event: AgentEvent): void {
  if (event.type === 'task.started') open.add(event.taskId);
  else if (event.type === 'task.finished' && event.taskId !== '') open.delete(event.taskId);
}

/**
 * Forget still-open children/tasks and close them as cancelled in the
 * transcript. Forgetting without a finish would strand their blocks at
 * `running` (and let ghosts hold the NEXT turn open); a finish restored
 * later by an explicit frame still lands as it arrives.
 */
async function* closeOpenLifetimes(
  proc: AcpProcess,
  children: readonly string[],
  tasks: readonly string[],
): AsyncIterable<AgentEvent> {
  if (children.length > 0) proc.forgetSubagents(children);
  if (tasks.length > 0) proc.forgetTasks(tasks);
  for (const agentId of children) yield { type: 'subagent.finished', agentId, status: 'cancelled' };
  for (const taskId of tasks) yield { type: 'task.finished', taskId, status: 'cancelled' };
}

export interface StreamPromptOptions {
  proc: AcpProcess;
  sessionId: string;
  content: unknown[];
  label: string;
  signal?: AbortSignal;
  onPromptPromise?: (promise: Promise<RpcMessage>) => void;
  onAbort?: () => Promise<void>;
  /**
   * Hold/tail durations, overridable so tests can exercise ceiling expiry
   * and abort-during-hold without waiting out the production ceilings.
   */
  holds?: {
    subagentMs?: number;
    backgroundTaskMs?: number;
    tailQuietMs?: number;
    backgroundTailQuietMs?: number;
  };
  /** Clock/timer seam for hold deadlines; defaults to the host clock and timers. */
  timing?: TurnTiming;
}

/**
 * Injectable time/timer seam for the turn hold loop.
 *
 * `now` anchors the hold deadline to the caller's clock (`AdapterCtx.clock` in
 * production), and `schedule` arms one one-shot timer and returns the function
 * that clears it. Tests drive both with a fake clock to exercise deadlines
 * without waiting out the production ceilings.
 */
export interface TurnTiming {
  now(): number;
  schedule(callback: () => void, ms: number): () => void;
}

/** Build a turn timing seam from an optional injected clock plus the host timers. */
export function turnTiming(clock?: Pick<AdapterCtx['clock'], 'now'>): TurnTiming {
  return {
    now: () => (clock !== undefined ? clock.now() : Date.now()),
    schedule: (callback, ms) => {
      const timer = setTimeout(callback, Math.max(0, ms));
      return () => clearTimeout(timer);
    },
  };
}

const DEFAULT_TIMING = turnTiming();

/** Default quiet period after a settled turn reply before ending the turn. */
export const DEFAULT_TAIL_QUIET_MS = 150;

/**
 * How long a settled turn keeps reading for the frames still in flight.
 *
 * Updates for one step are not guaranteed to share a tick with the reply that
 * ends it. A short quiet period costs nothing a person can notice and stops the
 * last frame or two from being handed to the NEXT turn, where they would land in
 * the wrong conversation step.
 */
const TAIL_QUIET_MS = DEFAULT_TAIL_QUIET_MS;

/**
 * How long a live subagent may hold a turn open, at most.
 *
 * `session/prompt` answers for the PARENT's execution, so a harness that runs
 * subagents can answer while a child is still working — and the child's frames
 * keep arriving after that reply. Ending the turn on the reply alone is what made
 * a turn look finished in the middle of the run: the rest of the work was still
 * in the queue, unrendered, and surfaced later out of context. The ceiling exists
 * only so a child that never reports done cannot pin a session at `working`.
 */
export const SUBAGENT_HOLD_MS = 10 * 60_000;
export const DEFAULT_SUBAGENT_HOLD_MS = SUBAGENT_HOLD_MS;

/**
 * How long a background task may hold a turn open, at most.
 *
 * A shell that outlives its tool timeout is moved to the background: the tool
 * call completes, the agent ends its turn saying it will resume when the
 * command finishes — and the harness does resume it, emitting frames after
 * the prompt reply. Ending on the reply alone is the same false "finished"
 * as the subagent case: the session idles while a build still runs, and the
 * completion lands in the NEXT turn, out of context. Shell work (installs,
 * builds, resolves) runs longer than a subagent step, so the ceiling is
 * longer; an interrupt frees the turn immediately, ceiling or not.
 */
export const BACKGROUND_TASK_HOLD_MS = 30 * 60_000;
export const DEFAULT_BACKGROUND_TASK_HOLD_MS = BACKGROUND_TASK_HOLD_MS;

/**
 * The final quiet after a background-held turn's tasks finish. The agent's
 * continuation after the wake has no prompt reply to bound it, and a model
 * pause between continuation frames is routine — the 150 ms tail that
 * suffices after a reply would cut that continuation in half.
 */
export const BACKGROUND_TAIL_QUIET_MS = 3_000;
export const DEFAULT_BACKGROUND_TAIL_QUIET_MS = BACKGROUND_TAIL_QUIET_MS;

/** Default interval between OS PID liveness checks for settled turns with tracked background tasks. */
export const DEFAULT_TASK_POLL_MS = 1_000;

/**
 * Wait for the next queued event, the caller's abort, or `deadline` — whichever
 * first, using the injected timing seam.
 *
 * One abort controller and one timer per wait: the timer is cleared on every
 * exit path (event, abort, or timeout), and the deadline is absolute so
 * re-entering a hold after a held event never restarts its timeout.
 */
async function waitForEvent(
  queue: EventQueue<AgentEvent>,
  signal: AbortSignal | undefined,
  deadline: number,
  timing: TurnTiming,
): Promise<void> {
  if (signal?.aborted) return;
  const wait = new AbortController();
  const onAbort = (): void => wait.abort(signal?.reason);
  signal?.addEventListener('abort', onAbort, { once: true });
  let cancelTimer: (() => void) | undefined;
  let resolveTimeout: (() => void) | undefined;
  const timeout = new Promise<void>((resolve) => {
    resolveTimeout = resolve;
    cancelTimer = timing.schedule(
      () => {
        wait.abort();
        resolve();
      },
      Math.max(0, deadline - timing.now()),
    );
  });
  try {
    await Promise.race([queue.wait(wait.signal), timeout]);
  } finally {
    cancelTimer?.();
    resolveTimeout?.();
    signal?.removeEventListener('abort', onAbort);
    wait.abort();
  }
}

/** Send `session/prompt` and yield events via the wake-based queue until the turn completes. */
export async function* streamPromptTurn(opts: StreamPromptOptions): AsyncIterable<AgentEvent> {
  const { proc, sessionId, content, label, signal, onPromptPromise, onAbort } = opts;
  const timing = opts.timing ?? DEFAULT_TIMING;
  const subagentHoldMs = opts.holds?.subagentMs ?? DEFAULT_SUBAGENT_HOLD_MS;
  const backgroundTaskHoldMs = opts.holds?.backgroundTaskMs ?? DEFAULT_BACKGROUND_TASK_HOLD_MS;
  const tailQuietMs = opts.holds?.tailQuietMs ?? TAIL_QUIET_MS;
  const backgroundTailQuietMs = opts.holds?.backgroundTailQuietMs ?? DEFAULT_BACKGROUND_TAIL_QUIET_MS;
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

  // When the harness answered, so the hold and the tail can both be bounded.
  let settledAt: number | undefined;
  // A background task held this turn past the harness's reply: its tail gets
  // the longer quiet period, because no reply bounds the continuation.
  let heldForBackground = false;
  // Settled-and-empty was observed, so the next agent text is a harness wake
  // (a resumed continuation), not frames that were merely in flight.
  let awaitingWake = false;
  let inferredForWake = false;

  for (;;) {
    if (signal?.aborted) {
      // An interrupted turn stops tracking its background tasks AND its
      // subagents: either may outlive the turn in the harness, but neither
      // must hold the NEXT turn open from beyond the grave. Both are closed
      // as cancelled in the transcript (the ceiling path does the same);
      // forgetting them without a finish would leave their blocks `running`.
      const children = proc.openSubagents();
      const tasks = proc.openTasks();
      yield* closeOpenLifetimes(proc, children, tasks);
      await onAbort?.();
      signal.throwIfAborted();
    }
    const event = proc.queue.shift();
    if (event) {
      // The harness woke the session because a background task finished, but
      // sent no structured finish (its wake text names the output, not the
      // shell) — unless a spec marker already queued an explicit finish
      // right behind this chunk. Infer the oldest open task's end; an
      // explicit finish still lands as it arrives.
      if (
        promptSettled &&
        awaitingWake &&
        !inferredForWake &&
        event.type === 'text.delta' &&
        event.agentId === undefined &&
        proc.queue.peek()?.type !== 'task.finished'
      ) {
        const [oldest] = proc.openTasks();
        if (oldest !== undefined) {
          proc.forgetTasks([oldest]);
          inferredForWake = true;
          yield { type: 'task.finished', taskId: oldest, status: 'ok' };
        }
      }
      // One inference per wake generation. The guard is re-armed by an
      // EXPLICIT task lifecycle event (a structured finish, or a new task
      // starting) — never by the queue draining: a generation gap between
      // continuation chunks of the SAME wake also drains the queue, and
      // re-arming there spuriously finishes the next-oldest task. A second
      // marker-less completion in the same generation degrades to the
      // ceiling close below instead of misattributing the finish.
      if (event.type === 'task.started' || event.type === 'task.finished') inferredForWake = false;
      yield event;
      continue;
    }
    if (promptSettled) {
      if (proc.exitCode() === undefined) {
        const now = timing.now();
        settledAt ??= now;
        const held = now - settledAt;
        // Close any background task whose OS process has already exited
        // (some harnesses resume internally without emitting a structured
        // finish frame over ACP).
        const dead = proc.deadTasks?.() ?? [];
        if (dead.length > 0) {
          heldForBackground = true;
          proc.forgetTasks(dead);
          for (const taskId of dead) yield { type: 'task.finished', taskId, status: 'ok' };
        }
        const children = proc.openSubagents();
        const tasks = proc.openTasks();
        if (tasks.length > 0) heldForBackground = true;
        // A live child or background shell is unfinished work, so the turn
        // stays open for it — bounded by the longest applicable ceiling
        // (shells run longer than a subagent step).
        const ceiling = Math.max(
          children.length > 0 ? subagentHoldMs : 0,
          tasks.length > 0 ? backgroundTaskHoldMs : 0,
        );
        if ((children.length > 0 || tasks.length > 0) && held < ceiling) {
          awaitingWake = true;
          const deadline = settledAt + ceiling;
          const pollMs = tasks.length > 0 ? proc.taskPollMs?.() : undefined;
          const waitDeadline = pollMs !== undefined ? Math.min(deadline, timing.now() + pollMs) : deadline;
          await waitForEvent(proc.queue, signal, waitDeadline, timing);
          continue;
        }
        if (children.length === 0 && tasks.length === 0) {
          awaitingWake = true;
          const quietMs = heldForBackground ? backgroundTailQuietMs : tailQuietMs;
          await waitForEvent(proc.queue, signal, timing.now() + quietMs, timing);
          if (proc.queue.size > 0) continue;
        } else {
          // Forgotten, not just reported: work that outlives this turn must
          // not hold every later turn open for another full hold. Closing via
          // closeOpenLifetimes forgets AND finishes cancelled — forgetting a
          // child without a finish would strand its block at `running` in
          // the transcript until a late frame happened to land.
          yield* closeOpenLifetimes(proc, children, tasks);
          const parts: string[] = [];
          if (children.length > 0) {
            parts.push(
              `${children.length} subagent${children.length === 1 ? ' was' : 's were'} still running`,
            );
          }
          if (tasks.length > 0) {
            parts.push(
              `${tasks.length} background task${tasks.length === 1 ? ' was' : 's were'} still running`,
            );
          }
          yield {
            type: 'notice',
            level: 'warning',
            message: `the turn ended while ${parts.join(', ')}`,
          };
        }
      }
      if (proc.exitCode() !== undefined) {
        // The process died with work still open — the hold above is gated on
        // the process being alive, so this exit skipped it entirely. Close
        // the lifetimes cancelled instead of stranding them at `running`.
        yield* closeOpenLifetimes(proc, proc.openSubagents(), proc.openTasks());
      }
      if (promptReply !== undefined) {
        for (const endEvent of turnEndEvents(promptReply)) yield endEvent;
      } else if (proc.exitCode() !== undefined || promptError !== undefined) {
        for (const endEvent of processEnded(label)) yield endEvent;
      }
      break;
    }
    if (proc.exitCode() !== undefined) {
      // Died before the prompt even settled: same stranded-lifetime hazard.
      yield* closeOpenLifetimes(proc, proc.openSubagents(), proc.openTasks());
      for (const endEvent of processEnded(label)) yield endEvent;
      break;
    }
    await proc.queue.wait(signal);
  }
}
