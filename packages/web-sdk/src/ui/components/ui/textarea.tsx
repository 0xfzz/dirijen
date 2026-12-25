// shadcn/ui textarea (new-york). Thin wrapper over <textarea>.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn } from "../../lib/utils.ts";

const textareaVariants = cva(
  `peer placeholder:text-muted-foreground/85 flex field-sizing-content max-h-60 overflow-y-auto w-full outline-none touch-or-compact:text-ui-xl type-control-input`,
  {
    variants: {
      variant: {
        default: `min-h-16 resize-y px-3 py-2 ${FIELD_CONTROL_SURFACE}`,
        mono: `min-h-16 resize-y px-3 py-2 type-code ${FIELD_CONTROL_SURFACE}`,
        bare: "min-h-10 resize-none border-0 bg-transparent px-0 py-0 shadow-none focus-visible:ring-0 disabled:cursor-not-allowed disabled:opacity-55 read-only:cursor-default read-only:text-muted-foreground coarse:min-h-11",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Textarea({
  className,
  variant,
  ...props
}: React.ComponentProps<"textarea"> & VariantProps<typeof textareaVariants>) {
  return (
    <textarea
      data-slot="textarea"
      className={cn(textareaVariants({ variant }), className)}
      {...props}
    />
  );
}

export { Textarea, textareaVariants };
