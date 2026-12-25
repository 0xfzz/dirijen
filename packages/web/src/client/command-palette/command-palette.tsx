import {
  Button,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  EmptyState,
  Kbd,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState } from 'react';

export interface CommandPaletteItem {
  readonly id: string;
  readonly label: string;
  readonly category: string;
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

/**
 * Keyboard-first command palette (`⌘K` / `Ctrl+K`) built on `@dirijen/web-sdk/ui`
 * `Dialog` and `SearchInput` with `useId()`-scoped combobox/listbox ARIA.
 */
export function CommandPalette({
  open,
  onOpenChange,
  items,
  placeholder = 'Type a command or search…',
  emptyTitle = 'No matching commands',
}: CommandPaletteProps) {
  const listboxId = useId();
  const listRef = useRef<HTMLDivElement>(null);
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
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      data-slot="command-palette"
      className="overflow-hidden"
    >
      <DialogHeader className="sr-only">
        <DialogTitle>Command palette</DialogTitle>
        <DialogDescription>Search and run commands, open settings, or switch views.</DialogDescription>
      </DialogHeader>
      <div className="flex max-h-96 flex-col">
        <div className="border-b border-border p-2.5">
          <SearchInput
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
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5"
        >
          {filtered.length === 0 ? (
            <EmptyState variant="list" title={emptyTitle} />
          ) : (
            filtered.map((item, idx) => {
              const active = idx === safeActiveIndex;
              return (
                <Button
                  key={item.id}
                  id={`${listboxId}-opt-${idx}`}
                  type="button"
                  variant="ghost"
                  role="option"
                  tabIndex={-1}
                  aria-selected={active}
                  data-palette-index={idx}
                  onMouseMove={() => {
                    if (!active) setActiveIndex(idx);
                  }}
                  onClick={() => handleSelect(item)}
                  className={cn(
                    'h-auto w-full justify-between gap-3 rounded-lg px-2.5 py-2 text-left font-normal whitespace-normal coarse:min-h-11',
                    active ? 'bg-accent text-accent-foreground hover:bg-accent' : 'text-foreground',
                  )}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="truncate font-medium type-label">{item.label}</span>
                      <span className="shrink-0 text-muted-foreground type-caption">{item.category}</span>
                    </div>
                    {item.description !== undefined ? (
                      <div className="truncate text-muted-foreground type-caption">{item.description}</div>
                    ) : null}
                  </div>
                  {item.shortcut !== undefined ? <Kbd size="sm">{item.shortcut}</Kbd> : null}
                </Button>
              );
            })
          )}
        </div>
      </div>
    </Dialog>
  );
}
