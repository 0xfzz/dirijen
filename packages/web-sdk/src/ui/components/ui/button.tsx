// shadcn/ui button (new-york). Vendored, not imported from a package, so the
// component stays a copy the project owns — this is how shadcn works.

import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { SpinnerGap } from "@phosphor-icons/react";

import { cn } from "../../lib/utils.ts";

const buttonVariants = cva(
  `relative inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-lg select-none transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-(--duration-fast) ease-(--ease-standard) disabled:pointer-events-none disabled:opacity-45 disabled:shadow-none aria-disabled:opacity-45 aria-disabled:shadow-none [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:border-ring focus-visible:ring-ring/20 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 aria-invalid:border-destructive type-control`,
  {
    variants: {
      variant: {
        default:
          "border border-transparent bg-button-primary text-button-primary-foreground shadow-elev-1 hover:bg-button-primary-hover active:bg-button-primary-active active:opacity-90 disabled:border-border disabled:bg-muted disabled:text-muted-foreground disabled:opacity-100 aria-disabled:border-border aria-disabled:bg-muted aria-disabled:text-muted-foreground aria-disabled:opacity-100 coarse:active:scale-[0.97] active:shadow-none",
        destructive:
          "border border-transparent bg-button-destructive text-button-destructive-foreground shadow-elev-1 hover:bg-button-destructive-hover active:bg-button-destructive-active active:opacity-90 coarse:active:scale-[0.97] active:shadow-none focus-visible:ring-destructive/25 dark:focus-visible:ring-destructive/35",
        outline:
          "border border-button-border bg-button text-foreground hover:border-button-border-hover hover:bg-button-hover active:bg-button-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:border-button-border-hover aria-[expanded=true]:bg-button-hover",
        secondary:
          "border border-button-secondary-border bg-button-secondary text-secondary-foreground hover:bg-button-secondary-hover active:bg-button-secondary-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:bg-button-secondary-hover",
        ghost:
          "hover:bg-button-ghost-hover hover:text-foreground active:bg-button-ghost-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:bg-button-ghost-hover aria-[expanded=true]:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
      },
      size: {
        // Coarse hit-area expansion to >= 44x44px (h-9=36+8=44, h-8=32+12=44, h-7=28+16=44, h-6=24+20=44, h-10=40+4=44, size-9=36+8=44, size-8=32+12=44, size-7=28+16=44, size-6=24+20=44)
        // Avoid icon-aware horizontal spacing overrides here: their higher selector specificity overrides caller `px-*` utilities.
        default: "h-9 px-3.5 py-2 touch-or-compact:text-ui-md coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1 coarse:before:inset-x-0",
        sm: "h-8 gap-1.5 px-3 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1.5 coarse:before:inset-x-0",
        xs: "h-7 gap-1 rounded-md px-2 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-2 coarse:before:-inset-x-1",
        "2xs": "h-6 gap-1 rounded-md px-2 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-2.5 coarse:before:-inset-x-1",
        lg: "h-10 px-5 text-ui-md touch-or-compact:text-ui-lg coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-0.5 coarse:before:inset-x-0",
        icon: "size-9 text-ui-sm coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-1",
        "icon-md": "size-8 text-ui-sm coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-1.5",
        "icon-sm": "size-7 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-2",
        "icon-xs": "size-6 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-2.5",
      },
      shape: {
        default: "",
        pill: "rounded-full",
      },
    },
    compoundVariants: [
      { size: "xs", shape: "pill", class: "px-2.5" },
      { size: "2xs", shape: "pill", class: "px-2.5" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "default",
    },
  },
);

type IconSize = 'icon' | 'icon-md' | 'icon-sm' | 'icon-xs';
type ButtonSize = NonNullable<VariantProps<typeof buttonVariants>['size']>;
type AccessibleName =
  | { 'aria-label': string; 'aria-labelledby'?: string }
  | { 'aria-labelledby': string; 'aria-label'?: string };

export type ButtonProps<Size extends ButtonSize | undefined = ButtonSize | undefined> =
  Omit<React.ComponentProps<'button'>, 'size'> &
    Omit<VariantProps<typeof buttonVariants>, 'size'> & {
      /** Shows a centered spinner, sets `aria-busy`, and disables interaction while preserving width. */
      loading?: boolean | undefined;
      asChild?: boolean | undefined;
    } & ([Size] extends [IconSize]
      ? { size: Size } & AccessibleName
      : {
          size?: Size | undefined;
          'aria-label'?: string | undefined;
          'aria-labelledby'?: string | undefined;
        });

function Button<Size extends ButtonSize | undefined = 'default'>({
  className,
  variant,
  size,
  shape,
  asChild = false,
  loading = false,
  type,
  disabled,
  'aria-busy': ariaBusy,
  children,
  ...props
}: ButtonProps<Size>) {
  // Slot cannot accept a synthetic spinner wrapper, so `loading` renders a
  // native button even when `asChild` was requested.
  const Comp = asChild && !loading ? Slot : 'button';

  return (
    <Comp
      data-slot="button"
      data-loading={loading ? '' : undefined}
      type={asChild ? type : (type ?? 'button')}
      disabled={disabled || loading ? true : undefined}
      aria-busy={loading || ariaBusy ? true : ariaBusy}
      className={cn(buttonVariants({ variant, size, shape }), loading && 'cursor-wait', className)}
      {...props}
    >
      {loading ? (
        <>
          {/* Visibility hidden keeps the button width identical while busy. */}
          <span className="invisible inline-flex items-center justify-center gap-2">{children}</span>
          <span className="absolute inset-0 flex items-center justify-center" data-slot="button-spinner">
            <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}

export { Button, buttonVariants };
