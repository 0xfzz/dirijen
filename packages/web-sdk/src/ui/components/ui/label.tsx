// shadcn/ui label (new-york), hand-vendored. Native label: @radix-ui/react-label
// is not a dependency, and Field only needs an htmlFor association.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const labelVariants = cva(
  "select-none has-[:disabled]:cursor-not-allowed has-[:disabled]:opacity-60 peer-disabled:cursor-not-allowed peer-disabled:opacity-60",
  {
    variants: {
      size: {
        default: "type-label",
        sm: "type-control-compact",
      },
      tone: {
        default: "",
        muted: "text-muted-foreground",
      },
    },
    defaultVariants: {
      size: "default",
      tone: "default",
    },
  },
);

function Label({
  className,
  size,
  tone,
  ...props
}: React.ComponentProps<"label"> & VariantProps<typeof labelVariants>) {
  return (
    <label
      data-slot="label"
      className={cn(labelVariants({ size, tone }), className)}
      {...props}
    />
  );
}

export { Label, labelVariants };
