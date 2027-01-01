import { lazy, Suspense } from 'react';

// The coordination summary has one home in the composer lifecycle; this slot only
// reports transport loss so the two never stack competing agent chrome.
const ConnectionLostBar = lazy(() =>
  import('./connection-lost-bar.tsx').then((module) => ({ default: module.ConnectionLostBar })),
);

/** The connection-lost banner takes the team bar's slot while the stream is down. */
export function TeamBarSlot({ offline }: { sessionId: string; offline: boolean }) {
  return <Suspense fallback={null}>{offline ? <ConnectionLostBar /> : null}</Suspense>;
}
