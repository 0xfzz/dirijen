// shadcn/ui popover (new-york), hand-vendored viewport-clamped portal popover
// using --z-popover with Escape and outside-click dismissal.
import * as React from "react";
import { createPortal } from "react-dom";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { computeFloatingGeometry, type FloatingGeometryInput } from "../../lib/floating-geometry.ts";
import { mergeRefs } from "../../lib/merge-refs.ts";
import { useAnchoredPosition } from "../../lib/use-anchored-position.ts";
import {
  FLOATING_MARGIN_PX,
  FLOATING_MIN_HEIGHT_PX,
  POPOVER_INITIAL_GEOMETRY,
  POPOVER_SIDE_OFFSET_PX,
} from "../../lib/ui-geometry.ts";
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
        <PopoverAnchorContext.Provider value={anchorEl}>{children}</PopoverAnchorContext.Provider>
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
    "aria-haspopup": "dialog" as const,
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

function PopoverContent({
  align = "start",
  side = "auto",
  sideOffset = POPOVER_SIDE_OFFSET_PX,
  variant,
  className,
  children,
  ref: forwardedRef,
  tabIndex = -1,
  ...props
}: PopoverContentProps) {
  const ctx = React.useContext(PopoverContext);
  const anchorEl = React.useContext(PopoverAnchorContext);
  if (ctx === null) throw new Error("PopoverContent must be rendered inside Popover");
  const contentRef = React.useRef<HTMLDivElement>(null);
  const computeGeometry = React.useCallback(
    (measurement: {
      readonly anchor: FloatingGeometryInput["anchor"];
      readonly content: FloatingGeometryInput["content"];
      readonly viewport: FloatingGeometryInput["viewport"];
    }) =>
      computeFloatingGeometry({
        ...measurement,
        align,
        side,
        sideOffset,
        margin: FLOATING_MARGIN_PX,
        minHeight: FLOATING_MIN_HEIGHT_PX,
      }),
    [align, side, sideOffset],
  );
  const position = useAnchoredPosition({
    open: ctx.open,
    anchor: anchorEl,
    contentRef,
    initialGeometry: POPOVER_INITIAL_GEOMETRY,
    computeGeometry,
  });

  React.useEffect(() => {
    if (!ctx.open) return;
    const content = contentRef.current;
    if (content !== null && !content.contains(document.activeElement)) {
      content.focus({ preventScroll: true });
    }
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
      if (content?.contains(document.activeElement) && anchorEl?.isConnected) {
        requestAnimationFrame(() => anchorEl.focus({ preventScroll: true }));
      }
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
      ref={mergeRefs(contentRef, forwardedRef)}
      id={ctx.contentId}
      tabIndex={tabIndex}
      popover="manual"
      data-slot="popover-content"
      data-state="open"
      {...contentProps}
      style={{ ...style, ...styleVars }}
      className={cn(popoverContentVariants({ variant }), className)}
    >
      {children}
    </div>,
    resolvePortalContainer(anchorEl) ?? document.body,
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
