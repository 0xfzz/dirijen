// shadcn/ui input (new-york), hand-vendored. Native input: no Radix package.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";

const inputVariants = cva(
  "placeholder:text-muted-foreground min-w-0 text-sm outline-none disabled:cursor-not-allowed disabled:opacity-50 touch-or-compact:text-base",
  {
    variants: {
      variant: {
        default:
          "border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:border-destructive flex h-9 w-full rounded-md border bg-transparent px-3 py-1 shadow-xs transition-[color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-visible:ring-[3px]",
        bare:
          "min-h-9 flex-1 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:ring-0",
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
