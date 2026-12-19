// shadcn/ui popover (new-york), hand-vendored viewport-clamped portal popover
// using --z-popover with Escape and outside-click dismissal.
import * as React from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn, resolvePortalContainer } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

interface PopoverContextValue {
  open: boolean;
  setOpen: (open: boolean) => void;
  contentId: string;
}

const PopoverContext = React.createContext<PopoverContextValue | null>(null);
const PopoverAnchorContext = React.createContext<HTMLButtonElement | null>(null);
const PopoverSetAnchorContext = React.createContext<((el: HTMLButtonElement | null) => void) | null>(null);

interface PopoverProps {
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  children: React.ReactNode;
}

function Popover({ open: controlledOpen, defaultOpen = false, onOpenChange, children }: PopoverProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const [anchorEl, setAnchorEl] = React.useState<HTMLButtonElement | null>(null);
  const open = controlledOpen ?? uncontrolledOpen;
  const contentId = React.useId();

  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );

  const ctx = React.useMemo(() => ({ open, setOpen, contentId }), [contentId, open, setOpen]);

  return (
    <PopoverContext.Provider value={ctx}>
      <PopoverSetAnchorContext.Provider value={setAnchorEl}>
        <PopoverAnchorContext.Provider value={anchorEl}>
          {children}
        </PopoverAnchorContext.Provider>
      </PopoverSetAnchorContext.Provider>
    </PopoverContext.Provider>
  );
}

function PopoverTrigger({
  asChild = false,
  variant = "ghost",
  size = "default",
  className,
  onClick,
  ref,
  children,
  ...props
}: React.ComponentProps<typeof Button>) {
  const ctx = React.useContext(PopoverContext);
  const setAnchor = React.useContext(PopoverSetAnchorContext);
  if (ctx === null || setAnchor === null) throw new Error("PopoverTrigger must be rendered inside Popover");
  const mergedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      setAnchor(node);
      if (typeof ref === "function") {
        ref(node);
      } else if (ref != null) {
        ref.current = node;
      }
    },
    [ref, setAnchor],
  );

  const shared = {
    ref: mergedRef,
    type: "button" as const,
    "aria-expanded": ctx.open,
    "aria-controls": ctx.open ? ctx.contentId : undefined,
    "data-slot": "popover-trigger",
    className,
    onClick: (event: React.MouseEvent<HTMLButtonElement>) => {
      onClick?.(event);
      if (!event.defaultPrevented) ctx.setOpen(!ctx.open);
    },
  };

  // `asChild` must not leak buttonVariants defaults onto the caller's element.
  if (asChild) {
    return (
      <Slot {...shared} {...props}>
        {children}
      </Slot>
    );
  }

  return (
    <Button variant={variant} size={size} {...shared} {...props}>
      {children}
    </Button>
  );
}

