import { Button, defineSurface, Kbd, Spinner } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useEffect, useRef } from 'react';
import type { CompletionProvider } from './completion-providers.tsx';

interface AutocompletePopoverProps<TItem> {
  readonly provider: CompletionProvider<TItem>;
  readonly items: readonly TItem[];
  readonly activeIndex: number;
  readonly loading: boolean;
  readonly dataQuery?: string | undefined;
  readonly listboxId?: string | undefined;
  readonly maxHeightPx?: number | undefined;
  readonly onHoverIndex: (index: number) => void;
  readonly onSelect: (item: TItem) => void;
}

export const AutocompletePopover = defineSurface('composer.autocomplete', AutocompletePopoverView);

function AutocompletePopoverView<TItem>({
  provider,
  items,
  activeIndex,
  loading,
  dataQuery,
  listboxId,
  maxHeightPx,
  onHoverIndex,
  onSelect,
}: AutocompletePopoverProps<TItem>) {
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    void activeIndex;
    if (items.length === 0) return;
    const listEl = listRef.current;
    if (listEl === null) return;
    const activeEl = listEl.querySelector<HTMLElement>('[aria-selected="true"]');
    activeEl?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex, items.length]);

  return (
    <div
      ref={listRef}
      id={listboxId}
      role="listbox"
      aria-label={provider.ariaLabel}
      data-query={dataQuery}
      style={
        maxHeightPx !== undefined
          ? ({ '--autocomplete-max-h': `${maxHeightPx}px` } as React.CSSProperties)
          : undefined
      }
      className={cn(
        'mb-2 overflow-y-auto overscroll-contain rounded-xl border border-border bg-popover p-1 text-popover-foreground shadow-elev-3',
        provider.maxHeightClass ?? 'max-h-60',
        maxHeightPx !== undefined
          ? 'max-h-(--autocomplete-max-h)'
          : 'max-h-[min(16rem,calc(var(--app-viewport-height,100dvh)-9rem))]',
      )}
    >
      <div className="flex items-center justify-between gap-2 px-2 py-1 text-ui-xs font-medium text-muted-foreground">
        <span>{provider.label}</span>
        {loading ? (
          <Spinner size={12} tone="muted" className="shrink-0" />
        ) : (
          <span className="flex items-center gap-1">
            {provider.shortcutHint
              .split('·')
              .map((key) => key.trim())
              .filter((key) => key !== '')
              .map((key) => (
                <Kbd key={key}>{key}</Kbd>
              ))}
          </span>
        )}
      </div>
      {items.length === 0 ? (
        <div className="px-2.5 py-2 text-ui-xs text-muted-foreground">{provider.emptyMessage(loading)}</div>
      ) : (
        items.map((item, index) => {
          const selected = index === activeIndex;
          return (
            <Button
              key={provider.keyOf(item)}
              id={listboxId === undefined ? undefined : `${listboxId}-opt-${index}`}
              type="button"
              role="option"
              tabIndex={-1}
              variant="ghost"
              size="sm"
              aria-selected={selected}
              onPointerDown={(event) => {
                event.preventDefault();
              }}
              onMouseDown={(event) => {
                event.preventDefault();
              }}
              onClick={() => onSelect(item)}
              onMouseMove={() => {
                if (!selected) onHoverIndex(index);
              }}
              className={cn(
                'h-auto w-full items-center justify-between gap-2.5 rounded-lg px-2 py-1.5 text-left font-normal coarse:min-h-11',
                selected ? 'bg-accent text-accent-foreground' : 'hover:bg-accent/60',
              )}
            >
              {provider.renderItem(item)}
            </Button>
          );
        })
      )}
    </div>
  );
}
