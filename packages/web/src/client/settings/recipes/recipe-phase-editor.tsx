import {
  Badge,
  Button,
  defineSurface,
  IconButton,
  Input,
  ListFrame,
  Select,
  SelectItem,
} from '@dirijen/web-sdk/ui';
import { ArrowDown, ArrowUp, Plus, Trash } from '@phosphor-icons/react';
import type { RecipeDraft } from './recipe-draft.ts';

export const RecipePhaseEditor = defineSurface('settingsPane.recipePhase', RecipePhaseEditorView);

/**
 * Phase list and initial-phase picker for a recipe draft. Phases stay ordered and
 * keep the `closed` terminal phase, so the minimum phase count is enforced here.
 */
function RecipePhaseEditorView({
  draft,
  onChange,
}: {
  readonly draft: RecipeDraft;
  readonly onChange: (patch: Partial<RecipeDraft>) => void;
}) {
  const movePhase = (index: number, delta: -1 | 1): void => {
    const target = index + delta;
    if (target < 0 || target >= draft.phases.length) return;
    const next = [...draft.phases];
    const [moved] = next.splice(index, 1);
    if (moved === undefined) return;
    next.splice(target, 0, moved);
    onChange({ phases: next });
  };

  const removePhase = (index: number): void => {
    const next = draft.phases.filter((_, idx) => idx !== index);
    onChange({
      phases: next,
      initialPhase: next.includes(draft.initialPhase) ? draft.initialPhase : (next[0] ?? 'closed'),
    });
  };

  const addPhase = (): void => {
    const existing = new Set(draft.phases);
    let candidate = `phase-${draft.phases.length + 1}`;
    let counter = draft.phases.length + 1;
    while (existing.has(candidate)) {
      counter += 1;
      candidate = `phase-${counter}`;
    }
    onChange({ phases: [...draft.phases, candidate] });
  };

  return (
    <div className="space-y-2" data-ui="recipe-phase-editor">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-ui-xs font-medium text-muted-foreground">
          Phases ({draft.phases.length}/12) — must include closed
        </span>
        <Button type="button" variant="outline" size="xs" data-ui="recipe-phase-add" onClick={addPhase}>
          <Plus size={12} aria-hidden="true" />
          <span>Add phase</span>
        </Button>
      </div>
      <ListFrame variant="bare" className="space-y-1 rounded-md border border-border-subtle p-2">
        {draft.phases.map((phase, index) => (
          <div key={phase} className="flex items-center gap-1.5">
            <Input
              data-ui="recipe-phase-input"
              aria-label={`Phase ${index + 1}`}
              value={phase}
              onChange={(event) => {
                const next = [...draft.phases];
                next[index] = event.target.value.trim().toLowerCase();
                onChange({ phases: next });
              }}
              className="h-8 flex-1 type-identifier"
            />
            {phase === draft.initialPhase ? (
              <Badge variant="secondary" size="sm" className="text-ui-xs">
                Initial
              </Badge>
            ) : null}
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              label={`Move phase ${index + 1} up`}
              disabled={index === 0}
              onClick={() => movePhase(index, -1)}
              className="size-7"
            >
              <ArrowUp size={12} aria-hidden="true" />
            </IconButton>
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              label={`Move phase ${index + 1} down`}
              disabled={index === draft.phases.length - 1}
              onClick={() => movePhase(index, 1)}
              className="size-7"
            >
              <ArrowDown size={12} aria-hidden="true" />
            </IconButton>
            <IconButton
              type="button"
              variant="ghost"
              size="icon-sm"
              label={`Remove phase ${index + 1}`}
              disabled={draft.phases.length <= 2}
              onClick={() => removePhase(index)}
              className="size-7 text-destructive"
            >
              <Trash size={12} aria-hidden="true" />
            </IconButton>
          </div>
        ))}
      </ListFrame>
      <div className="space-y-1">
        <span className="block text-ui-xs font-medium text-muted-foreground">Initial phase</span>
        <Select
          aria-label="Initial phase"
          value={draft.initialPhase}
          onValueChange={(value) => onChange({ initialPhase: value })}
          align="start"
          className="w-full compact:w-48"
        >
          {draft.phases.map((phase) => (
            <SelectItem key={phase} value={phase} label={phase}>
              <span className="type-identifier">{phase}</span>
            </SelectItem>
          ))}
        </Select>
      </div>
    </div>
  );
}
