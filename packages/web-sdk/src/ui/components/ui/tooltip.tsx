// shadcn/ui tooltip (new-york), hand-vendored on the installed Radix package.
// IconButton is the host's first consumer.
import * as React from "react";
import * as TooltipPrimitive from "@radix-ui/react-tooltip";

import { cn } from "../../lib/utils.ts";

const TooltipProvider = TooltipPrimitive.Provider;
const Tooltip = TooltipPrimitive.Root;
const TooltipTrigger = TooltipPrimitive.Trigger;

function TooltipContent({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  ...props
}: React.ComponentPropsWithoutRef<typeof TooltipPrimitive.Content>) {
  return (
    <TooltipPrimitive.Content
      data-slot="tooltip-content"
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      className={cn(
        "z-(--z-popover) max-w-[calc(100vw-16px)] whitespace-normal rounded-md border bg-popover px-2 py-1 text-sm text-popover-foreground shadow-md transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter)",
        className,
      )}
      {...props}
    />
  );
}

export { Tooltip, TooltipTrigger, TooltipContent, TooltipProvider };
