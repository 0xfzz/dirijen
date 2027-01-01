import type { RecipeSource } from '@dirijen/web-sdk';
import type { CatalogCostTier, CoordinationRecipeDto, RecipeScope } from '@dirijen/web-sdk/client';
import { describeError } from '@dirijen/web-sdk/client';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  defineSurface,
  EmptyState,
  IconButton,
  Input,
  Label,
  ListFrame,
  SearchInput,
  SegmentedControl,
  Select,
  SelectItem,
  Skeleton,
} from '@dirijen/web-sdk/ui';
import { ArrowsClockwise, CookingPot, Copy, PencilSimple, Plus, Trash } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../hooks/app-context.tsx';
import { SettingsPaneTemplate } from '../templates/index.ts';
import { RecipeBodyEditorHost } from './recipes/recipe-body-editor.tsx';
import {
  COST_TIER_OPTIONS,
  cloneRecipeId,
  emptyRecipeDraft,
  filterRecipes,
  type RecipeDraft,
  recipeBlockPreview,
  recipeDraftFromDto,
  sourceBadgeVariant,
  sourceScope,
  validateRecipeDraft,
} from './recipes/recipe-draft.ts';
import { RecipePhaseEditor } from './recipes/recipe-phase-editor.tsx';
import { useSettingsHost } from './settings-host.tsx';

export {
  emptyRecipeDraft,
  recipeBlockPreview,
  recipeDraftFromDto,
  validateRecipeDraft,
} from './recipes/recipe-draft.ts';

const TIER_LABELS: Readonly<Record<'all' | RecipeSource, string>> = {
  all: 'All',
  builtin: 'Builtin',
  plugin: 'Plugin',
  user: 'User',
  workspace: 'Workspace',
};

function tierLabel(tier: 'all' | RecipeSource): string {
  return TIER_LABELS[tier];
}

export const CoordinationRecipesPane = defineSurface('settingsPane.recipes', CoordinationRecipesPaneView);

