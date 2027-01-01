// shadcn/ui separator (new-york), hand-vendored with local imports.
import * as React from "react";
import * as SeparatorPrimitive from "@radix-ui/react-separator";

import { cn } from "../../lib/utils.ts";

type SeparatorTone = "default" | "subtle" | "sidebar";

const SEPARATOR_TONE_CLASS: Record<SeparatorTone, string> = {
  default: "bg-border",
  subtle: "bg-border-subtle",
  sidebar: "bg-sidebar-border",
};

function Separator({
  className,
  orientation = "horizontal",
  decorative = true,
  tone = "default",
  ...props
}: React.ComponentProps<typeof SeparatorPrimitive.Root> & { tone?: SeparatorTone | undefined }) {
  return (
    <SeparatorPrimitive.Root
      data-slot="separator"
      decorative={decorative}
      orientation={orientation}
      className={cn(
        "shrink-0 data-[orientation=horizontal]:h-px data-[orientation=horizontal]:w-full data-[orientation=vertical]:h-full data-[orientation=vertical]:w-px",
        SEPARATOR_TONE_CLASS[tone],
        className,
      )}
      {...props}
    />
  );
}

export { Separator };
