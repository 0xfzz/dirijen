// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
import * as React from "react";
import { CheckCircle, Info, Warning, WarningCircle, X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";
import { Button } from "@/components/ui/button.tsx";

const toastVariants = cva(
  "flex items-start gap-2.5 rounded-lg border px-3.5 py-2.5 text-ui-md text-card-foreground shadow-toast transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter)",
  {
    variants: {
      variant: {
        default: "border-border bg-card",
        info: "border-info/35 bg-toast-info",
        success: "border-positive/35 bg-toast-success",
        warning: "border-warning/45 bg-toast-warning",
        destructive: "border-destructive/40 bg-toast-destructive",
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

const TOAST_ICONS = {
  info: <Info size={15} weight="fill" className="mt-0.5 shrink-0 text-info" aria-hidden="true" />,
  success: <CheckCircle size={15} weight="fill" className="mt-0.5 shrink-0 text-positive" aria-hidden="true" />,
  warning: <Warning size={15} weight="fill" className="mt-0.5 shrink-0 text-status-warning" aria-hidden="true" />,
  destructive: <WarningCircle size={15} weight="fill" className="mt-0.5 shrink-0 text-destructive" aria-hidden="true" />,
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
