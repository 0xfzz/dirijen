// shadcn/ui badge (new-york), hand-vendored. Variants are the single source
// of its colours; StatusBadge only picks one.
import * as React from "react";
import { X } from "@phosphor-icons/react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

// `sm` is kept as an alias of `default`; the two were identical, so one string serves both.
const BADGE_SIZE_DEFAULT = "h-5 gap-1 px-2 py-0";

const badgeVariants = cva(
  // No font-weight here: type-badge owns the 500 weight, and a later font-normal used to override it.
  `inline-flex select-none items-center border transition-colors type-badge`,
  {
    variants: {
      variant: {
        default: "border-transparent bg-primary text-primary-foreground",
        brand: "border-transparent bg-brand text-brand-foreground",
        secondary: "border-transparent bg-secondary text-secondary-foreground",
        success: "border-transparent bg-positive text-positive-foreground",
        warning: "border-transparent bg-warning text-warning-foreground",
        info: "border-transparent bg-info text-info-foreground",
        destructive: "border-transparent bg-destructive text-destructive-foreground",
        "success-subtle": "border-positive-border bg-positive-soft text-positive",
        "warning-subtle": "border-warning-border bg-warning-soft text-warning",
        "info-subtle": "border-info-border bg-info-soft text-info",
        "destructive-subtle": "border-destructive-border bg-destructive-soft text-destructive",
        outline: "border-border text-foreground",
      },
      size: {
        // 16px was too short for the mono and icon-bearing content it is used with.
        xs: "h-5 gap-0.5 px-1.5 py-0",
        // FigCraft "Badge": 20px pill with 8px inset; pair with shape="pill".
        default: BADGE_SIZE_DEFAULT,
        sm: BADGE_SIZE_DEFAULT,
        status: "h-6 gap-1.5 rounded-full px-2.5 py-0",
        count: "h-5 min-w-5 justify-center gap-0.5 rounded-full px-1.5 py-0 tabular-nums",
      },
      shape: {
        default: "rounded-full",
        pill: "rounded-full",
        rounded: "rounded-md",
      },
      mono: {
        // type-identifier: 1.3 line-height fits the fixed-height capsule, unlike type-code's 1.6.
        true: "type-identifier",
        false: "",
      },
    },
    defaultVariants: { variant: "default", size: "default", shape: "default", mono: false },
  },
);

function Badge({
  className,
  variant,
  size,
  shape,
  mono,
  onRemove,
  removeLabel = "Remove",
  children,
  ...props
}: React.ComponentProps<"span"> &
  VariantProps<typeof badgeVariants> & {
    onRemove?: (() => void) | undefined;
    removeLabel?: string | undefined;
  }) {
  const displayChildren =
    size === "count" && typeof children === "number" && Number.isFinite(children) && children > 99
      ? "99+"
      : children;
  return (
    <span
      data-slot="badge"
      className={cn(badgeVariants({ variant, size, shape, mono }), className)}
      {...props}
    >
      {displayChildren}
      {onRemove === undefined ? null : (
        <button
          type="button"
          aria-label={removeLabel}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          className="relative -mr-0.5 inline-flex size-4 shrink-0 items-center justify-center rounded-full text-current opacity-65 transition-colors hover:bg-foreground/10 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring before:absolute before:-inset-1 before:content-[''] coarse:before:-inset-3.5"
        >
          <X size={9} aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

export { Badge, badgeVariants };
