// shadcn/ui select (new-york), hand-vendored over a styled native <select>
// for OS accessibility, wheel picking on phones, and zero bundle overhead.
import * as React from "react";
import { CaretDown } from "@phosphor-icons/react";

import { cn } from "@/lib/utils.ts";

function Select({ className, children, ...props }: React.ComponentProps<"select">) {
  return (
    <div data-slot="select-wrap" className="relative flex w-full items-center">
      <select
        data-slot="select"
        className={cn(
          "min-h-9 w-full appearance-none rounded-md border border-input bg-background py-1.5 pl-3 pr-9 text-sm text-foreground shadow-xs transition-[color,box-shadow] duration-(--duration-fast) ease-(--ease-standard) outline-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:border-destructive aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 disabled:pointer-events-none disabled:opacity-50 coarse:min-h-11 coarse:text-base max-md:text-base dark:bg-input/30",
          className,
        )}
        {...props}
      >
        {children}
      </select>
      <CaretDown
        size={14}
        aria-hidden="true"
        className="pointer-events-none absolute right-2.5 text-muted-foreground"
      />
    </div>
  );
}

export { Select };
