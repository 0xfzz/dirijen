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

import type { AdapterCtx, AgentEvent, RunOptions } from '@dirijen/protocol/adapter';
import { Duration, Effect } from 'effect';
import type {
  CompactSpec,
  ElicitationSpec,
  ModeLaunchSpec,
  SubagentChannelSpec,
  TaskLivenessSpec,
} from './spec.ts';
import {
  establishSession,
  extraModesFromLaunchSpec,
  type HandshakeOptions,
  resolveAcpArgv,
} from './transport/handshake.ts';
import type { AcpPermissionFields, AcpQuestion, RpcMessage } from './transport/protocol.ts';
import {
  buildPromptContent,
  initialSessionEvents,
  openAcpProcess,
  streamPromptTurn,
} from './transport/turn.ts';
import type { UpdateMarker } from './transport/updates.ts';

// The wire vocabulary stays importable from here, so callers need not know the layout.
export * from './transport/protocol.ts';
export * from './transport/updates.ts';

/** How long a cancelled turn may take to unwind before the tree is stopped. */
const CANCEL_GRACE_MS = 2000;

export interface AcpRunOptions
  extends RunOptions,
    Pick<
      HandshakeOptions,
      'models' | 'modes' | 'forkMethod' | 'modeMap' | 'clientMeta' | 'mapConfigOptions'
    > {
  /** e.g. `['mytool', 'acp']`. */
  argv: string[];
  /** Extra CLI launch flags appended per permission mode. */
  modeLaunchArgs?: Readonly<Record<string, ModeLaunchSpec>>;
  /** How this harness expresses a decision question; absent means it asks none. */
  question?: AcpQuestion | null;
  /** Where permission fields live; absent means ACP-standard fields. */
  permissionFields?: AcpPermissionFields;
  /** Prompt/marker compaction spec supplied by `harnessFor()`. */
  compact?: Pick<CompactSpec, 'marker'>;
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
  | 'modeLaunchArgs'
  | 'forkMethod'
  | 'modeMap'
  | 'clientMeta'
  | 'markers'
  | 'markersFor'
  | 'taskLiveness'
  | 'subagents'
  | 'elicitations'
  | 'mapConfigOptions'
> & {
  /** Prompt that asks the harness to compact; absent means no compaction. */
  compact?: CompactSpec;
};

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
  const proc = openAcpProcess(ctx, {
    argv: resolveAcpArgv(opts.argv, opts.modeLaunchArgs, opts.permissionMode),
    cwd: opts.cwd,
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.onStderr !== undefined ? { onStderr: opts.onStderr } : {}),
    attention: () => opts.attention,
    ...(opts.question !== undefined ? { question: opts.question } : {}),
    ...(opts.permissionFields !== undefined ? { permissionFields: opts.permissionFields } : {}),
    markers: markersOf(opts),
    ...(opts.taskLiveness ? { taskLiveness: opts.taskLiveness } : {}),
    ...(opts.subagents ? { subagents: opts.subagents } : {}),
    ...(opts.elicitations ? { elicitations: opts.elicitations } : {}),
    ...(opts.mapConfigOptions ? { mapConfigOptions: opts.mapConfigOptions } : {}),
  });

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
    const established = await establishSession(proc.rpc, {
      ...opts,
      ...(extraModes.length > 0 ? { extraModes } : {}),
      // The spec names what it can serve; initialize announces exactly that.
      ...(opts.elicitations ? { elicitation: opts.elicitations.capabilities } : {}),
    });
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
      onPromptPromise: (p) => {
        promptPromise = p;
      },
      onAbort: politeCancel,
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
