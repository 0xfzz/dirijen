/**
 * agy's vendor `session/update` marker: backgrounded `run_command` lifecycle.
 *
 * Lives outside `agy-events-pure.ts` because it consumes the shared ACP update
 * text extractor; the pure question/compact/login mappers stay dependency-free
 * for the formal model.
 */
import { textsFromAcpUpdate } from '@dirijen/acp';
import { obj } from '@dirijen/harness-kit';
import type { AgentEvent } from '@dirijen/protocol/adapter';

/**
 * An `agy` background task id (`<conversation>/task-<n>`).
 *
 * Pinning the shape keeps regex literals or quoted prose from being parsed as
 * task ids when a tool reads or diffs this file.
 */
const AGY_TASK_ID_PATTERN = '[A-Za-z0-9._-]+\\/task-\\d+';

/**
 * agy's background task lifecycle, from its own result and wake texts.
 *
 * Start (in the `run_command` result): standalone line "Tool is running as a
 * background task with task id: <conversation>/task-<n>" plus an optional
 * "Task Description:" line, with no exited-command header.
 * Finish (in a later injected system message): `Task id "<id>" finished with
 * result:` followed by "The command completed successfully." or "The command
 * failed …", or `Task id "<id>" was canceled …`. The sender= form of the
 * same message is recognised too. A "stabilized / waiting for input" wake
 * matches neither and stays open.
 */
export function backgroundFromUpdate(update: unknown): AgentEvent[] | null {
  const record = obj(update);
  if (!record) return null;
  // Kind-guarded, like every other marker: the start text only counts in a
  // completed `run_command` / `execute` tool result that did not already exit,
  // and the finish text only in a message chunk. Without these guards, reading
  // or diffing files containing the marker text or regexes (including this
  // file itself) opens a phantom background task that holds the turn open.
  const kind = String(record['sessionUpdate'] ?? '');
  const joined = textsFromAcpUpdate(record).join('\n');
  const startedRe = new RegExp(
    `^Tool is running as a background task with task id:\\s*(${AGY_TASK_ID_PATTERN})\\s*$`,
    'm',
  );
  const descRe = /^Task Description:\s*([^\n]+)/m;
  const finishedRe = new RegExp(
    `Task id "(${AGY_TASK_ID_PATTERN})" (finished with result|was canceled|was cancelled)`,
  );
  const senderRe = new RegExp(`sender=\\s*(${AGY_TASK_ID_PATTERN})\\b`);

  if (kind === 'tool_call_update') {
    if (record['status'] !== undefined && record['status'] !== 'completed') return null;
    if (record['kind'] !== undefined && record['kind'] !== 'execute') return null;
    if (record['name'] !== undefined && record['name'] !== 'run_command') return null;
    const rawOut = obj(record['rawOutput']);
    if (rawOut && (typeof rawOut['exit_code'] === 'number' || typeof rawOut['exitCode'] === 'number')) {
      return null;
    }
    if (/^Command exited with code\b/m.test(joined)) return null;
    const started = startedRe.exec(joined);
    if (!started) return null;
    const taskId = started[1] ?? '';
    const title = descRe.exec(joined)?.[1]?.trim();
    return [{ type: 'task.started', taskId, kind: 'shell', ...(title ? { title } : {}) }];
  }

  if (kind !== 'agent_message_chunk' && kind !== 'user_message_chunk') return null;
  const finished =
    finishedRe.exec(joined) ??
    (() => {
      const sender = senderRe.exec(joined);
      return sender && /finished with result/.test(joined)
        ? [sender[0], sender[1], 'finished with result']
        : null;
    })();
  if (!finished) return null;
  const taskId = finished[1] ?? '';
  const verb = finished[2] ?? '';
  const status = verb.startsWith('was') ? 'cancelled' : /command failed/i.test(joined) ? 'failed' : 'ok';
  return [{ type: 'task.finished', taskId, status }];
}
