/** When and with what the old message copies are cleaned up. */
import type { AdapterCtx, AgentAdapter, Session } from '@dirijen/protocol';
import type { Registry } from '../registry.ts';
import { createNativeLoader } from '../sessions/session/native-loader.ts';
import type { Store } from '../store.ts';

/** Let the host finish starting before reading every old transcript. */
const CLEANUP_DELAY_MS = 5_000;

/** A harness that cannot return a session's messages leaves Dirijen to keep them. */
export function hasNativeHistory(registry: Registry, session: Session | undefined): boolean {
  if (session === undefined || !registry.has(session.adapterId)) return false;
  return (registry.get(session.adapterId) as AgentAdapter).readNativeHistory !== undefined;
}

/** Clean up shortly after opening; returns a function that cancels it. */
export function scheduleTranscriptCleanup(
  ctx: AdapterCtx,
  store: Store,
  registry: Registry,
  opts: { readonly stateDir: string; readonly env?: Record<string, string> },
): () => void {
  const loadNative = createNativeLoader({
    ctx,
    registry,
    ...opts,
    // A transcript read only in part would make old rows look missing.
    nativeHistoryMaxPages: Number.MAX_SAFE_INTEGER,
  });
  const timer = setTimeout(() => {
    void store
      .cleanupTranscripts?.(async (session) => {
        if (session.nativeId === null) return 'unsupported';
        // An adapter that is not loaded may be back at the next start.
        if (!registry.has(session.adapterId)) return undefined;
        if (!hasNativeHistory(registry, session)) return 'unsupported';
        return loadNative(session);
      })
      .then((report) => {
        if (report.backup !== undefined) ctx.log.info({ msg: 'removed old message copies', ...report });
      })
      .catch((error: unknown) => {
        ctx.log.error({ msg: 'transcript cleanup failed; nothing more was removed', error: String(error) });
      });
  }, CLEANUP_DELAY_MS);
  timer.unref?.();
  return () => clearTimeout(timer);
}
