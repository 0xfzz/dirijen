// shadcn/ui tooltip (new-york), hand-vendored on the installed Radix package.
// IconButton is the host's first consumer.
import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cn, resolvePortalContainer } from "../../lib/utils.ts";

const TooltipProviderPresence = React.createContext(false);

function TooltipProvider(props: React.ComponentProps<typeof TooltipPrimitive.Provider>) {
  return (
    <TooltipProviderPresence.Provider value={true}>
      <TooltipPrimitive.Provider {...props} />
    </TooltipProviderPresence.Provider>
  );
}

interface TooltipAnchorContextValue {
  anchor: HTMLElement | null;
  setAnchor: (node: HTMLElement | null) => void;
}

const TooltipAnchorContext = React.createContext<TooltipAnchorContextValue | null>(null);

function Tooltip(props: React.ComponentProps<typeof TooltipPrimitive.Root>) {
  const [anchor, setAnchor] = React.useState<HTMLElement | null>(null);
  const hasProvider = React.useContext(TooltipProviderPresence);
  const value = React.useMemo(() => ({ anchor, setAnchor }), [anchor]);
  const content = (
    <TooltipAnchorContext.Provider value={value}>
      <TooltipPrimitive.Root {...props} />
    </TooltipAnchorContext.Provider>
  );
  return hasProvider ? content : <TooltipPrimitive.Provider>{content}</TooltipPrimitive.Provider>;
}

function TooltipTrigger({
  ref,
  onPointerDown,
  onPointerEnter,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Trigger>) {
  const ctx = React.useContext(TooltipAnchorContext);
  const setAnchor = ctx?.setAnchor;
  const mergedRef = React.useCallback(
    (node: HTMLButtonElement | null) => {
      setAnchor?.(node);
      if (typeof ref === "function") ref(node);
      else if (ref != null) ref.current = node;
    },
    [ref, setAnchor],
  );
  return (
    <TooltipPrimitive.Trigger
      ref={mergedRef}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        // Prevent Radix tooltip activation/aria-describedby on touch taps.
        if (event.pointerType === "touch") event.preventDefault();
      }}
      onPointerEnter={(event) => {
        onPointerEnter?.(event);
        if (event.pointerType === "touch") event.preventDefault();
      }}
      {...props}
    />
  );
}

function TooltipContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: React.ComponentProps<typeof TooltipPrimitive.Content>) {
  const ctx = React.useContext(TooltipAnchorContext);
  return (
    <TooltipPrimitive.Portal container={resolvePortalContainer(ctx?.anchor ?? null) ?? undefined}>
      <TooltipPrimitive.Content
        data-slot="tooltip-content"
        sideOffset={sideOffset}
        collisionPadding={collisionPadding}
        className={cn(
          "z-(--z-popover) hidden max-w-[calc(100vw-16px)] select-none whitespace-normal rounded-md border bg-popover px-2 py-1 text-popover-foreground shadow-elev-2 transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter) [@media(hover:hover)]:block",
          'type-caption',
          className,
        )}
        {...props}
      />
    </TooltipPrimitive.Portal>
  );
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
