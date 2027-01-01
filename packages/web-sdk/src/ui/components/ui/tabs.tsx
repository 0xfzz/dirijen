// shadcn/ui tabs (new-york), hand-vendored WAI-ARIA tabs primitive.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { SEGMENTED_TRACK } from "../../lib/control-classes.ts";
import { mergeRefs } from "../../lib/merge-refs.ts";
import { cn } from "../../lib/utils.ts";
import { Badge } from "./badge.tsx";

const tabsListVariants = cva(
  "inline-flex w-fit max-w-full items-center justify-start gap-0.5 overflow-x-auto text-muted-foreground [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
  {
    variants: {
      variant: {
        solid: SEGMENTED_TRACK,
        plain: "rounded-none bg-transparent p-0 data-[overflow=true]:scroll-fade-r",
        line: "rounded-none border-b border-border bg-transparent px-0 data-[overflow=true]:scroll-fade-r",
        // Vertical icon/nav rail: stacks triggers and scrolls on the block axis.
        rail: "w-full max-w-none flex-col items-stretch overflow-x-hidden overflow-y-auto rounded-none bg-transparent p-0",
      },
    },
    defaultVariants: { variant: "solid" },
  },
);

const tabsTriggerVariants = cva(
  `inline-flex cursor-pointer select-none items-center justify-center gap-1.5 whitespace-nowrap outline-none transition-[color,background-color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50 coarse:min-h-11 coarse:min-w-11 type-control`,
  {
    variants: {
      variant: {
        solid:
          "rounded-md text-muted-foreground hover:text-foreground data-[state=active]:bg-control data-[state=active]:text-foreground data-[state=active]:shadow-elev-1 dark:data-[state=active]:bg-secondary dark:data-[state=active]:ring-1 dark:data-[state=active]:ring-border",
        plain:
          "rounded-md text-muted-foreground hover:text-foreground data-[state=active]:text-foreground",
        line:
          "h-9 min-h-9 rounded-none border-b-2 border-transparent bg-transparent px-2 py-1 text-ui-xs shadow-none touch-or-compact:h-11 touch-or-compact:min-h-11 hover:bg-muted/30 data-[state=active]:border-brand data-[state=active]:bg-transparent data-[state=active]:text-foreground data-[state=active]:shadow-none dark:data-[state=active]:bg-transparent dark:data-[state=active]:ring-0",
        rail: "w-full justify-start rounded-md text-muted-foreground hover:bg-muted/30 hover:text-foreground data-[state=active]:bg-control data-[state=active]:text-foreground data-[state=active]:shadow-elev-1 dark:data-[state=active]:bg-secondary dark:data-[state=active]:ring-1 dark:data-[state=active]:ring-border",
      },
      size: {
        default: "min-h-7 px-2.5 py-1 touch-or-compact:min-h-9",
        sm: "min-h-7 px-2 py-0.5 text-ui-xs touch-or-compact:min-h-9",
      },
    },
    defaultVariants: { variant: "solid", size: "default" },
  },
);

type TabsVariant = NonNullable<VariantProps<typeof tabsListVariants>["variant"]>;
type TabsSize = NonNullable<VariantProps<typeof tabsTriggerVariants>["size"]>;

type TabsActivationMode = "automatic" | "manual";

interface TabsContextValue {
  value: string;
  setValue: (next: string) => void;
  baseId: string;
  activationMode: TabsActivationMode;
  keepMounted: boolean;
  /** Values whose panel element is in the DOM, so a trigger never points at a missing id. */
  panels: ReadonlySet<string>;
  registerPanel: (value: string) => () => void;
}

interface TabsListContextValue {
  variant: TabsVariant;
  size: TabsSize;
}

/**
 * True when the element's content is wider than its box. Re-measured on every
 * render because tabs can be added without resizing the list; the observer
 * covers box resizes (window or panel width changes).
 */
function useHorizontalOverflow(ref: React.RefObject<HTMLElement | null>): boolean {
  const [overflowing, setOverflowing] = React.useState(false);

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (el !== null) setOverflowing(el.scrollWidth > el.clientWidth + 1);
  });

  React.useLayoutEffect(() => {
    const el = ref.current;
    if (el === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setOverflowing(el.scrollWidth > el.clientWidth + 1));
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);

  return overflowing;
}

const TabsContext = React.createContext<TabsContextValue | null>(null);
const TabsListContext = React.createContext<TabsListContextValue>({ variant: "solid", size: "default" });

interface TabsProps extends React.ComponentProps<"div"> {
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  activationMode?: TabsActivationMode | undefined;
  keepMounted?: boolean | undefined;
}

function Tabs({
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  activationMode = "automatic",
  keepMounted = false,
  className,
  children,
  ...props
}: TabsProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
  const value = controlledValue ?? uncontrolledValue;
  const baseId = React.useId();
  const [panels, setPanels] = React.useState<ReadonlySet<string>>(() => new Set());

  const registerPanel = React.useCallback((panel: string) => {
    setPanels((previous) => new Set(previous).add(panel));
    return () => {
      setPanels((previous) => {
        const next = new Set(previous);
        next.delete(panel);
        return next;
      });
    };
  }, []);

  const setValue = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
    },
    [controlledValue, onValueChange],
  );

  const ctx = React.useMemo(
    () => ({ value, setValue, baseId, activationMode, keepMounted, panels, registerPanel }),
    [value, setValue, baseId, activationMode, keepMounted, panels, registerPanel],
  );

  return (
    <TabsContext.Provider value={ctx}>
      <div data-slot="tabs" className={cn("flex flex-col gap-3 touch-or-compact:gap-2", className)} {...props}>
        {children}
      </div>
    </TabsContext.Provider>
  );
}

