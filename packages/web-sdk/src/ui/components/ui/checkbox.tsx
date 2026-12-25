// shadcn/ui checkbox (new-york), hand-vendored over native <input type="checkbox">
// with a 16px box, a >=24px desktop hit box, and an expanded 44x44 coarse touch target.
import * as React from "react";
import { Check, Minus } from "@phosphor-icons/react";

import { CHOICE_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { mergeRefs } from "../../lib/merge-refs.ts";
import { cn } from "../../lib/utils.ts";

interface CheckboxProps extends Omit<React.ComponentProps<"input">, "type" | "onChange"> {
  checked?: boolean | undefined;
  defaultChecked?: boolean | undefined;
  indeterminate?: boolean | undefined;
  onCheckedChange?: ((checked: boolean) => void) | undefined;
}

function Checkbox({
  checked,
  defaultChecked,
  indeterminate = false,
  onCheckedChange,
  className,
  ref,
  ...props
}: CheckboxProps) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const isControlled = checked !== undefined;
  const [internalChecked, setInternalChecked] = React.useState(defaultChecked ?? false);
  const isChecked = isControlled ? checked : internalChecked;

  React.useEffect(() => {
    if (inputRef.current !== null) {
      inputRef.current.indeterminate = indeterminate;
    }
  }, [indeterminate, isChecked]);

  const filled = isChecked || indeterminate;

  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        ref={mergeRefs(inputRef, ref)}
        type="checkbox"
        checked={isChecked}
        data-slot="checkbox"
        data-state={indeterminate ? "indeterminate" : isChecked ? "checked" : "unchecked"}
        className={cn(
          "peer relative size-4 shrink-0 cursor-pointer appearance-none rounded-sm border transition-[color,background-color,border-color,box-shadow,transform] duration-(--duration-fast) ease-(--ease-standard) outline-none before:content-[''] before:absolute before:-inset-1 coarse:active:scale-90 focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 disabled:cursor-not-allowed disabled:opacity-50 coarse:before:-inset-3.5",
          filled ? "border-primary bg-primary shadow-none hover:brightness-105" : CHOICE_CONTROL_SURFACE,
          className,
        )}
        onChange={(event) => {
          const next = event.target.checked;
          if (!isControlled) setInternalChecked(next);
          onCheckedChange?.(next);
        }}
        {...props}
      />
      {indeterminate ? (
        <Minus
          size={11}
          weight="bold"
          aria-hidden="true"
          className="pointer-events-none absolute text-primary-foreground"
        />
      ) : isChecked ? (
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
