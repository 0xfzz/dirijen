import type { AdapterSummary, McpServerStatus, Model } from '@dirijen/web-sdk';
import { useTouchOrCompact } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import {
  Badge,
  Button,
  defineSurface,
  Input,
  Label,
  OptionListItem,
  Popover,
  PopoverContent,
  PopoverTrigger,
  Sheet,
} from '@dirijen/web-sdk/ui';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { CaretDown, Check, Plugs } from '@phosphor-icons/react';
import type { ReactNode } from 'react';
import { useState } from 'react';
import { SheetMenu, type SheetMenuPage, sheetMenuSize } from '../../components/sheet-menu.tsx';
import { shortHarnessName } from '../../lib/adapter-meta-registry.ts';
import { HarnessGlyph, useHarnessMeta } from '../../lib/harness-meta.tsx';
import { modelLabel } from '../../lib/live-values.ts';
import { ModelSearchList } from '../controls/model-picker.tsx';

/** Thinking-level section of the compact Model & thinking sheet (16.8/16.9). */
export interface AssistantModelEffort {
  readonly supportsEffort: boolean;
  readonly loading: boolean;
  readonly picker: ReactNode;
  /** The same chooser for a sheet page that already names it. */
  readonly pagedPicker?: ReactNode;
  /** Short effort name for the phone chip, e.g. "High". */
  readonly label?: string | undefined;
}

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
  readonly effort?: AssistantModelEffort | undefined;
  /** Optional DOM id prefix when multiple pickers coexist (e.g. gallery previews). */
  readonly idPrefix?: string | undefined;
}

export const AssistantModelPopover = defineSurface('onboarding.modelPopover', AssistantModelPopoverView);

/**
 * Compact selector in the onboarding composer that pairs harness selection
 * (with per-harness icons) alongside searchable model selection and a quiet
 * expandable MCP servers footer.
 */
function AssistantModelPopoverView(props: AssistantModelPopoverProps) {
  const { open, onOpenChange, adapters, adapterId, model, freeModel, usesFreeModel, modelChoices, effort } =
    props;
  const { mcpServers = [], idPrefix = 'new-session' } = props;
  const touchOrCompact = useTouchOrCompact();
  // The open page of the touch sheet; `null` is its menu.
  const [page, setPage] = useState<string | null>(null);
  const activeAdapter = adapters.find((a) => a.id === adapterId);
  const harness = useHarnessMeta(adapterId);
  const adapterLabel = shortHarnessName(activeAdapter?.name ?? harness.label);
  const chosenModel = usesFreeModel ? freeModel.trim() : model;
  const chosenLabel = chosenModel === '' ? null : modelLabel(modelChoices, chosenModel);
  const modelLabelForEffort = chosenLabel;

  const triggerProps = {
    id: `${idPrefix}-assistant-model`,
    variant: 'ghost' as const,
    size: 'xs' as const,
    shape: 'pill' as const,
    'aria-label':
      chosenLabel !== null
        ? `Assistant and model: ${adapterLabel}, ${chosenLabel}`
        : `Assistant and model: ${adapterLabel}`,
    // The same quiet label beside Send at every width, as in the live composer.
    className:
      'ml-auto h-7 min-w-0 max-w-full shrink gap-1.5 px-2 text-ui-xs font-medium text-muted-foreground touch-or-compact:h-11 touch-or-compact:text-ui-sm touch-hit-area hover:text-foreground @[480px]/thread:max-w-64',
  };
  const triggerContent = touchOrCompact ? (
    <AssistantModelChipContent
      adapterLabel={adapterLabel}
      modelLabel={chosenLabel ?? 'Default'}
      effortLabel={effort?.label}
    />
  ) : (
    <AssistantModelTriggerContent
      adapterId={adapterId}
      adapterLabel={adapterLabel}
      modelLabel={chosenLabel}
    />
  );

  if (touchOrCompact) {
    // The sheet's pages name their section, so the sections drop their own labels.
    const pages: readonly SheetMenuPage[] = [
      {
        id: 'model',
        label: 'Model',
        value: chosenLabel ?? 'Default',
        fill: true,
        content: <ModelSection {...props} touchOrCompact paged />,
      },
      ...(effort === undefined
        ? []
        : [
            {
              id: 'thinking',
              label: 'Thinking',
              value: effort.label ?? 'Default',
              content: <EffortPage effort={effort} label={modelLabelForEffort ?? adapterLabel} />,
            },
          ]),
      {
        id: 'assistant',
        label: 'Assistant',
        value: adapterLabel,
        icon: <HarnessGlyph adapterId={adapterId} size={15} className="shrink-0" />,
        content: (
          <AssistantRows
            adapters={adapters}
            adapterId={adapterId}
            onAdapterChange={(next) => {
              props.onAdapterChange(next);
              setPage(null);
            }}
          />
        ),
      },
      {
        id: 'mcp',
        label: 'MCP servers',
        value: String(mcpServers.length),
        content: (
          <div className="px-2.5">
            <McpList mcpServers={mcpServers} />
          </div>
        ),
      },
    ];
    return (
      <>
        <Button
          type="button"
          onClick={() => {
            setPage(null);
            onOpenChange(true);
          }}
          {...triggerProps}
        >
          {triggerContent}
        </Button>
        <Sheet
          open={open}
          onOpenChange={onOpenChange}
          side="bottom"
          size={sheetMenuSize(pages, page)}
          aria-label="Assistant and model"
        >
          <SheetMenu
            title="Model & thinking"
            closeLabel="Close model sheet"
            onClose={() => onOpenChange(false)}
            pages={pages}
            openId={page}
            onOpenPage={setPage}
          />
        </Sheet>
      </>
    );
  }

  // Desktop master-detail popover: harnesses with icons on the left, searchable models on the right, collapsible MCP footer.
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger {...triggerProps}>{triggerContent}</PopoverTrigger>
      <PopoverContent side="top" align="end" className="w-136 popover-max-w overflow-hidden p-0">
        <div className="flex min-w-0 flex-col sm:flex-row">
          <div className="flex shrink-0 flex-col border-b border-border-subtle bg-surface-subtle p-2 sm:w-48 sm:border-r sm:border-b-0">
            <div className="px-2 pb-1.5 text-ui-xs font-medium text-muted-foreground">Assistant</div>
            <div className="flex max-h-40 flex-col gap-0.5 overflow-y-auto overscroll-contain sm:max-h-72">
              <AssistantRows
                adapters={adapters}
                adapterId={adapterId}
                onAdapterChange={props.onAdapterChange}
                compact
              />
            </div>
          </div>

          <div className="flex min-w-0 flex-1 flex-col p-2.5">
            <ModelSection {...props} touchOrCompact={false} adapterLabel={adapterLabel} />
          </div>
        </div>

        <McpFooter mcpServers={mcpServers} />
      </PopoverContent>
    </Popover>
  );
}

