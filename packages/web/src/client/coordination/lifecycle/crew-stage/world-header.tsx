import type { CrewWorldSpec } from '@dirijen/web-sdk/client';
import { Button, cn, Slot } from '@dirijen/web-sdk/ui';
import { ArrowsIn, Palette, WarningCircle } from '@phosphor-icons/react';
import { CrewCustomizePopover, CrewHideButton, type CrewMascotTarget } from '../crew-customizer.tsx';
import type { CrewSurfaceCommonProps } from '../crew-shared.ts';
import type { CrewModel } from '../model.ts';

export function CrewWorldHeader({
  model,
  world,
  needsIds,
  connected,
  mascotTargets,
  interactions,
  onOpenNeeds,
  onCycleScene,
  onMinimize,
}: {
  readonly model: CrewModel;
  readonly world: CrewWorldSpec;
  readonly needsIds: readonly string[];
  readonly connected: boolean;
  readonly mascotTargets: readonly CrewMascotTarget[];
  readonly interactions: CrewSurfaceCommonProps['interactions'];
  readonly onOpenNeeds: () => void;
  readonly onCycleScene: () => void;
  readonly onMinimize: () => void;
}) {
  const baseTitle = model.settled ? 'Done' : (model.runLabel ?? 'Active run');
  const title = `${baseTitle} · ${model.views.length} agent${model.views.length === 1 ? '' : 's'}`;

  return (
    <div className="relative z-10 flex flex-nowrap items-center justify-between gap-2 border-b border-border-subtle px-3 py-1.5">
      <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-hidden">
        <span className="min-w-0 truncate text-ui-xs font-semibold text-foreground">{title}</span>
        <Button
          type="button"
          variant="ghost"
          size="2xs"
          shape="pill"
          data-ui="crew-summary-pill"
          aria-label={
            needsIds.length > 0
              ? `Review ${needsIds.length} agent${needsIds.length === 1 ? '' : 's'} that need you`
              : 'Open Agents panel'
          }
          onClick={onOpenNeeds}
          className={cn(
            'max-w-32 min-w-0 shrink hover:bg-muted/40',
            model.summary.needsYou > 0
              ? 'border-warning-border bg-warning-soft text-warning'
              : model.settled
                ? 'border-positive-border bg-positive-soft text-positive'
                : 'border-info-border bg-info-soft text-info',
          )}
        >
          {model.summary.needsYou > 0 || !connected ? (
            <WarningCircle size={11} className="shrink-0" aria-hidden="true" />
          ) : null}
          <span className="min-w-0 truncate">{!connected ? 'Reconnecting…' : model.summary.label}</span>
        </Button>
        {model.phaseLabel !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="2xs"
            shape="pill"
            data-ui="crew-phase-pill"
            title={model.phaseLabel}
            onClick={() => interactions.onOpenAgentsPanel?.()}
            className="hidden max-w-44 shrink-0 border-border bg-muted/40 text-muted-foreground hover:bg-muted/60 @[520px]/thread:inline-flex"
          >
            <span className="min-w-0 truncate">{model.phaseLabel}</span>
          </Button>
        ) : null}
        {model.budgetCue !== null ? (
          <Button
            type="button"
            variant="ghost"
            size="2xs"
            shape="pill"
            data-ui="crew-budget-cue"
            title={model.budgetCue.label}
            onClick={() => interactions.onOpenAgentsPanel?.()}
            className={cn(
              'hidden max-w-36 shrink-0 border hover:bg-muted/50 @[520px]/thread:inline-flex',
              model.budgetCue.urgent
                ? 'border-warning-border bg-warning-soft text-warning'
                : 'border-border bg-muted/40 text-muted-foreground',
            )}
          >
            <span className="min-w-0 truncate">{model.budgetCue.label}</span>
          </Button>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-0.5">
        <Slot
          id="coordination.crew.world.actions"
          context={{ model, world, run: model.run, stateCount: model.stateCount }}
        />
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-ui="crew-scene-cycle"
          aria-label={`Change scene (current: ${world.shortLabel ?? world.label})`}
          title={`Scene: ${world.shortLabel ?? world.label}`}
          onClick={onCycleScene}
          className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
        >
          <Palette size={12} aria-hidden="true" />
        </Button>
        <CrewHideButton className="hidden @[520px]/thread:inline-flex" />
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-world-minimize"
          aria-label="Minimize agent stage"
          title="Minimize"
          onClick={onMinimize}
          className="h-7 gap-1 px-1.5 text-ui-xs"
        >
          <ArrowsIn size={12} aria-hidden="true" />
          <span className="hidden @[520px]/thread:inline">Minimize</span>
        </Button>
        <CrewCustomizePopover targets={mascotTargets} />
      </div>
    </div>
  );
}
