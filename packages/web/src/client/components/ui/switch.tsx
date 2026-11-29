// shadcn/ui switch (new-york) with a native button role. @radix-ui/react-switch
// is not a web dependency; the ARIA switch contract and the visual variants
// stay in this one vendored file, and callers only choose checked/disabled.
import * as React from "react";
import { cva } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";

const switchVariants = cva(
  "inline-flex shrink-0 cursor-pointer items-center rounded-full border border-transparent transition-colors focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:cursor-not-allowed disabled:opacity-50",
  {
    variants: {
      checked: {
        true: "bg-primary",
        false: "bg-input",
      },
      size: {
        default: "h-5 w-9",
        // Keep the pill track visually 20x36 while expanding the coarse touch hit target to 44x44.
        coarse: "relative h-5 w-9 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-x-1 coarse:before:-inset-y-3",
      },
    },
    defaultVariants: { checked: false, size: "default" },
  },
);

interface SwitchProps extends Omit<React.ComponentProps<"button">, "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function Switch({ checked, onCheckedChange, className, onClick, ...props }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      data-slot="switch"
      className={cn(switchVariants({ checked, size: "coarse" }), className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) onCheckedChange(!checked);
      }}
      {...props}
    >
      <span
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block size-4 rounded-full bg-background shadow-sm transition-transform",
          checked ? "translate-x-4" : "translate-x-0.5",
        )}
      />
    </button>
  );
}

export { Switch, switchVariants };
