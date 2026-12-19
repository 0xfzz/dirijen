import type { AdapterSummary, McpServerStatus, Model } from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  ChoiceChipGroup,
  Input,
  Label,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Select,
  SelectItem,
} from '@dirijen/web-sdk/ui';
import { CaretDown } from '@phosphor-icons/react';
import { HarnessGlyph, useHarnessMeta } from '../../lib/harness-meta.tsx';
import { displayModelName } from '../../lib/live-values.ts';
import { ModelSearchList, modelDisplayName } from '../controls/model-picker.tsx';

export interface AssistantModelPopoverProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly adapters: readonly AdapterSummary[];
  readonly adapterId: string;
  readonly onAdapterChange: (nextId: string) => void;
  readonly waitingForModels: boolean;
  readonly usesFreeModel: boolean;
  readonly model: string;
  readonly freeModel: string;
  readonly modelQuery: string;
  readonly modelChoices: readonly Model[];
  readonly onModelChange: (next: string) => void;
  readonly onFreeModelChange: (next: string) => void;
  readonly onModelQueryChange: (query: string) => void;
  readonly mcpServers?: readonly McpServerStatus[] | undefined;
  /** Optional DOM id prefix when multiple pickers coexist (e.g. gallery previews). */
  readonly idPrefix?: string | undefined;
}

/**
 * Compact bottom-right selector in the onboarding composer that combines
 * assistant/harness choice with model selection in a single clean popover.
 */
export function AssistantModelPopover({
  open,
  onOpenChange,
  adapters,
  adapterId,
  onAdapterChange,
  waitingForModels,
  usesFreeModel,
  model,
  freeModel,
  modelQuery,
  modelChoices,
  onModelChange,
  onFreeModelChange,
  onModelQueryChange,
  mcpServers = [],
  idPrefix = 'new-session',
}: AssistantModelPopoverProps) {
  const touchOrCompact = useTouchOrCompact();
  const activeAdapter = adapters.find((a) => a.id === adapterId);
  const harness = useHarnessMeta(adapterId);
  const adapterLabel = activeAdapter?.name ?? harness.label;
  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const modelLabel =
    chosenModel === ''
      ? null
      : displayModelName(usesFreeModel ? chosenModel : modelDisplayName(modelChoices, chosenModel));

  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        id={`${idPrefix}-assistant-model`}
        variant="ghost"
        size="xs"
        shape="pill"
        aria-label={
          modelLabel !== null
            ? `Assistant and model: ${adapterLabel}, ${modelLabel}`
            : `Assistant and model: ${adapterLabel}`
        }
        className="h-7 min-w-0 max-w-full flex-1 gap-1.5 px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-9 hover:text-foreground @[480px]/thread:max-w-64 @[480px]/thread:flex-none"
      >
        <HarnessGlyph adapterId={adapterId} size={13} className="shrink-0 text-muted-foreground/80" />
        <span className="min-w-0 truncate text-foreground">{adapterLabel}</span>
        {modelLabel !== null ? (
          <>
            <span aria-hidden="true" className="text-subtle-foreground">
              ·
            </span>
            <span className="min-w-0 truncate text-muted-foreground">{modelLabel}</span>
          </>
        ) : null}
        <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
      </PopoverTrigger>

      <PopoverContent side="top" align="start" className="w-88 popover-max-w space-y-3 p-3">
        <div className="space-y-1.5">
          <div className="text-ui-xs font-medium text-foreground">Assistant</div>
          {adapters.length <= 6 ? (
            <ChoiceChipGroup
              aria-label="Select harness"
              selectedId={adapterId}
              onSelect={onAdapterChange}
              showCheckWhenSelected
              density="compact"
              items={adapters.map((candidate) => ({
                id: candidate.id,
                label: candidate.name,
                badge: candidate.tier === 'T0' ? undefined : candidate.tier,
              }))}
            />
          ) : (
            <Select
              id="new-session-adapter"
              aria-label="Assistant"
              searchable
              searchPlaceholder="Search assistants…"
              value={adapterId}
              onValueChange={onAdapterChange}
            >
              {adapters.map((candidate) => (
                <SelectItem key={candidate.id} value={candidate.id}>
                  {candidate.name}
                </SelectItem>
              ))}
            </Select>
          )}
        </div>

        <div className="space-y-1.5 border-t border-border pt-2.5">
          <Label htmlFor="new-session-model-input" className="text-ui-xs font-medium text-foreground">
            Model
          </Label>
          {waitingForModels ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled
              className="w-full justify-start text-ui-xs font-normal text-muted-foreground"
            >
              Loading models…
            </Button>
          ) : usesFreeModel ? (
            <div className="flex items-center gap-1.5">
              <Input
                id="new-session-model-input"
                value={freeModel}
                onChange={(event) => onFreeModelChange(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    onOpenChange(false);
                  }
                }}
                placeholder="Harness default"
                spellCheck={false}
                autoComplete="off"
                className="h-8 text-ui-xs touch-or-compact:text-ui-xl"
              />
              {freeModel.trim() !== '' ? (
                <Button type="button" variant="ghost" size="xs" onClick={() => onFreeModelChange('')}>
                  Reset
                </Button>
              ) : null}
            </div>
          ) : (
            <ModelSearchList
              models={modelChoices}
              value={model === '' ? null : model}
              query={modelQuery}
              onQueryChange={onModelQueryChange}
              onSelect={(selected) => {
                onModelChange(selected ?? '');
                onModelQueryChange('');
                onOpenChange(false);
              }}
              allowDirectCustom
              autoFocusSearch={!touchOrCompact}
              maxListClassName="max-h-48"
            />
          )}
        </div>

        <div data-ui="new-session-mcp-summary" className="space-y-1.5 border-t border-border pt-2.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-ui-xs font-medium text-foreground">MCP servers</span>
            <Badge variant="secondary" size="sm" className="font-mono">
              {mcpServers.length}
            </Badge>
          </div>
          {mcpServers.length === 0 ? (
            <p className="text-ui-2xs text-muted-foreground">No MCP servers configured for this harness.</p>
          ) : (
            <ul className="max-h-28 space-y-1 overflow-y-auto">
              {mcpServers.map((server) => (
                <li key={server.name} className="flex items-center justify-between gap-2 text-ui-2xs">
                  <span className="truncate font-mono text-foreground">{server.name}</span>
                  <span className="shrink-0 text-muted-foreground">
                    {server.scope ?? server.transport ?? server.status}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