const popoverContentVariants = cva(
  "fixed inset-auto m-0 top-(--popover-top) left-(--popover-left) z-(--z-popover) min-w-52 max-w-(--popover-max-w,calc(100vw-16px)) max-h-(--popover-max-h,calc(var(--app-viewport-height,100dvh)-16px)) overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover text-popover-foreground shadow-elev-2 outline-none",
  {
    variants: {
      variant: {
        default: "p-3",
        compact: "p-2",
        menu: "flex flex-col gap-0.5 p-1.5",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

interface PopoverContentProps
  extends React.ComponentProps<"div">,
    VariantProps<typeof popoverContentVariants> {
  align?: "start" | "end" | undefined;
  side?: "auto" | "top" | "bottom" | undefined;
  sideOffset?: number | undefined;
}

type PopoverSide = "auto" | "top" | "bottom";

interface PopoverGeometry {
  anchor: { top: number; bottom: number; left: number; right: number };
  content: { width: number; height: number };
  viewport: { top: number; left: number; width: number; height: number };
  align: "start" | "end";
  side: PopoverSide;
  sideOffset: number;
}

function computePopoverPosition({
  anchor,
  content,
  viewport,
  align,
  side,
  sideOffset,
}: PopoverGeometry): { top: number; left: number; maxWidth: number; maxHeight: number } {
  const margin = 8;
  const maxWidth = Math.max(128, viewport.width - margin * 2);
  const viewportMaxHeight = Math.max(96, viewport.height - margin * 2);
  const effectiveWidth = Math.min(content.width, maxWidth);

  const rawLeft = align === "end" ? anchor.right - effectiveWidth : anchor.left;
  const maxLeft = Math.max(viewport.left + margin, viewport.left + viewport.width - effectiveWidth - margin);
  const left = Math.max(viewport.left + margin, Math.min(rawLeft, maxLeft));

  const vpBottom = viewport.top + viewport.height;
  const roomBelow = vpBottom - anchor.bottom - sideOffset - margin;
  const roomAbove = anchor.top - viewport.top - sideOffset - margin;
  const openAbove =
    side === "top"
    || (side === "auto" && content.height > roomBelow && roomAbove >= roomBelow);
  const availableRoom = openAbove ? roomAbove : roomBelow;
  const maxHeight = Math.max(96, Math.min(viewportMaxHeight, availableRoom));
  const effectiveHeight = Math.min(content.height, maxHeight);

  const rawTop = openAbove
    ? anchor.top - sideOffset - effectiveHeight
    : anchor.bottom + sideOffset;
  const maxTop = Math.max(viewport.top + margin, vpBottom - effectiveHeight - margin);
  const top = Math.max(viewport.top + margin, Math.min(rawTop, maxTop));
  return { top, left, maxWidth, maxHeight };
}

function PopoverContent({
  align = "start",
  side = "auto",
  sideOffset = 6,
  variant,
  className,
  children,
  ...props
}: PopoverContentProps) {
  const ctx = React.useContext(PopoverContext);
  const anchorEl = React.useContext(PopoverAnchorContext);
  if (ctx === null) throw new Error("PopoverContent must be rendered inside Popover");
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [position, setPosition] = React.useState<{
    top: number;
    left: number;
    maxWidth: number;
    maxHeight: number;
  }>({ top: 0, left: 0, maxWidth: 480, maxHeight: 480 });

  React.useLayoutEffect(() => {
    if (!ctx.open || anchorEl === null) return;
    const contentEl = contentRef.current;
    if (contentEl !== null && typeof contentEl.showPopover === "function") {
      try {
        if (!contentEl.matches(":popover-open")) contentEl.showPopover();
      } catch {
        // Fallback if already open or unsupported.
      }
    }
    const updatePosition = (): void => {
      const rect = anchorEl.getBoundingClientRect();
      const vv = window.visualViewport;
      const width = contentRef.current?.offsetWidth ?? 240;
      const height = contentRef.current?.offsetHeight ?? 0;
      setPosition(computePopoverPosition({
        anchor: { top: rect.top, bottom: rect.bottom, left: rect.left, right: rect.right },
        content: { width, height },
        viewport: {
          top: vv?.offsetTop ?? 0,
          left: vv?.offsetLeft ?? 0,
          width: vv?.width ?? window.innerWidth,
          height: vv?.height ?? window.innerHeight,
        },
        align,
        side,
        sideOffset,
      }));
    };
    updatePosition();
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => updatePosition()) : null;
    if (observer !== null) {
      observer.observe(anchorEl);
      if (contentEl !== null) observer.observe(contentEl);
    }
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    window.visualViewport?.addEventListener("resize", updatePosition);
    window.visualViewport?.addEventListener("scroll", updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      window.visualViewport?.removeEventListener("resize", updatePosition);
      window.visualViewport?.removeEventListener("scroll", updatePosition);
      if (contentEl !== null && typeof contentEl.hidePopover === "function") {
        try {
          if (contentEl.matches(":popover-open")) contentEl.hidePopover();
        } catch {
          // Ignore teardown errors if already detached.
        }
      }
    };
  }, [align, anchorEl, ctx.open, side, sideOffset]);

  React.useEffect(() => {
    if (!ctx.open) return;
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      ctx.setOpen(false);
      anchorEl?.focus({ preventScroll: true });
    };
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (contentRef.current?.contains(target) || anchorEl?.contains(target)) return;
      ctx.setOpen(false);
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [anchorEl, ctx]);

  if (!ctx.open) return null;

  const styleVars = {
    "--popover-top": `${position.top}px`,
    "--popover-left": `${position.left}px`,
    "--popover-max-w": `${position.maxWidth}px`,
    "--popover-max-h": `${position.maxHeight}px`,
  } as React.CSSProperties;

  const { style, ...contentProps } = props;
  return createPortal(
    <div
      ref={contentRef}
      id={ctx.contentId}
      popover="manual"
      data-slot="popover-content"
      data-state="open"
      {...contentProps}
      style={{ ...style, ...styleVars }}
      className={cn(popoverContentVariants({ variant }), className)}
    >
      {children}
    </div>,
    resolvePortalContainer(anchorEl),
  );
}

function PopoverClose({
  variant = "ghost",
  size = "xs",
  onClick,
  ...props
}: React.ComponentProps<typeof Button>) {
  const ctx = React.useContext(PopoverContext);
  const anchorEl = React.useContext(PopoverAnchorContext);
  if (ctx === null) throw new Error("PopoverClose must be rendered inside Popover");
  return (
    <Button
      type="button"
      variant={variant}
      size={size}
      data-slot="popover-close"
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          ctx.setOpen(false);
          requestAnimationFrame(() => anchorEl?.focus({ preventScroll: true }));
        }
      }}
      {...props}
    />
  );
}

export { Popover, PopoverClose, PopoverContent, PopoverTrigger };