type TabsListProps = React.ComponentProps<"div"> &
  VariantProps<typeof tabsListVariants> &
  VariantProps<typeof tabsTriggerVariants> & { size?: TabsSize | undefined };

function TabsList({
  className,
  onKeyDown,
  variant,
  size,
  ref: forwardedRef,
  "aria-orientation": ariaOrientation,
  ...props
}: TabsListProps) {
  const ctx = React.useContext(TabsContext);
  const listRef = React.useRef<HTMLDivElement>(null);
  const overflowing = useHorizontalOverflow(listRef);
  const isVertical = ariaOrientation === "vertical";
  const listCtx = React.useMemo<TabsListContextValue>(
    () => ({ variant: variant ?? "solid", size: size ?? "default" }),
    [size, variant],
  );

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
    const prevKey = isVertical ? "ArrowUp" : "ArrowLeft";
    const nextKey = isVertical ? "ArrowDown" : "ArrowRight";
    if (
      event.key !== prevKey &&
      event.key !== nextKey &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    const list = listRef.current;
    if (list === null) return;
    const triggers = [...list.querySelectorAll<HTMLButtonElement>('[role="tab"]:not([disabled])')];
    if (triggers.length === 0) return;

    const isRtl = !isVertical && list.closest("[dir]")?.getAttribute("dir") === "rtl";
    const currentIndex = triggers.findIndex((el) => el === document.activeElement);
    let nextIndex = 0;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = triggers.length - 1;
    } else if (event.key === (isRtl ? prevKey : nextKey)) {
      nextIndex = currentIndex === -1 ? 0 : (currentIndex + 1) % triggers.length;
    } else {
      nextIndex = currentIndex === -1 ? triggers.length - 1 : (currentIndex - 1 + triggers.length) % triggers.length;
    }

    const next = triggers[nextIndex];
    if (next !== undefined) {
      event.preventDefault();
      next.focus();
      if ((ctx?.activationMode ?? "automatic") === "automatic") next.click();
    }
  };

  return (
    <TabsListContext.Provider value={listCtx}>
      <div
        ref={mergeRefs(listRef, forwardedRef)}
        data-slot="tabs-list"
        role="tablist"
        aria-orientation={ariaOrientation}
        data-variant={listCtx.variant}
        data-overflow={overflowing ? "true" : "false"}
        className={cn(tabsListVariants({ variant }), className)}
        onKeyDown={handleKeyDown}
        {...props}
      />
    </TabsListContext.Provider>
  );
}

interface TabsTriggerProps extends Omit<React.ComponentProps<"button">, "value"> {
  value: string;
  count?: React.ReactNode;
  badge?: React.ReactNode;
}

function TabsTrigger({ value, className, count, badge, onClick, children, tabIndex, ...props }: TabsTriggerProps) {
  const ctx = React.useContext(TabsContext);
  const listCtx = React.useContext(TabsListContext);
  if (ctx === null) throw new Error("TabsTrigger must be rendered inside Tabs");
  const active = ctx.value === value;

  return (
    <button
      type="button"
      role="tab"
      id={`${ctx.baseId}-tab-${value}`}
      tabIndex={tabIndex ?? (active ? 0 : -1)}
      aria-selected={active}
      aria-controls={active && ctx.panels.has(value) ? `${ctx.baseId}-panel-${value}` : undefined}
      data-slot="tabs-trigger"
      data-state={active ? "active" : "inactive"}
      className={cn(tabsTriggerVariants({ variant: listCtx.variant, size: listCtx.size }), className)}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented) ctx.setValue(value);
      }}
      {...props}
    >
      {children}
      {count === undefined ? null : (
        <Badge variant="secondary" size="count" className="h-4 min-w-4 px-1">
          {count}
        </Badge>
      )}
      {badge}
    </button>
  );
}

interface TabsContentProps extends React.ComponentProps<"div"> {
  value: string;
}

function TabsContent({ value, className, children, ...props }: TabsContentProps) {
  const ctx = React.useContext(TabsContext);
  if (ctx === null) throw new Error("TabsContent must be rendered inside Tabs");
  const active = ctx.value === value;
  const mounted = active || ctx.keepMounted;
  const { registerPanel } = ctx;
  React.useLayoutEffect(() => (mounted ? registerPanel(value) : undefined), [mounted, registerPanel, value]);
  if (!mounted) return null;

  return (
    <div
      role="tabpanel"
      id={`${ctx.baseId}-panel-${value}`}
      aria-labelledby={`${ctx.baseId}-tab-${value}`}
      tabIndex={active ? 0 : undefined}
      hidden={!active || undefined}
      data-slot="tabs-content"
      className={cn(
        "min-w-0 outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants, tabsTriggerVariants };
