import type { CoordinationRecipeDto, PromptReference } from '@dirijen/web-sdk';
import type { CoordinationApi } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import { useAsyncResource } from '@dirijen/web-sdk/client/hooks';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  Dialog,
  DialogBody,
  DialogClose,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  ListFrame,
  Overridable,
  SearchInput,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CookingPot } from '@phosphor-icons/react';
import { type KeyboardEvent as ReactKeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { sourceBadgeVariant } from '../../coordination/recipe-source-badge.ts';
import { buildRecipePickerReference } from './mention-references.ts';
import { handlePickerNavigationKey } from './picker-keyboard.ts';

export type RecipeMentionDialogClient = {
  readonly coordinationRecipes?: CoordinationApi['coordinationRecipes'] | undefined;
};

const EMPTY_RECIPES: readonly CoordinationRecipeDto[] = [];

export interface RecipeMentionDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly client: RecipeMentionDialogClient;
  readonly cwd?: string | undefined;
  readonly onAddReference: (reference: PromptReference) => void;
}

/** Pure text filter used by the recipe picker and its tests. */
export function filterRecipeMentionEntries(
  recipes: readonly CoordinationRecipeDto[],
  query: string,
): CoordinationRecipeDto[] {
  const terms = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '');
  if (terms.length === 0) return [...recipes];
  return recipes.filter((recipe) => {
    const haystack = [
      recipe.id,
      recipe.name,
      recipe.description,
      recipe.source,
      recipe.version,
      recipe.viewerKind,
      ...recipe.phases,
    ]
      .join(' ')
      .toLowerCase();
    return terms.every((term) => haystack.includes(term));
  });
}

