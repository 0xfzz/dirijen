/** Retry a reveal while the opened session's transcript is still mounting. */

const REVEAL_ATTEMPTS = 30;
const REVEAL_INTERVAL_MS = 100;

function scheduleTimeout(run: () => void, ms: number): () => void {
  const handle = setTimeout(run, ms);
  return () => clearTimeout(handle);
}

/** Returns a cancel function, so a newer jump wins over an older one. */
export function revealWhenMounted(
  reveal: () => boolean,
  schedule: (run: () => void, ms: number) => () => void = scheduleTimeout,
): () => void {
  let attempts = 0;
  const attempt = (): void => {
    attempts += 1;
    if (reveal() || attempts >= REVEAL_ATTEMPTS) return;
    cancel = schedule(attempt, REVEAL_INTERVAL_MS);
  };
  // Never reveal synchronously: the navigation has not rendered yet.
  let cancel = schedule(attempt, 0);
  return () => cancel();
}
