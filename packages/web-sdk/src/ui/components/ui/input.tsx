// shadcn/ui input (new-york), hand-vendored. Native input: no Radix package.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";

const inputVariants = cva(
  "placeholder:text-muted-foreground/85 min-w-0 text-sm outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium file:text-foreground touch-or-compact:text-base",
  {
    variants: {
      variant: {
        default: `flex h-9 w-full px-3 py-1 ${FIELD_CONTROL_SURFACE}`,
        bare:
          "min-h-9 flex-1 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-55",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Input({
  className,
  variant,
  ...props
}: React.ComponentProps<"input"> & VariantProps<typeof inputVariants>) {
  return (
    <input
      data-slot="input"
      className={cn(inputVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Input, inputVariants };
