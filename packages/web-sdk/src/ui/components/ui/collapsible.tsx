// shadcn/ui collapsible (new-york), hand-vendored accessible disclosure replacing
// raw <details>/<summary> elements across transcript and panels.
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { COLLAPSIBLE_UNMOUNT_MS } from "../../../client/runtime/client-config.ts";
import { cn } from "../../lib/utils.ts";
import { useMotionEnabled } from "./motion.tsx";

interface CollapsibleContextValue {
  open: boolean;
  toggle: () => void;
  contentId: string;
  contentMounted: boolean;
  keepMounted: boolean;
  registerContent: (mounted: boolean) => void;
}

const CollapsibleContext = React.createContext<CollapsibleContextValue | null>(null);

interface CollapsibleProps extends React.ComponentProps<"div"> {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Keep the disclosure body mounted with `hidden` while closed. */
  keepMounted?: boolean | undefined;
}

function Collapsible({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  keepMounted = false,
  className,
  children,
  ...props
}: CollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const contentId = React.useId();
  const [mountedContents, setMountedContents] = React.useState(0);

  const registerContent = React.useCallback((mounted: boolean) => {
    setMountedContents((count) => Math.max(0, count + (mounted ? 1 : -1)));
  }, []);

  const toggle = React.useCallback(() => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }, [controlledOpen, onOpenChange, open]);

  const ctx = React.useMemo<CollapsibleContextValue>(
    () => ({
      open,
      toggle,
      contentId,
      contentMounted: mountedContents > 0,
      keepMounted,
      registerContent,
    }),
    [contentId, keepMounted, mountedContents, open, registerContent, toggle],
  );

  return (
    <CollapsibleContext.Provider value={ctx}>
      <div
        data-slot="collapsible"
        data-state={open ? "open" : "closed"}
        className={cn("min-w-0", className)}
        {...props}
      >
        {children}
      </div>
    </CollapsibleContext.Provider>
  );
}

const collapsibleTriggerVariants = cva(
  "relative cursor-pointer select-none outline-none focus-visible:ring-ring/50 focus-visible:ring-[3px] coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1.5 coarse:before:inset-x-0",
  {
    variants: {
      variant: {
        default: "",
        subtle: "font-medium text-muted-foreground hover:text-foreground type-caption",
        // Full-width disclosure row for list-like headers (sidebar groups, settings sections).
        row: "flex w-full min-h-8 items-center gap-2 rounded-md px-2 py-1 text-left text-foreground hover:bg-muted/30 type-control touch-or-compact:min-h-11",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function CollapsibleTrigger({
  asChild = false,
  variant,
  className,
  onClick,
  children,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof collapsibleTriggerVariants> & { asChild?: boolean | undefined }) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("CollapsibleTrigger must be rendered inside Collapsible");

  const Comp = asChild ? Slot : "button";
  return (
    <Comp
      type={asChild ? undefined : "button"}
      aria-expanded={ctx.open}
      aria-controls={ctx.contentMounted ? ctx.contentId : undefined}
      data-slot="collapsible-trigger"
      data-state={ctx.open ? "open" : "closed"}
      className={cn(collapsibleTriggerVariants({ variant }), className)}
      onClick={(event: React.MouseEvent<HTMLButtonElement>) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx.toggle();
      }}
      {...props}
    >
      {children}
    </Comp>
  );
}

function CollapsibleContent({ className, children, ...props }: React.ComponentProps<"div">) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("CollapsibleContent must be rendered inside Collapsible");
  React.useLayoutEffect(() => {
    if (!ctx.open && !ctx.keepMounted) return;
    ctx.registerContent(true);
    return () => ctx.registerContent(false);
  }, [ctx.keepMounted, ctx.open, ctx.registerContent]);
  if (!ctx.open && !ctx.keepMounted) return null;

  return (
    <div
      id={ctx.contentId}
      hidden={!ctx.open || undefined}
      data-slot="collapsible-content"
      data-state={ctx.open ? "open" : "closed"}
      className={cn("min-w-0", className)}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * Disclosure body with a token-timed grid-row transition. Initial open state
 * renders without animation; closing keeps the subtree mounted briefly so the
 * collapse is visible, then unmounts it (reduced motion or the user's disabled
 * animations setting unmounts immediately).
 */
function AnimatedCollapsibleContent({
  className,
  onTransitionEnd,
  children,
  ...props
}: React.ComponentProps<"div">) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("AnimatedCollapsibleContent must be rendered inside Collapsible");
  const motion = useMotionEnabled();
  const [rendered, setRendered] = React.useState(ctx.open);
  // Visual state lags `ctx.open` by one animation frame on closed -> open so the
  // browser commits `0fr` before transitioning smoothly to `1fr` (no 1-frame flash).
  const [visualOpen, setVisualOpen] = React.useState(ctx.open);
  const prevOpenRef = React.useRef(ctx.open);

  React.useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = ctx.open;
    if (ctx.open) {
      setRendered(true);
      if (!motion || wasOpen) {
        setVisualOpen(true);
        return;
      }
      if (typeof requestAnimationFrame !== "function") {
        setVisualOpen(true);
        return;
      }
      const frame = requestAnimationFrame(() => {
        setVisualOpen(true);
      });
      return () => cancelAnimationFrame(frame);
    }
    setVisualOpen(false);
    if (!rendered) return;
    if (!motion || !wasOpen) {
      setRendered(false);
      return;
    }
    const timer = window.setTimeout(() => setRendered(false), COLLAPSIBLE_UNMOUNT_MS);
    return () => window.clearTimeout(timer);
  }, [ctx.open, motion, rendered]);

  const handleTransitionEnd = React.useCallback(
    (event: React.TransitionEvent<HTMLDivElement>) => {
      onTransitionEnd?.(event);
      if (event.target === event.currentTarget && event.propertyName === "grid-template-rows" && !ctx.open) {
        setRendered(false);
      }
    },
    [ctx.open, onTransitionEnd],
  );

  if (!rendered && !ctx.open) return null;
  const state = visualOpen && ctx.open ? "open" : "closed";
  return (
    <div
      id={ctx.contentId}
      data-slot="collapsible-content"
      data-state={state}
      className="ui-collapsible-animated min-w-0"
      onTransitionEnd={handleTransitionEnd}
      // Collapsed closing content is non-interactive while it animates away.
      inert={!ctx.open ? true : undefined}
      aria-hidden={!ctx.open ? true : undefined}
      {...props}
    >
      <div className={cn("min-h-0 overflow-hidden", className)}>{children}</div>
    </div>
  );
}

export { Collapsible, CollapsibleContent, CollapsibleTrigger, AnimatedCollapsibleContent };
