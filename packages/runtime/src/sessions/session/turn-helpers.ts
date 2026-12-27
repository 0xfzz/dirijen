/**
 * Small turn lifecycle helpers shared by the turn runner and its tests.
 */
import type { AgentEvent, RunOptions, Session, SessionLaunch } from '@dirijen/protocol';

/** Yield prelude events (e.g. a model switch's config/usage) ahead of a turn stream. */
export async function* withPrelude(
  prelude: readonly AgentEvent[],
  stream: AsyncIterable<AgentEvent>,
): AsyncGenerator<AgentEvent> {
  yield* prelude;
  yield* stream;
}

/** Compose two abort signals and return a disposer for the listeners it installs. */
export function linkSignals(
  a: AbortSignal,
  b: AbortSignal | undefined,
): {
  signal: AbortSignal;
  dispose(): void;
} {
  if (!b) return { signal: a, dispose: () => {} };
  if (b.aborted) return { signal: b, dispose: () => {} };
  if (a.aborted) return { signal: a, dispose: () => {} };
  const controller = new AbortController();
  let disposed = false;
  const onA = (): void => {
    dispose();
    controller.abort(a.reason);
  };
  const onB = (): void => {
    dispose();
    controller.abort(b.reason);
  };
  function dispose(): void {
    if (disposed) return;
    disposed = true;
    a.removeEventListener('abort', onA);
    b?.removeEventListener('abort', onB);
  }
  a.addEventListener('abort', onA, { once: true });
  b.addEventListener('abort', onB, { once: true });
  return { signal: controller.signal, dispose };
}

/** Compose two abort signals without leaking listeners. */
export function mergeSignals(a: AbortSignal, b: AbortSignal | undefined): AbortSignal {
  return linkSignals(a, b).signal;
}

/** How a finished turn leaves the session. */
export function endedState(stopReason: string, hasSurvivingQuestion: boolean): Session['state'] {
  if (stopReason === 'cancelled') return 'cancelled';
  if (stopReason === 'error') return 'errored';
  // A turn-ending ask: the turn is over but a question is outstanding, so the
  // session is `blocked` — visible and promptable because no turn
  // is running (see `assertPromptable`).
  return hasSurvivingQuestion ? 'blocked' : 'idle';
}

/** The launch facts inside a turn's options: everything except the per-turn parts. */
export function launchFromOptions(options: RunOptions): SessionLaunch {
  return {
    sessionId: options.sessionId,
    cwd: options.cwd,
    ...(options.model !== undefined ? { model: options.model } : {}),
    ...(options.permissionMode !== undefined ? { permissionMode: options.permissionMode } : {}),
    ...(options.effort !== undefined ? { effort: options.effort } : {}),
    ...(options.addDirs !== undefined ? { addDirs: options.addDirs } : {}),
    ...(options.resume !== undefined ? { resume: options.resume } : {}),
    ...(options.fork !== undefined ? { fork: options.fork } : {}),
    ...(options.mcpServers !== undefined ? { mcpServers: options.mcpServers } : {}),
    ...(options.env !== undefined ? { env: options.env } : {}),
  };
}
