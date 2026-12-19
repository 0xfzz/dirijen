// shadcn/ui custom dropdown Select primitive (new-york): replaces browser-native
// <select> popups with a styled, keyboard-accessible, viewport-clamped listbox
// portal matching popover and dropdown-menu tokens in both light and dark themes.
import * as React from "react";
import { createPortal } from "react-dom";
import { CaretDown, Check } from "@phosphor-icons/react";

import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import { cn, resolvePortalContainer } from "../../lib/utils.ts";

export interface SelectOption {
  value: string;
  label: string;
  disabled?: boolean | undefined;
  title?: string | undefined;
  description?: string | undefined;
}

export interface SelectItemProps {
  value: string;
  label?: string | undefined;
  disabled?: boolean | undefined;
  title?: string | undefined;
  description?: string | undefined;
  children?: React.ReactNode;
}

/** Declarative option child for `<Select>`. Rendered cleanly inside the custom listbox. */
function SelectItem({ children }: SelectItemProps) {
  return <>{children}</>;
}

interface ParsedOption {
  value: string;
  label: string;
  content: React.ReactNode;
  disabled: boolean;
  title?: string | undefined;
  description?: string | undefined;
}

function textContentOf(node: React.ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textContentOf).join("");
  if (React.isValidElement(node)) {
    return textContentOf((node.props as { children?: React.ReactNode }).children);
  }
  return "";
}

function collectItems(children: React.ReactNode, out: ParsedOption[]): void {
  React.Children.forEach(children, (child) => {
    if (!React.isValidElement(child)) return;
    if (child.type === React.Fragment) {
      collectItems((child.props as { children?: React.ReactNode }).children, out);
      return;
    }
    const props = child.props as Partial<SelectItemProps> | undefined;
    if (props && typeof props.value === "string") {
      const label = props.label ?? textContentOf(props.children).trim();
      out.push({
        value: props.value,
        label: label === "" ? props.value : label,
        content: props.children ?? props.label ?? props.value,
        disabled: Boolean(props.disabled),
        title: props.title,
        description: props.description,
      });
    }
  });
}

function computeMenuGeometry(
  triggerRect: DOMRect,
  menuSize: { width: number; height: number },
  viewport: { top: number; left: number; width: number; height: number },
  align: "start" | "end",
): { top: number; left: number; minWidth: number; maxWidth: number; maxHeight: number } {
  const margin = 8;
  const sideOffset = 4;
  const maxWidth = Math.min(480, Math.max(128, viewport.width - margin * 2));
  const minWidth = Math.min(maxWidth, Math.max(triggerRect.width, 128));
  const effectiveWidth = Math.min(maxWidth, Math.max(minWidth, menuSize.width));

  const rawLeft = align === "end" ? triggerRect.right - effectiveWidth : triggerRect.left;
  const maxLeft = Math.max(viewport.left + margin, viewport.left + viewport.width - effectiveWidth - margin);
  const left = Math.max(viewport.left + margin, Math.min(rawLeft, maxLeft));

  const vpBottom = viewport.top + viewport.height;
  const roomBelow = vpBottom - triggerRect.bottom - sideOffset - margin;
  const roomAbove = triggerRect.top - viewport.top - sideOffset - margin;
  const measuredHeight = menuSize.height > 0 ? menuSize.height : 200;
  const openAbove = measuredHeight > roomBelow && roomAbove > roomBelow;

  const maxHeight = Math.min(264, Math.max(96, openAbove ? roomAbove : roomBelow));
  const clampedHeight = Math.min(measuredHeight, maxHeight);
  const rawTop = openAbove
    ? triggerRect.top - sideOffset - clampedHeight
    : triggerRect.bottom + sideOffset;
  const maxTop = Math.max(viewport.top + margin, vpBottom - clampedHeight - margin);
  const top = Math.max(viewport.top + margin, Math.min(rawTop, maxTop));

  return { top, left, minWidth, maxWidth, maxHeight };
}

