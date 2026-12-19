// shadcn/ui badge (new-york), hand-vendored. Variants are the single source
// of its colours; StatusBadge only picks one.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const badgeVariants = cva(
  "inline-flex select-none items-center rounded-md border font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        brand: "border-transparent bg-brand text-brand-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        success: "border-transparent bg-positive text-positive-foreground",
        warning: "border-transparent bg-warning text-warning-foreground",
        info: "border-transparent bg-info text-info-foreground",
        destructive: "border-transparent bg-destructive text-destructive-foreground",
        "success-subtle": "border-positive-border bg-positive-soft text-positive",
        "warning-subtle": "border-warning-border bg-warning-soft text-warning",
        "info-subtle": "border-info-border bg-info-soft text-info",
        "destructive-subtle": "border-destructive-border bg-destructive-soft text-destructive",
        outline: "border-border text-foreground",
      },
      size: {
        xs: "h-4 gap-0.5 px-1 py-0 text-ui-2xs leading-none",
        default: "gap-1 px-2 py-0.5 text-ui-xs",
        sm: "h-5 gap-1 px-1.5 py-0 text-ui-xs leading-none",
        status: "h-6 gap-1.5 rounded-full px-2.5 py-0 text-ui-xs leading-none",
        count:
          "h-5 min-w-5 justify-center gap-0.5 rounded-full px-1.5 py-0 text-ui-2xs leading-none tabular-nums",
      },
      shape: {
        default: "",
        pill: "rounded-full",
      },
      mono: {
        true: "font-mono",
        false: "",
      },
    },
    defaultVariants: { variant: "default", size: "default", shape: "default", mono: false },
  },
);

function Badge({
  className,
  variant,
  size,
  shape,
  mono,
  onRemove,
  removeLabel = "Remove",
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    onRemove?: (() => void) | undefined;
    removeLabel?: string | undefined;
  }) {
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant, size, shape, mono }), className)}
      {...props}
    >
      {children}
      {onRemove === undefined ? null : (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="-mr-0.5 inline-flex size-3.5 shrink-0 items-center justify-center rounded-full text-current opacity-65 transition-colors hover:bg-foreground/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
        >
          <X size={9} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export { Badge, badgeVariants };
