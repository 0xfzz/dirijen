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
 * (a wrapper package's permission-frame fixture).
 *
 * Only the subset we need is implemented. Any `sessionUpdate` we do not recognise
 * becomes `raw`, never a crash (ch. 8 §8.3.1).
 *
 * Layout: `transport/protocol.ts` (pure wire mappers), `transport/updates.ts`
 * (session/update handler registry), `transport/rpc.ts` (request/response
 * matching), `transport/handshake.ts` (session setup), `transport/inbound.ts`
 * (agent frames), `transport/turn.ts` (shared process & turn loop).
 */

import type { ToolNormalizerSpec } from '@dirijen/harness-kit';
import { DEFAULT_PROCESS_KILL_GRACE_MS, resolveTimeoutMs } from '@dirijen/platform/timeouts';
import type { AdapterCtx, AgentEvent, ConfigOption, RunOptions } from '@dirijen/protocol/adapter';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import type {
  AcpHoldTimeouts,
  CompactSpec,
  ElicitationSpec,
  ModeLaunchSpec,
  SubagentChannelSpec,
  TaskLivenessSpec,
} from './spec.ts';
import { establishSession, extraModesFromLaunchSpec, resolveAcpArgv } from './transport/handshake.ts';
import type {
  AcpForkSpec,
  AcpModels,
  AcpModes,
  AcpPermissionFields,
  AcpQuestion,
  RpcMessage,
} from './transport/protocol.ts';
import { answeredWithin, DEFAULT_SETUP_REPLY_MS } from './transport/setup-timeout.ts';
import {
  type AcpProcessOptions,
  buildPromptContent,
  initialSessionEvents,
  openAcpProcess,
  streamPromptTurn,
  turnTiming,
} from './transport/turn.ts';
import type { UpdateMarker } from './transport/updates.ts';

// The wire vocabulary stays importable from here, so callers need not know the layout.
export * from './transport/protocol.ts';
export * from './transport/update-text.ts';
export * from './transport/updates.ts';

/** How long a cancelled turn may take to unwind before the tree is stopped. */
export const DEFAULT_CANCEL_GRACE_MS = DEFAULT_PROCESS_KILL_GRACE_MS;

/**
 * Everything a harness contributes to its ACP transport, shared by one-shot
 * turns (`runAcp`) and long-lived sessions (`openAcpSession`).
 */
export interface AcpHarnessOptions {
  /** e.g. `['mytool', 'acp']`. */
  argv: string[];
  /** In-band model listing/switch methods. */
  models?: AcpModels;
  /** In-band mode switch method. */
  modes?: AcpModes;
  /** ACP extension method that branches a session. */
  forkMethod?: AcpForkSpec;
  /** Our canonical mode id -> the agent's own mode id. */
  modeMap?: Record<string, string>;
  /** Extra `initialize.clientCapabilities._meta`, announced verbatim. */
  clientMeta?: Record<string, unknown>;
  /** The spec's filtered config-option mapper. */
  mapConfigOptions?: (source: unknown) => ConfigOption[];
  /** Extra CLI launch flags appended per permission mode. */
  modeLaunchArgs?: Readonly<Record<string, ModeLaunchSpec>>;
  /** How this harness expresses a decision question; absent means it asks none. */
  question?: AcpQuestion | null;
  /** Where permission fields live; absent means ACP-standard fields. */
  permissionFields?: AcpPermissionFields;
  /** Prompt/marker compaction spec supplied by `harnessFor()`. */
  compact?: CompactSpec;
  /** Vendor `session/update` vocabulary this harness uses beyond ACP's own. */
  markers?: UpdateMarker[];
  /** Per-process vendor `session/update` markers, built once for each ACP process. */
  markersFor?: () => UpdateMarker[];
  /** Optional liveness probe for background tasks without structured finish frames. */
  taskLiveness?: TaskLivenessSpec;
  /** How this harness reports child (subagent) sessions, when it runs any. */
  subagents?: SubagentChannelSpec;
  /** How this harness asks the client to fill a form mid-turn. Omit for none. */
  elicitations?: ElicitationSpec;
  /**
   * Send `session/cancel` on abort and let the harness unwind, instead of only
   * killing the process tree. Declared by the spec (`capabilities.cancel`).
   */
  cancel?: boolean;
  /** Receives each line the harness writes to stderr. */
  onStderr?: (line: string) => void;
  /** Optional per-harness tool activity mapper. */
  tools?: ToolNormalizerSpec;
  /** Session setup/control/cancel timeouts, hold durations, poll interval, compact text cap. */
  setupTimeoutMs?: number;
  controlTimeoutMs?: number;
  cancelGraceMs?: number;
  taskPollMs?: number;
  compactTextMaxChars?: number;
  holds?: AcpHoldTimeouts;
  /** Optional stdio transport limits (spawn kill grace, line cleanup timeout). */
  killGraceMs?: number;
  lineCleanupTimeoutMs?: number;
}

export interface AcpRunOptions extends RunOptions, AcpHarnessOptions {}

/**
 * Map one harness config plus per-turn/per-session overrides onto
 * `openAcpProcess` options, so one-shot and long-lived ACP paths cannot drift.
 */
export function processOptionsFromHarness(
  harness: AcpHarnessOptions,
  opts: {
    readonly argv: readonly string[];
    readonly permissionMode?: string | undefined;
    readonly cwd?: string | undefined;
    readonly env?: Record<string, string> | undefined;
    readonly attention: () => RunOptions['attention'] | undefined;
  },
): AcpProcessOptions {
  return {
    argv: resolveAcpArgv(opts.argv, harness.modeLaunchArgs, opts.permissionMode),
    ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(harness.onStderr !== undefined ? { onStderr: harness.onStderr } : {}),
    attention: opts.attention,
    ...(harness.question !== undefined ? { question: harness.question } : {}),
    ...(harness.permissionFields !== undefined ? { permissionFields: harness.permissionFields } : {}),
    markers: markersOf(harness),
    ...(harness.taskLiveness ? { taskLiveness: harness.taskLiveness } : {}),
    ...(harness.subagents ? { subagents: harness.subagents } : {}),
    ...(harness.elicitations ? { elicitations: harness.elicitations } : {}),
    ...(harness.mapConfigOptions ? { mapConfigOptions: harness.mapConfigOptions } : {}),
    ...(harness.tools ? { tools: harness.tools } : {}),
    ...(harness.taskPollMs !== undefined ? { taskPollMs: harness.taskPollMs } : {}),
    ...(harness.killGraceMs !== undefined ? { killGraceMs: harness.killGraceMs } : {}),
    ...(harness.lineCleanupTimeoutMs !== undefined
      ? { lineCleanupTimeoutMs: harness.lineCleanupTimeoutMs }
      : {}),
  };
}

/**
 * Every vendor update marker this harness declared, compaction's first.
 *
 * Compaction keeps its own spec slot because it drives a whole block, but the
 * transport applies one marker list, in declaration order.
 */
export function markersOf(harness: {
  compact?: Pick<CompactSpec, 'marker'>;
  markers?: UpdateMarker[];
  markersFor?: () => UpdateMarker[];
}): UpdateMarker[] {
  return [
    ...(harness.compact?.marker ? [harness.compact.marker] : []),
    ...(harness.markers ?? []),
    ...(harness.markersFor?.() ?? []),
  ];
}

/**
 * Wait for a request to settle, but never longer than `ms`.
 *
 * Used after `session/cancel`: a harness SHOULD answer the prompt promptly, but
 * one that ignores the cancel must not hold the turn open, so the timer wins.
 */
export async function waitForUnwind(promise: Promise<RpcMessage> | undefined, ms: number): Promise<void> {
  if (!promise) return;
  await Effect.runPromise(
    Effect.promise(() =>
      promise.then(
        () => undefined,
        () => undefined,
      ),
    ).pipe(
      Effect.timeoutOption(Duration.millis(Math.max(0, ms))),
      Effect.asVoid,
      Effect.catchCause(() => Effect.void),
    ),
  );
}

/**
 * Run one turn over ACP.
 *
 * The sequence is fixed by the protocol: `initialize` → `session/new` (or
 * `session/load` when resuming) → `session/prompt`, with agent→client requests
 * arriving in between.
 */
export async function* runAcp(
  ctx: AdapterCtx,
  opts: AcpRunOptions,
): AsyncIterable<AgentEvent> & { nativeId?: string } {
  const extraModes = extraModesFromLaunchSpec(opts.modeLaunchArgs);
  const proc = openAcpProcess(
    ctx,
    processOptionsFromHarness(opts, {
      argv: opts.argv,
      cwd: opts.cwd,
      ...(opts.permissionMode !== undefined ? { permissionMode: opts.permissionMode } : {}),
      ...(opts.env !== undefined ? { env: opts.env } : {}),
      attention: () => opts.attention,
    }),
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
    await waitForUnwind(promptPromise, opts.cancelGraceMs ?? DEFAULT_CANCEL_GRACE_MS);
  };

  try {
    const established = await answeredWithin(
      'ACP session setup',
      resolveTimeoutMs(opts.setupTimeoutMs, DEFAULT_SETUP_REPLY_MS),
      proc.child.exited,
      establishSession(proc.rpc, {
        ...opts,
        ...(extraModes.length > 0 ? { extraModes } : {}),
        // The spec names what it can serve; initialize announces exactly that.
        ...(opts.elicitations ? { elicitation: opts.elicitations.capabilities } : {}),
      }),
    );
    const { sessionId } = established;

    // From here an abort is answerable, because we know which session to cancel.
    cancelRequested = (): void => {
      if (!opts.cancel || cancelSent) return;
      cancelSent = true;
      proc.rpc.notify('session/cancel', { sessionId });
    };

    for (const event of initialSessionEvents(established, opts.cwd)) yield event;

    const content = buildPromptContent(established, opts.prompt, opts.attachments);
    yield* streamPromptTurn({
      proc,
      sessionId,
      content,
      label: 'the ACP agent',
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.holds !== undefined ? { holds: opts.holds } : {}),
      onPromptPromise: (p) => {
        promptPromise = p;
      },
      onAbort: politeCancel,
      timing: turnTiming(ctx.clock),
    });

    proc.child.end();
  } finally {
    opts.signal?.removeEventListener('abort', onAbort);
    // Every exit path — completion, abort, a thrown handshake error — stops the
    // whole tree and waits for it; ACP agents are long-lived servers, so without
    // this an aborted turn leaves one running per prompt. Keep cleanup nested so a
    // failing cancel/background close never skips child.stop().
    try {
      if (opts.signal?.aborted) {
        await politeCancel().catch((error: unknown) => {
          ctx.log.debug({ msg: 'acp polite cancel failed', error: String(error) });
        });
      }
    } finally {
      try {
        await proc.closeBackground?.();
      } finally {
        await proc.child.stop();
      }
    }
  }
}
