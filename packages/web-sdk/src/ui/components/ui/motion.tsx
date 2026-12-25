// Shared transcript motion primitives. Timings come from the design tokens so
// the host and plugins share one motion language; both the persisted user
// setting (html[data-animations="off"]) and prefers-reduced-motion disable it.
// Seen-arrival keys and preference subscriptions are owned by the active client
// runtime, so SSR renders and multiple hosts never leak motion state.
import * as React from "react";
import { useClientRuntime } from "../../../client/plugins/runtime-react.ts";
import type { MotionRuntime } from "../../runtime/motion-runtime.ts";
import { cn } from "../../lib/utils.ts";

export interface LiveAppearProps extends React.ComponentProps<"div"> {
  /** Only live-created blocks animate in; hydrated/history rows render static. */
  readonly live?: boolean | undefined;
  /** Stable identity that prevents replay when a virtualized row remounts. */
  readonly appearKey?: string | undefined;
}

interface LiveAppearState {
  readonly key: string | undefined;
  readonly animate: boolean;
}

function resolveAppearState(
  runtime: MotionRuntime,
  live: boolean,
  appearKey: string | undefined,
): LiveAppearState {
  if (!live) return { key: appearKey, animate: false };
  if (appearKey === undefined) return { key: undefined, animate: true };
  if (runtime.hasSeen(appearKey)) return { key: appearKey, animate: false };
  // Claim the key in this runtime's seen set (not a module-global set) without
  // scheduling a state update during render; effects handle motion-off retirement.
  runtime.markSeen(appearKey);
  return { key: appearKey, animate: true };
}

/**
 * Reactive motion gate for JS-driven motion (e.g. disclosure unmount timers).
 * Subscribes to the <html> attribute and prefers-reduced-motion; hydration
 * uses the default-on server snapshot so markup matches before the client
 * snapshot settles.
 */
function useMotionEnabled(): boolean {
  const runtime = useClientRuntime();
  return React.useSyncExternalStore(
    runtime.motion.subscribe,
    runtime.motion.getSnapshot,
    runtime.motion.getServerSnapshot,
  );
}

/**
 * Fade + 2–4px translate for blocks created while streaming. Pass `live` only
 * for the live-arrival path; scroll hydration/completed history must be false.
 * Reused instances whose `appearKey` changes are treated as a new arrival.
 */
function LiveAppear({
  live = false,
  appearKey,
  className,
  children,
  ...props
}: LiveAppearProps) {
  const runtime = useClientRuntime();
  const motion = useMotionEnabled();
  const [arrival, setArrival] = React.useState<LiveAppearState>(() =>
    resolveAppearState(runtime.motion, live, appearKey),
  );

  // Keyed list reuse (e.g. filtered activity groups) can hand this instance a
  // different block; derive per stable identity without setting state during render.
  const current =
    appearKey !== arrival.key ? resolveAppearState(runtime.motion, live, appearKey) : arrival;

  React.useEffect(() => {
    if (arrival.key !== current.key || arrival.animate !== current.animate) {
      setArrival(current);
    }
  }, [arrival.animate, arrival.key, current.animate, current.key]);

  // Once motion is off, retire a pending/playing arrival so re-enabling later
  // cannot replay old blocks. The key stays remembered for remount suppression.
  React.useEffect(() => {
    if (!motion && arrival.animate) {
      setArrival((prev) => (prev.animate ? { ...prev, animate: false } : prev));
    }
  }, [arrival.animate, motion]);

  const animate = current.animate && motion;
  return (
    <div
      key={current.key}
      data-slot="live-appear"
      data-live={animate ? "true" : undefined}
      className={cn(animate ? "ui-live-enter" : undefined, className)}
      {...props}
    >
      {children}
    </div>
  );
}

export { LiveAppear, useMotionEnabled };
