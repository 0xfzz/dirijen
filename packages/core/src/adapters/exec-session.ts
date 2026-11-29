/**
 * An exec spec's long-lived session: one process, many turns (G1 for exec harnesses).
 *
 * Each turn is one frame on stdin, and the turn's events are read off stdout up to
 * its end. The same mapping rules and control channel a per-turn process uses apply,
 * compiled per turn so each turn carries its own attention binding.
 *
 * Nothing here names a harness. The frames, and how their replies are recognised,
 * are the spec's (`ExecSessionSpec`).
 */
import type { AgentSession, RunOptions, SessionLaunch } from '../contract/adapter.ts';
import type { ExecAdapterSpec, Line } from '../contract/adapter-spec.ts';
import type { AgentEvent } from '../contract/events.ts';
import type { CoreCtx } from '../core/ctx.ts';
import { DirijenError } from '../core/errors.ts';
import { openExecProcess } from '../transport/exec-process.ts';
import { buildLaunch, compileRules } from './common.ts';

/** How long a control request waits for its answer before the operation fails. */
const CONTROL_REPLY_MS = 10_000;

export function openExecSession(ctx: CoreCtx, spec: ExecAdapterSpec, launch: SessionLaunch): AgentSession {
  const frames = spec.session;
  if (!frames) throw new DirijenError('ADAPTER_INVALID', `adapter '${spec.id}' declares no session`);

  const built = buildLaunch(spec, { ...launch, prompt: '' }, {}, 'session');
  const process = openExecProcess(ctx, {
    argv: built.argv,
    cwd: launch.cwd,
    env: launch.env,
    onStderr: (line) => ctx.log.debug({ msg: 'stderr', adapter: spec.id, line }),
  });

  let nativeId: string | null = launch.resume ?? null;
  let requestSeq = 0;
  const nextRequestId = (): string => {
    requestSeq += 1;
    return `dirijen-${spec.id}-${requestSeq}`;
  };
  const reply = (data: string): void => process.write(data);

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
    const deadline = Date.now() + CONTROL_REPLY_MS;
    while (Date.now() < deadline) {
      const line = await process.next();
      if (line === null) break;
      const parsed = safeParse(line);
      if (parsed === undefined) continue;
      const verdict = answered(parsed, id);
      if (verdict === true) return;
      if (verdict === false) {
        throw new DirijenError('INVALID_STATE', `${spec.name} refused ${label}`);
      }
    }
    throw new DirijenError('INVALID_STATE', `${spec.name} did not answer ${label} in time`);
  };

  const session: AgentSession = {
    get nativeId() {
      return nativeId;
    },

    async *send(turn: RunOptions): AsyncIterable<AgentEvent> {
      const mapLine = compileRules(spec.rules, {
        format: 'ndjson',
        structured: spec.attention?.structured === true,
        attention: turn.attention,
        cwd: turn.cwd,
        resume: turn.resume ?? nativeId ?? undefined,
        commands: spec.commands,
        control: spec.control,
      });
      process.write(JSON.stringify(frames.turnFrame(turn.prompt)));

      while (true) {
        const line = await process.next();
        if (line === null) {
          // The process ended mid-turn: that is a failure, and it must still end the turn.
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

        let events: AgentEvent[];
        try {
          events = await mapLine(line, reply);
        } catch (error) {
          // A mapper that throws must not lose the line (same rule as `runExec`).
          events = [{ type: 'raw', transport: 'exec', payload: { unmappable: line, error: String(error) } }];
        }

        for (const event of events) {
          if (event.type === 'session.started') nativeId = event.sessionId;
          yield event;
          if (event.type === 'turn.completed') return;
          // A fatal error ends the turn even when the harness says nothing more about it.
          if (event.type === 'error' && event.fatal) {
            yield { type: 'turn.completed', stopReason: 'error' };
            return;
          }
        }
      }
    },

    async interrupt() {
      // Without a frame, there is nothing to ask: core's grace timer closes the process.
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
      // A mode id is the spec's vocabulary, so it is translated exactly as a launch flag would be.
      const harnessMode = spec.permissions?.modes?.[mode] ?? mode;
      await control((id) => setModeFrame(id, harnessMode), `the mode '${mode}'`);
    },

    async close() {
      await process.stop();
    },
  };

  return session;
}

/** One stdout line as a JSON object, or `undefined` for anything else. */
function safeParse(line: string): Line | undefined {
  try {
    const value: unknown = JSON.parse(line);
    return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Line) : undefined;
  } catch {
    return undefined;
  }
}
