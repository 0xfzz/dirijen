import type { AdapterInfo, EffortLevel } from '@dirijen/web-sdk';
import {
  Button,
  ChoiceChipGroup,
  defineSurface,
  Input,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { Brain, CaretDown } from '@phosphor-icons/react';

/** Quick presets offered when the harness learns levels dynamically (custom text still allowed). */
export const EFFORT_PRESETS: readonly EffortLevel[] = [
  { id: 'low', name: 'Low' },
  { id: 'medium', name: 'Medium' },
  { id: 'high', name: 'High' },
];

const HARNESS_DEFAULT_EFFORT_LABEL = 'Harness default';

export interface EffortSupport {
  readonly supportsEffort: boolean;
  readonly levels: readonly EffortLevel[];
}

/**
 * DEC-03: an effort-capable harness gets the onboarding pill even when it
 * declares no static list — its levels are learned per model, so presets plus
 * a custom input are offered before the session exists. A harness that
 * explicitly declares `capabilities.effort = false` gets no control at all.
 */
export function onboardingEffortSupport(adapter: AdapterInfo | undefined): EffortSupport {
  if (adapter === undefined) return { supportsEffort: false, levels: [] };
  return {
    supportsEffort: adapter.capabilities.effort !== false,
    levels: adapter.effort?.levels ?? [],
  };
}

export function effortSelectionLabel(effort: string, levels: readonly EffortLevel[]): string {
  const id = effort.trim();
  if (id === '') return HARNESS_DEFAULT_EFFORT_LABEL;
  return levels.find((level) => level.id === id)?.name ?? id;
}

export interface EffortPickerFieldsProps {
  readonly effort: string;
  readonly freeEffort: string;
  readonly levels: readonly EffortLevel[];
  readonly onEffortChange: (next: string) => void;
  readonly onFreeEffortChange: (next: string) => void;
  readonly onApplied?: (() => void) | undefined;
  readonly idPrefix?: string | undefined;
  /** The surrounding page already names the choice. */
  readonly bare?: boolean | undefined;
}

export const EffortPickerFields = defineSurface('onboarding.effortFields', EffortPickerFieldsView);

/**
 * The effort chooser body shared by the onboarding pill popover and the
 * compact dialog. Declared levels render as a list; dynamically-learned
 * harnesses get common presets plus a free-text field for the harness's own
 * vocabulary.
 */
function EffortPickerFieldsView({
  effort,
  freeEffort,
  levels,
  onEffortChange,
  onFreeEffortChange,
  onApplied,
  idPrefix = 'new-session',
  bare = false,
}: EffortPickerFieldsProps) {
  const usesFreeEffort = levels.length === 0;
  const inputId = `${idPrefix}-effort-input`;
  const chosenPreset = EFFORT_PRESETS.some((preset) => preset.id === freeEffort.trim())
    ? freeEffort.trim()
    : '';

  return (
    <div className="space-y-2">
      {bare && !usesFreeEffort ? null : (
        <Label
          htmlFor={usesFreeEffort ? inputId : undefined}
          className="text-ui-xs font-medium text-foreground"
        >
          Thinking level
        </Label>
      )}
      {usesFreeEffort ? (
        <div className="space-y-2">
          <p className="type-caption text-muted-foreground">
            Presets shown — exact levels depend on the selected model.
          </p>
          <ChoiceChipGroup
            aria-label="Common thinking levels"
            selectedId={chosenPreset}
            density="compact"
            items={EFFORT_PRESETS.map((preset) => ({
              id: preset.id,
              label: preset.name ?? preset.id,
            }))}
            onSelect={(id) => {
              onFreeEffortChange(id);
              onApplied?.();
            }}
          />
          <div className="flex items-center gap-1.5">
            <Input
              id={inputId}
              value={freeEffort}
              onChange={(event) => onFreeEffortChange(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') {
                  event.preventDefault();
                  onApplied?.();
                }
              }}
              placeholder={HARNESS_DEFAULT_EFFORT_LABEL}
              spellCheck={false}
              autoComplete="off"
              className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
            />
            {freeEffort.trim() !== '' ? (
              <Button type="button" variant="ghost" size="xs" onClick={() => onFreeEffortChange('')}>
                Reset
              </Button>
            ) : null}
          </div>
        </div>
      ) : (
        <div className={cn('flex flex-col gap-0.5', !bare && 'max-h-56 overflow-y-auto')}>
          <OptionListItem
            label={HARNESS_DEFAULT_EFFORT_LABEL}
            selected={effort === ''}
            onClick={() => {
              onEffortChange('');
              onApplied?.();
            }}
          />
          {levels.map((level) => (
            <OptionListItem
              key={level.id}
              label={level.name ?? level.id}
              selected={effort === level.id}
              onClick={() => {
                onEffortChange(level.id);
                onApplied?.();
              }}
            />
          ))}
        </div>
      )}
    </div>
  );
}

export interface EffortPillProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly effort: string;
  readonly freeEffort: string;
  readonly levels: readonly EffortLevel[];
  readonly supportsEffort: boolean;
  readonly onEffortChange: (next: string) => void;
  readonly onFreeEffortChange: (next: string) => void;
  /** Optional DOM id prefix when multiple pills coexist (e.g. gallery previews). */
  readonly idPrefix?: string | undefined;
}

/**
 * Rounded pill below the onboarding composer for choosing the thinking/effort
 * level before a session exists — mirrors `ModePill` and is wrapped in the
 * plugin-first `onboarding.effort` override seam.
 */
export function EffortPill(props: EffortPillProps) {
  if (!props.supportsEffort) return null;
  return <EffortPillSurface {...props} />;
}

const EffortPillSurface = defineSurface('onboarding.effort', EffortPillView);

function EffortPillView({
  open,
  onOpenChange,
  effort,
  freeEffort,
  levels,
  onEffortChange,
  onFreeEffortChange,
  idPrefix = 'new-session',
}: EffortPillProps) {
  const usesFreeEffort = levels.length === 0;
  const activeEffort = usesFreeEffort ? freeEffort.trim() : effort;
  const label = effortSelectionLabel(activeEffort, levels);

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        id={`${idPrefix}-effort-pill`}
        variant="ghost"
        size="xs"
        shape="pill"
        aria-label={`Thinking level: ${label}`}
        title={`Thinking level: ${label}`}
        className={cn(
          'hidden h-7 max-w-48 gap-1 px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 coarse:h-11 hover:text-foreground @[480px]/thread:inline-flex',
          activeEffort !== '' ? 'text-foreground' : '',
        )}
      >
        <Brain size={13} className="shrink-0" aria-hidden="true" />
        <span className="min-w-0 truncate text-foreground">{label}</span>
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-76 popover-max-w space-y-2 p-3">
        <EffortPickerFields
          idPrefix={idPrefix}
          effort={effort}
          freeEffort={freeEffort}
          levels={levels}
          onEffortChange={onEffortChange}
          onFreeEffortChange={onFreeEffortChange}
          onApplied={() => onOpenChange(false)}
        />
      </PopoverContent>
    </Popover>
  );
}
