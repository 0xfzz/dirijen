// shadcn/ui dropdown-menu (new-york), hand-vendored on the installed Radix
// package. The launcher owns the menu markup; the look lives only here.
import * as React from "react";
import { CaretRight, Check, Circle } from "@phosphor-icons/react";
import * as DropdownMenuPrimitive from "@radix-ui/react-dropdown-menu";
import { cva, type VariantProps } from "class-variance-authority";

import { assignRef } from "../../lib/merge-refs.ts";
import { cn, resolvePortalContainer } from "../../lib/utils.ts";

const PortalContainerContext = React.createContext<HTMLElement | null>(null);
const SetPortalContainerContext = React.createContext<
  React.Dispatch<React.SetStateAction<HTMLElement | null>> | null
>(null);
const InDropdownPortalContext = React.createContext(false);

const itemVariants = cva(
  `relative flex min-h-7 cursor-default select-none items-center gap-2 rounded-md px-2 py-1 outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 touch-or-compact:min-h-10 touch-or-compact:py-2 touch-or-compact:text-ui-md coarse:min-h-11 type-control`,
  {
    variants: {
      variant: {
        default: "",
        destructive: "text-destructive focus:bg-destructive-soft",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

function Root(props: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Root>) {
  const [container, setContainer] = React.useState<HTMLElement | null>(null);
  return (
    <SetPortalContainerContext.Provider value={setContainer}>
      <PortalContainerContext.Provider value={container}>
        <DropdownMenuPrimitive.Root {...props} />
      </PortalContainerContext.Provider>
    </SetPortalContainerContext.Provider>
  );
}

const Trigger = React.forwardRef<
  React.ComponentRef<typeof DropdownMenuPrimitive.Trigger>,
  React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Trigger>
>(function Trigger(props, forwardedRef) {
  const setContainer = React.useContext(SetPortalContainerContext);
  const handleRef = React.useCallback(
    (node: React.ComponentRef<typeof DropdownMenuPrimitive.Trigger> | null) => {
      assignRef(forwardedRef, node);
      if (setContainer === null || node === null) return;
      const resolved = resolvePortalContainer(node) ?? document.body;
      setContainer((prev) => (prev === resolved ? prev : resolved));
    },
    [forwardedRef, setContainer],
  );
  return <DropdownMenuPrimitive.Trigger {...props} ref={handleRef} />;
});

const Group = DropdownMenuPrimitive.Group;
const Sub = DropdownMenuPrimitive.Sub;

function Portal({
  container,
  children,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Portal>) {
  const modalAwareContainer = React.useContext(PortalContainerContext);
  return (
    <DropdownMenuPrimitive.Portal container={container ?? modalAwareContainer ?? undefined} {...props}>
      <InDropdownPortalContext.Provider value={true}>{children}</InDropdownPortalContext.Provider>
    </DropdownMenuPrimitive.Portal>
  );
}

function Content({
  className,
  sideOffset = 4,
  collisionPadding = 8,
  collisionBoundary,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content>) {
  const modalAwareContainer = React.useContext(PortalContainerContext);
  const inPortal = React.useContext(InDropdownPortalContext);
  const modalBoundary =
    modalAwareContainer !== null && modalAwareContainer.hasAttribute("data-modal-root")
      ? modalAwareContainer
      : undefined;

  const content = (
    <DropdownMenuPrimitive.Content
      data-slot="dropdown-menu-content"
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      collisionBoundary={collisionBoundary ?? modalBoundary}
      className={cn(
        "relative z-(--z-popover) min-w-36 max-w-[calc(100vw-16px)] max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height,calc(var(--app-viewport-height,100dvh)-24px)))] overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-elev-2 transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter)",
        className,
      )}
      {...props}
    />
  );

  if (inPortal) return content;
  return (
    <DropdownMenuPrimitive.Portal container={modalAwareContainer ?? undefined}>
      {content}
    </DropdownMenuPrimitive.Portal>
  );
}

function Label({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Label>) {
  return (
    <DropdownMenuPrimitive.Label
      data-slot="dropdown-menu-label"
      className={cn("select-none px-2.5 py-1.5 font-medium text-muted-foreground", 'type-caption', className)}
      {...props}
    />
  );
}

function Item({
  className,
  variant,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & VariantProps<typeof itemVariants>) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(itemVariants({ variant }), className)}
      {...props}
    />
  );
}

function CheckboxItem({
  className,
  children,
  checked,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.CheckboxItem>) {
  return (
    <DropdownMenuPrimitive.CheckboxItem
      data-slot="dropdown-menu-checkbox-item"
      className={cn(itemVariants(), "pl-7", className)}
      checked={checked}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <Check size={13} aria-hidden="true" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.CheckboxItem>
  );
}

const RadioGroup = DropdownMenuPrimitive.RadioGroup;

function RadioItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.RadioItem>) {
  return (
    <DropdownMenuPrimitive.RadioItem
      data-slot="dropdown-menu-radio-item"
      className={cn(itemVariants(), "pl-7", className)}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <DropdownMenuPrimitive.ItemIndicator>
          <Circle size={8} weight="fill" aria-hidden="true" />
        </DropdownMenuPrimitive.ItemIndicator>
      </span>
      {children}
    </DropdownMenuPrimitive.RadioItem>
  );
}

function Shortcut({ className, ...props }: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="dropdown-menu-shortcut"
      className={cn("ml-auto pl-4 text-muted-foreground type-kbd", className)}
      {...props}
    />
  );
}

function SubTrigger({
  className,
  children,
  showChevron = true,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubTrigger> & {
  showChevron?: boolean | undefined;
}) {
  return (
    <DropdownMenuPrimitive.SubTrigger
      data-slot="dropdown-menu-sub-trigger"
      className={cn(
        "flex min-h-7 cursor-default select-none items-center gap-2 rounded-md px-2 py-1 outline-none focus:bg-accent data-[state=open]:bg-accent touch-or-compact:min-h-10 touch-or-compact:py-2 touch-or-compact:text-ui-md coarse:min-h-11",
        'type-control',
        className,
      )}
      {...props}
    >
      {children}
      {showChevron ? (
        <CaretRight size={13} aria-hidden="true" className="ml-auto shrink-0 text-muted-foreground" />
      ) : null}
    </DropdownMenuPrimitive.SubTrigger>
  );
}

function SubContent({
  className,
  sideOffset = 2,
  collisionPadding = 8,
  collisionBoundary,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent>) {
  const modalAwareContainer = React.useContext(PortalContainerContext);
  const modalBoundary =
    modalAwareContainer !== null && modalAwareContainer.hasAttribute("data-modal-root")
      ? modalAwareContainer
      : undefined;
  return (
    <DropdownMenuPrimitive.SubContent
      data-slot="dropdown-menu-sub-content"
      sideOffset={sideOffset}
      collisionPadding={collisionPadding}
      collisionBoundary={collisionBoundary ?? modalBoundary}
      className={cn(
        "relative z-(--z-popover) min-w-36 max-w-[calc(100vw-16px)] max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height,calc(var(--app-viewport-height,100dvh)-24px)))] overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-elev-2 transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter)",
        className,
      )}
      {...props}
    />
  );
}

function Separator({
  className,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Separator>) {
  return (
    <DropdownMenuPrimitive.Separator
      data-slot="dropdown-menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

export {
  Root as DropdownMenu,
  Trigger as DropdownMenuTrigger,
  Portal as DropdownMenuPortal,
  Content as DropdownMenuContent,
  Label as DropdownMenuLabel,
  Group as DropdownMenuGroup,
  Item as DropdownMenuItem,
  CheckboxItem as DropdownMenuCheckboxItem,
  RadioGroup as DropdownMenuRadioGroup,
  RadioItem as DropdownMenuRadioItem,
  Shortcut as DropdownMenuShortcut,
  Sub as DropdownMenuSub,
  SubTrigger as DropdownMenuSubTrigger,
  SubContent as DropdownMenuSubContent,
  Separator as DropdownMenuSeparator,
};
