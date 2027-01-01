import {
  buildPluginMentionReference,
  type CoordinationRecipeDto,
  type PromptReference,
  parsePluginMentionData,
  parseRecipeMentionBlock,
  parseRecipeReferenceData,
} from '@dirijen/web-sdk';
import { Badge, Button, defineSurface, SegmentedControl } from '@dirijen/web-sdk/ui';
import { CookingPot, PuzzlePiece } from '@phosphor-icons/react';

function patchPluginReference(
  reference: PromptReference,
  next: { readonly scope?: 'turn' | 'session'; readonly mode?: 'read-write' | 'read-only' },
): PromptReference {
  const parsed = parsePluginMentionData(reference.data) ?? {
    pluginId: reference.path,
    scope: 'turn' as const,
    mode: 'read-write' as const,
    tools: [],
  };
  const scope = next.scope ?? parsed.scope;
  const mode = next.mode ?? parsed.mode;
  const built = buildPluginMentionReference({
    id: parsed.pluginId,
    name: reference.name,
    tools: parsed.tools,
    scope,
    mode,
  });
  if (built === null) return reference;
  return {
    ...built,
    id: reference.id,
    token: reference.token,
    name: reference.name,
    path: reference.path,
  };
}

export const PluginMentionConfigFields = defineSurface(
  'composer.pluginMentionFields',
  PluginMentionConfigFieldsView,
);

/** Popover config for plugin mention chips: session pin and read-only toggles. */
function PluginMentionConfigFieldsView({
  reference,
  onChange,
  onRemove,
}: {
  readonly reference: PromptReference;
  readonly onChange: (next: PromptReference) => void;
  readonly onRemove?: (() => void) | undefined;
}) {
  if (reference.kind !== 'plugin') return null;
  const parsed = parsePluginMentionData(reference.data) ?? {
    pluginId: reference.path,
    scope: 'turn' as const,
    mode: 'read-write' as const,
    tools: [] as readonly string[],
  };
  return (
    <div className="@container space-y-3" data-ui="plugin-mention-config-popover">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" size="sm" className="gap-1">
              <PuzzlePiece size={11} aria-hidden="true" />
              <span>Plugin</span>
            </Badge>
            <span className="truncate type-identifier text-muted-foreground">@plugin:{parsed.pluginId}</span>
          </div>
          <div className="text-ui-xs text-muted-foreground">{reference.detail}</div>
        </div>
        {onRemove !== undefined ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onRemove}
            className="h-7 shrink-0 px-2 text-ui-xs text-destructive hover:bg-destructive-soft hover:text-destructive"
          >
            Remove
          </Button>
        ) : null}
      </div>

      <div className="grid grid-cols-1 gap-2 @[300px]:grid-cols-2">
        <div className="space-y-1">
          <span className="block text-ui-xs font-medium text-muted-foreground">Grant scope</span>
          <SegmentedControl
            aria-label="Plugin grant scope"
            value={parsed.scope}
            onValueChange={(value) => onChange(patchPluginReference(reference, { scope: value }))}
            options={[
              { value: 'turn', label: 'This turn' },
              { value: 'session', label: 'Pin session' },
            ]}
          />
        </div>
        <div className="space-y-1">
          <span className="block text-ui-xs font-medium text-muted-foreground">Access mode</span>
          <SegmentedControl
            aria-label="Plugin access mode"
            value={parsed.mode}
            onValueChange={(value) => onChange(patchPluginReference(reference, { mode: value }))}
            options={[
              { value: 'read-write', label: 'Read-write' },
              { value: 'read-only', label: 'Read-only' },
            ]}
          />
        </div>
      </div>

      {parsed.mode === 'read-only' ? (
        <div className="text-ui-xs text-warning">
          Read-only mode rejects mutating plugin tools at execution time.
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-1">
        <span className="text-ui-xs text-muted-foreground">Tools:</span>
        {parsed.tools.length === 0 ? (
          <Badge variant="outline" size="sm" className="text-ui-xs">
            All plugin tools
          </Badge>
        ) : (
          parsed.tools.map((tool) => (
            <Badge key={tool} variant="outline" size="sm" className="text-ui-xs" mono>
              {tool}
            </Badge>
          ))
        )}
      </div>
    </div>
  );
}

