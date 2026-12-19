// shadcn/ui alert (new-york), hand-vendored. Variants own the colours.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const alertVariants = cva(
  "relative flex w-full items-start gap-2.5 border leading-(--ui-leading-body) [&>svg]:mt-0.5 [&>svg]:shrink-0",
  {
    variants: {
      variant: {
        default: "border-border/80 bg-card text-card-foreground",
        info: "border-info-border bg-info-soft text-foreground [&>svg]:text-info",
        success: "border-positive-border bg-positive-soft text-foreground [&>svg]:text-positive",
        warning: "border-warning-border bg-warning-soft text-foreground [&>svg]:text-warning",
        destructive: "border-destructive-border bg-destructive-soft text-foreground [&>svg]:text-destructive",
      },
      size: {
        default: "rounded-xl px-3 py-2.5 text-ui-md",
        compact: "rounded-lg px-2.5 py-1.5 text-ui-xs",
        strip: "rounded-none border-x-0 border-t-0 border-b px-3 py-1 text-ui-2xs",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Alert({
  className,
  variant,
  size,
  action,
  children,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof alertVariants> & { action?: React.ReactNode | undefined }) {
  return (
    <div data-slot="alert" role="alert" className={cn(alertVariants({ variant, size }), className)} {...props}>
      {children}
      {action === undefined ? null : <div className="ml-auto shrink-0 self-center">{action}</div>}
    </div>
  );
}

function AlertDescription({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="alert-description" className={cn("min-w-0 flex-1 text-ui-sm leading-(--ui-leading-body)", className)} {...props} />;
}

export { Alert, AlertDescription, alertVariants };
