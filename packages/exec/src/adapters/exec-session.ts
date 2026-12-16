/**
 * An exec spec's long-lived session: one process, many turns (G1 for exec harnesses).
 *
 * Each turn is one frame on stdin, and the turn's events are read off stdout up to
 * its end. The same mapping rules and control channel a per-turn process uses apply,
 * compiled per turn so each turn carries its own attention binding.
 */
import { isRecord } from '@dirijen/adapter-utils';
import {
  type AdapterCtx,
  type AgentEvent,
  type AgentSession,
  DirijenError,
  type RunOptions,
  type SessionLaunch,
} from '@dirijen/protocol/adapter';
import type { ExecAdapterSpec, Line } from '../spec.ts';
import { type ExecProcess, openExecProcess } from '../transport/exec-process.ts';
import { safeMapLine } from '../transport/spawn-exec.ts';
import {
  buildLaunch,
  compileRules,
  type Launch,
  mcpServerConfig,
  removeStagedFiles,
  stageJsonFile,
} from './common.ts';

/** How long a control request waits for its answer before the operation fails. */
const CONTROL_REPLY_MS = 10_000;
const CONTROL_TIMEOUT = Symbol('control-timeout');

export interface OpenExecSessionOptions {
  /** Override how long control requests (`setModel`, `setMode`) wait for a reply. */
  controlTimeoutMs?: number;
}

export async function openExecSession(
  ctx: AdapterCtx,
  spec: ExecAdapterSpec,
  launch: SessionLaunch,
  opts: OpenExecSessionOptions = {},
): Promise<AgentSession> {
  const frames = spec.session;
  if (!frames) throw new DirijenError('ADAPTER_INVALID', `adapter '${spec.id}' declares no session`);

  // A payload flag that takes a FILE is staged before the argv is built and removed
  // on `close()`, exactly as the one-turn `run()` path does. Inline JSON would put the
  // MCP document — env secrets included — on the command line, visible in `ps`.
  const stagedPaths: string[] = [];
  const staged: { mcpConfig?: string } = {};
  if (spec.launch.mcpConfig?.file === 'json' && launch.mcpServers?.length) {
    staged.mcpConfig = await stageJsonFile(ctx, { mcpServers: mcpServerConfig(launch.mcpServers) }, 'mcp');
    stagedPaths.push(staged.mcpConfig);
  }

  let built: Launch;
  let process: ExecProcess;
  try {
    built = buildLaunch(spec, { ...launch, prompt: '' }, staged, 'session');
    process = openExecProcess(ctx, {
      argv: built.argv,
      cwd: launch.cwd,
      ...(launch.env !== undefined ? { env: launch.env } : {}),
      onStderr: (line) => ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
    });
  } catch (error) {
    await removeStagedFiles(ctx, stagedPaths);
    throw error;
  }

  let nativeId: string | null = launch.resume ?? null;
  let requestSeq = 0;
  const nextRequestId = (): string => {
    requestSeq += 1;
    return `dirijen-${spec.id}-${requestSeq}`;
  };
  const reply = (data: string): void => process.write(data);
  const controlTimeoutMs = opts.controlTimeoutMs ?? CONTROL_REPLY_MS;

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
    const deadline = ctx.clock.now() + controlTimeoutMs;
    while (ctx.clock.now() < deadline) {
      const remaining = deadline - ctx.clock.now();
      if (remaining <= 0) break;
      const ac = new AbortController();
      let line: string | null | typeof CONTROL_TIMEOUT;
      try {
        line = await Promise.race<string | null | typeof CONTROL_TIMEOUT>([
          nextLine(),
          ctx.sleep(remaining, ac.signal).then(
            () => CONTROL_TIMEOUT,
            () => CONTROL_TIMEOUT,
          ),
        ]);
      } finally {
        ac.abort();
      }
      if (line === CONTROL_TIMEOUT || line === null) break;
      const parsed = safeParse(line);
      if (parsed === undefined) continue;
      const verdict = answered(parsed, id);
      if (verdict === true) return;
      if (verdict === false) throw new DirijenError('INVALID_STATE', `${spec.name} refused ${label}`);
    }
    throw new DirijenError('INVALID_STATE', `${spec.name} did not answer ${label} in time`);
  };

  return {
    get nativeId() {
      return nativeId;
    },

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      const resume = turn.resume ?? nativeId ?? undefined;
      const mapLine = compileRules(spec.rules, {
        format: 'ndjson',
        structured: spec.attention?.structured === true,
        attention: turn.attention,
        cwd: turn.cwd,
        ...(resume !== undefined ? { resume } : {}),
        ...(spec.commands !== undefined ? { commands: spec.commands } : {}),
        ...(spec.mcp !== undefined ? { mcp: spec.mcp } : {}),
        ...(spec.usage !== undefined ? { usage: spec.usage } : {}),
        ...(spec.quota !== undefined ? { quota: spec.quota } : {}),
        ...(spec.control !== undefined ? { control: spec.control } : {}),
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
    },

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

    async close() {
      await process.stop();
      await removeStagedFiles(ctx, stagedPaths);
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
