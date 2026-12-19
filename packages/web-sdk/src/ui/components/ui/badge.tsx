// shadcn/ui badge (new-york), hand-vendored. Variants are the single source
// of its colours; StatusBadge only picks one.
import * as React from "react";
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
        "success-subtle": "border-transparent bg-positive-soft text-positive",
        "warning-subtle": "border-transparent bg-warning-soft text-warning",
        "info-subtle": "border-transparent bg-info-soft text-info",
        "destructive-subtle": "border-transparent bg-destructive-soft text-destructive",
        outline: "border-border text-foreground",
      },
      size: {
        default: "gap-1 px-2 py-0.5 text-ui-xs",
        sm: "h-5 gap-1 px-1.5 py-0 text-ui-xs leading-none",
        status: "h-6 gap-1.5 rounded-full px-2.5 py-0 text-ui-xs leading-none",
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
