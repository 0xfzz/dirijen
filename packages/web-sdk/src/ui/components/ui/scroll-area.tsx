// shadcn/ui scroll area (new-york), hand-vendored with local imports.
import * as React from "react";
import * as ScrollAreaPrimitive from "@radix-ui/react-scroll-area";

import { cn } from "../../lib/utils.ts";

function ScrollArea({
  className,
  children,
  viewportRef,
  viewportClassName,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.Root> & {
  viewportRef?: React.Ref<HTMLDivElement> | undefined;
  viewportClassName?: string | undefined;
  orientation?: "vertical" | "horizontal" | "both" | undefined;
}) {
  const allowHorizontal = orientation === "horizontal" || orientation === "both";
  const allowVertical = orientation === "vertical" || orientation === "both";
  return (
    <ScrollAreaPrimitive.Root
      data-slot="scroll-area"
      className={cn("group/scroll relative overflow-hidden", className)}
      {...props}
    >
      <ScrollAreaPrimitive.Viewport
        ref={viewportRef}
        tabIndex={0}
        data-slot="scroll-area-viewport"
        className={cn(
          "size-full max-h-[inherit] overscroll-contain outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/30 [&>div]:!block [&>div]:min-w-0",
          !allowHorizontal && "overflow-x-hidden",
          viewportClassName,
        )}
      >
        {children}
      </ScrollAreaPrimitive.Viewport>
      {allowVertical ? <ScrollBar orientation="vertical" /> : null}
      {allowHorizontal ? <ScrollBar orientation="horizontal" /> : null}
      <ScrollAreaPrimitive.Corner />
    </ScrollAreaPrimitive.Root>
  );
}

function ScrollBar({
  className,
  orientation = "vertical",
  ...props
}: React.ComponentProps<typeof ScrollAreaPrimitive.ScrollAreaScrollbar>) {
  return (
    <ScrollAreaPrimitive.ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "flex touch-none select-none p-px opacity-75 transition-opacity duration-(--duration-fast) hover:opacity-100 group-hover/scroll:opacity-100 touch-or-compact:hidden",
        orientation === "vertical" && "h-full w-2 border-transparent",
        orientation === "horizontal" && "h-2 flex-col border-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaPrimitive.ScrollAreaThumb data-slot="scroll-area-thumb" className="relative flex-1 rounded-full bg-muted-foreground/30" />
    </ScrollAreaPrimitive.ScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
