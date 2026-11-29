// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";

const toastVariants = cva(
  "flex items-start gap-2.5 rounded-lg border bg-card px-3.5 py-2.5 text-ui-md text-card-foreground shadow-toast transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter)",
  {
    variants: {
      variant: {
        default: "border-border",
        info: "border-border border-l-4 border-l-info",
        success: "border-border border-l-4 border-l-positive",
        warning: "border-border border-l-4 border-l-status-warning",
        destructive: "border-border border-l-4 border-l-destructive",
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
        "pointer-events-none fixed top-[max(56px,calc(env(safe-area-inset-top)+56px))] left-1/2 z-(--z-toast) flex w-auto max-w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 flex-col items-center gap-2 [&>[data-slot=toast]]:pointer-events-auto",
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
