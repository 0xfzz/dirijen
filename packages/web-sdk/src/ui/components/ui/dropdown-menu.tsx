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
const OpenContext = React.createContext<{
  readonly open: boolean;
  readonly setOpen: (open: boolean) => void;
} | null>(null);

const itemVariants = cva(
  `relative flex min-h-8 cursor-default select-none items-center gap-2 rounded-lg px-2 py-0 outline-none focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50 touch-or-compact:min-h-10 touch-or-compact:py-2 touch-or-compact:text-ui-md coarse:min-h-11 text-ui-xs font-normal`,
  {
    variants: {
      variant: {
        default: "",
        destructive: "text-destructive focus:bg-destructive-soft",
      },
      /** `medium` is the emphasised label used by workspace folder menus. */
      weight: {
        regular: "",
        medium: "font-medium",
      },
      /** Marks the row that matches the current selection (kept lit while the menu is open). */
      selected: {
        true: "bg-accent",
        false: "",
      },
    },
    defaultVariants: { variant: "default", weight: "regular", selected: false },
  },
);

const contentPaddingClass = {
  default: "",
  roomy: "p-2",
} as const;

// Content hugs its labels between 176px and 288px unless a caller pins a width.
const contentWidthClass = {
  auto: "min-w-44 max-w-72",
  sm: "w-44",
  md: "w-56",
  lg: "w-72",
} as const;

function Root({
  open: openProp,
  defaultOpen = false,
  onOpenChange,
  ...props
}: React.ComponentPropsWithoutRef<typeof DropdownMenuPrimitive.Root>) {
  const [container, setContainer] = React.useState<HTMLElement | null>(null);
  const [openState, setOpenState] = React.useState(defaultOpen);
  const open = openProp ?? openState;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (openProp === undefined) setOpenState(next);
      onOpenChange?.(next);
    },
    [openProp, onOpenChange],
  );
  const openContext = React.useMemo(() => ({ open, setOpen }), [open, setOpen]);
  return (
    <SetPortalContainerContext.Provider value={setContainer}>
      <PortalContainerContext.Provider value={container}>
        <OpenContext.Provider value={openContext}>
          <DropdownMenuPrimitive.Root {...props} open={open} onOpenChange={setOpen} />
        </OpenContext.Provider>
      </PortalContainerContext.Provider>
    </SetPortalContainerContext.Provider>
  );
}

function Trigger({
  onPointerDown,
  onClick,
  ref: forwardedRef,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Trigger>) {
  const setContainer = React.useContext(SetPortalContainerContext);
  const menu = React.useContext(OpenContext);
  // Radix opens on press. Under a finger that puts an item beneath it, and lifting
  // picks that item, so touch and pen open on the completed tap instead.
  const tapping = React.useRef(false);
  const handleRef = React.useCallback(
    (node: React.ComponentRef<typeof DropdownMenuPrimitive.Trigger> | null) => {
      assignRef(forwardedRef, node);
      if (setContainer === null || node === null) return;
      const resolved = resolvePortalContainer(node) ?? document.body;
      setContainer((prev) => (prev === resolved ? prev : resolved));
    },
    [forwardedRef, setContainer],
  );
  return (
    <DropdownMenuPrimitive.Trigger
      {...props}
      ref={handleRef}
      onPointerDown={(event) => {
        onPointerDown?.(event);
        tapping.current = event.pointerType === 'touch' || event.pointerType === 'pen';
        // Prevented, Radix skips its own press-to-open.
        if (tapping.current) event.preventDefault();
      }}
      onClick={(event) => {
        onClick?.(event);
        if (tapping.current && !event.defaultPrevented) menu?.setOpen(!menu.open);
        tapping.current = false;
      }}
    />
  );
}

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
  padding = "default",
  width = "auto",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Content> & {
  /** `roomy` adds 2px of inset for menus that carry a header-sized row list. */
  padding?: keyof typeof contentPaddingClass | undefined;
  width?: keyof typeof contentWidthClass | undefined;
}) {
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
        "relative z-(--z-popover) flex flex-col gap-1 popover-max-w-sm max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height,calc(var(--app-viewport-height,100dvh)-24px)))] overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-elev-2 transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter)",
        contentWidthClass[width],
        contentPaddingClass[padding],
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
  weight,
  selected,
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.Item> & VariantProps<typeof itemVariants>) {
  return (
    <DropdownMenuPrimitive.Item
      data-slot="dropdown-menu-item"
      className={cn(itemVariants({ variant, weight, selected }), className)}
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
      className={cn("ml-auto pl-4 text-muted-foreground text-ui-xs font-normal", className)}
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
      className={cn(itemVariants(), "data-[state=open]:bg-accent", className)}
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
  width = "auto",
  ...props
}: React.ComponentProps<typeof DropdownMenuPrimitive.SubContent> & {
  width?: keyof typeof contentWidthClass | undefined;
}) {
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
        "relative z-(--z-popover) flex flex-col gap-1 popover-max-w-sm max-h-[min(32rem,var(--radix-dropdown-menu-content-available-height,calc(var(--app-viewport-height,100dvh)-24px)))] overflow-y-auto overflow-x-hidden overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-elev-2 transition-[opacity,transform] duration-(--duration-fast) ease-(--ease-enter)",
        contentWidthClass[width],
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
      className={cn("-mx-1 h-px bg-border", className)}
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