/** Phone composer chip: "Harness · Model · Effort", matching the desktop trigger. */
function AssistantModelChipContent({
  adapterLabel,
  modelLabel,
  effortLabel,
}: {
  readonly adapterLabel: string;
  readonly modelLabel: string;
  readonly effortLabel: string | undefined;
}) {
  return (
    <>
      <span className="min-w-0 shrink-0 truncate text-foreground">{adapterLabel}</span>
      <span aria-hidden="true" className="text-subtle-foreground">
        ·
      </span>
      <span className="min-w-0 truncate text-foreground">{modelLabel}</span>
      {effortLabel ? (
        <>
          <span aria-hidden="true" className="text-subtle-foreground">
            ·
          </span>
          <span className="min-w-0 shrink-0 truncate text-muted-foreground">{effortLabel}</span>
        </>
      ) : null}
      <CaretDown size={11} className="shrink-0 opacity-70" aria-hidden="true" />
    </>
  );
}

function AssistantModelTriggerContent({
  adapterId,
  adapterLabel,
  modelLabel,
}: {
  readonly adapterId: string;
  readonly adapterLabel: string;
  readonly modelLabel: string | null;
}) {
  return (
    <>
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
    </>
  );
}

/** One row per assistant with its real harness mark, optional tier label, and active checkmark. */
function AssistantRows({
  adapters,
  adapterId,
  onAdapterChange,
  compact = false,
}: {
  readonly adapters: readonly AdapterSummary[];
  readonly adapterId: string;
  readonly onAdapterChange: (nextId: string) => void;
  readonly compact?: boolean | undefined;
}) {
  return (
    <div role="radiogroup" aria-label="Select harness" className="flex flex-col gap-0.5">
      {adapters.map((candidate) => {
        const selected = candidate.id === adapterId;
        const showTier = candidate.tier !== 'T0';
        return (
          <OptionListItem
            key={candidate.id}
            role="radio"
            icon={<HarnessGlyph adapterId={candidate.id} size={compact ? 15 : 16} />}
            label={candidate.name}
            selected={selected}
            onClick={() => onAdapterChange(candidate.id)}
            className={compact ? 'min-h-8 px-2 py-1.5 text-ui-xs' : undefined}
            trailing={
              showTier ? (
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <Badge variant="outline" size="sm" mono>
                    {candidate.tier}
                  </Badge>
                  {selected ? <Check size={13} className="shrink-0 text-primary" aria-hidden="true" /> : null}
                </span>
              ) : undefined
            }
          />
        );
      })}
    </div>
  );
}

function EffortPage({ effort, label }: { readonly effort: AssistantModelEffort; readonly label: string }) {
  if (effort.supportsEffort && !effort.loading) return <>{effort.pagedPicker ?? effort.picker}</>;
  return (
    <div className="px-2.5">
      <EffortSection effort={effort} label={label} />
    </div>
  );
}