const PLACEHOLDER_DIGEST = 'pending';
const PLACEHOLDER_PHASES = ['closed'];

function isPlaceholderPhases(phases: readonly string[]): boolean {
  return (
    phases.length > 0 &&
    phases.length <= PLACEHOLDER_PHASES.length &&
    phases.every((phase, index) => phase === PLACEHOLDER_PHASES[index])
  );
}

export const RecipeMentionConfigFields = defineSurface(
  'composer.recipeMentionFields',
  RecipeMentionConfigFieldsView,
);

/** Popover preview for recipe mention chips with source, phases, and pinned digest. */
function RecipeMentionConfigFieldsView({
  reference,
  recipes,
  onRemove,
}: {
  readonly reference: PromptReference;
  readonly recipes?: readonly CoordinationRecipeDto[] | undefined;
  readonly onRemove?: (() => void) | undefined;
}) {
  if (reference.kind !== 'recipe') return null;
  const data = parseRecipeReferenceData(reference.data);
  const block = parseRecipeMentionBlock(reference.serialized)?.entry;
  const recipeId = data?.recipeId ?? reference.path;
  const known = recipes?.find((recipe) => recipe.id === recipeId);
  // Inline `@recipe:<id>` references carry placeholder `['closed']` / `'pending'`
  // values until the server pins the actual recipe block.
  const pinned =
    block !== undefined && block.digest !== PLACEHOLDER_DIGEST && !isPlaceholderPhases(block.phases);
  const source = data?.source ?? (pinned ? block.source : undefined) ?? known?.source ?? 'user';
  const version = (pinned ? block.version : undefined) ?? known?.version;
  const phases = pinned ? block.phases : (known?.phases ?? []);
  const digest = pinned ? block.digest : known?.skillDigest;
  return (
    <div className="@container space-y-2.5" data-ui="recipe-mention-config-popover">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge variant="secondary" size="sm" className="gap-1">
              <CookingPot size={11} aria-hidden="true" />
              <span>Recipe</span>
            </Badge>
            <Badge variant="outline" size="sm" className="text-ui-xs">
              {source}
            </Badge>
            {version !== undefined && version !== '' ? (
              <Badge variant="outline" size="sm" className="text-ui-xs" mono>
                v{version}
              </Badge>
            ) : null}
            <span className="truncate type-identifier text-muted-foreground">@recipe:{recipeId}</span>
          </div>
          <div className="text-ui-xs text-muted-foreground">{reference.detail}</div>
        </div>
        {onRemove !== undefined ? (
          <Button
            type="button"
            size="xs"
            variant="ghost"
            onClick={onRemove}
            className="h-7 shrink-0 px-2 text-ui-xs text-destructive hover:bg-destructive-soft hover:text-destructive"
          >
            Remove
          </Button>
        ) : null}
      </div>
      {phases.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          <span className="text-ui-xs text-muted-foreground">Phases:</span>
          <span className="truncate type-identifier text-muted-foreground">{phases.join(' → ')}</span>
        </div>
      ) : (
        <div className="text-ui-xs text-muted-foreground">
          Phases and digest unavailable for this inline recipe reference.
        </div>
      )}
      {digest !== undefined && digest !== '' && digest !== PLACEHOLDER_DIGEST ? (
        <div className="truncate type-identifier text-muted-foreground" title={digest}>
          skill digest {digest.slice(0, 12)}…
        </div>
      ) : null}
      {data?.viewerKind !== undefined ? (
        <div className="text-ui-xs text-muted-foreground">Viewer: {data.viewerKind}</div>
      ) : null}
      {source === 'workspace' ? (
        <div className="text-ui-xs text-warning">
          Workspace recipe: repository-controlled phases and instructions.
        </div>
      ) : null}
    </div>
  );
}