function RecipeMentionPanel({
  client,
  cwd,
  open,
  onAddReference,
  onSelectDone,
}: {
  readonly client: RecipeMentionDialogClient;
  readonly cwd?: string | undefined;
  readonly open: boolean;
  readonly onAddReference: (reference: PromptReference) => void;
  readonly onSelectDone: () => void;
}) {
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  const resource = useAsyncResource<readonly CoordinationRecipeDto[]>({
    enabled: open,
    deps: [client, cwd],
    initialData: EMPTY_RECIPES,
    onStart: () => {
      setQuery('');
      setActiveIndex(0);
    },
    formatError: (caught) => describeError(caught, 'Could not load coordination recipes.'),
    load: async () => {
      const load = client.coordinationRecipes;
      if (load === undefined) return EMPTY_RECIPES;
      const res = await load(cwd !== undefined && cwd.trim() !== '' ? { cwd } : undefined);
      return res.recipes ?? EMPTY_RECIPES;
    },
  });
  const recipes = resource.data ?? EMPTY_RECIPES;
  const loading = resource.loading;
  const error = resource.error;
  const displayed = useMemo(() => filterRecipeMentionEntries(recipes, query), [recipes, query]);

  const handleQueryChange = (next: string): void => {
    setQuery(next);
    setActiveIndex(0);
  };

  useEffect(() => {
    if (activeIndex >= displayed.length) setActiveIndex(Math.max(0, displayed.length - 1));
    listRef.current?.querySelector<HTMLElement>('[data-active="true"]')?.scrollIntoView({ block: 'nearest' });
  });

  const choose = (recipe: CoordinationRecipeDto | undefined): void => {
    if (recipe === undefined) return;
    const reference = buildRecipePickerReference(recipe);
    if (reference === null) return;
    onAddReference(reference);
    onSelectDone();
  };

  const handleSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    if (handlePickerNavigationKey(event, displayed.length, setActiveIndex)) return;
    if (event.key === 'Enter') {
      const recipe = displayed[activeIndex];
      if (recipe !== undefined) {
        event.preventDefault();
        choose(recipe);
      }
    }
  };

  return (
    <div className="space-y-2.5">
      <SearchInput
        autoFocus
        role="combobox"
        aria-expanded={open}
        value={query}
        onValueChange={handleQueryChange}
        onKeyDown={handleSearchKeyDown}
        placeholder="Search recipes and phases…"
        aria-label="Search coordination recipes"
        aria-autocomplete="list"
        aria-controls="recipe-mention-listbox"
        aria-activedescendant={
          displayed[activeIndex] !== undefined
            ? `recipe-mention-option-${displayed[activeIndex].id}`
            : undefined
        }
        clearLabel="Clear recipe search"
        className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
      />

      <div
        ref={listRef}
        aria-live="polite"
        className="max-h-80 overflow-y-auto overscroll-contain rounded-lg border border-border bg-background/60"
      >
        {loading && displayed.length === 0 ? (
          <div className="px-3 py-4 text-center text-ui-xs text-muted-foreground">Loading recipes…</div>
        ) : error !== null ? (
          <Alert variant="destructive" className="py-2">
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2 text-ui-xs text-destructive">
              <span className="min-w-0 flex-1 break-words">{error}</span>
              <Button type="button" variant="outline" size="xs" onClick={resource.retry}>
                Retry
              </Button>
            </AlertDescription>
          </Alert>
        ) : displayed.length === 0 ? (
          <div className="flex flex-col items-center gap-2 px-3 py-5 text-center text-ui-xs text-muted-foreground">
            <CookingPot size={18} aria-hidden="true" />
            <span>{recipes.length === 0 ? 'No recipes available.' : 'No matching recipes.'}</span>
          </div>
        ) : (
          <ListFrame
            variant="bare"
            id="recipe-mention-listbox"
            role="listbox"
            aria-label="Coordination recipes to run"
          >
            {displayed.map((recipe, index) => {
              const active = index === activeIndex;
              const workspace = recipe.source === 'workspace';
              return (
                <Button
                  key={recipe.id}
                  id={`recipe-mention-option-${recipe.id}`}
                  type="button"
                  variant="ghost"
                  size="sm"
                  role="option"
                  aria-selected={active}
                  data-active={active ? 'true' : undefined}
                  data-ui="recipe-mention-option"
                  data-recipe-source={recipe.source}
                  onMouseMove={() => {
                    if (!active) setActiveIndex(index);
                  }}
                  onClick={() => choose(recipe)}
                  className={cn(
                    'h-auto w-full items-center justify-between gap-2 rounded-none px-2.5 py-2 text-left font-normal whitespace-normal hover:bg-accent/50',
                    active ? 'bg-accent/50' : '',
                  )}
                >
                  <span className="flex min-w-0 flex-1 items-start gap-2">
                    <CookingPot
                      size={15}
                      className={cn('mt-0.5 shrink-0', workspace ? 'text-warning' : 'text-muted-foreground')}
                      aria-hidden="true"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="flex min-w-0 flex-wrap items-baseline gap-1.5">
                        <span className="truncate text-ui-xs font-medium text-foreground">{recipe.name}</span>
                        <span className="truncate type-identifier text-muted-foreground">{recipe.id}</span>
                      </span>
                      <span className="mt-0.5 block truncate text-ui-xs text-muted-foreground">
                        {recipe.description}
                      </span>
                      <span className="mt-0.5 block truncate type-identifier text-muted-foreground">
                        {recipe.phases.join(' → ')}
                      </span>
                    </span>
                  </span>
                  <span className="flex shrink-0 flex-col items-end gap-1">
                    <span className="flex shrink-0 items-center gap-1">
                      <Badge variant={sourceBadgeVariant(recipe.source)} size="sm" className="text-ui-xs">
                        {recipe.source}
                      </Badge>
                      <Badge variant="outline" size="sm" className="text-ui-xs" mono>
                        v{recipe.version}
                      </Badge>
                    </span>
                    <span className="truncate text-ui-xs text-muted-foreground">
                      {workspace ? 'Workspace recipe' : recipe.viewerKind}
                    </span>
                  </span>
                </Button>
              );
            })}
          </ListFrame>
        )}
      </div>

      {displayed.some((recipe) => recipe.source === 'workspace') ? (
        <Alert variant="warning" className="px-2.5 py-2 text-ui-xs">
          <AlertDescription className="text-ui-xs text-warning">
            Workspace recipes are repo-controlled. Review their phases and skill body before running.
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

/**
 * Dedicated recipe picker opened from the composer `+` menu. Selecting a recipe
 * appends an explicit `@recipe:<id>` reference bound on the server at send time.
 */
export function RecipeMentionDialog({
  open,
  onOpenChange,
  client,
  cwd,
  onAddReference,
}: RecipeMentionDialogProps) {
  return (
    <Overridable
      id="dialog.recipeMention"
      props={{ open, onOpenChange, client, cwd, onAddReference }}
      fallback={() => (
        <Dialog open={open} onOpenChange={onOpenChange} aria-label="Select recipe">
          <DialogHeader>
            <DialogTitle className="flex-1">Select recipe</DialogTitle>
            <DialogClose label="Close select recipe" onClick={() => onOpenChange(false)} />
          </DialogHeader>
          <DialogDescription className="sr-only">
            Choose a coordination recipe to bind to this session prompt.
          </DialogDescription>
          <DialogBody className="space-y-2.5">
            <RecipeMentionPanel
              client={client}
              cwd={cwd}
              open={open}
              onAddReference={onAddReference}
              onSelectDone={() => onOpenChange(false)}
            />
          </DialogBody>
        </Dialog>
      )}
    />
  );
}
