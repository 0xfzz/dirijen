// shadcn/ui card (new-york), hand-vendored. Plain sections; no Radix package.
import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "../../lib/utils.ts";

const cardVariants = cva("rounded-xl bg-card text-card-foreground", {
  variants: {
    variant: {
      default: "",
      outlined: "border border-border",
      elevated: "shadow-elev-1",
    },
    surface: {
      default: "",
      muted: "bg-muted/40",
      inset: "bg-muted/30",
    },
    radius: {
      lg: "rounded-lg",
      xl: "rounded-xl",
    },
    interactive: {
      true: "cursor-pointer transition-colors hover:border-border hover:bg-muted/30",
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
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof cardVariants> & { padding?: CardPadding | undefined }) {
  return (
    <CardSurfaceContext.Provider value={{ padding }}>
      <div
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

function CardTitle({ className, ...props }: React.ComponentProps<"h3">) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <h3
      data-slot="card-title"
      className={cn(
        "font-semibold leading-(--ui-leading-tight)",
        padding === "compact" ? "text-ui-md" : "text-ui-lg",
        className,
      )}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"p">) {
  return <p data-slot="card-description" className={cn("text-ui-sm text-muted-foreground", className)} {...props} />;
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <div
      data-slot="card-content"
      className={cn(
        padding === "none" ? "p-0" : padding === "compact" ? "p-3 pt-0" : "p-4 pt-0",
        className,
      )}
      {...props}
    />
  );
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  const { padding } = React.useContext(CardSurfaceContext);
  return (
    <div
      data-slot="card-footer"
      className={cn(
        "flex items-center gap-2",
        padding === "none" ? "p-0" : padding === "compact" ? "p-3 pt-0" : "p-4 pt-0",
        className,
      )}
      {...props}
    />
  );
}

/** Flat hairline-framed list: one border, divider rows, never nested cards. */
function ListFrame({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="list-frame"
      className={cn(
        "divide-y divide-border/60 overflow-hidden rounded-lg border border-border bg-card/40",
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
