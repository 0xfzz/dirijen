// shadcn/ui dialog (new-york) backed by native <dialog>.showModal() so focus
// trapping, Escape cancellation, top-layer stacking, and mobile visual-viewport
// bottom-sheet geometry stay in one platform-native primitive.
//
// Bottom-sheet geometry and the direct-form flex guard live in shared
// `lib/ui-geometry.ts`; the native dialog lifecycle lives in
// `lib/modal-dialog.ts` so Dialog and Sheet share one implementation.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { mergeRefs } from "../../lib/merge-refs.ts";
import { useModalDialog } from "../../lib/modal-dialog.ts";
import { BOTTOM_SHEET_SURFACE, DIALOG_SIZE_CLASSES, MODAL_SHEET_COMPACT } from "../../lib/ui-geometry.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

interface DialogContextValue {
  close: () => void;
  titleId: string;
  descriptionId: string;
  registerTitle: (mounted: boolean) => void;
  registerDescription: (mounted: boolean) => void;
}

const DialogContext = React.createContext<DialogContextValue | null>(null);

const dialogVariants = cva(
  `m-auto flex flex-col overflow-hidden border border-border bg-card p-0 text-card-foreground shadow-elev-3 outline-none backdrop:bg-scrim ${BOTTOM_SHEET_SURFACE.formGuard} ${MODAL_SHEET_COMPACT} touch-or-compact:w-full touch-or-compact:shadow-elev-sheet`,
  {
    variants: {
      size: DIALOG_SIZE_CLASSES,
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
  /** Whether clicking the backdrop closes the dialog (defaults to `dismissible`, or `false` for `alertdialog`). */
  dismissOnBackdrop?: boolean | undefined;
  role?: "dialog" | "alertdialog" | undefined;
}

function Dialog({
  open,
  onOpenChange,
  size,
  dismissible = true,
  dismissOnBackdrop,
  role = "dialog",
  className,
  children,
  onCancel,
  ref: forwardedRef,
  ...props
}: DialogProps) {
  const {
    dialogRef,
    titleId,
    descriptionId,
    titleMounted,
    descriptionMounted,
    registerTitle,
    registerDescription,
    close,
    handleCancel,
  } = useModalDialog({
    open,
    onOpenChange,
    dismissible,
    dismissOnBackdrop: dismissOnBackdrop ?? (role === "alertdialog" ? false : dismissible),
    focusContainerSelector: '[data-slot="dialog-header"]',
  });

  const context = React.useMemo(
    () => ({ close, titleId, descriptionId, registerTitle, registerDescription }),
    [close, titleId, descriptionId, registerTitle, registerDescription],
  );

  if (!open) return null;

  return (
    <dialog
      ref={mergeRefs(dialogRef, forwardedRef)}
      tabIndex={-1}
      role={role}
      data-slot="dialog"
      data-modal-root
      data-state="open"
      aria-modal="true"
      aria-labelledby={props["aria-labelledby"] ?? (titleMounted ? titleId : undefined)}
      aria-describedby={props["aria-describedby"] ?? (descriptionMounted ? descriptionId : undefined)}
      className={cn(dialogVariants({ size }), className)}
      onCancel={(event) => handleCancel(event, onCancel)}
      {...props}
    >
      <DialogContext.Provider value={context}>
        {children !== undefined ? (
          <div
            aria-hidden="true"
            data-slot="dialog-grabber"
            className="hidden shrink-0 justify-center pt-2 pb-1 touch-or-compact:flex"
          >
            <span className="h-1 w-10 rounded-full bg-muted-foreground/35" />
          </div>
        ) : null}
        {children}
      </DialogContext.Provider>
    </dialog>
  );
}

function DialogHeader({
  className,
  borderless = false,
  ...props
}: React.ComponentProps<"div"> & { readonly borderless?: boolean }) {
  return (
    <div
      data-slot="dialog-header"
      className={cn(
        "flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3 touch-or-compact:px-3 touch-or-compact:py-2",
        borderless && "border-b-0",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({ className, id, ...props }: React.ComponentProps<"h2">) {
  const ctx = React.useContext(DialogContext);
  const registerTitle = ctx?.registerTitle;
  React.useLayoutEffect(() => {
    registerTitle?.(true);
    return () => registerTitle?.(false);
  }, [registerTitle]);
  return (
    <h2
      id={id ?? ctx?.titleId}
      data-slot="dialog-title"
      className={cn(
        "m-0 min-w-0 flex-1 select-none truncate text-foreground",
        "type-dialog-title",
        className,
      )}
      {...props}
    />
  );
}

function DialogDescription({ className, id, ...props }: React.ComponentProps<"p">) {
  const ctx = React.useContext(DialogContext);
  const registerDescription = ctx?.registerDescription;
  React.useLayoutEffect(() => {
    registerDescription?.(true);
    return () => registerDescription?.(false);
  }, [registerDescription]);
  return (
    <p
      id={id ?? ctx?.descriptionId}
      data-slot="dialog-description"
      className={cn("m-0 text-muted-foreground", "type-body-secondary", className)}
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

function DialogFooter({
  className,
  borderless = false,
  ...props
}: React.ComponentProps<"div"> & { readonly borderless?: boolean }) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        // Buttons keep their own `size`; forcing h-8 here broke the 44px mobile touch target.
        "flex shrink-0 flex-row flex-wrap items-center justify-end gap-2 border-t border-border px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] touch-or-compact:px-3 touch-or-compact:py-2 touch-or-compact:pb-[max(0.5rem,env(safe-area-inset-bottom))]",
        // Design: some dialog shells draw no footer divider (FigCraft Dialog Shell).
        borderless &&
          "border-t-0 pt-0 pb-[max(1rem,env(safe-area-inset-bottom))] touch-or-compact:pt-0 touch-or-compact:pb-[max(1rem,env(safe-area-inset-bottom))]",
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
      responsiveTouch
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
