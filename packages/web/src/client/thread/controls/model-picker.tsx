import { Check, MagnifyingGlass, X } from '@phosphor-icons/react';
import { Input } from '@/components/ui/input.tsx';
import { cn } from '@/lib/utils.ts';
import type { Model } from '../../../shared/api.ts';
import { filterModels } from './model-filter.ts';

export { filterModels, modelDisplayName } from './model-filter.ts';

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
  const filtered = filterModels(models, query);
  const trimmed = query.trim();
  const needle = trimmed.toLowerCase();
  const showDefault = needle === '' || 'harness default'.includes(needle);
  const exactInFiltered = filtered.some((m) => m.id.toLowerCase() === needle);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (event.key !== 'Enter' || disabled) return;
    event.preventDefault();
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
      <div className="relative flex items-center">
        <MagnifyingGlass
          size={13}
          aria-hidden="true"
          className="pointer-events-none absolute left-2.5 text-muted-foreground"
        />
        <Input
          aria-label="Search models"
          value={query}
          onChange={(event) => onQueryChange(event.target.value)}
          onKeyDown={handleKeyDown}
          placeholder="Search models…"
          autoFocus={autoFocusSearch}
          disabled={disabled}
          spellCheck={false}
          autoComplete="off"
          className="h-8 pr-7 pl-7 text-ui-sm max-compact:text-base"
        />
        {query !== '' ? (
          <button
            type="button"
            aria-label="Clear model search"
            onClick={() => onQueryChange('')}
            className="absolute right-2 rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
          >
            <X size={12} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      <div className={cn('flex flex-col gap-0.5 overflow-y-auto', maxListClassName)}>
        {showDefault ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelect(null)}
            className={cn(
              'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-accent',
              value === null ? 'bg-accent/70 font-medium text-foreground' : 'text-foreground',
            )}
          >
            <span className="min-w-0 flex-1 truncate">Harness default</span>
            {value === null ? <Check size={13} aria-hidden="true" className="shrink-0" /> : null}
          </button>
        ) : null}

        {filtered.map((model) => {
          const active = value === model.id;
          return (
            <button
              key={model.id}
              type="button"
              disabled={disabled}
              onClick={() => onSelect(model.id)}
              className={cn(
                'flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-ui-sm transition-colors hover:bg-accent',
                active ? 'bg-accent/70 font-medium text-foreground' : 'text-foreground',
              )}
            >
              <div className="min-w-0 flex-1">
                <div className="truncate">{model.name ?? model.id}</div>
                {model.name !== undefined && model.name !== model.id ? (
                  <div className="truncate font-mono text-ui-2xs text-muted-foreground">{model.id}</div>
                ) : null}
              </div>
              {active ? <Check size={13} aria-hidden="true" className="shrink-0" /> : null}
            </button>
          );
        })}

        {filtered.length === 0 && !showDefault ? (
          <div className="px-2 py-3 text-center text-ui-xs text-muted-foreground">No matching models.</div>
        ) : null}

        {allowDirectCustom && trimmed !== '' && !exactInFiltered ? (
          <button
            type="button"
            disabled={disabled}
            onClick={() => onSelect(trimmed)}
            className="w-full truncate rounded-md px-2 py-1.5 text-left font-mono text-ui-2xs text-foreground transition-colors hover:bg-accent"
          >
            Use &ldquo;{trimmed}&rdquo;
          </button>
        ) : null}

        {onCustomId !== undefined ? (
          <button
            type="button"
            onClick={onCustomId}
            className="mt-1 w-full rounded-md px-2 py-1.5 text-left text-ui-2xs text-muted-foreground transition-colors hover:bg-accent hover:text-foreground"
          >
            Enter another model id...
          </button>
        ) : null}
      </div>
    </div>
  );
}
