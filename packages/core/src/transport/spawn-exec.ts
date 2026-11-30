/**
 * Shared process-launch and line-mapping primitives for exec transports.
 */

import type { AgentEvent } from '../contract/events.ts';
import type { Child, CoreCtx } from '../core/ctx.ts';
import { DirijenError } from '../core/errors.ts';

export interface SpawnExecOptions {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** stderr is diagnostic only. Never parsed into events. */
  onStderr?: (line: string) => void;
}

export interface SpawnedExec {
  command: string;
  child: Child;
  stderrDone: Promise<void>;
  writeLine: (data: string) => void;
}

/**
 * Spawn an exec child with `PWD` kept in sync with `cwd`, background `stderr`
 * draining, and newline-terminated `writeLine`.
 */
export function spawnExecChild(ctx: CoreCtx, opts: SpawnExecOptions): SpawnedExec {
  const [command, ...args] = opts.argv;
  if (!command) throw new DirijenError('ADAPTER_INVALID', 'launch.argv is empty');

  // `spawn(cwd:)` moves the child but does NOT update the inherited `PWD` env
  // var, which harnesses that resolve their project root from `PWD` rely on.
  const env = opts.cwd ? { ...opts.env, PWD: opts.cwd } : opts.env;
  const child = ctx.spawn(command, args, {
    cwd: opts.cwd,
    env,
    signal: opts.signal,
  });

  const stderrDone = (async () => {
    if (!opts.onStderr) return;
    try {
      for await (const line of ctx.lines(child.stderr)) opts.onStderr(line);
    } catch {
      /* the pipe closed with the process */
    }
  })();

  return {
    command,
    child,
    stderrDone,
    writeLine: (data: string) => {
      child.write(data.endsWith('\n') ? data : `${data}\n`);
    },
  };
}

export type LineMapper = (
  line: string,
  reply: (data: string) => void,
) => Promise<AgentEvent[]> | AgentEvent[];

/** Map one stdout line, turning mapper failures into a `raw` event so output is never lost. */
export async function safeMapLine(
  mapLine: LineMapper,
  line: string,
  reply: (data: string) => void,
): Promise<AgentEvent[]> {
  try {
    return await mapLine(line, reply);
  } catch (error) {
    return [
      {
        type: 'raw',
        transport: 'exec',
        payload: { unmappable: line, error: String(error) },
      },
    ];
  }
}
