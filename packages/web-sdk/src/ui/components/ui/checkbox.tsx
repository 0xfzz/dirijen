// shadcn/ui checkbox (new-york), hand-vendored over native <input type="checkbox">
// with a fixed 16px box and an expanded invisible 44x44 touch target on coarse pointers.
import * as React from "react";
import { Check, Minus } from "@phosphor-icons/react";

import { CHOICE_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";

interface CheckboxProps extends Omit<React.ComponentProps<"input">, "type" | "onChange"> {
  checked: boolean;
  indeterminate?: boolean | undefined;
  onCheckedChange: (checked: boolean) => void;
}

function Checkbox({ checked, indeterminate = false, onCheckedChange, className, ...props }: CheckboxProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);

  React.useEffect(() => {
    if (inputRef.current !== null) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate]);

  const filled = checked || indeterminate;

  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        ref={inputRef}
        type="checkbox"
        checked={checked}
        data-slot="checkbox"
        data-state={indeterminate ? "indeterminate" : checked ? "checked" : "unchecked"}
        className={cn(
          "peer relative size-4 shrink-0 cursor-pointer appearance-none rounded-[5px] border transition-[color,background-color,border-color,box-shadow,transform] duration-(--duration-fast) ease-(--ease-standard) outline-none coarse:active:scale-90 focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 disabled:cursor-not-allowed disabled:opacity-50 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-3.5",
          filled ? "border-primary bg-primary shadow-none hover:brightness-105" : CHOICE_CONTROL_SURFACE,
          className,
        )}
        onChange={(event) => onCheckedChange(event.target.checked)}
        {...props}
      />
      {indeterminate ? (
        <Minus
          size={11}
          weight="bold"
          aria-hidden="true"
          className="pointer-events-none absolute text-primary-foreground"
        />
      ) : checked ? (
        <Check
          size={11}
          weight="bold"
          aria-hidden="true"
          className="pointer-events-none absolute text-primary-foreground"
        />
      ) : null}
    </span>
  );
}

export { Checkbox };
