// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
import * as React from "react";
import { CheckCircle, Info, Warning, WarningCircle, X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";

const toastVariants = cva(
  "flex items-center gap-2.5 rounded-xl border px-3 py-2 text-ui-sm text-card-foreground shadow-panel-raised backdrop-blur-md transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter)",
  {
    variants: {
      variant: {
        default: "border-border/80 bg-popover/95 text-popover-foreground",
        info: "border-info/20 bg-toast-info/95",
        success: "border-positive/20 bg-toast-success/95",
        warning: "border-warning/25 bg-toast-warning/95",
        destructive: "border-destructive/20 bg-toast-destructive/95",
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
        "pointer-events-none fixed top-[max(56px,calc(env(safe-area-inset-top)+56px))] left-1/2 z-(--z-toast) flex w-auto max-w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 flex-col items-center gap-2 compact:top-auto compact:bottom-4 compact:left-4 compact:translate-x-0 compact:items-start [&>[data-slot=toast]]:pointer-events-auto",
        className,
      )}
      {...props}
    />
  );
}

const TOAST_ICONS = {
  info: <Info size={14} weight="fill" className="shrink-0 text-info" aria-hidden="true" />,
  success: <CheckCircle size={14} weight="fill" className="shrink-0 text-positive" aria-hidden="true" />,
  warning: <Warning size={14} weight="fill" className="shrink-0 text-warning" aria-hidden="true" />,
  destructive: <WarningCircle size={14} weight="fill" className="shrink-0 text-destructive" aria-hidden="true" />,
} as const;

interface ToastProps extends React.ComponentProps<"div">, VariantProps<typeof toastVariants> {
  onDismiss?: (() => void) | undefined;
}

function Toast({ variant, className, onDismiss, children, ...props }: ToastProps) {
  const icon = variant && variant !== "default" ? TOAST_ICONS[variant] : null;
  return (
    <div
      role={variant === "destructive" ? "alert" : "status"}
      data-slot="toast"
      data-state="open"
      className={cn(toastVariants({ variant }), className)}
      {...props}
    >
      {icon}
      <div className="min-w-0 flex-1">{children}</div>
      {onDismiss !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss notification"
          className="size-6 shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onDismiss}
        >
          <X size={13} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export { Toast, ToastViewport, toastVariants };