export interface SelectProps {
  id?: string | undefined;
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  /** Compatibility callback for native select callers. */
  onChange?: ((event: { target: { value: string } }) => void) | undefined;
  options?: readonly SelectOption[] | undefined;
  placeholder?: string | undefined;
  disabled?: boolean | undefined;
  align?: "start" | "end" | undefined;
  className?: string | undefined;
  wrapperClassName?: string | undefined;
  contentClassName?: string | undefined;
  title?: string | undefined;
  "aria-label"?: string | undefined;
  "aria-labelledby"?: string | undefined;
  "aria-describedby"?: string | undefined;
  "aria-invalid"?: boolean | "true" | "false" | undefined;
  "aria-required"?: boolean | "true" | "false" | undefined;
  required?: boolean | undefined;
  children?: React.ReactNode;
}

function Select({
  id,
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  onChange,
  options,
  placeholder,
  disabled = false,
  align = "start",
  className,
  wrapperClassName,
  contentClassName,
  title,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-required": ariaRequired,
  required,
  children,
}: SelectProps) {
  const [uncontrolledValue, setUncontrolledValue] = React.useState(defaultValue);
  const currentValue = controlledValue ?? uncontrolledValue;

  const items = React.useMemo<ParsedOption[]>(() => {
    const out: ParsedOption[] = [];
    if (options !== undefined) {
      for (const opt of options) {
        out.push({
          value: opt.value,
          label: opt.label,
          content: opt.label,
          disabled: Boolean(opt.disabled),
          title: opt.title,
          description: opt.description,
        });
      }
    }
    collectItems(children, out);
    return out;
  }, [children, options]);

  const [open, setOpen] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(-1);
  const [geometry, setGeometry] = React.useState({
    top: 0,
    left: 0,
    minWidth: 128,
    maxWidth: 360,
    maxHeight: 264,
  });

  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const typeaheadRef = React.useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: "",
    timer: null,
  });
  const listboxId = React.useId();

  const selectedItem = React.useMemo(
    () => items.find((item) => item.value === currentValue),
    [currentValue, items],
  );

  const commitValue = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
      onChange?.({ target: { value: next } });
      setOpen(false);
      requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
    },
    [controlledValue, onChange, onValueChange],
  );

  const firstEnabledIndex = React.useCallback(
    (): number => items.findIndex((item) => !item.disabled),
    [items],
  );

  const moveActive = React.useCallback(
    (delta: 1 | -1) => {
      if (items.length === 0) return;
      let next = activeIndex;
      for (let step = 0; step < items.length; step += 1) {
        next = next < 0 ? (delta > 0 ? 0 : items.length - 1) : (next + delta + items.length) % items.length;
        if (!items[next]?.disabled) {
          setActiveIndex(next);
          return;
        }
      }
    },
    [activeIndex, items],
  );

  const openMenu = React.useCallback(
    (preferred?: "first" | "last") => {
      if (disabled || items.length === 0) return;
      const selectedIdx = items.findIndex((item) => item.value === currentValue && !item.disabled);
      let startIdx = selectedIdx;
      if (preferred === "first" || startIdx < 0) startIdx = firstEnabledIndex();
      if (preferred === "last") {
        for (let i = items.length - 1; i >= 0; i -= 1) {
          if (!items[i]?.disabled) {
            startIdx = i;
            break;
          }
        }
      }
      setActiveIndex(startIdx);
      setOpen(true);
    },
    [currentValue, disabled, firstEnabledIndex, items],
  );

  React.useLayoutEffect(() => {
    if (!open || triggerRef.current === null) return;
    const menuEl = menuRef.current;
    if (menuEl !== null && typeof menuEl.showPopover === "function") {
      try {
        if (!menuEl.matches(":popover-open")) menuEl.showPopover();
      } catch {
        // Fallback if already open or unsupported.
      }
    }
    const updatePosition = (): void => {
      const trigger = triggerRef.current;
      if (trigger === null) return;
      const rect = trigger.getBoundingClientRect();
      const vv = window.visualViewport;
      const currentMenu = menuRef.current;
      const nextGeo = computeMenuGeometry(
        rect,
        { width: currentMenu?.offsetWidth ?? rect.width, height: currentMenu?.scrollHeight ?? 200 },
        {
          top: vv?.offsetTop ?? 0,
          left: vv?.offsetLeft ?? 0,
          width: vv?.width ?? window.innerWidth,
          height: vv?.height ?? window.innerHeight,
        },
        align,
      );
      setGeometry(nextGeo);
    };
    updatePosition();
    const triggerEl = triggerRef.current;
    const observer =
      typeof ResizeObserver === "function" ? new ResizeObserver(() => updatePosition()) : null;
    if (observer !== null) {
      observer.observe(triggerEl);
      if (menuEl !== null) observer.observe(menuEl);
    }
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    window.visualViewport?.addEventListener("resize", updatePosition);
    window.visualViewport?.addEventListener("scroll", updatePosition);
    return () => {
      observer?.disconnect();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
      window.visualViewport?.removeEventListener("resize", updatePosition);
      window.visualViewport?.removeEventListener("scroll", updatePosition);
      if (menuEl !== null && typeof menuEl.hidePopover === "function") {
        try {
          if (menuEl.matches(":popover-open")) menuEl.hidePopover();
        } catch {
          // Ignore teardown errors if already detached.
        }
      }
    };
  }, [align, items.length, open]);

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus({ preventScroll: true });
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        moveActive(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveActive(-1);
      } else if (event.key === "Home") {
        event.preventDefault();
        setActiveIndex(firstEnabledIndex());
      } else if (event.key === "End") {
        event.preventDefault();
        for (let i = items.length - 1; i >= 0; i -= 1) {
          if (!items[i]?.disabled) {
            setActiveIndex(i);
            break;
          }
        }
      } else if (event.key === "Enter" || (event.key === " " && typeaheadRef.current.buffer === "")) {
        if (activeIndex >= 0 && items[activeIndex] && !items[activeIndex].disabled) {
          event.preventDefault();
          commitValue(items[activeIndex].value);
        }
      } else if (event.key === "Tab") {
        setOpen(false);
      } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
        event.preventDefault();
        const ta = typeaheadRef.current;
        if (ta.timer !== null) clearTimeout(ta.timer);
        const char = event.key.toLowerCase();
        // Repeat-tapping the same single letter cycles through matching items; typing distinct letters builds a prefix.
        const nextBuffer = ta.buffer === char ? char : `${ta.buffer}${char}`;
        ta.buffer = nextBuffer;
        ta.timer = setTimeout(() => {
          ta.buffer = "";
          ta.timer = null;
        }, 500);
        const startOffset = nextBuffer.length === 1 ? activeIndex + 1 : 0;
        const matchIdx = items.findIndex(
          (item, idx) =>
            !item.disabled && idx >= startOffset && item.label.toLowerCase().startsWith(nextBuffer),
        );
        const wrapIdx =
          matchIdx >= 0
            ? matchIdx
            : items.findIndex((item) => !item.disabled && item.label.toLowerCase().startsWith(nextBuffer));
        if (wrapIdx >= 0) setActiveIndex(wrapIdx);
      }
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("keydown", onKeyDown, true);
    const typeaheadState = typeaheadRef.current;
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("keydown", onKeyDown, true);
      if (typeaheadState.timer !== null) {
        clearTimeout(typeaheadState.timer);
        typeaheadState.timer = null;
      }
      typeaheadState.buffer = "";
    };
  }, [activeIndex, commitValue, firstEnabledIndex, items, moveActive, open]);

  React.useEffect(() => {
    if (!open || activeIndex < 0 || menuRef.current === null) return;
    const optionEl = menuRef.current.querySelector(`[data-option-index="${activeIndex}"]`);
    if (optionEl instanceof HTMLElement) optionEl.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const displayLabel = selectedItem?.label ?? placeholder ?? items[0]?.label ?? "";
  const isMutedDisplay =
    (selectedItem === undefined && placeholder !== undefined) ||
    (currentValue === "" && selectedItem !== undefined && placeholder !== undefined);

  const menuStyle = {
    "--select-top": `${geometry.top}px`,
    "--select-left": `${geometry.left}px`,
    "--select-min-w": `${geometry.minWidth}px`,
    "--select-max-w": `${geometry.maxWidth}px`,
    "--select-max-h": `${geometry.maxHeight}px`,
  } as React.CSSProperties;

  return (
    <div
      data-slot="select"
      className={cn("relative flex min-w-0 items-center", wrapperClassName ?? "w-full")}
    >
      <button
        ref={triggerRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && activeIndex >= 0 ? `${listboxId}-opt-${activeIndex}` : undefined}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={ariaInvalid}
        aria-required={ariaRequired ?? (required ? true : undefined)}
        title={title ?? selectedItem?.title}
        disabled={disabled}
        data-slot="select-trigger"
        data-state={open ? "open" : "closed"}
        data-value={currentValue}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={(event) => {
          if (open) return;
          if (event.key === "ArrowDown" || event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openMenu();
          } else if (event.key === "ArrowUp") {
            event.preventDefault();
            openMenu("last");
          } else if (
            event.key.length === 1 &&
            event.key !== " " &&
            !event.ctrlKey &&
            !event.metaKey &&
            !event.altKey &&
            !disabled &&
            items.length > 0
          ) {
            event.preventDefault();
            const needle = event.key.toLowerCase();
            const matchIdx = items.findIndex(
              (item) => !item.disabled && item.label.toLowerCase().startsWith(needle),
            );
            setActiveIndex(matchIdx >= 0 ? matchIdx : firstEnabledIndex());
            setOpen(true);
          }
        }}
        className={cn(
          `flex min-h-8 w-full cursor-pointer select-none items-center justify-between gap-2 py-1 pl-3 pr-2.5 text-left text-ui-sm touch-or-compact:min-h-9 touch-or-compact:text-ui-md outline-none coarse:min-h-11 data-[state=open]:border-ring data-[state=open]:bg-control-hover data-[state=open]:ring-[3px] data-[state=open]:ring-ring/20 disabled:pointer-events-none ${FIELD_CONTROL_SURFACE}`,
          className,
        )}
      >
        <span
          className={cn(
            "flex min-w-0 flex-1 items-center gap-2",
            isMutedDisplay && "text-muted-foreground",
          )}
        >
          {(() => {
            const content = isMutedDisplay ? displayLabel : (selectedItem?.content ?? displayLabel);
            return typeof content === "string" || typeof content === "number" ? (
              <span className="min-w-0 truncate">{content}</span>
            ) : (
              content
            );
          })()}
        </span>
        <CaretDown
          size={13}
          aria-hidden="true"
          className={cn(
            "shrink-0 text-muted-foreground transition-transform duration-(--duration-fast)",
            open && "rotate-180",
          )}
        />
      </button>

      {open
        ? createPortal(
            <div
              ref={menuRef}
              id={listboxId}
              role="listbox"
              popover="manual"
              tabIndex={-1}
              aria-label={ariaLabel}
              aria-labelledby={ariaLabelledBy}
              data-slot="select-content"
              data-state="open"
              style={menuStyle}
              className={cn(
                "fixed inset-auto m-0 top-(--select-top) left-(--select-left) z-(--z-popover) min-w-(--select-min-w) max-w-(--select-max-w) max-h-(--select-max-h) overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1.5 text-popover-foreground shadow-elev-2 outline-none",
                contentClassName,
              )}
            >
              {items.map((item, idx) => {
                const isSelected = item.value === currentValue;
                const isActive = idx === activeIndex;
                return (
                  <button
                    key={`${idx}-${item.value}`}
                    id={`${listboxId}-opt-${idx}`}
                    type="button"
                    role="option"
                    tabIndex={-1}
                    aria-selected={isSelected}
                    aria-disabled={item.disabled || undefined}
                    disabled={item.disabled}
                    title={item.title}
                    data-slot="select-item"
                    data-option-index={idx}
                    data-value={item.value}
                    onMouseDown={(event) => {
                      event.preventDefault();
                    }}
                    onMouseMove={() => {
                      if (!item.disabled && !isActive) setActiveIndex(idx);
                    }}
                    onClick={() => {
                      if (!item.disabled) commitValue(item.value);
                    }}
                    className={cn(
                      "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-ui-sm transition-colors duration-(--duration-fast) outline-none select-none disabled:pointer-events-none disabled:opacity-45 coarse:min-h-11 coarse:py-2 touch-or-compact:min-h-10 touch-or-compact:py-2 touch-or-compact:text-ui-md",
                      isActive ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                      isSelected && "font-medium",
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate">{item.content}</span>
                      {item.description ? (
                        <span className="block whitespace-normal text-ui-2xs font-normal leading-snug text-muted-foreground [overflow-wrap:anywhere]">
                          {item.description}
                        </span>
                      ) : null}
                    </span>
                    {isSelected ? (
                      <Check size={14} className="shrink-0 text-foreground" aria-hidden="true" />
                    ) : null}
                  </button>
                );
              })}
            </div>,
            resolvePortalContainer(triggerRef.current),
          )
        : null}
    </div>
  );
}

export { Select, SelectItem };
