import type { Model } from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Button, OptionListItem, SearchInput } from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { filterModels, matchesModelQuery } from './model-filter.ts';

export { filterModels, matchesModelQuery, modelDisplayName } from './model-filter.ts';

export interface ModelSearchListProps {
  models: readonly Model[];
  value: string | null;
  query: string;
  onQueryChange: (query: string) => void;
  onSelect: (modelId: string | null) => void;
  disabled?: boolean;
  /** Render the trailing "Enter another model id..." trigger when provided. */
  onCustomId?: () => void;
  /** Optional quick button when search yields a custom id not yet in `models`. */
  allowDirectCustom?: boolean;
  autoFocusSearch?: boolean;
  maxListClassName?: string;
}

export function ModelSearchList({
  models,
  value,
  query,
  onQueryChange,
  onSelect,
  disabled = false,
  onCustomId,
  allowDirectCustom = false,
  autoFocusSearch = false,
  maxListClassName = 'max-h-56',
}: ModelSearchListProps) {
  const touchOrCompact = useTouchOrCompact();
  const filtered = useMemo(() => filterModels(models, query), [models, query]);
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const showDefault = needle === '' || matchesModelQuery('harness default', query);
  const exactInFiltered = filtered.some((m) => m.id.toLowerCase() === needle);
  const navIds = useMemo(
    () => [...(showDefault ? [null] : []), ...filtered.map((m) => m.id)],
    [filtered, showDefault],
  );
  const [activeIndex, setActiveIndex] = useState<number>(-1);
  const listRef = useRef<HTMLDivElement>(null);
  const listboxId = useId();

  useEffect(() => {
    void query;
    setActiveIndex(-1);
  }, [query]);

  useEffect(() => {
    if (activeIndex < 0) return;
    const node = listRef.current?.querySelector<HTMLElement>(`[data-model-nav-idx="${activeIndex}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [activeIndex]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (disabled) return;
    if (event.key === 'ArrowDown' && navIds.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev < 0 ? 0 : (prev + 1) % navIds.length));
      return;
    }
    if (event.key === 'ArrowUp' && navIds.length > 0) {
      event.preventDefault();
      setActiveIndex((prev) => (prev <= 0 ? navIds.length - 1 : prev - 1));
      return;
    }
    if (event.key === 'Home' && activeIndex >= 0 && navIds.length > 0) {
      event.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (event.key === 'End' && activeIndex >= 0 && navIds.length > 0) {
      event.preventDefault();
      setActiveIndex(navIds.length - 1);
      return;
    }
    if (event.key !== 'Enter') return;
    event.preventDefault();
    if (activeIndex >= 0 && activeIndex < navIds.length) {
      onSelect(navIds[activeIndex] ?? null);
      return;
    }
    if (filtered.length === 1 && filtered[0] !== undefined) {
      onSelect(filtered[0].id);
      return;
    }
    const exact = filtered.find((m) => m.id.toLowerCase() === needle);
    if (exact !== undefined) {
      onSelect(exact.id);
      return;
    }
    if (allowDirectCustom && trimmed !== '') {
      onSelect(trimmed);
    }
  };

  return (
    <div className="space-y-1.5">
      <SearchInput
        aria-label="Search models"
        role="combobox"
        aria-expanded={true}
        aria-controls={listboxId}
        aria-autocomplete="list"
        aria-activedescendant={
          activeIndex >= 0 && activeIndex < navIds.length ? `${listboxId}-opt-${activeIndex}` : undefined
        }
        value={query}
        onValueChange={onQueryChange}
        onKeyDown={handleKeyDown}
        placeholder="Search models…"
        clearLabel="Clear model search"
        autoFocus={autoFocusSearch && !touchOrCompact}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
      />

      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label="Models"
        className={cn('flex flex-col gap-0.5 overflow-y-auto overscroll-contain', maxListClassName)}
      >
        {showDefault ? (
          <OptionListItem
            id={`${listboxId}-opt-0`}
            role="option"
            tabIndex={-1}
            data-model-nav-idx={0}
            label="Harness default"
            selected={value === null}
            disabled={disabled}
            className={activeIndex === 0 ? 'bg-accent text-accent-foreground' : undefined}
            onClick={() => onSelect(null)}
          />
        ) : null}

        {filtered.map((model, idx) => {
          const navIdx = (showDefault ? 1 : 0) + idx;
          return (
            <OptionListItem
              key={model.id}
              id={`${listboxId}-opt-${navIdx}`}
              role="option"
              tabIndex={-1}
              data-model-nav-idx={navIdx}
              label={model.name ?? model.id}
              description={model.name !== undefined && model.name !== model.id ? model.id : undefined}
              descriptionMono
              selected={value === model.id}
              disabled={disabled}
              className={activeIndex === navIdx ? 'bg-accent text-accent-foreground' : undefined}
              onClick={() => onSelect(model.id)}
            />
          );
        })}

        {filtered.length === 0 && !showDefault ? (
          <div className="px-2 py-3 text-center text-ui-xs text-muted-foreground">No matching models.</div>
        ) : null}

        {allowDirectCustom && trimmed !== '' && !exactInFiltered ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={disabled}
            onClick={() => onSelect(trimmed)}
            className="h-auto w-full justify-start truncate px-2 py-1.5 text-left font-mono text-ui-2xs text-foreground"
          >
            Use &ldquo;{trimmed}&rdquo;
          </Button>
        ) : null}

        {onCustomId !== undefined ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={onCustomId}
            className="mt-1 h-auto w-full justify-start px-2 py-1.5 text-left text-ui-2xs font-normal text-muted-foreground hover:text-foreground"
          >
            Enter another model id...
          </Button>
        ) : null}
      </div>
    </div>
  );
}
