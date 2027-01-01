/**
 * An exec spec's long-lived session: one process, many turns (G1 for exec harnesses).
 *
 * Each turn is one frame on stdin, and the turn's events are read off stdout up to
 * its end. The same mapping rules and control channel a per-turn process uses apply,
 * compiled per turn so each turn carries its own attention binding.
 */
import { isRecord } from '@dirijen/harness-kit';
import { resolveTimeoutMs } from '@dirijen/platform/timeouts';
import {
  type AdapterCtx,
  type AgentEvent,
  type AgentSession,
  DirijenError,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import * as Cause from 'effect/Cause';
import * as Duration from 'effect/Duration';
import * as Effect from 'effect/Effect';
import * as Exit from 'effect/Exit';
import * as Option from 'effect/Option';
import * as Scope from 'effect/Scope';
import { type ExecControlFailure, ExecControlRefusedError, ExecControlTimeoutError } from '../errors.ts';
import type { ExecAdapterSpec, Line } from '../spec.ts';
import { type ExecProcess, openExecProcess } from '../transport/exec-process.ts';
import { safeMapLine } from '../transport/spawn-exec.ts';
import {
  buildLaunch,
  compileRulesForSpec,
  mcpServerConfig,
  removeStagedFiles,
  stageJsonFile,
} from './common.ts';

/** How long a control request waits for its answer before the operation fails. */
export const DEFAULT_CONTROL_REPLY_MS = 10_000;

export interface OpenExecSessionOptions {
  /** Override how long control requests (`setModel`, `setMode`) wait for a reply. */
  controlTimeoutMs?: number;
  /** Optional grace period forwarded to ctx.spawn tree termination. */
  killGraceMs?: number;
}

export async function openExecSession(
  ctx: AdapterCtx,
  spec: ExecAdapterSpec,
  launch: SessionLaunch,
  opts: OpenExecSessionOptions = {},
): Promise<AgentSession> {
  const frames = spec.session;
  if (!frames) throw new DirijenError('ADAPTER_INVALID', `adapter '${spec.id}' declares no session`);

  // One scope owns both cleanup obligations (staged MCP config + child process).
  // Acquisition failures close it immediately; `close()` closes it later in
  // reverse order (process stopped, then staged secrets removed).
  const scope = await Effect.runPromise(Scope.make());
  const closeScope = (): Promise<void> => Effect.runPromise(Scope.close(scope, Exit.void));

  let staged: { mcpConfig?: string };
  let process: ExecProcess;
  try {
    staged = {};
    if (spec.launch.mcpConfig?.file === 'json' && launch.mcpServers?.length) {
      const path = await Effect.runPromise(
        Effect.acquireRelease(
          Effect.tryPromise(() =>
            stageJsonFile(ctx, { mcpServers: mcpServerConfig(launch.mcpServers ?? []) }, 'mcp'),
          ),
          (stagedPath) => Effect.promise(() => removeStagedFiles(ctx, [stagedPath])),
        ).pipe(Scope.provide(scope)),
      );
      staged.mcpConfig = path;
    }

    const built = buildLaunch(spec, { ...launch, prompt: '' }, staged, 'session');
    process = await Effect.runPromise(
      Effect.acquireRelease(
        Effect.sync(() =>
          openExecProcess(ctx, {
            argv: built.argv,
            cwd: launch.cwd,
            ...(launch.env !== undefined ? { env: launch.env } : {}),
            ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
            onStderr: (line) => ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
          }),
        ),
        (opened) => Effect.promise(() => opened.stop()),
      ).pipe(Scope.provide(scope)),
    );
  } catch (error) {
    await closeScope().catch(() => undefined);
    throw error;
  }

  let nativeId: string | null = launch.resume ?? null;
  let requestSeq = 0;
  const nextRequestId = (): string => {
    requestSeq += 1;
    return `dirijen-${spec.id}-${requestSeq}`;
  };
  const reply = (data: string): void => process.write(data);
  const controlTimeoutMs = resolveTimeoutMs(opts.controlTimeoutMs, DEFAULT_CONTROL_REPLY_MS);

  // Share one in-flight `process.next()` promise so a timed-out `control()` race
  // never leaves a competing `lines.next()` waiter behind.
  let inFlightNext: Promise<string | null> | undefined;
  const nextLine = (): Promise<string | null> => {
    inFlightNext ??= process.next().finally(() => {
      inFlightNext = undefined;
    });
    return inFlightNext;
  };

  /**
   * Send one control frame and wait for the harness to answer it, if the spec says
   * how an answer looks. Lines that are not the answer are skipped: between turns
   * they are bookkeeping, and a turn never runs during an operation.
   */
  const control = async (frame: (id: string) => unknown, label: string): Promise<void> => {
    const id = nextRequestId();
    process.write(JSON.stringify(frame(id)));
    const answered = frames.response;
    if (!answered) return;

    const waitForAnswer = Effect.gen(function* () {
      for (;;) {
        const line = yield* Effect.tryPromise({
          try: () => nextLine(),
          catch: () =>
            new ExecControlTimeoutError({
              harnessName: spec.name,
              label,
              timeoutMs: controlTimeoutMs,
            }),
        });
        if (line === null) {
          return yield* Effect.fail(
            new ExecControlTimeoutError({
              harnessName: spec.name,
              label,
              timeoutMs: controlTimeoutMs,
            }),
          );
        }
        const parsed = safeParse(line);
        if (parsed === undefined) continue;
        const verdict = answered(parsed, id);
        if (verdict === true) return;
        if (verdict === false) {
          return yield* Effect.fail(new ExecControlRefusedError({ harnessName: spec.name, label }));
        }
      }
    }).pipe(
      Effect.timeoutOrElse({
        duration: Duration.millis(controlTimeoutMs),
        orElse: () =>
          Effect.fail(
            new ExecControlTimeoutError({
              harnessName: spec.name,
              label,
              timeoutMs: controlTimeoutMs,
            }),
          ),
      }),
    );

    const exit = await Effect.runPromiseExit(waitForAnswer);
    if (Exit.isSuccess(exit)) return;
    const expected = Cause.findErrorOption(exit.cause);
    if (Option.isSome(expected)) {
      const failure: ExecControlFailure = expected.value;
      switch (failure._tag) {
        case 'ExecControlTimeoutError':
          throw new DirijenError('INVALID_STATE', `${spec.name} did not answer ${label} in time`);
        case 'ExecControlRefusedError':
          throw new DirijenError('INVALID_STATE', `${spec.name} refused ${label}`);
      }
    }
    throw Cause.squash(exit.cause);
  };

  const send = async function* (turn: RunOptions): AsyncIterable<AgentEvent> {
    const resume = turn.resume ?? nativeId ?? undefined;
    const mapLine = compileRulesForSpec(spec, {
      attention: turn.attention,
      cwd: turn.cwd,
      ...(resume !== undefined ? { resume } : {}),
    });
    process.write(JSON.stringify(frames.turnFrame(turn.prompt)));

    while (true) {
      const line = await nextLine();
      if (line === null) {
        yield {
          type: 'error',
          message: `${spec.name} ended during a turn`,
          code: 'EXIT_NONZERO',
          fatal: true,
        };
        yield { type: 'turn.completed', stopReason: 'error' };
        return;
      }
      if (!line.trim()) continue;

      const events = await safeMapLine(mapLine, line, reply);
      for (const event of events) {
        if (event.type === 'session.started') nativeId = event.sessionId;
        yield event;
        if (event.type === 'turn.completed') return;
        if (event.type === 'error' && event.fatal) {
          yield { type: 'turn.completed', stopReason: 'error' };
          return;
        }
      }
    }
  };

  return {
    get nativeId() {
      return nativeId;
    },

    send,

    ...compactionFor(frames.compactPrompt, launch, send),

    async interrupt() {
      if (frames.interruptFrame) process.write(JSON.stringify(frames.interruptFrame(nextRequestId())));
    },

    async setModel(model: string) {
      if (!frames.setModelFrame)
        throw new DirijenError('INVALID_STATE', `${spec.name} cannot switch model live`);
      const setModelFrame = frames.setModelFrame;
      await control((id) => setModelFrame(id, model), `the model '${model}'`);
    },

    async setMode(mode: string) {
      if (!frames.setModeFrame)
        throw new DirijenError('INVALID_STATE', `${spec.name} cannot switch mode live`);
      const setModeFrame = frames.setModeFrame;
      const harnessMode = spec.permissions?.modes?.[mode] ?? mode;
      await control((id) => setModeFrame(id, harnessMode), `the mode '${mode}'`);
    },

    ...(frames.stopTaskFrame === undefined
      ? {}
      : {
          async stopTask(taskId: string) {
            const stopTaskFrame = frames.stopTaskFrame;
            if (stopTaskFrame === undefined) return;
            // A stop is fired mid-turn; the active turn reader owns stdout and
            // will deliver the task's finish frame. Waiting for the control
            // response here would race that reader and swallow turn frames.
            process.write(JSON.stringify(stopTaskFrame(nextRequestId(), taskId)));
          },
        }),

    async close() {
      await closeScope();
    },
  };
}

/**
 * Compaction is the harness's own command, run between turns. The turn it takes is
 * not the caller's, so only what happened inside it is passed on.
 */
function compactionFor(
  prompt: string | undefined,
  launch: SessionLaunch,
  send: AgentSession['send'],
): Pick<AgentSession, 'compact'> {
  if (prompt === undefined) return {};
  // Nothing is asked while a harness compacts; a request anyway is refused.
  const attention = { canAsk: false, interactive: false, onNoAnswer: 'deny' as const };
  return {
    async *compact() {
      let reported = false;
      for await (const event of send({ ...launch, prompt, attention })) {
        if (event.type === 'turn.completed') continue;
        reported ||= event.type === 'compaction' && event.status !== 'started';
        yield event;
      }
      if (!reported) yield { type: 'compaction', status: 'failed' };
    },
  };
}

/** One stdout line as a JSON object, or `undefined` for anything else. */
function safeParse(line: string): Line | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return isRecord(value) ? (value as Line) : undefined;
  } catch {
    return undefined;
  }
}
