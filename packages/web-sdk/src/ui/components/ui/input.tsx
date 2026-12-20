// shadcn/ui input (new-york), hand-vendored. Native input: no Radix package.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";

const inputVariants = cva(
  `placeholder:text-muted-foreground/85 min-w-0 outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-ui-md file:font-medium file:text-foreground touch-or-compact:text-ui-xl type-control-input`,
  {
    variants: {
      variant: {
        default: `flex w-full py-1 coarse:h-11 ${FIELD_CONTROL_SURFACE}`,
        bare:
          "min-h-9 flex-1 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-55 coarse:min-h-11",
      },
      size: {
        default: "h-9 px-3",
        xs: "h-7 px-2 text-ui-xs coarse:h-11",
        sm: "h-8 px-2.5 text-ui-sm coarse:h-11",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
  },
);

function Input({
  className,
  variant,
  size,
  ...props
}: Omit<React.ComponentProps<"input">, "size"> & VariantProps<typeof inputVariants>) {
  return (
    <input
      data-slot="input"
      className={cn(inputVariants({ variant, size }), className)}
      {...props}
    />
  );
}

export { Input, inputVariants };
