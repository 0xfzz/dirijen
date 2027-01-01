// shadcn/ui card (new-york), hand-vendored. Plain sections; no Radix package.
import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";
import { ListFrame } from "../list-frame.tsx";

const cardVariants = cva("group/card rounded-xl bg-card text-card-foreground", {
  variants: {
    variant: {
      default: "",
      outlined: "border border-border",
      // Outlined from md up; borderless and transparent below, so mobile sheets don't nest a frame.
      "responsive-outlined": "border border-border max-md:border-0 max-md:bg-transparent max-md:shadow-none",
      elevated: "shadow-elev-1",
    },
    surface: {
      default: "",
      muted: "bg-surface-subtle",
      inset: "bg-surface-panel",
    },
    radius: {
      lg: "rounded-lg",
      xl: "rounded-xl",
    },
    interactive: {
      // No focus-within ring: a focused child control must not light up the whole card border.
      true: "cursor-pointer outline-none transition-colors hover:border-border hover:bg-surface-subtle focus-visible:ring-2 focus-visible:ring-ring/60",
      false: "",
    },
  },
  defaultVariants: {
    variant: "default",
    surface: "default",
    radius: "xl",
    interactive: false,
  },
});

type CardPadding = "none" | "compact" | "default";

const CardSurfaceContext = React.createContext<{ padding: CardPadding }>({ padding: "default" });

function Card({
  className,
  variant,
  surface,
  radius,
  interactive,
  padding = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof cardVariants> & {
    padding?: CardPadding | undefined;
    asChild?: boolean | undefined;
  }) {
  const ctx = React.useMemo(() => ({ padding }), [padding]);
  const Comp = asChild ? Slot : "div";
  return (
    <CardSurfaceContext.Provider value={ctx}>
      <Comp
        data-slot="card"
        className={cn(cardVariants({ variant, surface, radius, interactive }), className)}
        {...props}
      />
    </CardSurfaceContext.Provider>
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <div
      data-slot="card-header"
      className={cn(
        "flex flex-col gap-1",
        padding === "none" ? "p-0" : padding === "compact" ? "p-3" : "p-4",
        className,
      )}
      {...props}
    />
  );
}

function CardTitle({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"h3"> & { asChild?: boolean | undefined }) {
  const { padding } = React.useContext(CardSurfaceContext);
  const Comp = asChild ? Slot : "h3";
  return (
    <Comp
      data-slot="card-title"
      className={cn(
        padding === "compact" ? "type-section-title-compact" : "type-section-title",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="card-description" className={cn('type-body-secondary', "text-muted-foreground", className)} {...props} />;
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <div
      data-slot="card-content"
      className={cn(
        padding === "none"
          ? "p-0"
          : padding === "compact"
            ? "p-3 group-has-[>[data-slot=card-header]]/card:pt-0"
            : "p-4 group-has-[>[data-slot=card-header]]/card:pt-0",
        className,
      )}
      {...props}
    />
  );
}

function CardFooter({
  className,
  bordered = false,
  ...props
}: React.ComponentProps<"div"> & { bordered?: boolean | undefined }) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center gap-2",
        padding === "none"
          ? "p-0"
          : padding === "compact"
            ? "p-3 group-has-[>[data-slot=card-header]]/card:pt-0"
            : "p-4 group-has-[>[data-slot=card-header]]/card:pt-0",
        bordered && "border-t border-border pt-3",
        className,
      )}
      {...props}
    />
  );
}

export {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  ListFrame,
  cardVariants,
};
