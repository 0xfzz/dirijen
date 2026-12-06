// shadcn/ui label (new-york), hand-vendored. Native label: @radix-ui/react-label
// is not a dependency, and Field only needs an htmlFor association.
import * as React from "react";

import { cn } from "../../lib/utils.ts";

function Label({ className, ...props }: React.ComponentProps<"label">) {
  return (
    <label
      data-slot="label"
      className={cn("select-none text-ui-sm font-medium leading-(--ui-leading-tight)", className)}
      {...props}
    />
  );
}

export { Label };
