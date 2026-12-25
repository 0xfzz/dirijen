// shadcn/ui alert (new-york), hand-vendored. Variants own the colours.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";
import { Button } from "./button.tsx";

const alertVariants = cva(
  `relative flex w-full items-start gap-2.5 border [&>svg]:mt-0.5 [&>svg]:shrink-0 type-body`,
  {
    variants: {
      variant: {
        default: "border-border bg-card text-card-foreground",
        info: "border-info-border bg-info-soft text-foreground [&>svg]:text-info",
        success: "border-positive-border bg-positive-soft text-foreground [&>svg]:text-positive",
        warning: "border-warning-border bg-warning-soft text-foreground [&>svg]:text-warning",
        destructive: "border-destructive-border bg-destructive-soft text-foreground [&>svg]:text-destructive",
      },
      size: {
        default: "rounded-xl px-3 py-2.5",
        compact: "rounded-lg px-2.5 py-1.5 text-ui-xs",
        strip: "rounded-none border-x-0 border-t-0 border-b px-3 py-1 text-ui-xs",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Alert({
  className,
  variant,
  size,
  role,
  action,
  onDismiss,
  dismissLabel = "Dismiss alert",
  children,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof alertVariants> & {
    action?: React.ReactNode | undefined;
    onDismiss?: (() => void) | undefined;
    dismissLabel?: string | undefined;
  }) {
  const resolvedRole =
    role ?? (variant === "destructive" || variant === "warning" ? "alert" : "status");
  return (
    <div
      data-slot="alert"
      role={resolvedRole}
      className={cn(alertVariants({ variant, size }), className)}
      {...props}
    >
      {children}
      {action === undefined && onDismiss === undefined ? null : (
        <div className="ml-auto flex shrink-0 items-center gap-1 self-center">
          {action}
          {onDismiss === undefined ? null : (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={dismissLabel}
              onClick={onDismiss}
            >
              <X size={14} aria-hidden="true" />
            </Button>
          )}
        </div>
      )}
    </div>
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn("font-medium text-foreground type-body", className)}
      {...props}
    />
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-description" className={cn("min-w-0 flex-1", 'type-body-secondary', className)} {...props} />;
}

export { Alert, AlertDescription, AlertTitle, alertVariants };