function CoordinationRecipesPaneView() {
  const app = useApp();
  const { sessionId } = useSettingsHost();
  const client = app.client;
  const [cwd, setCwd] = useState<string | undefined>(undefined);
  const cwdRef = useRef<string | undefined>(undefined);
  const [recipes, setRecipes] = useState<readonly CoordinationRecipeDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [tier, setTier] = useState<'all' | RecipeSource>('all');
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [editingRecipe, setEditingRecipe] = useState<CoordinationRecipeDto | null>(null);
  const [editingOriginalId, setEditingOriginalId] = useState<string | null>(null);
  const [draft, setDraft] = useState<RecipeDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [removingId, setRemovingId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loadingRecipeId, setLoadingRecipeId] = useState<string | null>(null);
  const refresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      let resolvedCwd = cwdRef.current;
      if (resolvedCwd === undefined && sessionId !== undefined) {
        try {
          const session = await client.session(sessionId);
          resolvedCwd = session.cwd;
          cwdRef.current = session.cwd;
          setCwd(session.cwd);
        } catch {
          // cwd is optional for user-tier recipes.
        }
      }
      if (client.coordinationRecipes === undefined) {
        setRecipes([]);
        setError('The recipe API is unavailable in this host.');
        return;
      }
      const res = await client.coordinationRecipes(
        resolvedCwd !== undefined ? { cwd: resolvedCwd } : undefined,
      );
      setRecipes(res.recipes ?? []);
    } catch (caught) {
      setError(describeError(caught, 'Could not load coordination recipes.'));
    } finally {
      setLoading(false);
    }
  }, [client, sessionId]);
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const displayed = useMemo(() => filterRecipes(recipes, tier, query), [recipes, tier, query]);
  const filtersActive = tier !== 'all' || query.trim() !== '';
  const validation = useMemo(() => (draft === null ? null : validateRecipeDraft(draft)), [draft]);
  const preview = useMemo(
    () => (draft === null ? undefined : recipeBlockPreview(draft, editingRecipe)),
    [draft, editingRecipe],
  );

  const closeEditor = (): void => {
    setDraft(null);
    setEditingRecipe(null);
    setEditingOriginalId(null);
    setFormError(null);
  };

  const startNew = (): void => {
    setEditingRecipe(null);
    setEditingOriginalId(null);
    setDraft(emptyRecipeDraft('user'));
    setFormError(null);
    setNotice(null);
  };

  const loadRecipeForDraft = async (recipe: CoordinationRecipeDto, mode: 'edit' | 'clone'): Promise<void> => {
    setLoadingRecipeId(recipe.id);
    setFormError(null);
    setNotice(null);
    try {
      const full =
        client.coordinationRecipe !== undefined
          ? (await client.coordinationRecipe(recipe.id, cwd !== undefined ? { cwd } : undefined)).recipe
          : null;
      const source = full ?? recipe;
      if (mode === 'edit') {
        setEditingRecipe(source);
        setEditingOriginalId(source.id);
        setDraft(recipeDraftFromDto(source));
      } else {
        setEditingRecipe(null);
        setEditingOriginalId(null);
        setDraft(
          recipeDraftFromDto(source, {
            id: cloneRecipeId(source.id),
            name: `${source.name} Copy`,
            scope: 'user',
            references: [...source.references],
          }),
        );
      }
    } catch (caught) {
      setFormError(describeError(caught, 'Could not load the recipe for editing.'));
    } finally {
      setLoadingRecipeId(null);
    }
  };

  const saveDraft = async (): Promise<void> => {
    if (draft === null || validation === null || saving) return;
    if (validation.errors.length > 0) return;
    if (client.upsertCoordinationRecipe === undefined) {
      setFormError('The recipe API is unavailable in this host.');
      return;
    }
    if (draft.scope === 'workspace' && cwd === undefined) {
      setFormError('Workspace recipes require an active workspace folder.');
      return;
    }
    setSaving(true);
    setFormError(null);
    setNotice(null);
    try {
      await client.upsertCoordinationRecipe(draft.id.trim(), {
        name: draft.name.trim(),
        description: draft.description.trim(),
        body: draft.body,
        phases: draft.phases.map((phase) => phase.trim()),
        initialPhase: draft.initialPhase,
        version: draft.version.trim(),
        viewerKind: draft.viewerKind.trim(),
        defaultMaxCostTier: draft.defaultMaxCostTier,
        references: draft.references,
        scope: draft.scope,
        ...(draft.scope === 'workspace' && cwd !== undefined ? { cwd } : {}),
        ...(draft.recipeData !== undefined ? { recipeData: draft.recipeData } : {}),
      });
      setNotice(`Saved recipe "${draft.name.trim()}".`);
      closeEditor();
      await refresh();
    } catch (caught) {
      setFormError(describeError(caught, 'Could not save the recipe.'));
    } finally {
      setSaving(false);
    }
  };

  const deleteRecipe = async (recipe: CoordinationRecipeDto): Promise<void> => {
    if (client.removeCoordinationRecipe === undefined || removingId !== null) return;
    setRemovingId(recipe.id);
    setError(null);
    setNotice(null);
    try {
      await client.removeCoordinationRecipe(recipe.id, {
        scope: sourceScope(recipe),
        ...(sourceScope(recipe) === 'workspace' && cwd !== undefined ? { cwd } : {}),
      });
      if (editingOriginalId === recipe.id) closeEditor();
      setNotice(`Deleted recipe "${recipe.name}".`);
      await refresh();
    } catch (caught) {
      setError(describeError(caught, 'Could not delete the recipe.'));
    } finally {
      setRemovingId(null);
    }
  };

  const patchDraft = (patch: Partial<RecipeDraft>): void => {
    setDraft((current) => (current === null ? null : { ...current, ...patch }));
    setFormError(null);
  };

  const retryAction = (
    <Button type="button" variant="outline" size="xs" disabled={loading} onClick={() => void refresh()}>
      Retry
    </Button>
  );
  const editableExisting =
    editingRecipe !== null && (editingRecipe.source === 'user' || editingRecipe.source === 'workspace');

  return (
    <SettingsPaneTemplate
      slot="coordination-recipes"
      className="space-y-4"
      title="Recipes"
      description="Create, edit, clone, or load structured coordination recipes and phases."
      action={
        <div className="flex flex-wrap items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-expanded={filtersOpen}
            data-ui="recipe-filters-toggle"
            onClick={() => setFiltersOpen((open) => !open)}
          >
            <span>{filtersActive ? `Filtered · ${tierLabel(tier)}` : 'Filter'}</span>
          </Button>
          <IconButton
            type="button"
            variant="ghost"
            size="icon-sm"
            label="Reload recipes"
            title="Reload recipes"
            disabled={loading}
            onClick={() => void refresh()}
          >
            <ArrowsClockwise size={13} aria-hidden="true" />
          </IconButton>
          <Button type="button" variant="default" size="xs" data-ui="recipe-new" onClick={startNew}>
            <Plus size={13} aria-hidden="true" />
            <span>New recipe</span>
          </Button>
        </div>
      }
    >
      {error !== null ? (
        <Alert variant="destructive" action={retryAction}>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      ) : null}
      {notice !== null ? (
        <Alert variant="info" size="compact">
          <AlertDescription className="text-ui-xs">{notice}</AlertDescription>
        </Alert>
      ) : null}

      {draft !== null ? (
        <form
          data-ui="recipe-editor"
          aria-label={editingOriginalId !== null ? `Edit recipe ${editingOriginalId}` : 'New recipe'}
          className="space-y-4 rounded-lg border border-border bg-surface-panel p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void saveDraft();
          }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CookingPot size={16} className="text-muted-foreground" aria-hidden="true" />
              <h3 className="type-section-title text-foreground">
                {editingOriginalId !== null
                  ? `Edit ${editingOriginalId}`
                  : editingRecipe === null
                    ? 'New recipe'
                    : `Clone from ${editingRecipe.id}`}
              </h3>
            </div>
            <Badge variant="outline" size="sm" className="text-ui-xs">
              {draft.scope} tier
            </Badge>
          </div>
          {formError !== null ? (
            <Alert variant="destructive" size="compact">
              <AlertDescription className="text-ui-xs text-destructive">{formError}</AlertDescription>
            </Alert>
          ) : null}

          <div className="grid grid-cols-1 gap-3 compact:grid-cols-2">
            <div className="space-y-1">
              <Label htmlFor="recipe-id" size="sm" tone="muted" className="font-medium">
                Recipe ID
              </Label>
              <Input
                id="recipe-id"
                data-ui="recipe-id-input"
                value={draft.id}
                disabled={editableExisting}
                onChange={(event) => patchDraft({ id: event.target.value.trim().toLowerCase() })}
                placeholder="security-audit"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="recipe-name" size="sm" tone="muted" className="font-medium">
                Display name
              </Label>
              <Input
                id="recipe-name"
                data-ui="recipe-name-input"
                value={draft.name}
                onChange={(event) => patchDraft({ name: event.target.value })}
                placeholder="Security Audit"
                size="sm"
              />
            </div>
            <div className="space-y-1 compact:col-span-2">
              <Label htmlFor="recipe-description" size="sm" tone="muted" className="font-medium">
                Description
              </Label>
              <Input
                id="recipe-description"
                data-ui="recipe-description-input"
                value={draft.description}
                onChange={(event) => patchDraft({ description: event.target.value })}
                placeholder="What this recipe is for"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <span className="block text-ui-xs font-medium text-muted-foreground">Scope</span>
              <Select
                aria-label="Recipe scope"
                value={draft.scope}
                onValueChange={(value) => patchDraft({ scope: value as RecipeScope })}
                disabled={editableExisting}
                align="start"
                className="w-full"
              >
                <SelectItem value="user" label="User">
                  <span>User</span>
                </SelectItem>
                <SelectItem value="workspace" label="Workspace">
                  <span>Workspace</span>
                </SelectItem>
              </Select>
            </div>
            <div className="space-y-1">
              <Label htmlFor="recipe-version" size="sm" tone="muted" className="font-medium">
                Version
              </Label>
              <Input
                id="recipe-version"
                data-ui="recipe-version-input"
                value={draft.version}
                onChange={(event) => patchDraft({ version: event.target.value })}
                placeholder="1"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <Label htmlFor="recipe-viewer" size="sm" tone="muted" className="font-medium">
                Viewer kind
              </Label>
              <Input
                id="recipe-viewer"
                value={draft.viewerKind}
                onChange={(event) => patchDraft({ viewerKind: event.target.value })}
                placeholder="default"
                size="sm"
              />
            </div>
            <div className="space-y-1">
              <span className="block text-ui-xs font-medium text-muted-foreground">
                Default max cost tier
              </span>
              <Select
                aria-label="Default max cost tier"
                value={draft.defaultMaxCostTier}
                onValueChange={(value) => patchDraft({ defaultMaxCostTier: value as CatalogCostTier })}
                align="start"
                className="w-full"
              >
                {COST_TIER_OPTIONS.map((tier) => (
                  <SelectItem
                    key={tier}
                    value={tier}
                    label={tier}
                    disabled={tier === 'frontier' && draft.scope === 'workspace'}
                  >
                    <span>{tier}</span>
                  </SelectItem>
                ))}
              </Select>
            </div>
          </div>

          <RecipePhaseEditor draft={draft} onChange={patchDraft} />

          <RecipeBodyEditorHost recipe={editingRecipe} draft={draft} onChange={patchDraft} />
          {draft.references.length > 0 ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-ui-xs text-muted-foreground">References:</span>
              {draft.references.map((reference) => (
                <Badge key={reference.path} variant="outline" size="sm" className="text-ui-xs" mono>
                  {reference.path}
                </Badge>
              ))}
            </div>
          ) : null}

          {validation !== null && validation.errors.length > 0 ? (
            <Alert variant="destructive" size="compact">
              <AlertDescription className="space-y-0.5 text-ui-xs text-destructive">
                {validation.errors.map((message) => (
                  <div key={message}>{message}</div>
                ))}
              </AlertDescription>
            </Alert>
          ) : null}

          <div className="space-y-1.5">
            <span className="block text-ui-xs font-medium text-muted-foreground">Block preview</span>
            <pre
              data-ui="recipe-block-preview"
              className="max-h-40 overflow-auto rounded-md border border-border bg-code p-2.5 type-code text-foreground"
            >
              {preview ?? 'Enter a valid recipe id and phases to preview the mention block.'}
            </pre>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" variant="outline" size="sm" onClick={closeEditor} disabled={saving}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="default"
              size="sm"
              data-ui="recipe-save"
              disabled={saving || validation === null || validation.errors.length > 0}
            >
              <span>{saving ? 'Saving…' : 'Save recipe'}</span>
            </Button>
          </div>
        </form>
      ) : null}

      {filtersOpen ? (
        <div className="space-y-2.5">
          <SegmentedControl
            aria-label="Recipe tier filter"
            value={tier}
            onValueChange={(value) => setTier(value as 'all' | RecipeSource)}
            options={[
              { value: 'all', label: 'All' },
              { value: 'builtin', label: 'Builtin' },
              { value: 'plugin', label: 'Plugin' },
              { value: 'user', label: 'User' },
              { value: 'workspace', label: 'Workspace' },
            ]}
          />
          <SearchInput
            value={query}
            onValueChange={setQuery}
            placeholder="Search recipes, phases, descriptions…"
            aria-label="Search recipes"
            clearLabel="Clear recipe search"
            surface="subtle"
            size="sm"
          />
        </div>
      ) : null}

      {loading && recipes.length === 0 ? (
        <div className="space-y-2" role="status" aria-label="Loading recipes">
          {[0, 1, 2].map((key) => (
            <Skeleton key={key} className="h-20 w-full rounded-lg" />
          ))}
        </div>
      ) : displayed.length === 0 ? (
        <EmptyState
          icon={<CookingPot size={22} aria-hidden="true" />}
          title={recipes.length === 0 ? 'No recipes yet' : 'No matching recipes'}
          hint={
            recipes.length === 0
              ? 'Create a custom recipe to give agents a repeatable multi-phase playbook.'
              : 'Try another tier filter or search term.'
          }
          action={
            <Button type="button" variant="outline" size="sm" onClick={startNew}>
              <Plus size={13} aria-hidden="true" />
              <span>New recipe</span>
            </Button>
          }
        />
      ) : (
        <ListFrame variant="bare" className="divide-y divide-border-subtle rounded-lg border border-border">
          {displayed.map((recipe) => {
            const editable = recipe.source === 'user' || recipe.source === 'workspace';
            return (
              <div
                key={`${recipe.source}:${recipe.id}`}
                data-ui="recipe-row"
                data-recipe-id={recipe.id}
                data-recipe-source={recipe.source}
                className="flex flex-wrap items-start justify-between gap-3 px-3 py-2.5"
              >
                {/* The floor makes the actions wrap below instead of squeezing the text. */}
                <div className="min-w-56 flex-1 space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <CookingPot size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span className="truncate text-ui-sm font-medium text-foreground">{recipe.name}</span>
                    <span className="truncate type-identifier text-muted-foreground">{recipe.id}</span>
                    <Badge variant={sourceBadgeVariant(recipe.source)} size="sm" className="text-ui-xs">
                      {recipe.source}
                    </Badge>
                    <Badge variant="outline" size="sm" className="text-ui-xs" mono>
                      v{recipe.version}
                    </Badge>
                    {!editable ? (
                      <Badge variant="secondary" size="sm" className="text-ui-xs">
                        Read-only
                      </Badge>
                    ) : null}
                  </div>
                  <div className="text-ui-xs text-muted-foreground">{recipe.description}</div>
                  <div className="truncate type-identifier text-muted-foreground">
                    {recipe.phases.join(' → ')}
                  </div>
                </div>
                <div className="flex shrink-0 flex-wrap items-center gap-1">
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    label={`Clone ${recipe.name}`}
                    title="Clone recipe"
                    data-ui="recipe-clone"
                    disabled={loadingRecipeId !== null || saving}
                    onClick={() => void loadRecipeForDraft(recipe, 'clone')}
                  >
                    <Copy size={13} aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    label={`Edit ${recipe.name}`}
                    title={editable ? 'Edit recipe' : 'Built-in and plugin recipes are read-only'}
                    data-ui="recipe-edit"
                    disabled={!editable || loadingRecipeId !== null || saving}
                    onClick={() => void loadRecipeForDraft(recipe, 'edit')}
                  >
                    <PencilSimple size={13} aria-hidden="true" />
                  </IconButton>
                  <IconButton
                    type="button"
                    variant="ghost"
                    size="icon-sm"
                    label={`Delete ${recipe.name}`}
                    title={editable ? 'Delete recipe' : 'Built-in and plugin recipes cannot be deleted'}
                    data-ui="recipe-delete"
                    disabled={!editable || removingId !== null || saving}
                    onClick={() => void deleteRecipe(recipe)}
                    className="text-muted-foreground hover:text-destructive"
                  >
                    <Trash size={13} aria-hidden="true" />
                  </IconButton>
                </div>
              </div>
            );
          })}
        </ListFrame>
      )}
    </SettingsPaneTemplate>
  );
}
