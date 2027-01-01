import {
  Button,
  Dialog,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  defineSurface,
  EmptyState,
  Kbd,
  OptionListItem,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { type KeyboardEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';

export interface CommandPaletteItem {
  readonly id: string;
  readonly label: string;
  /** Grouping used for search only; rows show the label, not the category. */
  readonly category: string;
  readonly icon?: ReactNode | undefined;
  readonly description?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly keywords?: readonly string[] | undefined;
  readonly onSelect: () => void;
}

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly items: readonly CommandPaletteItem[];
  readonly placeholder?: string | undefined;
  readonly emptyTitle?: string | undefined;
}

/** Pure case-insensitive filter across label, category, description, and keywords. */
export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): readonly CommandPaletteItem[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return items;
  return items.filter((item) => {
    const haystack = [item.label, item.category, item.description ?? '', ...(item.keywords ?? [])]
      .join(' ')
      .toLowerCase();
    return haystack.includes(needle);
  });
}

export const CommandPalette = defineSurface('commandPalette.dialog', CommandPaletteView);

/**
 * Keyboard-first command palette (`⌘K` / `Ctrl+K`) built on `@dirijen/web-sdk/ui`
 * `Dialog` and `SearchInput` with `useId()`-scoped combobox/listbox ARIA.
 */
function CommandPaletteView({
  open,
  onOpenChange,
  items,
  placeholder = 'Search commands',
  emptyTitle = 'No matching commands',
}: CommandPaletteProps) {
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const filtered = useMemo(() => filterCommandPaletteItems(items, query), [items, query]);
  const safeActiveIndex = filtered.length === 0 ? -1 : Math.min(activeIndex, filtered.length - 1);
  const activeItem = safeActiveIndex >= 0 ? filtered[safeActiveIndex] : undefined;
  const activeOptionId = activeItem !== undefined ? `${listboxId}-opt-${safeActiveIndex}` : undefined;

  useEffect(() => {
    if (!open) {
      setQuery('');
      setActiveIndex(0);
    }
  }, [open]);

  useEffect(() => {
    if (!open || safeActiveIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-palette-index="${safeActiveIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [open, safeActiveIndex]);

  const handleSelect = (item: CommandPaletteItem): void => {
    onOpenChange(false);
    item.onSelect();
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>): void => {
    if (event.nativeEvent.isComposing) return;
    if (filtered.length === 0) return;
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex((prev) => (prev + 1) % filtered.length);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex((prev) => (prev - 1 + filtered.length) % filtered.length);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      setActiveIndex(filtered.length - 1);
      return;
    }
    if (event.key === 'Enter' && activeItem !== undefined) {
      event.preventDefault();
      handleSelect(activeItem);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange} data-slot="command-palette" className="overflow-hidden">
      {/* FigCraft 06.4 shows a visible title with a close control above the search field. */}
      <DialogHeader className="border-b-0 pb-3 touch-or-compact:pb-2">
        <div className="min-w-0 flex-1">
          <DialogTitle>Command palette</DialogTitle>
          <DialogDescription className="sr-only">
            Search and run commands, open settings, or switch views.
          </DialogDescription>
        </div>
        <DialogClose label="Close command palette" onClick={() => onOpenChange(false)} />
      </DialogHeader>
      <div className="flex max-h-96 flex-col">
        <div className="px-4 pb-2.5">
          <SearchInput
            ref={searchInputRef}
            autoFocus
            value={query}
            onValueChange={(next) => {
              setQuery(next);
              setActiveIndex(0);
            }}
            onKeyDown={handleKeyDown}
            placeholder={placeholder}
            aria-label="Search commands"
            role="combobox"
            aria-expanded={open}
            aria-controls={listboxId}
            aria-autocomplete="list"
            aria-activedescendant={activeOptionId}
            clearLabel="Clear command search"
          />
        </div>
        <div
          ref={listRef}
          id={listboxId}
          role="listbox"
          aria-label="Commands"
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto overscroll-contain px-4 pt-0 pb-3.5"
        >
          {filtered.length === 0 ? (
            <EmptyState
              variant="list"
              title={emptyTitle}
              hint={
                query.trim() !== ''
                  ? 'Try a different term or clear the search to see all commands.'
                  : 'No commands are available right now.'
              }
              action={
                query.trim() !== '' ? (
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus({ preventScroll: true });
                    }}
                  >
                    Clear search
                  </Button>
                ) : undefined
              }
            />
          ) : (
            filtered.map((item, idx) => {
              const active = idx === safeActiveIndex;
              return (
                <OptionListItem
                  key={item.id}
                  id={`${listboxId}-opt-${idx}`}
                  role="option"
                  tabIndex={-1}
                  selected={active}
                  data-palette-index={idx}
                  onMouseMove={() => {
                    if (!active) setActiveIndex(idx);
                  }}
                  onClick={() => handleSelect(item)}
                  label={item.label}
                  description={item.description}
                  // `null` reserves the icon column so iconless rows keep their labels aligned.
                  icon={item.icon ?? null}
                  trailing={
                    item.shortcut === undefined ? undefined : (
                      <Kbd size="sm" className="shrink-0 touch-or-compact:hidden">
                        {item.shortcut}
                      </Kbd>
                    )
                  }
                />
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
