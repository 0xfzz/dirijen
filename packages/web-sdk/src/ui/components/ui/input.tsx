// shadcn/ui input (new-york), hand-vendored. Native input: no Radix package.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";

// Heights match Button (h-9) and Select so form rows share one rhythm.
const DEFAULT_FIELD_SIZE = "h-9 px-3 text-ui-sm font-normal coarse:h-11 touch-or-compact:text-ui-xl";

const fieldSize = {
  xs: "h-7 px-2 text-ui-xs coarse:h-11 touch-or-compact:text-ui-xl",
  sm: "h-8 px-2.5 text-ui-sm coarse:h-11 touch-or-compact:text-ui-xl",
  default: DEFAULT_FIELD_SIZE,
  // Kept so existing `size="md"` callers keep rendering the default field.
  md: DEFAULT_FIELD_SIZE,
  touch: "h-11 px-3 text-ui-md coarse:h-11 touch-or-compact:text-ui-xl",
} as const;

const inputVariants = cva(
  `peer placeholder:text-muted-foreground/85 min-w-0 outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-ui-md file:font-medium file:text-foreground touch-or-compact:text-ui-xl type-control-input`,
  {
    variants: {
      variant: {
        default: `flex w-full px-3 py-1 coarse:h-11 ${FIELD_CONTROL_SURFACE}`,
        bare:
          "min-h-9 flex-1 border-0 bg-transparent px-0 text-foreground shadow-none focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-55 read-only:cursor-default read-only:text-muted-foreground coarse:min-h-11",
      },
      size: fieldSize,
      mono: {
        true: "type-code",
      },
    },
    defaultVariants: { variant: "default", size: "default" },
    compoundVariants: [
      // `bare` keeps px-0 even with a sized default and never inherits default's px-3.
      { variant: "bare", size: "default", class: "px-0" },
      { variant: "bare", size: "xs", class: "px-0" },
      { variant: "bare", size: "sm", class: "px-0" },
      { variant: "bare", size: "md", class: "px-0" },
      { variant: "bare", size: "touch", class: "px-0" },
    ],
  },
);

// Adornments need a border around the field, so the group owns the surface and the input goes bare inside it.
const inputGroupVariants = cva(
  `flex w-full min-w-0 items-center gap-2 py-1 ${FIELD_CONTROL_SURFACE} focus-within:border-2 focus-within:border-ring has-[:disabled]:opacity-60`,
  {
    variants: { size: fieldSize },
    defaultVariants: { size: "default" },
  },
);

interface InputProps
  extends Omit<React.ComponentProps<"input">, "size">,
    VariantProps<typeof inputVariants> {
  /** Rendered inside the field border before the input. Passing either slot wraps the input in a group. */
  leading?: React.ReactNode | undefined;
  /** Rendered inside the field border after the input. */
  trailing?: React.ReactNode | undefined;
}

function Input({ className, variant, size, mono, leading, trailing, ...props }: InputProps) {
  if (leading === undefined && trailing === undefined) {
    return (
      <input
        data-slot="input"
        className={cn(inputVariants({ variant, size, mono }), className)}
        {...props}
      />
    );
  }
  // With adornments, `className` styles the group (the visible field), not the bare input.
  return (
    <span data-slot="input-group" className={cn(inputGroupVariants({ size }), className)}>
      {leading}
      <input
        data-slot="input"
        className={cn(inputVariants({ variant: "bare", size, mono }), "h-full min-h-0 coarse:h-full")}
        {...props}
      />
      {trailing}
    </span>
  );
}

export { Input, inputVariants };
