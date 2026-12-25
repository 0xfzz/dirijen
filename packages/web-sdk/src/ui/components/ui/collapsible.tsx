// shadcn/ui collapsible (new-york), hand-vendored accessible disclosure replacing
// raw <details>/<summary> elements across transcript and panels.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { COLLAPSIBLE_UNMOUNT_MS } from "../../../client/runtime/client-config.ts";
import { cn } from "../../lib/utils.ts";
import { useMotionEnabled } from "./motion.tsx";

interface CollapsibleContextValue {
  open: boolean;
  toggle: () => void;
  contentId: string;
}

const CollapsibleContext = React.createContext<CollapsibleContextValue | null>(null);

interface CollapsibleProps extends React.ComponentProps<"div"> {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
}

function Collapsible({
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  className,
  children,
  ...props
}: CollapsibleProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const contentId = React.useId();

  const toggle = React.useCallback(() => {
    const next = !open;
    if (controlledOpen === undefined) setUncontrolledOpen(next);
    onOpenChange?.(next);
  }, [controlledOpen, onOpenChange, open]);

  const ctx = React.useMemo(() => ({ open, toggle, contentId }), [open, toggle, contentId]);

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
        subtle: `mb-1 font-medium text-muted-foreground hover:text-foreground type-caption`,
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function CollapsibleTrigger({
  variant,
  className,
  onClick,
  children,
  ...props
}: React.ComponentProps<"button"> & VariantProps<typeof collapsibleTriggerVariants>) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("CollapsibleTrigger must be rendered inside Collapsible");

  return (
    <button
      type="button"
      aria-expanded={ctx.open}
      aria-controls={ctx.contentId}
      data-slot="collapsible-trigger"
      data-state={ctx.open ? "open" : "closed"}
      className={cn(collapsibleTriggerVariants({ variant }), className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx.toggle();
      }}
      {...props}
    >
      {children}
    </button>
  );
}

function CollapsibleContent({ className, children, ...props }: React.ComponentProps<"div">) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("CollapsibleContent must be rendered inside Collapsible");
  if (!ctx.open) return null;

  return (
    <div
      id={ctx.contentId}
      data-slot="collapsible-content"
      data-state="open"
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
  children,
  ...props
}: React.ComponentProps<"div">) {
  const ctx = React.useContext(CollapsibleContext);
  if (ctx === null) throw new Error("AnimatedCollapsibleContent must be rendered inside Collapsible");
  const motion = useMotionEnabled();
  const [rendered, setRendered] = React.useState(ctx.open);
  const prevOpenRef = React.useRef(ctx.open);
  const [entering, setEntering] = React.useState(false);

  React.useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = ctx.open;
    if (ctx.open) {
      setRendered(true);
      if (!wasOpen && motion) setEntering(true);
      else if (!motion) setEntering(false);
      return;
    }
    setEntering(false);
    if (!rendered) return;
    if (!motion) {
      setRendered(false);
      return;
    }
    if (!wasOpen) return;
    const timer = window.setTimeout(() => setRendered(false), COLLAPSIBLE_UNMOUNT_MS);
    return () => window.clearTimeout(timer);
  }, [ctx.open, motion, rendered]);

  if (!rendered && !ctx.open) return null;
  const state = ctx.open ? "open" : "closed";
  return (
    <div
      id={ctx.contentId}
      data-slot="collapsible-content"
      data-state={state}
      data-entering={entering ? "true" : undefined}
      className="ui-collapsible-animated min-w-0"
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
