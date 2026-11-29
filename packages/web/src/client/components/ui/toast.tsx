// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";

const toastVariants = cva(
  "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-ui-md shadow-toast transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter)",
  {
    variants: {
      variant: {
        default: "border-border bg-card text-card-foreground",
        info: "border-info bg-info-soft text-foreground",
        success: "border-positive bg-positive-soft text-foreground",
        warning: "border-status-warning bg-status-warning-soft text-foreground",
        destructive: "border-destructive bg-danger-soft text-foreground",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function ToastViewport({ className, ...props }: React.ComponentProps<"output">) {
  return (
    <output
      data-slot="toast-viewport"
      aria-live="polite"
      className={cn(
        "fixed right-[max(18px,env(safe-area-inset-right))] bottom-[calc(100dvh-var(--app-viewport-top,0px)-var(--app-viewport-height,100dvh)+max(18px,env(safe-area-inset-bottom)))] z-(--z-toast) flex max-w-90 flex-col gap-2",
        className,
      )}
      {...props}
    />
  );
}

interface ToastProps extends React.ComponentProps<"div">, VariantProps<typeof toastVariants> {
  onDismiss?: (() => void) | undefined;
}

function Toast({ variant, className, onDismiss, children, ...props }: ToastProps) {
  return (
    <div
      data-slot="toast"
      data-state="open"
      className={cn(toastVariants({ variant }), className)}
      {...props}
    >
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="Dismiss notification"
          className="size-6 shrink-0"
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export { Toast, ToastViewport, toastVariants };