function ModelSection(
  props: AssistantModelPopoverProps & {
    readonly touchOrCompact: boolean;
    readonly adapterLabel?: string | undefined;
    /** On its own sheet page: no label, and the list fills the page. */
    readonly paged?: boolean;
  },
) {
  const {
    adapterId,
    adapterLabel,
    waitingForModels,
    usesFreeModel,
    model,
    freeModel,
    modelChoices,
    modelQuery,
    onModelChange,
    onFreeModelChange,
    onModelQueryChange,
    onOpenChange,
    touchOrCompact,
    paged = false,
  } = props;
  return (
    <div className={paged ? 'flex min-h-0 flex-1 flex-col gap-1.5' : 'space-y-1.5'}>
      {paged ? null : (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <Label htmlFor="new-session-model-input" size="sm" className="font-medium text-muted-foreground">
            Model
          </Label>
          {adapterLabel === undefined ? null : (
            <span className="inline-flex min-w-0 items-center gap-1.5 text-ui-xs text-muted-foreground">
              <HarnessGlyph adapterId={adapterId} size={12} />
              <span className="truncate">{adapterLabel}</span>
            </span>
          )}
        </div>
      )}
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
            aria-label="Model"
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
            size="sm"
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
          maxListClassName="max-h-60"
          fill={paged}
        />
      )}
    </div>
  );
}

/** Compact desktop footer: previews connected MCP servers inline and expands on click without clipping models. */
function McpFooter({ mcpServers }: { readonly mcpServers: readonly McpServerStatus[] }) {
  const [expanded, setExpanded] = useState(false);

  if (mcpServers.length === 0) {
    return (
      <div
        data-ui="new-session-mcp-summary"
        className="flex items-center gap-2 border-t border-border-subtle bg-surface-subtle px-3 py-2 text-ui-xs text-muted-foreground"
      >
        <Plugs size={13} className="shrink-0 text-subtle-foreground" aria-hidden="true" />
        <span>No MCP servers configured for this harness</span>
      </div>
    );
  }

  const previewNames = mcpServers
    .slice(0, 3)
    .map((server) => server.name)
    .join(', ');
  const overflowCount = mcpServers.length > 3 ? mcpServers.length - 3 : 0;

  return (
    <div
      data-ui="new-session-mcp-summary"
      className="border-t border-border-subtle bg-surface-subtle px-3 py-2"
    >
      <Button
        type="button"
        variant="ghost"
        size="xs"
        aria-expanded={expanded}
        onClick={() => setExpanded((prev) => !prev)}
        className="h-auto w-full justify-between gap-2 px-0 py-0.5 text-left font-normal hover:bg-transparent"
      >
        <span className="inline-flex shrink-0 items-center gap-1.5 text-ui-xs font-medium text-foreground">
          <Plugs size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
          <span>MCP servers</span>
          <Badge variant="secondary" size="sm" mono>
            {mcpServers.length}
          </Badge>
        </span>
        {expanded ? null : (
          <span className="min-w-0 flex-1 truncate text-right type-identifier text-muted-foreground">
            {overflowCount > 0 ? `${previewNames} +${overflowCount}` : previewNames}
          </span>
        )}
        <CaretDown
          size={12}
          className={cn('shrink-0 text-muted-foreground transition-transform', expanded && 'rotate-180')}
          aria-hidden="true"
        />
      </Button>

      {expanded ? (
        <div className="mt-2 border-t border-border-subtle pt-2">
          <McpList mcpServers={mcpServers} />
        </div>
      ) : null}
    </div>
  );
}

function McpList({ mcpServers }: { readonly mcpServers: readonly McpServerStatus[] }) {
  if (mcpServers.length === 0) {
    return <p className="type-caption text-muted-foreground">No MCP servers configured for this harness.</p>;
  }
  return (
    <ul className="max-h-32 space-y-1.5 overflow-y-auto overscroll-contain">
      {mcpServers.map((server) => (
        <li key={server.name} className="flex items-center justify-between gap-2 text-ui-xs">
          <span className="truncate type-identifier text-foreground">{server.name}</span>
          <span className="shrink-0 text-muted-foreground">
            {server.scope ?? server.transport ?? server.status}
          </span>
        </li>
      ))}
    </ul>
  );
}

function EffortSection({ effort, label }: { readonly effort: AssistantModelEffort; readonly label: string }) {
  return (
    <div data-ui="new-session-effort-section" className="space-y-1.5">
      <Label size="sm" className="font-normal text-foreground">{`Effort · ${label}`}</Label>
      {effort.loading ? (
        <div className="rounded-xl border border-border bg-card px-3 py-3 text-ui-xs text-muted-foreground">
          Reading model capabilities…
        </div>
      ) : effort.supportsEffort ? (
        effort.picker
      ) : (
        <div className="space-y-1 rounded-xl border border-border bg-muted px-3 py-3">
          <p className="type-caption text-foreground">{`This harness reports no effort control for ${label}.`}</p>
          <p className="type-caption text-muted-foreground">
            The previous draft value is retained for when a compatible model is selected.
          </p>
        </div>
      )}
    </div>
  );
}
