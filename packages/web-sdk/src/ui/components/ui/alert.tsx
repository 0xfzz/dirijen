// shadcn/ui alert (new-york), hand-vendored. Variants own the colours.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const alertVariants = cva(
  "relative flex w-full items-start gap-2.5 rounded-xl border px-3 py-2.5 text-ui-md leading-(--ui-leading-body) [&>svg]:mt-0.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-border/80 bg-card text-card-foreground",
        warning: "border-transparent bg-warning-soft text-foreground [&>svg]:text-warning",
        destructive: "border-transparent bg-destructive-soft text-foreground [&>svg]:text-destructive",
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
  return <div data-slot="alert-description" className={cn("min-w-0 flex-1 text-ui-sm leading-(--ui-leading-body)", className)} {...props} />;
}

export { Alert, AlertDescription, alertVariants };
