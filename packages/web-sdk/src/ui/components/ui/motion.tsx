// Shared transcript motion primitives. Timings come from the design tokens so
// the host and plugins share one motion language; both the persisted user
// setting (html[data-animations="off"]) and prefers-reduced-motion disable it.
// Seen-arrival keys and preference subscriptions are owned by the active client
// runtime, so SSR renders and multiple hosts never leak motion state.
import * as React from "react";
import { useClientRuntime } from "../../../client/plugins/runtime-react.ts";
import type { MotionRuntime } from "../../runtime/motion-runtime.ts";
import { cn } from "../../lib/utils.ts";

export type LiveAppearVariant = "block" | "stream";

export interface LiveAppearProps extends React.ComponentProps<"div"> {
  /** Only live-created blocks animate in; hydrated/history rows render static. */
  readonly live?: boolean | undefined;
  /** Stable identity that prevents replay when a virtualized row remounts. */
  readonly appearKey?: string | undefined;
  /** Entrance style: `block` glides cards/rows (8px/280ms); `stream` gently fades prose blocks (4px/220ms). */
  readonly variant?: LiveAppearVariant | undefined;
}

interface LiveAppearState {
  readonly key: string | undefined;
  readonly live: boolean;
  readonly animate: boolean;
}

function resolveAppearState(
  runtime: MotionRuntime,
  live: boolean,
  appearKey: string | undefined,
): LiveAppearState {
  if (!live) return { key: appearKey, live: false, animate: false };
  if (appearKey === undefined) return { key: undefined, live: true, animate: true };
  if (runtime.hasSeen(appearKey)) return { key: appearKey, live: true, animate: false };
  // Claim the key in this runtime's seen set (not a module-global set) without
  // scheduling a state update during render; effects handle motion-off retirement.
  runtime.markSeen(appearKey);
  return { key: appearKey, live: true, animate: true };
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
 * Fade + glide for blocks created while streaming. Pass `live` only for the
 * live-arrival path; scroll hydration/completed history must be false.
 * Reused instances whose `appearKey` changes are treated as a new arrival, and
 * instances that mount with `live={false}` still animate once if `live` turns
 * `true` before their key is claimed.
 */
function LiveAppear({
  live = false,
  appearKey,
  variant = "block",
  className,
  children,
  ...props
}: LiveAppearProps) {
  const runtime = useClientRuntime();
  const motion = useMotionEnabled();
  const [arrival, setArrival] = React.useState<LiveAppearState>(() =>
    resolveAppearState(runtime.motion, live, appearKey),
  );

  // Keyed list reuse can hand this instance a different block, or `live` may
  // flip from false to true a frame after mount before the key is claimed.
  // Derive per identity without setting state during render.
  const shouldResolve =
    appearKey !== arrival.key || (live && !arrival.live && !arrival.animate);
  const current = shouldResolve ? resolveAppearState(runtime.motion, live, appearKey) : arrival;

  React.useEffect(() => {
    if (
      arrival.key !== current.key ||
      arrival.live !== current.live ||
      arrival.animate !== current.animate
    ) {
      setArrival(current);
    }
  }, [arrival.animate, arrival.key, arrival.live, current.animate, current.key, current.live]);

  // Once motion is off, retire a pending/playing arrival so re-enabling later
  // cannot replay old blocks. The key stays remembered for remount suppression.
  React.useEffect(() => {
    if (!motion && arrival.animate) {
      setArrival((prev) => (prev.animate ? { ...prev, animate: false } : prev));
    }
  }, [arrival.animate, motion]);

  const animate = current.animate && motion;
  const enterClass = variant === "stream" ? "ui-stream-enter" : "ui-live-enter";
  return (
    <div
      key={current.key}
      data-slot="live-appear"
      data-live={animate ? "true" : undefined}
      data-appear-variant={variant}
      className={cn(animate ? enterClass : undefined, className)}
      {...props}
    >
      {children}
    </div>
  );
}

export { LiveAppear, useMotionEnabled };
