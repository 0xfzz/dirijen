// shadcn/ui dialog (new-york) backed by native <dialog>.showModal() so focus
// trapping, Escape cancellation, top-layer stacking, and mobile visual-viewport
// bottom-sheet geometry stay in one platform-native primitive.
//
// Bottom-sheet geometry and the direct-form flex guard live in one shared
// definition (see `lib/control-classes.ts`) so consumers only need `flex-1`.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { BOTTOM_SHEET_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

interface DialogContextValue {
  close: () => void;
  titleId: string;
  descriptionId: string;
}

const DialogContext = React.createContext<DialogContextValue | null>(null);

const dialogVariants = cva(
  `m-auto flex flex-col overflow-hidden border border-border bg-card p-0 text-card-foreground shadow-elev-3 outline-none backdrop:bg-scrim ${BOTTOM_SHEET_SURFACE.formGuard} touch-or-compact:top-auto ${BOTTOM_SHEET_SURFACE.compact} touch-or-compact:left-0 touch-or-compact:right-0 touch-or-compact:m-0 touch-or-compact:w-full touch-or-compact:max-w-none touch-or-compact:rounded-t-xl touch-or-compact:rounded-b-none touch-or-compact:shadow-elev-sheet`,
  {
    variants: {
      size: {
        default: "w-[min(560px,calc(100vw-32px))] max-h-[min(640px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl",
        wide: "w-[min(780px,calc(100vw-32px))] max-h-[min(720px,calc(var(--app-viewport-height,100dvh)-32px))] rounded-xl",
      },
    },
    defaultVariants: { size: "default" },
  },
);

interface DialogProps
  extends Omit<React.ComponentProps<"dialog">, "open" | "onClose">,
    VariantProps<typeof dialogVariants> {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  dismissible?: boolean | undefined;
}

function Dialog({
  open,
  onOpenChange,
  size,
  dismissible = true,
  className,
  children,
  onCancel,
  ...props
}: DialogProps) {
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
      // If no body control grabbed focus on open (e.g. touch pickers), move
      // initial modal focus off header buttons onto the dialog container.
      if (document.activeElement?.closest('[data-slot="dialog-header"]') !== null) {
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

  return (
    <dialog
      ref={ref}
      tabIndex={-1}
      data-slot="dialog"
      data-modal-root
      data-state="open"
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      className={cn("app-dialog", dialogVariants({ size }), className)}
      onCancel={(event) => {
        onCancel?.(event);
        if (event.defaultPrevented) return;
        event.preventDefault();
        if (dismissible) onOpenChange(false);
      }}
      {...props}
    >
      <DialogContext.Provider value={context}>
        {children !== undefined ? (
          <div
            aria-hidden="true"
            data-slot="dialog-grabber"
            className="hidden shrink-0 justify-center pt-2 pb-0.5 touch-or-compact:flex"
          >
            <span className="h-1 w-9 rounded-full bg-border" />
          </div>
        ) : null}
        {children}
      </DialogContext.Provider>
    </dialog>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3 touch-or-compact:px-3 touch-or-compact:py-2", className)}
      {...props}
    />
  );
}

function DialogTitle({ className, ...props }: React.ComponentProps<"h2">) {
  const ctx = React.useContext(DialogContext);
  return (
    <h2
      id={ctx?.titleId}
      data-slot="dialog-title"
      className={cn("m-0 min-w-0 flex-1 select-none truncate text-ui-xl font-semibold text-foreground", className)}
      {...props}
    />
  );
}

function DialogDescription({ className, ...props }: React.ComponentProps<"p">) {
  const ctx = React.useContext(DialogContext);
  return (
    <p
      id={ctx?.descriptionId}
      data-slot="dialog-description"
      className={cn("m-0 text-ui-sm text-muted-foreground", className)}
      {...props}
    />
  );
}

function DialogBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "flex min-h-0 flex-auto flex-col overflow-y-auto overscroll-contain p-4 pb-[max(1rem,env(safe-area-inset-bottom))] touch-or-compact:p-3 touch-or-compact:pb-[max(0.75rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] touch-or-compact:px-3 touch-or-compact:py-2 touch-or-compact:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
        className,
      )}
      {...props}
    />
  );
}

function DialogClose({
  label = "Close dialog",
  onClick,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "children" | "aria-label"> & { label?: string | undefined }) {
  const ctx = React.useContext(DialogContext);
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      aria-label={label}
      title={label}
      data-slot="dialog-close"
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
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  dialogVariants,
};
