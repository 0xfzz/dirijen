// shadcn/ui custom dropdown Select primitive (new-york): replaces browser-native
// <select> popups with a styled, keyboard-accessible, viewport-clamped listbox
// portal matching popover and dropdown-menu tokens in both light and dark themes.
import * as React from "react";
import { createPortal } from "react-dom";
import { CaretDown, Check, MagnifyingGlass, X } from "@phosphor-icons/react";
import { mergeRefs } from "../../lib/merge-refs.ts";

import {
  SELECT_SEARCH_AUTO_THRESHOLD,
  SELECT_TYPEAHEAD_TIMEOUT_MS,
} from "../../../client/runtime/client-config.ts";
import { computeFloatingGeometry, type FloatingGeometryInput } from "../../lib/floating-geometry.ts";
import { useAnchoredPosition } from "../../lib/use-anchored-position.ts";
import { FIELD_CONTROL_SURFACE } from "../../lib/control-classes.ts";
import {
  FLOATING_MIN_WIDTH_PX,
  SELECT_FALLBACK_HEIGHT_PX,
  SELECT_INITIAL_GEOMETRY,
  SELECT_MAX_HEIGHT_PX,
  SELECT_MAX_WIDTH_PX,
  SELECT_SIDE_OFFSET_PX,
} from "../../lib/ui-geometry.ts";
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

/** Trigger heights match the `Input` sizes so form rows line up. */
export type SelectSize = "xs" | "sm" | "default";

const SELECT_SIZE_CLASS: Record<SelectSize, string> = {
  xs: "h-7",
  sm: "h-8",
  default: "h-9",
};

export interface SelectProps
  extends Omit<React.ComponentProps<"button">, "value" | "defaultValue" | "onChange" | "children"> {
  size?: SelectSize | undefined;
  id?: string | undefined;
  value?: string | undefined;
  defaultValue?: string | undefined;
  onValueChange?: ((value: string) => void) | undefined;
  open?: boolean | undefined;
  defaultOpen?: boolean | undefined;
  onOpenChange?: ((open: boolean) => void) | undefined;
  /** Compatibility callback for native select callers. */
  onChange?: ((event: { target: { value: string } }) => void) | undefined;
  options?: readonly SelectOption[] | undefined;
  placeholder?: string | undefined;
  /**
   * Show a search box inside the dropdown listbox. Defaults to auto-enabling
   * when there are more than 6 options so short static lists stay compact.
   */
  searchable?: boolean | undefined;
  searchPlaceholder?: string | undefined;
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

function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = React.useState(false);
  React.useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(pointer: coarse)");
    const sync = () => setCoarse(mq.matches);
    sync();
    mq.addEventListener("change", sync);
    return () => mq.removeEventListener("change", sync);
  }, []);
  return coarse;
}

