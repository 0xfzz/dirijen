// shadcn/ui checkbox (new-york), hand-vendored over native <input type="checkbox">
// with a fixed 16px box and an expanded invisible 44x44 touch target on coarse pointers.
import * as React from "react";
import { Check } from "@phosphor-icons/react";

import { cn } from "@/lib/utils.ts";

interface CheckboxProps extends Omit<React.ComponentProps<"input">, "type" | "onChange"> {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
}

function Checkbox({ checked, onCheckedChange, className, ...props }: CheckboxProps) {
  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        type="checkbox"
        checked={checked}
        data-slot="checkbox"
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "peer relative size-4 shrink-0 cursor-pointer appearance-none rounded-[4px] border shadow-xs transition-[color,background-color,border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-3.5",
          checked ? "border-primary bg-primary" : "border-input bg-background dark:bg-input/30",
          className,
        )}
        onChange={(event) => onCheckedChange(event.target.checked)}
        {...props}
      />
      {checked ? (
        <Check
          size={12}
          weight="bold"
          aria-hidden="true"
          className="pointer-events-none absolute text-primary-foreground"
        />
      ) : null}
    </span>
  );
}

export { Checkbox };
