// shadcn/ui tabs (new-york), hand-vendored WAI-ARIA tabs primitive.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const tabsListVariants = cva(
  "inline-flex w-fit max-w-full items-center justify-start gap-0.5 overflow-x-auto text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
  {
    variants: {
      variant: {
        solid: "rounded-lg bg-muted/75 p-0.5 dark:bg-background/70 dark:ring-1 dark:ring-border/50",
        plain: "rounded-none bg-transparent p-0",
        line:
          "rounded-none border-b border-border bg-transparent px-0 [mask-image:linear-gradient(to_right,black_calc(100%-0.75rem),transparent)]",
      },
    },
    defaultVariants: { variant: "solid" },
  },
);

interface TabsContextValue {
  value: string;
  setValue: (next: string) => void;
  baseId: string;
}

const TabsContext = React.createContext<TabsContextValue | null>(null);

interface TabsProps extends React.ComponentProps<"div"> {
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
}

function Tabs({ value: controlledValue, defaultValue = "", onValueChange, className, children, ...props }: TabsProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
  const value = controlledValue ?? uncontrolledValue;
  const baseId = React.useId();

  const setValue = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );

  const ctx = React.useMemo(() => ({ value, setValue, baseId }), [value, setValue, baseId]);

  return (
    <TabsContext.Provider value={ctx}>
      <div data-slot="tabs" className={cn("flex flex-col gap-3 touch-or-compact:gap-2", className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

type TabsListProps = React.ComponentProps<"div"> & VariantProps<typeof tabsListVariants>;

function TabsList({ className, onKeyDown, variant, ...props }: TabsListProps) {
  const listRef = React.useRef<HTMLDivElement>(null);

  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    const triggers = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')];
    if (triggers.length === 0) return;
    if (triggers.some((el) => el.tabIndex === 0)) return;
    const first = triggers[0];
    if (first !== undefined) first.tabIndex = 0;
  });

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event);
    if (event.defaultPrevented) return;
    if (
      event.key !== "ArrowLeft" &&
      event.key !== "ArrowRight" &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    const list = listRef.current;
    if (list === null) return;
    const triggers = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')];
    if (triggers.length === 0) return;

    const currentIndex = triggers.findIndex((el) => el === document.activeElement);
    let nextIndex = 0;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = triggers.length - 1;
    } else if (event.key === "ArrowRight") {
      nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % triggers.length;
    } else {
      nextIndex = currentIndex === -1 ? triggers.length - 1 : (currentIndex - 1 + triggers.length) % triggers.length;
    }

    const next = triggers[nextIndex];
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
      next.click();
    }
  };

  return (
    <div
      ref={listRef}
      data-slot="tabs-list"
      role="tablist"
      className={cn(tabsListVariants({ variant }), className)}
      onKeyDown={handleKeyDown}
      {...props}
    />
  );
}

interface TabsTriggerProps extends Omit<React.ComponentProps<"button">, "value"> {
  value: string;
}

function TabsTrigger({ value, className, onClick, tabIndex, ...props }: TabsTriggerProps) {
  const ctx = React.useContext(TabsContext);
  if (ctx === null) throw new Error("TabsTrigger must be rendered inside Tabs");
  const active = ctx.value === value;

  return (
    <button
      type="button"
      role="tab"
      id={`${ctx.baseId}-tab-${value}`}
      tabIndex={tabIndex ?? (active ? 0 : -1)}
      aria-selected={active}
      aria-controls={active ? `${ctx.baseId}-panel-${value}` : undefined}
      data-slot="tabs-trigger"
      data-state={active ? "active" : "inactive"}
      className={cn(
        "inline-flex min-h-7 cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1 text-ui-sm font-medium transition-[color,background-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 touch-or-compact:min-h-9 touch-or-compact:px-2.5 coarse:min-h-11",
        active
          ? "bg-control text-foreground shadow-elev-1 dark:bg-secondary dark:ring-1 dark:ring-border/60"
          : "text-muted-foreground hover:text-foreground",
        className,
      )}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx.setValue(value);
      }}
      {...props}
    />
  );
}

interface TabsContentProps extends React.ComponentProps<"div"> {
  value: string;
}

function TabsContent({ value, className, children, ...props }: TabsContentProps) {
  const ctx = React.useContext(TabsContext);
  if (ctx === null) throw new Error("TabsContent must be rendered inside Tabs");
  if (ctx.value !== value) return null;

  return (
    <div
      role="tabpanel"
      id={`${ctx.baseId}-panel-${value}`}
      aria-labelledby={`${ctx.baseId}-tab-${value}`}
      tabIndex={0}
      data-slot="tabs-content"
      className={cn("min-w-0 outline-none", className)}
      {...props}
    >
      {children}
    </div>
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
