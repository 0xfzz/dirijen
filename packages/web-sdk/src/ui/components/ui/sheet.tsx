// shadcn/ui sheet (new-york) backed by native <dialog>.showModal().
// Bottom sheets follow the visual viewport so soft keyboards never cover actions.
// Shared geometry and the direct-form flex guard live in `lib/control-classes.ts`.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { BOTTOM_SHEET_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

interface SheetContextValue {
  close: () => void;
  titleId: string;
  descriptionId: string;
}

const SheetContext = React.createContext<SheetContextValue | null>(null);

const sheetVariants = cva(
  `flex flex-col overflow-hidden bg-card p-0 text-card-foreground shadow-elev-sheet outline-none backdrop:bg-scrim ${BOTTOM_SHEET_SURFACE.formGuard}`,
  {
    variants: {
      side: {
        bottom:
          `top-auto ${BOTTOM_SHEET_SURFACE.bottom} left-0 right-0 m-0 w-full max-w-none rounded-t-xl rounded-b-none border-t border-border`,
        responsive:
          `m-auto w-full max-w-lg max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl border border-border touch-or-compact:top-auto ${BOTTOM_SHEET_SURFACE.compact} touch-or-compact:left-0 touch-or-compact:right-0 touch-or-compact:m-0 touch-or-compact:max-w-none touch-or-compact:rounded-t-xl touch-or-compact:rounded-b-none touch-or-compact:border-x-0 touch-or-compact:border-b-0`,
        right:
          "top-(--app-viewport-top,0px) bottom-auto right-0 left-auto m-0 h-(--app-viewport-height,100dvh) max-h-none w-[min(640px,100vw)] touch-or-compact:w-full max-w-none rounded-none border-l border-border pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] shadow-elev-panel",
        left:
          "top-(--app-viewport-top,0px) bottom-auto left-0 right-auto m-0 h-(--app-viewport-height,100dvh) max-h-none w-[min(320px,86vw)] max-w-none rounded-none border-r border-border pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] shadow-elev-3",
      },
    },
    defaultVariants: { side: "bottom" },
  },
);

interface SheetProps
  extends Omit<React.ComponentProps<"dialog">, "open" | "onClose">,
    VariantProps<typeof sheetVariants> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dismissible?: boolean | undefined;
}

function Sheet({
  open,
  onOpenChange,
  side,
  dismissible = true,
  className,
  children,
  onCancel,
  ...props
}: SheetProps) {
  const ref = React.useRef<HTMLDialogElement>(null);
  const returnFocusRef = React.useRef<HTMLElement | null>(null);
  const titleId = React.useId();
  const descriptionId = React.useId();
  const onOpenChangeRef = React.useRef(onOpenChange);
  onOpenChangeRef.current = onOpenChange;
  const dismissibleRef = React.useRef(dismissible);
  dismissibleRef.current = dismissible;
  const close = React.useCallback(() => {
    onOpenChangeRef.current(false);
  }, []);

  React.useLayoutEffect(() => {
    const node = ref.current;
    if (!open || node === null) return;
    if (!node.open) {
      returnFocusRef.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      node.showModal();
      if (
        document.activeElement?.closest(
          '[data-slot="sheet-header"], [data-slot="sidebar-header"], [data-ui="inspector-header"]',
        ) !== null
      ) {
        node.focus({ preventScroll: true });
      }
    }
    let pointerDownTarget: EventTarget | null = null;
    const handlePointerDown = (event: PointerEvent): void => {
      pointerDownTarget = event.target;
    };
    const handleBackdropClick = (event: MouseEvent): void => {
      const startedOnBackdrop = pointerDownTarget === node;
      pointerDownTarget = null;
      if (dismissibleRef.current && event.target === node && startedOnBackdrop) onOpenChangeRef.current(false);
    };
    node.addEventListener("pointerdown", handlePointerDown);
    node.addEventListener("click", handleBackdropClick);
    return () => {
      node.removeEventListener("pointerdown", handlePointerDown);
      node.removeEventListener("click", handleBackdropClick);
      if (node.open) node.close();
      const target = returnFocusRef.current;
      if (target !== null && target.isConnected) {
        returnFocusRef.current = null;
        requestAnimationFrame(() => target.focus({ preventScroll: true }));
      }
    };
  }, [open]);

  const context = React.useMemo(
    () => ({ close, titleId, descriptionId }),
    [close, titleId, descriptionId],
  );

  if (!open) return null;

  const resolvedSide = side ?? "bottom";
  const showGrabber = resolvedSide === "bottom" || resolvedSide === "responsive";

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      data-slot="sheet"
      data-modal-root
      data-state="open"
      data-side={resolvedSide}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn(sheetVariants({ side }), className)}
      onCancel={(event) => {
        onCancel?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (dismissible) onOpenChange(false);
      }}
      {...props}
    >
      <SheetContext.Provider value={context}>
        {showGrabber ? (
          <div
            aria-hidden="true"
            data-slot="sheet-grabber"
            className={cn(
              "shrink-0 justify-center pt-2 pb-0.5",
              resolvedSide === "responsive" ? "hidden touch-or-compact:flex" : "flex",
            )}
          >
            <span className="h-1 w-9 rounded-full bg-border" />
          </div>
        ) : null}
        {children}
      </SheetContext.Provider>
    </dialog>
  );
}

const sheetHeaderVariants = cva("flex shrink-0 gap-2 px-4 py-3 touch-or-compact:px-3 touch-or-compact:py-2", {
  variants: {
    variant: {
      default: "items-center justify-between border-b border-border",
      plain: "flex-col items-start gap-1 pb-2",
    },
  },
  defaultVariants: { variant: "default" },
});

function SheetHeader({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof sheetHeaderVariants>) {
  return (
    <div
      data-slot="sheet-header"
      className={cn(sheetHeaderVariants({ variant }), className)}
      {...props}
    />
  );
}

function SheetTitle({ className, ...props }: React.ComponentProps<"h2">) {
  const ctx = React.useContext(SheetContext);
  return (
    <h2
      id={ctx?.titleId}
      data-slot="sheet-title"
      className={cn("m-0 min-w-0 flex-1 select-none truncate text-ui-xl font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function SheetDescription({ className, ...props }: React.ComponentProps<"p">) {
  const ctx = React.useContext(SheetContext);
  return (
    <p
      id={ctx?.descriptionId}
      data-slot="sheet-description"
      className={cn("m-0 text-ui-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function SheetBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-body"
      className={cn(
        "min-h-0 flex-auto overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))] touch-or-compact:p-3 touch-or-compact:pb-[max(0.75rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn(
        "flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] touch-or-compact:px-3 touch-or-compact:py-2 touch-or-compact:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  );
}

function SheetClose({
  label = "Close sheet",
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children" | "aria-label"> & { label?: string | undefined }) {
  const ctx = React.useContext(SheetContext);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      data-slot="sheet-close"
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx?.close();
      }}
      {...props}
    >
      <X size={15} aria-hidden="true" />
    </Button>
  );
}

export {
  Sheet,
  SheetBody,
  SheetClose,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  sheetVariants,
};
