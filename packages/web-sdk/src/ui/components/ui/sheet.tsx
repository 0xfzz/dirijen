// shadcn/ui sheet (new-york) backed by native <dialog>.showModal().
// Bottom sheets follow the visual viewport so soft keyboards never cover actions.
// Shared lifecycle lives in `lib/modal-dialog.ts`; geometry in `lib/ui-geometry.ts`.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { useModalDialog } from "../../lib/modal-dialog.ts";
import { BOTTOM_SHEET_SURFACE, SHEET_SIDE_CLASSES } from "../../lib/ui-geometry.ts";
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
        bottom: SHEET_SIDE_CLASSES.bottom,
        responsive: SHEET_SIDE_CLASSES.responsive,
        right: SHEET_SIDE_CLASSES.right,
        left: SHEET_SIDE_CLASSES.left,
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
  const {
    dialogRef: ref,
    titleId,
    descriptionId,
    close,
    handleCancel,
  } = useModalDialog({
    open,
    onOpenChange,
    dismissible,
    focusContainerSelector: "[data-sheet-drag-handle]",
  });

  const context = React.useMemo(() => ({ close, titleId, descriptionId }), [close, titleId, descriptionId]);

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
      onCancel={(event) => handleCancel(event, onCancel)}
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
      data-sheet-drag-handle=""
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
      className={cn(
        "m-0 min-w-0 flex-1 select-none truncate text-foreground",
        "type-dialog-title",
        className,
      )}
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
      className={cn("m-0 text-muted-foreground", "type-body-secondary", className)}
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
