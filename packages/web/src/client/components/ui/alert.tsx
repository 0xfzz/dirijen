// shadcn/ui alert (new-york), hand-vendored. Variants own the colours.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";

const alertVariants = cva(
  "relative flex w-full items-start gap-2.5 rounded-lg border px-4 py-3 text-sm [&>svg]:mt-0.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "bg-background text-foreground",
        warning: "border-warning/60 bg-status-warning-soft text-foreground",
        destructive: "border-destructive/50 bg-background text-destructive",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Alert({
  className,
  variant,
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return <div data-slot="alert" role="alert" className={cn(alertVariants({ variant }), className)} {...props} />;
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-description" className={cn("min-w-0 flex-1 text-sm", className)} {...props} />;
}

export { Alert, AlertDescription, alertVariants };
