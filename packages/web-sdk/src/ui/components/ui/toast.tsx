// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
//
// One solid surface for every variant. The old per-variant pastel fill plus
// backdrop blur plus tinted border was the "frosted / skittles" tell; here the
// surface is opaque and intent rides on the semantic icon alone.
import * as React from "react";
import { CheckCircle, Info, Warning, WarningCircle, X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

const TOAST_SURFACE =
  "pointer-events-auto flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-border bg-popover px-3.5 py-2.5 text-ui-md text-popover-foreground shadow-elev-3 transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter)";

/** The variant no longer changes the surface — only the icon and the ARIA role. */
const toastVariants = cva(TOAST_SURFACE, {
  variants: {
    variant: {
      default: "",
      info: "",
      success: "",
      warning: "",
      destructive: "",
    },
  },
  defaultVariants: { variant: "default" },
});

interface ToastViewportProps extends React.ComponentProps<"div"> {
  /** Render in normal document flow without promoting to the popover top layer (for galleries/previews). */
  inline?: boolean | undefined;
}

function ToastViewport({ inline = false, className, ...props }: ToastViewportProps) {
  const ref = React.useRef<HTMLDivElement>(null);
  React.useLayoutEffect(() => {
    if (inline) return;
    const node = ref.current;
    if (node === null || typeof node.showPopover !== "function") return;
    try {
      if (!node.matches(":popover-open")) node.showPopover();
    } catch {
      // Fallback when the popover API is unavailable or already detached.
    }
    return () => {
      try {
        if (node.matches(":popover-open")) node.hidePopover();
      } catch {
        // Ignore teardown errors if already detached.
      }
    };
  }, [inline]);

  return (
    <div
      ref={ref}
      popover={inline ? undefined : "manual"}
      role="region"
      aria-label="Notifications"
      data-slot="toast-viewport"
      className={cn(
        inline
          ? "flex w-full flex-col gap-2"
          : // Top-center beneath the header clears the sidebar footer (bottom-left),
            // composer Send control (bottom-right), and right-hand inspector/message edges.
            "pointer-events-none fixed top-[max(56px,calc(env(safe-area-inset-top)+56px))] left-1/2 z-(--z-toast) m-0 flex w-auto max-w-[min(22rem,calc(100vw-2rem))] -translate-x-1/2 flex-col items-center gap-2 border-0 bg-transparent p-0 [&>[data-slot=toast]]:pointer-events-auto",
        className,
      )}
      {...props}
    />
  );
}

const TOAST_ICONS = {
  info: <Info size={16} className="shrink-0 text-info" aria-hidden="true" />,
  success: <CheckCircle size={16} className="shrink-0 text-positive" aria-hidden="true" />,
  warning: <Warning size={16} className="shrink-0 text-warning" aria-hidden="true" />,
  destructive: <WarningCircle size={16} className="shrink-0 text-destructive" aria-hidden="true" />,
} as const;

export interface ToastAction {
  label: string;
  onClick: () => void;
}

interface ToastProps extends React.ComponentProps<"div">, VariantProps<typeof toastVariants> {
  action?: ToastAction | undefined;
  onDismiss?: (() => void) | undefined;
}

function Toast({ variant, className, action, onDismiss, children, ...props }: ToastProps) {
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
      <span className="min-w-0 flex-1 select-text">{children}</span>
      {action !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="xs"
          className="shrink-0 font-medium text-foreground"
          onClick={() => {
            action.onClick();
            onDismiss?.();
          }}
        >
          {action.label}
        </Button>
      ) : null}
      {onDismiss !== undefined ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Dismiss notification"
          className="shrink-0 text-muted-foreground hover:text-foreground"
          onClick={onDismiss}
        >
          <X size={14} aria-hidden="true" />
        </Button>
      ) : null}
    </div>
  );
}

export { Toast, ToastViewport, toastVariants };
