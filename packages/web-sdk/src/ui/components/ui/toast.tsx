// shadcn/ui toast (new-york), hand-vendored notification primitives anchored to
// the visual viewport and layered at --z-toast.
//
// One solid surface for every variant. The old per-variant pastel fill plus
// backdrop blur plus tinted border was the "frosted / skittles" tell; here the
// surface is opaque and intent rides on the semantic icon alone.
import * as React from "react";
import { CheckCircle, Info, Warning, WarningCircle, X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { mergeRefs } from "../../lib/merge-refs.ts";
import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

const TOAST_SURFACE = `pointer-events-auto flex min-h-11 w-full items-center gap-2.5 rounded-xl border border-border bg-popover px-3.5 py-2.5 text-popover-foreground shadow-elev-3 transition-[opacity,transform] duration-(--duration-normal) ease-(--ease-enter) type-body`;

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

function ToastViewport({ inline = false, className, ref: forwardedRef, ...props }: ToastViewportProps) {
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
      ref={mergeRefs(ref, forwardedRef)}
      popover={inline ? undefined : "manual"}
      role="region"
      aria-label="Notifications"
      data-slot="toast-viewport"
      className={cn(
        inline
          ? "flex w-full flex-col gap-2"
          : // Bottom-right clears the transcript head and sidebar navigation while
            // staying anchored inside safe-area insets.
            "pointer-events-none fixed top-auto left-auto bottom-[max(16px,calc(env(safe-area-inset-bottom)+16px))] right-[max(16px,calc(env(safe-area-inset-right)+16px))] z-(--z-toast) m-0 flex w-auto max-w-[min(22rem,calc(100vw-2rem))] flex-col items-end gap-2 border-0 bg-transparent p-0 [&>[data-slot=toast]]:pointer-events-auto",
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
