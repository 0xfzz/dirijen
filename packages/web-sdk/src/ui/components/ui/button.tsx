// shadcn/ui button (new-york). Vendored, not imported from a package, so the
// component stays a copy the project owns — this is how shadcn works.

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg text-sm font-medium tracking-[-0.005em] select-none transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-(--duration-fast) ease-(--ease-standard) disabled:pointer-events-none disabled:opacity-45 disabled:shadow-none [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 aria-invalid:border-destructive",
  {
    variants: {
      variant: {
        default:
          "border border-black/15 dark:border-white/12 bg-button-primary text-button-primary-foreground shadow-button-primary hover:bg-button-primary-hover active:translate-y-[0.5px] active:scale-[0.98] active:bg-button-primary-active active:shadow-button-pressed",
        destructive:
          "border border-black/15 dark:border-white/12 bg-button-destructive text-button-destructive-foreground shadow-button-primary hover:bg-button-destructive-hover active:translate-y-[0.5px] active:scale-[0.98] active:bg-button-destructive-active active:shadow-button-pressed focus-visible:ring-destructive/25 dark:focus-visible:ring-destructive/35",
        outline:
          "border border-button-border bg-button text-foreground shadow-button hover:border-button-border-hover hover:bg-button-hover active:translate-y-[0.5px] active:scale-[0.98] active:bg-button-active active:shadow-button-pressed aria-[expanded=true]:border-button-border-hover aria-[expanded=true]:bg-button-hover",
        secondary:
          "border border-button-secondary-border bg-button-secondary text-secondary-foreground hover:bg-button-secondary-hover active:translate-y-[0.5px] active:scale-[0.98] active:bg-button-secondary-active aria-[expanded=true]:bg-button-secondary-hover",
        ghost:
          "hover:bg-button-ghost-hover hover:text-foreground active:scale-[0.98] active:bg-button-ghost-active aria-[expanded=true]:bg-button-ghost-hover aria-[expanded=true]:text-foreground",
        link: "text-primary underline-offset-4 hover:underline active:scale-100",
      },
      size: {
        default: "h-9 px-3.5 py-2 has-[>svg]:px-3",
        sm: "h-8 gap-1.5 px-3 text-ui-md has-[>svg]:px-2.5",
        xs: "h-7 gap-1 rounded-md px-2 text-ui-xs has-[>svg]:px-1.5",
        lg: "h-10 px-5 has-[>svg]:px-4",
        icon: "size-9",
        "icon-sm": "size-7",
      },
      shape: {
        default: "",
        pill: "rounded-full",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "default",
    },
  },
);

function Button({
  className,
  variant,
  size,
  shape,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> &
  VariantProps<typeof buttonVariants> & { asChild?: boolean | undefined }) {
  const Comp = asChild ? Slot : "button";

  return (
    <Comp
      data-slot="button"
      className={cn(buttonVariants({ variant, size, shape, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };