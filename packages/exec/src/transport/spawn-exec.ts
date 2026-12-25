/**
 * Shared process-launch and line-mapping primitives for exec transports.
 *
 * Spawn env/PWD sync, newline framing, and stderr draining delegate to
 * `@dirijen/harness-kit`'s shared stdio process helper.
 */

import { spawnStdioProcess } from '@dirijen/harness-kit';
import type { AdapterCtx, AgentEvent, Child } from '@dirijen/protocol/adapter';

export interface SpawnExecOptions {
  argv: string[];
  cwd: string;
  env?: Record<string, string>;
  signal?: AbortSignal;
  /** Optional grace period forwarded to ctx.spawn tree termination. */
  killGraceMs?: number;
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
export function spawnExecChild(ctx: AdapterCtx, opts: SpawnExecOptions): SpawnedExec {
  const spawned = spawnStdioProcess(ctx, {
    argv: opts.argv,
    cwd: opts.cwd,
    ...(opts.env !== undefined ? { env: opts.env } : {}),
    ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
    ...(opts.killGraceMs !== undefined ? { killGraceMs: opts.killGraceMs } : {}),
    emptyArgvMessage: 'launch.argv is empty',
    ...(opts.onStderr !== undefined ? { onStderr: opts.onStderr } : {}),
  });
  return {
    command: spawned.command,
    child: spawned.child,
    stderrDone: spawned.stderrDone,
    writeLine: spawned.writeLine,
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
