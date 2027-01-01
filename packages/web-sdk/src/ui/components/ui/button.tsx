// shadcn/ui button (new-york). Vendored, not imported from a package, so the
// component stays a copy the project owns — this is how shadcn works.

import { Spinner } from './spinner.tsx';
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

// Shared by `xs` and its legacy `compact` alias so the size ladder stays monotonic.
const XS_SIZE = "h-7 gap-1 rounded-md px-2.5 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-2 coarse:before:-inset-x-1";

const buttonVariants = cva(
  `relative inline-flex cursor-pointer items-center gap-2 whitespace-nowrap rounded-lg select-none transition-[color,background-color,border-color,box-shadow,opacity,transform] duration-(--duration-fast) ease-(--ease-standard) disabled:pointer-events-none disabled:not-data-[loading]:opacity-60 disabled:shadow-none aria-disabled:opacity-60 aria-disabled:shadow-none [&_svg]:pointer-events-none [&_svg:not([class*='size-'])]:size-4 shrink-0 [&_svg]:shrink-0 outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/30 aria-invalid:border-destructive type-control`,
  {
    variants: {
      variant: {
        default:
          "bg-button-primary text-button-primary-foreground hover:bg-button-primary-hover active:bg-button-primary-active active:opacity-90 coarse:active:scale-[0.97]",
        destructive:
          "bg-button-destructive text-button-destructive-foreground hover:bg-button-destructive-hover active:bg-button-destructive-active active:opacity-90 coarse:active:scale-[0.97]",
        outline:
          "border border-button-border bg-button text-foreground hover:border-button-border-hover hover:bg-button-hover active:bg-button-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:border-button-border-hover aria-[expanded=true]:bg-button-hover",
        secondary:
          "bg-button-secondary text-secondary-foreground hover:bg-button-secondary-hover active:bg-button-secondary-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:bg-button-secondary-hover",
        ghost:
          "hover:bg-button-hover hover:text-foreground active:bg-button-ghost-active active:opacity-90 coarse:active:scale-[0.97] aria-[expanded=true]:bg-button-hover aria-[expanded=true]:text-foreground",
        link: "text-primary underline-offset-4 hover:underline",
        // A mention inside a sent message: words of the sentence, with a wash on hover.
        mention: "mx-0.5 text-foreground hover:bg-muted/50",
        // A mention listed beside a sent message's text.
        "mention-chip": "bg-background/60 text-foreground hover:bg-background",
        // Status and filter chip: a bordered tinted pill; callers tint text and border per state.
        chip: "border border-border bg-surface-subtle text-foreground",
        // Unselected option in a pick list: ghost behaviour on the muted well.
        muted:
          "bg-muted text-foreground hover:bg-button-hover hover:text-foreground active:bg-button-ghost-active active:opacity-90 coarse:active:scale-[0.97]",
        // Waiting-count pill: warning chip on desktop; a neutral 44px touch target on touch/compact.
        "warning-pill":
          "border border-warning-border bg-warning-soft text-warning hover:bg-warning-soft/70 touch-or-compact:border-0 touch-or-compact:bg-transparent touch-or-compact:text-muted-foreground touch-or-compact:hover:bg-transparent",
        // Chosen option in a pick list: framed in the foreground colour.
        selected:
          "border border-foreground bg-card text-foreground hover:bg-button-hover active:opacity-90 coarse:active:scale-[0.97]",
        // Navigation row: ghost behaviour plus a sidebar-accent active state.
        nav: "text-muted-foreground hover:bg-button-hover hover:text-foreground active:bg-button-ghost-active active:opacity-90 data-[active]:bg-sidebar-accent data-[active]:text-sidebar-accent-foreground",
      },
      size: {
        // Coarse hit-area expansion to >= 44x44px (h-9=36+8=44, h-8=32+12=44, h-7=28+16=44, h-6=24+20=44, h-10=40+4=44, size-9=36+8=44, size-8=32+12=44, size-7=28+16=44, size-6=24+20=44)
        // Avoid icon-aware horizontal spacing overrides here: their higher selector specificity overrides caller `px-*` utilities.
        default: "h-9 px-3.5 py-2 touch-or-compact:text-ui-md coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1 coarse:before:inset-x-0",
        // FigCraft "Button" (32px, 14px glyph, 8px gap) is the `sm` size.
        sm: "h-8 gap-2 px-3 [&_svg:not([class*='size-'])]:size-3.5 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1.5 coarse:before:inset-x-0",
        xs: XS_SIZE,
        // Legacy alias of `xs` (formerly a 26px size that broke the size ladder).
        compact: XS_SIZE,
        "2xs": "h-6 gap-1 rounded-md px-2 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-2.5 coarse:before:-inset-x-1",
        lg: "h-10 px-5 text-ui-md touch-or-compact:text-ui-lg coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-0.5 coarse:before:inset-x-0",
        icon: "size-9 text-ui-sm coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-1",
        "icon-md": "size-8 text-ui-sm coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-1.5",
        "icon-sm": "size-7 text-ui-xs focus-visible:ring-inset coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-2",
        "icon-xs": "size-6 text-ui-xs coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-2.5",
        // FigCraft "M Button": 44px touch-height label button, 12px radius, semibold 14px.
        touch: "h-11 gap-2 rounded-xl px-4 text-ui-md font-semibold [&_svg:not([class*='size-'])]:size-3.5",
        // Status pill sized as a 22px chip; grows to the 44px touch target on touch/compact.
        "pill-status": "h-5.5 rounded-full px-2 text-ui-xs before:content-[''] before:absolute before:inset-x-0 before:-inset-y-px touch-or-compact:h-11 touch-or-compact:px-1",
        // FigCraft "M Icon Button": 44px round target with an 18px glyph.
        "icon-touch": "size-11 rounded-full text-ui-md focus-visible:ring-inset [&_svg:not([class*='size-'])]:size-[18px]",
        // Prose mention: the size and baseline of the text around it, wrapping with it.
        mention: "h-auto min-h-0 max-w-full min-w-0 shrink items-baseline gap-1 rounded-md px-0.5 py-0 text-left align-baseline text-ui-md font-semibold whitespace-normal touch-or-compact:text-ui-lg",
        "mention-chip": "h-auto min-h-7 max-w-full min-w-0 shrink gap-1.5 rounded-md px-2 py-1 text-ui-sm font-medium whitespace-normal touch-or-compact:min-h-9 coarse:before:content-[''] coarse:before:absolute coarse:before:-inset-y-1 coarse:before:inset-x-0",
        // Chip height matches the 26px status row; touch expands to the 44px target.
        chip: "h-6.5 min-w-0 gap-2 rounded-lg px-2 text-ui-xs font-normal whitespace-nowrap touch-or-compact:min-h-11",
      },
      shape: {
        default: "",
        pill: "rounded-full",
      },
      align: {
        center: "justify-center",
        start: "justify-start",
      },
      // Grows to the 44px touch target on touch or compact density, keeping desktop height.
      responsiveTouch: {
        true: "touch-or-compact:h-11",
      },
    },
    compoundVariants: [
      { size: "2xs", shape: "pill", class: "px-2.5" },
      { responsiveTouch: true, size: ["icon", "icon-md", "icon-sm", "icon-xs"], class: "touch-or-compact:w-11" },
    ],
    defaultVariants: {
      variant: "default",
      size: "default",
      shape: "default",
      align: "center",
    },
  },
);

type IconSize = 'icon' | 'icon-md' | 'icon-sm' | 'icon-xs' | 'icon-touch';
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
  align,
  responsiveTouch,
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
      className={cn(buttonVariants({ variant, size, shape, align, responsiveTouch }), loading && 'cursor-wait', className)}
      {...props}
    >
      {loading ? (
        <>
          {/* Visibility hidden keeps the button width identical while busy. */}
          <span className="invisible inline-flex items-center justify-center gap-2">{children}</span>
          <span className="absolute inset-0 flex items-center justify-center" data-slot="button-spinner">
            <Spinner size={14} />
          </span>
        </>
      ) : (
        children
      )}
    </Comp>
  );
}

export { Button, buttonVariants };
