import type { Message } from '@dirijen/web-sdk';

/**
 * A background task (a backgrounded shell, mostly) whose block still says
 * `running` somewhere in the visible transcript — the list behind the
 * running-background strip in `SessionPane`, the in-flow line above the
 * composer that keeps a backgrounded shell from scrolling away forgotten.
 */
export interface RunningBackgroundTask {
  /** The message carrying the block — what a click scrolls to. */
  messageId: string;
  taskId: string;
  /** The command/title when the harness reported one; absent = id only. */
  title?: string | undefined;
  kind?: string | undefined;
  /** The carrying message's timestamp (the turn that started the task). */
  startedAt: number;
}

/**
 * Every still-`running` task block in the transcript, oldest first.
 *
 * Deduped by task id with the LAST occurrence winning: a block must appear
 * once in the projection, but a native-history merge can carry a second
 * copy, and the strip must never count one command twice.
 */
export function runningBackgroundTasks(messages: readonly Message[]): RunningBackgroundTask[] {
  const byId = new Map<string, RunningBackgroundTask>();
  for (const message of messages) {
    for (const block of message.blocks) {
      if (block.type !== 'task' || block.status !== 'running') continue;
      byId.delete(block.taskId); // re-insert: last copy wins, order follows it
      byId.set(block.taskId, {
        messageId: message.id,
        taskId: block.taskId,
        ...(block.title !== undefined ? { title: block.title } : {}),
        ...(block.kind !== undefined ? { kind: block.kind } : {}),
        startedAt: message.at,
      });
    }
  }
  return [...byId.values()];
}

/** `45s`, `2m 05s`, `1h 03m` — the age of a running background command. */
export function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  if (totalSeconds < 60) return `${totalSeconds}s`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, '0')}m`;
}
