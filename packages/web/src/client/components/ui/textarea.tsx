// shadcn/ui textarea (new-york). Thin wrapper over <textarea>.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";

const textareaVariants = cva(
  "placeholder:text-muted-foreground flex field-sizing-content w-full text-sm outline-none disabled:cursor-not-allowed disabled:opacity-50 touch-or-compact:text-base",
  {
    variants: {
      variant: {
        default:
          "border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 min-h-16 rounded-md border bg-transparent px-3 py-2 shadow-xs transition-[color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-visible:ring-[3px]",
        mono: "border-input focus-visible:border-ring focus-visible:ring-ring/50 aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive dark:bg-input/30 min-h-16 rounded-md border bg-transparent px-3 py-2 font-mono shadow-xs transition-[color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-visible:ring-[3px]",
        bare: "min-h-10 resize-none border-0 bg-transparent px-0 py-0 shadow-none focus-visible:ring-0",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Textarea({
  className,
  variant,
  ...props
}: React.ComponentProps<"textarea"> & VariantProps<typeof textareaVariants>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(textareaVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Textarea, textareaVariants };