function Select({
  id,
  value: controlledValue,
  defaultValue = "",
  onValueChange,
  open: controlledOpen,
  defaultOpen = false,
  onOpenChange,
  onChange,
  options,
  placeholder,
  searchable,
  searchPlaceholder = "Search…",
  disabled = false,
  align = "start",
  size = "default",
  className,
  wrapperClassName,
  contentClassName,
  title,
  ref: forwardedRef,
  "aria-label": ariaLabel,
  "aria-labelledby": ariaLabelledBy,
  "aria-describedby": ariaDescribedBy,
  "aria-invalid": ariaInvalid,
  "aria-required": ariaRequired,
  required,
  children,
  onClick: onTriggerClick,
  onKeyDown: onTriggerKeyDown,
  ...triggerProps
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

  const coarsePointer = useCoarsePointer();
  const [uncontrolledOpen, setUncontrolledOpen] = React.useState(defaultOpen);
  const open = controlledOpen ?? uncontrolledOpen;
  const setOpen = React.useCallback(
    (next: boolean) => {
      if (controlledOpen === undefined) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [controlledOpen, onOpenChange],
  );
  const [query, setQuery] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(-1);

  const triggerRef = React.useRef<HTMLButtonElement>(null);
  const menuRef = React.useRef<HTMLDivElement>(null);
  const searchHeaderRef = React.useRef<HTMLDivElement>(null);
  const listRef = React.useRef<HTMLDivElement>(null);
  const searchInputRef = React.useRef<HTMLInputElement>(null);
  const typeaheadRef = React.useRef<{ buffer: string; timer: ReturnType<typeof setTimeout> | null }>({
    buffer: "",
    timer: null,
  });
  const listboxId = React.useId();

  const showSearch =
    searchable === true || (searchable === undefined && items.length > SELECT_SEARCH_AUTO_THRESHOLD);

  const filteredItems = React.useMemo(() => {
    const trimmed = query.trim().toLowerCase();
    if (!showSearch || trimmed === "") return items;
    const tokens = trimmed.split(/\s+/);
    return items.filter((item) => {
      const haystack = `${item.label} ${item.value} ${item.description ?? ""}`.toLowerCase();
      return tokens.every((token) => haystack.includes(token));
    });
  }, [items, query, showSearch]);

  const selectedItem = React.useMemo(
    () => items.find((item) => item.value === currentValue),
    [currentValue, items],
  );

  const closeMenu = React.useCallback((returnFocus = false) => {
    setOpen(false);
    setQuery("");
    if (returnFocus) requestAnimationFrame(() => triggerRef.current?.focus({ preventScroll: true }));
  }, [setOpen]);

  const commitValue = React.useCallback(
    (next: string) => {
      if (controlledValue === undefined) setUncontrolledValue(next);
      onValueChange?.(next);
      onChange?.({ target: { value: next } });
      closeMenu(true);
    },
    [closeMenu, controlledValue, onChange, onValueChange],
  );

  const firstEnabledIndex = React.useCallback(
    (): number => filteredItems.findIndex((item) => !item.disabled),
    [filteredItems],
  );

  const moveActive = React.useCallback(
    (delta: 1 | -1) => {
      if (filteredItems.length === 0) return;
      let next = activeIndex;
      for (let step = 0; step < filteredItems.length; step += 1) {
        next =
          next < 0
            ? delta > 0
              ? 0
              : filteredItems.length - 1
            : (next + delta + filteredItems.length) % filteredItems.length;
        if (!filteredItems[next]?.disabled) {
          setActiveIndex(next);
          return;
        }
      }
    },
    [activeIndex, filteredItems],
  );

  const openMenu = React.useCallback(
    (preferred?: "first" | "last") => {
      if (disabled || items.length === 0) return;
      setQuery("");
      const selectedIdx = items.findIndex((item) => item.value === currentValue && !item.disabled);
      let startIdx = selectedIdx;
      if (preferred === "first" || startIdx < 0) startIdx = items.findIndex((item) => !item.disabled);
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
    [currentValue, disabled, items, setOpen],
  );

  React.useEffect(() => {
    if (!open || !showSearch) return;
    const frame = requestAnimationFrame(() => {
      searchInputRef.current?.focus({ preventScroll: true });
    });
    return () => cancelAnimationFrame(frame);
  }, [open, showSearch]);

  React.useEffect(() => {
    if (!open || !showSearch) return;
    setActiveIndex((prev) =>
      query === "" && prev >= 0 && prev < filteredItems.length && !filteredItems[prev]?.disabled
        ? prev
        : filteredItems.findIndex((item) => !item.disabled),
    );
  }, [filteredItems, open, query, showSearch]);

  const computeGeometry = React.useCallback(
    (measurement: {
      readonly anchor: FloatingGeometryInput["anchor"];
      readonly content: FloatingGeometryInput["content"];
      readonly viewport: FloatingGeometryInput["viewport"];
    }) =>
      computeFloatingGeometry({
        ...measurement,
        align,
        sideOffset: SELECT_SIDE_OFFSET_PX,
        minWidth: Math.max(measurement.anchor.right - measurement.anchor.left, FLOATING_MIN_WIDTH_PX),
        maxWidth: SELECT_MAX_WIDTH_PX,
        maxHeight: SELECT_MAX_HEIGHT_PX,
        defaultHeight: SELECT_FALLBACK_HEIGHT_PX,
        preferAboveOnTie: false,
        constrainHeightToViewport: false,
      }),
    [align],
  );
  const measureContent = React.useCallback((menuEl: HTMLElement | null, trigger: HTMLElement) => {
    const rect = trigger.getBoundingClientRect();
    const contentHeight =
      listRef.current !== null
        ? listRef.current.scrollHeight + (searchHeaderRef.current?.offsetHeight ?? 0) + 2
        : (menuEl?.scrollHeight ?? SELECT_FALLBACK_HEIGHT_PX);
    return {
      width: menuEl?.offsetWidth ?? rect.width,
      height: contentHeight,
    };
  }, []);
  const geometry = useAnchoredPosition({
    open,
    anchor: open ? triggerRef.current : null,
    contentRef: menuRef,
    initialGeometry: SELECT_INITIAL_GEOMETRY,
    computeGeometry,
    measureContent,
    refreshKey: filteredItems.length,
  });

  React.useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node)) return;
      if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
      closeMenu(false);
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      const inSearch =
        showSearch && searchInputRef.current !== null && event.target === searchInputRef.current;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        closeMenu(true);
      } else if (event.key === "ArrowDown") {
        event.preventDefault();
        moveActive(1);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        moveActive(-1);
      } else if (event.key === "Home" && !inSearch) {
        event.preventDefault();
        setActiveIndex(firstEnabledIndex());
      } else if (event.key === "End" && !inSearch) {
        event.preventDefault();
        for (let i = filteredItems.length - 1; i >= 0; i -= 1) {
          if (!filteredItems[i]?.disabled) {
            setActiveIndex(i);
            break;
          }
        }
      } else if (
        event.key === "Enter" ||
        (!inSearch && event.key === " " && typeaheadRef.current.buffer === "")
      ) {
        if (activeIndex >= 0 && filteredItems[activeIndex] && !filteredItems[activeIndex].disabled) {
          event.preventDefault();
          commitValue(filteredItems[activeIndex].value);
        }
      } else if (event.key === "Tab") {
        closeMenu(false);
      } else if (!inSearch && event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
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
        }, SELECT_TYPEAHEAD_TIMEOUT_MS);
        const startOffset = nextBuffer.length === 1 ? activeIndex + 1 : 0;
        const matchIdx = filteredItems.findIndex(
          (item, idx) =>
            !item.disabled && idx >= startOffset && item.label.toLowerCase().startsWith(nextBuffer),
        );
        const wrapIdx =
          matchIdx >= 0
            ? matchIdx
            : filteredItems.findIndex(
                (item) => !item.disabled && item.label.toLowerCase().startsWith(nextBuffer),
              );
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
  }, [activeIndex, closeMenu, commitValue, filteredItems, firstEnabledIndex, moveActive, open, showSearch]);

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

  const activeOptionId =
    open && activeIndex >= 0 && filteredItems[activeIndex] !== undefined
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  return (
    <div
      data-slot="select"
      className={cn("relative flex min-w-0 items-center", wrapperClassName ?? "w-full")}
    >
      <button
        {...triggerProps}
        ref={mergeRefs(triggerRef, forwardedRef)}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listboxId : undefined}
        aria-activedescendant={open && !showSearch ? activeOptionId : undefined}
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
        onClick={(event) => {
          onTriggerClick?.(event);
          if (!event.defaultPrevented) {
            if (open) closeMenu(false);
            else openMenu();
          }
        }}
        onKeyDown={(event) => {
          onTriggerKeyDown?.(event);
          if (event.defaultPrevented || open) return;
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
          `flex ${SELECT_SIZE_CLASS[size]} w-full cursor-pointer select-none items-center justify-between gap-2 py-1 pl-3 pr-2.5 text-left touch-or-compact:min-h-9 touch-or-compact:text-ui-md outline-none coarse:min-h-11 data-[state=open]:border-ring data-[state=open]:bg-control-hover data-[state=open]:ring-[3px] data-[state=open]:ring-ring/20 disabled:pointer-events-none type-control font-normal read-only:!bg-control read-only:!text-foreground ${FIELD_CONTROL_SURFACE}`,
          className,
        )}
      >
        <span
          className={cn("flex min-w-0 flex-1 items-center gap-2", isMutedDisplay && "text-muted-foreground")}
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
            <>
              {coarsePointer ? (
                <div
                  aria-hidden="true"
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => closeMenu(true)}
                  className="fixed inset-0 z-(--z-popover) bg-background/60"
                />
              ) : null}
              <div
                ref={menuRef}
                popover="manual"
                tabIndex={-1}
                data-slot="select-content"
                data-state="open"
                data-presentation={coarsePointer ? "sheet" : "popover"}
                style={coarsePointer ? undefined : menuStyle}
                className={cn(
                  coarsePointer
                    ? "fixed inset-x-0 bottom-0 top-auto m-0 z-(--z-popover) flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-t-2xl border-t border-border bg-popover pb-[env(safe-area-inset-bottom)] text-popover-foreground shadow-elev-3 outline-none"
                    : "fixed inset-auto m-0 top-(--select-top) left-(--select-left) z-(--z-popover) flex min-w-(--select-min-w) max-w-(--select-max-w) max-h-(--select-max-h) flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-elev-2 outline-none",
                  contentClassName,
                )}
              >
              {showSearch ? (
                <div
                  ref={searchHeaderRef}
                  className="flex shrink-0 items-center gap-1.5 border-b border-border px-2.5 py-1.5"
                >
                  <MagnifyingGlass size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                  <input
                    ref={searchInputRef}
                    type="search"
                    role="combobox"
                    aria-expanded="true"
                    aria-controls={listboxId}
                    aria-autocomplete="list"
                    aria-activedescendant={activeOptionId}
                    value={query}
                    aria-label={searchPlaceholder}
                    placeholder={searchPlaceholder}
                    autoComplete="off"
                    spellCheck={false}
                    onChange={(event) => setQuery(event.target.value)}
                    className="min-w-0 flex-1 bg-transparent text-foreground placeholder:text-muted-foreground outline-none coarse:min-h-11 coarse:text-ui-xl touch-or-compact:h-9 touch-or-compact:text-ui-md type-control-input-compact"
                  />
                  {query !== "" ? (
                    <button
                      type="button"
                      aria-label="Clear search"
                      onMouseDown={(event) => event.preventDefault()}
                      onClick={() => {
                        setQuery("");
                        searchInputRef.current?.focus({ preventScroll: true });
                      }}
                      className="inline-flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-muted-foreground outline-none hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50 coarse:min-h-11 coarse:min-w-11"
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              ) : null}
              <div
                ref={listRef}
                id={listboxId}
                role="listbox"
                aria-label={ariaLabel}
                aria-labelledby={ariaLabelledBy}
                className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
              >
                {filteredItems.length === 0 ? (
                  <div className="px-2 py-3 text-center text-muted-foreground type-caption">
                    No matching options.
                  </div>
                ) : (
                  filteredItems.map((item, idx) => {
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
                          "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left transition-colors duration-(--duration-fast) outline-none select-none disabled:pointer-events-none disabled:opacity-45 coarse:min-h-11 coarse:py-2 touch-or-compact:min-h-10 touch-or-compact:py-2 touch-or-compact:text-ui-md",
                          "type-control",
                          isActive ? "bg-accent text-accent-foreground" : "hover:bg-accent/70",
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span className="block truncate">{item.content}</span>
                          {item.description ? (
                            <span className="block whitespace-normal text-muted-foreground [overflow-wrap:anywhere] type-caption">
                              {item.description}
                            </span>
                          ) : null}
                        </span>
                        {isSelected ? (
                          <Check size={14} className="shrink-0 text-foreground" aria-hidden="true" />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
              </div>
            </>,
            resolvePortalContainer(triggerRef.current) ?? document.body,
          )
        : null}
    </div>
  );
}

export { Select, SelectItem };
