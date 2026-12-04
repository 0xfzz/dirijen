import { CaretDown } from '@phosphor-icons/react';
import { Field } from '@/components/field.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Input } from '@/components/ui/input.tsx';
import { Select, SelectItem } from '@/components/ui/select.tsx';
import { cn } from '@/lib/utils.ts';
import type { AdapterInfo, Model } from '../../../shared/api.ts';
import { ModelSearchList, modelDisplayName } from '../controls/model-picker.tsx';

type PermissionMode = AdapterInfo['permissions']['modes'][number];

interface ModelModeSelectorsProps {
  readonly waitingForModels: boolean;
  readonly usesFreeModel: boolean;
  readonly usesFreeMode: boolean;
  readonly model: string;
  readonly freeModel: string;
  readonly modelPickerOpen: boolean;
  readonly modelQuery: string;
  readonly modelChoices: readonly Model[];
  readonly mode: string;
  readonly freeMode: string;
  readonly modes: readonly PermissionMode[];
  readonly onModelChange: (next: string) => void;
  readonly onFreeModelChange: (next: string) => void;
  readonly onModelPickerOpenChange: (open: boolean) => void;
  readonly onModelQueryChange: (query: string) => void;
  readonly onModeChange: (next: string) => void;
  readonly onFreeModeChange: (next: string) => void;
}

export function ModelModeSelectors({
  waitingForModels,
  usesFreeModel,
  usesFreeMode,
  model,
  freeModel,
  modelPickerOpen,
  modelQuery,
  modelChoices,
  mode,
  freeMode,
  modes,
  onModelChange,
  onFreeModelChange,
  onModelPickerOpenChange,
  onModelQueryChange,
  onModeChange,
  onFreeModeChange,
}: ModelModeSelectorsProps) {
  return (
    <div className="grid grid-cols-1 gap-3 compact:grid-cols-2">
      <Field label="Model">
        {waitingForModels ? (
          <Button
            id="new-session-model"
            type="button"
            variant="outline"
            disabled
            className="w-full justify-between px-3 text-left font-normal text-muted-foreground"
          >
            <span className="truncate">Loading models…</span>
          </Button>
        ) : usesFreeModel ? (
          <Input
            id="new-session-model"
            value={freeModel}
            onChange={(event) => onFreeModelChange(event.target.value)}
            placeholder="Harness default"
            spellCheck={false}
            autoComplete="off"
          />
        ) : (
          <div className="space-y-1.5">
            <Button
              id="new-session-model"
              type="button"
              variant="outline"
              aria-expanded={modelPickerOpen}
              onClick={() => onModelPickerOpenChange(!modelPickerOpen)}
              className="w-full justify-between gap-2 px-3 text-left font-normal hover:border-foreground/30"
            >
              <span className={cn('min-w-0 flex-1 truncate', model === '' ? 'text-muted-foreground' : '')}>
                {model === '' ? 'Harness default' : modelDisplayName(modelChoices, model)}
              </span>
              <CaretDown
                size={13}
                className={cn(
                  'shrink-0 text-muted-foreground transition-transform',
                  modelPickerOpen ? 'rotate-180' : '',
                )}
                aria-hidden="true"
              />
            </Button>
            {modelPickerOpen ? (
              <div className="rounded-md border border-border bg-card p-2 shadow-sm">
                <ModelSearchList
                  models={modelChoices}
                  value={model === '' ? null : model}
                  query={modelQuery}
                  onQueryChange={onModelQueryChange}
                  onSelect={(selected) => {
                    onModelChange(selected ?? '');
                    onModelPickerOpenChange(false);
                    onModelQueryChange('');
                  }}
                  allowDirectCustom
                  autoFocusSearch
                  maxListClassName="max-h-44"
                />
              </div>
            ) : null}
          </div>
        )}
      </Field>

      <Field label="Permission mode">
        {usesFreeMode ? (
          <Input
            id="new-session-mode"
            value={freeMode}
            onChange={(event) => onFreeModeChange(event.target.value)}
            placeholder="Harness default"
            spellCheck={false}
            autoComplete="off"
          />
        ) : (
          <Select id="new-session-mode" value={mode} onValueChange={onModeChange}>
            <SelectItem value="">Harness default</SelectItem>
            {modes.map((choice) => (
              <SelectItem key={choice.id} value={choice.id} title={choice.detail ?? undefined}>
                {choice.name}
              </SelectItem>
            ))}
          </Select>
        )}
      </Field>
    </div>
  );
}
