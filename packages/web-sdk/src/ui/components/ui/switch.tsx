// shadcn/ui switch (new-york) with a native button role. @radix-ui/react-switch
// is not a web dependency; the ARIA switch contract and the visual variants
// stay in this one vendored file, and callers choose checked or defaultChecked.
import * as React from "react";
import { cva } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const switchVariants = cva(
  "group/switch relative inline-flex h-5 w-9 shrink-0 cursor-pointer select-none items-center rounded-full border transition-[background-color,border-color,filter,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring/60 aria-invalid:border-destructive aria-invalid:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 disabled:cursor-not-allowed disabled:opacity-60 before:content-[''] before:absolute before:inset-x-0 before:-inset-y-0.5 coarse:before:-inset-x-1 coarse:before:-inset-y-3",
  {
    variants: {
      checked: {
        true: "border-transparent bg-primary hover:brightness-105 dark:hover:brightness-95",
        false: "border-transparent bg-ring hover:brightness-90 dark:bg-ring dark:hover:brightness-90",
      },
    },
    defaultVariants: { checked: false },
  },
);

interface SwitchProps extends Omit<React.ComponentProps<"button">, "onChange"> {
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
}

function Switch({
  checked,
  defaultChecked = false,
  onCheckedChange,
  className,
  onClick,
  ...props
}: SwitchProps) {
  const isControlled = checked !== undefined;
  const [internalChecked, setInternalChecked] = React.useState(defaultChecked);
  const isChecked = isControlled ? checked : internalChecked;

  return (
    <button
      type="button"
      role="switch"
      aria-checked={isChecked}
      data-slot="switch"
      className={cn(switchVariants({ checked: isChecked }), className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) {
          const next = !isChecked;
          if (!isControlled) setInternalChecked(next);
          onCheckedChange?.(next);
        }
      }}
      {...props}
    >
      <span
        data-slot="switch-thumb"
        className={cn(
          "pointer-events-none block size-4 rounded-full shadow-elev-1 transition-[transform,width,background-color] duration-(--duration-fast) ease-(--ease-standard) group-active/switch:w-4.5",
          // FigCraft: thumb rests 4px from the track edge off and 16px from the start on.
          isChecked
            ? "translate-x-[15px] bg-primary-foreground group-active/switch:translate-x-[13px]"
            : "translate-x-[3px] bg-control",
        )}
      />
    </button>
  );
}

export { Switch, switchVariants };
