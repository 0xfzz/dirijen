import { recipeTemplatePlaceholderIssues } from '@dirijen/web-sdk';
import type { CoordinationRecipeDto } from '@dirijen/web-sdk/client';
import { type RecipeEditorFieldValue, recipeEditorExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { Alert, AlertDescription, Label, PluginErrorBoundary, Textarea } from '@dirijen/web-sdk/ui';
import type { RecipeDraft } from './recipe-draft.ts';

function RecipeMarkdownBodyEditor({
  body,
  onChange,
}: {
  readonly body: string;
  readonly onChange: (body: string) => void;
}) {
  const issues = recipeTemplatePlaceholderIssues(body);
  return (
    <div className="space-y-1.5" data-ui="recipe-markdown-editor">
      <div className="flex items-center justify-between gap-2">
        <Label htmlFor="recipe-markdown-body" className="text-ui-xs font-medium text-muted-foreground">
          SKILL.md markdown body
        </Label>
        <span className="text-ui-xs text-muted-foreground">
          {issues.keys.length === 0
            ? 'Placeholders: {{run_id}}, {{role}}, {{tool_surface}}'
            : `Placeholders: ${issues.keys.map((key) => `{{${key}}}`).join(', ')}`}
        </span>
      </div>
      <Textarea
        id="recipe-markdown-body"
        data-ui="recipe-body-input"
        aria-label="Recipe markdown body"
        value={body}
        onChange={(event) => onChange(event.target.value)}
        rows={10}
        placeholder="Describe how agents should run this recipe using {{run_id}} and {{role}} placeholders…"
        className="min-h-48 type-code"
      />
      {issues.unknown.length > 0 ? (
        <Alert variant="destructive" size="compact">
          <AlertDescription className="text-ui-xs text-destructive">
            Unknown placeholder{issues.unknown.length === 1 ? '' : 's'}:{' '}
            {issues.unknown.map((key) => `{{${key}}}`).join(', ')}
          </AlertDescription>
        </Alert>
      ) : null}
    </div>
  );
}

export function RecipeBodyEditorHost({
  recipe,
  draft,
  onChange,
}: {
  readonly recipe: CoordinationRecipeDto | null;
  readonly draft: RecipeDraft;
  readonly onChange: (patch: Partial<RecipeDraft>) => void;
}) {
  const contributions = useExtensionContributions(recipeEditorExtensionPoint);
  const active = contributions.find((entry) => entry.spec.supports(recipe));
  if (active === undefined) {
    return <RecipeMarkdownBodyEditor body={draft.body} onChange={(body) => onChange({ body })} />;
  }
  const fieldValue: RecipeEditorFieldValue = {
    name: draft.name,
    description: draft.description,
    body: draft.body,
    phases: draft.phases,
    initialPhase: draft.initialPhase,
    version: draft.version,
    viewerKind: draft.viewerKind,
    defaultMaxCostTier: draft.defaultMaxCostTier,
    references: draft.references,
  };
  return (
    <PluginErrorBoundary pluginId={active.pluginId} resetKey={`${active.pluginId}:${active.spec.id}`}>
      <div data-ui="recipe-editor-contribution">
        {renderWithPluginSdk(
          active.sdk,
          active.spec.render({
            recipe,
            draft: fieldValue,
            onChange: (patch) => onChange(patch as Partial<RecipeDraft>),
          }),
        )}
      </div>
    </PluginErrorBoundary>
  );
}
