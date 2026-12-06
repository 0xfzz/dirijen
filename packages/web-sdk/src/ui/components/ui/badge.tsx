// shadcn/ui badge (new-york), hand-vendored. Variants are the single source
// of its colours; StatusBadge only picks one.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const badgeVariants = cva(
  "inline-flex items-center rounded-md border font-medium transition-colors",
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        success: "border-transparent bg-success text-success-foreground",
        warning: "border-transparent bg-warning text-warning-foreground",
        info: "border-transparent bg-info text-info-foreground",
        destructive: "border-transparent bg-destructive text-destructive-foreground",
        "success-subtle": "border-positive/25 bg-positive-soft/60 text-positive",
        "warning-subtle": "border-warning/30 bg-status-warning-soft/75 text-warning",
        "info-subtle": "border-info/25 bg-info-soft/65 text-info",
        "destructive-subtle": "border-destructive/25 bg-danger-soft/65 text-destructive",
        outline: "border-border text-foreground",
      },
      size: {
        default: "px-2 py-0.5 text-xs",
        sm: "px-1.5 py-0 text-ui-2xs leading-4",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Badge({
  className,
  variant,
  size,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return <span data-slot="badge" className={cn(badgeVariants({ variant, size }), className)} {...props} />;
}

export { Badge, badgeVariants };
