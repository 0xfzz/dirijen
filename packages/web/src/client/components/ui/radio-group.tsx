// shadcn/ui radio-group (new-york), hand-vendored over native <input type="radio">
// with undistorted visual indicators and 44x44 coarse touch hit areas.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils.ts";

interface RadioGroupContextValue {
  name: string;
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
}

const RadioGroupContext = React.createContext<RadioGroupContextValue | null>(null);

const radioGroupVariants = cva("", {
  variants: {
    orientation: {
      vertical: "grid gap-2",
      horizontal: "flex flex-wrap items-center gap-3",
    },
  },
  defaultVariants: { orientation: "vertical" },
});

interface RadioGroupProps
  extends Omit<React.ComponentProps<"div">, "onChange">,
    VariantProps<typeof radioGroupVariants> {
  value: string;
  onValueChange: (value: string) => void;
  name?: string | undefined;
  disabled?: boolean | undefined;
}

function RadioGroup({
  value,
  onValueChange,
  name,
  disabled = false,
  orientation,
  className,
  children,
  ...props
}: RadioGroupProps) {
  const generatedName = React.useId();
  const groupName = name ?? `rg-${generatedName}`;
  const ctx = React.useMemo(
    () => ({ name: groupName, value, onValueChange, disabled }),
    [disabled, groupName, onValueChange, value],
  );
  return (
    <RadioGroupContext.Provider value={ctx}>
      <div
        data-slot="radio-group"
        role="radiogroup"
        className={cn(radioGroupVariants({ orientation }), className)}
        {...props}
      >
        {children}
      </div>
    </RadioGroupContext.Provider>
  );
}

interface RadioGroupItemProps extends Omit<React.ComponentProps<"input">, "type" | "value" | "checked" | "onChange"> {
  value: string;
}

function RadioGroupItem({ value, className, disabled, ...props }: RadioGroupItemProps) {
  const ctx = React.useContext(RadioGroupContext);
  if (ctx === null) throw new Error("RadioGroupItem must be rendered inside RadioGroup");
  const checked = ctx.value === value;
  const isDisabled = ctx.disabled || disabled === true;

  return (
    <span className="relative inline-flex size-4 shrink-0 items-center justify-center">
      <input
        type="radio"
        name={ctx.name}
        value={value}
        checked={checked}
        disabled={isDisabled}
        data-slot="radio-group-item"
        data-state={checked ? "checked" : "unchecked"}
        className={cn(
          "relative size-4 shrink-0 cursor-pointer appearance-none rounded-full border border-input bg-background shadow-xs transition-[color,border-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:cursor-not-allowed disabled:opacity-50 dark:bg-input/30 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-3.5",
          checked ? "border-primary" : "",
          className,
        )}
        onChange={() => {
          if (!isDisabled) ctx.onValueChange(value);
        }}
        {...props}
      />
      {checked ? (
        <span
          data-slot="radio-group-indicator"
          aria-hidden="true"
          className="pointer-events-none absolute size-2 rounded-full bg-primary"
        />
      ) : null}
    </span>
  );
}

export { RadioGroup, RadioGroupItem, radioGroupVariants };
