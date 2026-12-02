import { OptionListItem } from '@/components/option-item.tsx';
import { SearchInput } from '@/components/search-input.tsx';
import { Button } from '@/components/ui/button.tsx';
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
      <SearchInput
        aria-label="Search models"
        value={query}
        onValueChange={onQueryChange}
        onKeyDown={handleKeyDown}
        placeholder="Search models…"
        clearLabel="Clear model search"
        autoFocus={autoFocusSearch}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
      />

      <div className={cn('flex flex-col gap-0.5 overflow-y-auto', maxListClassName)}>
        {showDefault ? (
          <OptionListItem
            label="Harness default"
            selected={value === null}
            disabled={disabled}
            onClick={() => onSelect(null)}
          />
        ) : null}

        {filtered.map((model) => (
          <OptionListItem
            key={model.id}
            label={model.name ?? model.id}
            description={model.name !== undefined && model.name !== model.id ? model.id : undefined}
            descriptionMono
            selected={value === model.id}
            disabled={disabled}
            onClick={() => onSelect(model.id)}
          />
        ))}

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
