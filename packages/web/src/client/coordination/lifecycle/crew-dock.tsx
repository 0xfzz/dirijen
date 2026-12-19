/**
 * Surface A — the living agent dock and its collapsed 2×2 mosaic pill.
 */

import { Button, cn, Overridable, Slot } from '@dirijen/web-sdk/ui';
import { ArrowsIn, ArrowsOut, UsersThree, WarningCircle } from '@phosphor-icons/react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { CrewMosaic } from './crew-creature.tsx';
import { CrewCreatureControl, CrewOverflowControl } from './crew-creature-control.tsx';
import { CrewCustomizePopover, CrewHideButton, type CrewMascotTarget } from './crew-customizer.tsx';
import { crewRovingFocus, crewRovingKeyDown } from './crew-roving.ts';
import type { CrewSurfaceCommonProps } from './crew-shared.ts';
import type { CrewModel, CrewParticipantView } from './model.ts';
import { resolveCrewWorld, useCrewWorlds } from './worlds.ts';

export interface CrewDockProps extends CrewSurfaceCommonProps {
  readonly model: CrewModel;
  readonly visible: readonly CrewParticipantView[];
  readonly overflow: readonly CrewParticipantView[];
  readonly compact: boolean;
  readonly onExpand: () => void;
  readonly onCollapsePill?: (() => void) | undefined;
  readonly mascotTargets: readonly CrewMascotTarget[];
}

function summaryToneClass(model: CrewModel, connected: boolean): string {
  if (!connected) return 'border-border bg-muted/60 text-muted-foreground';
  if (model.summary.needsYou > 0) return 'border-warning-border bg-warning-soft text-warning';
  if (model.summary.working > 0) return 'border-info-border bg-info-soft text-info';
  if (model.summary.done > 0) return 'border-positive-border bg-positive-soft text-positive';
  return 'border-border bg-muted/50 text-muted-foreground';
}

function useHorizontalOverflow(ref: RefObject<HTMLDivElement | null>, contentKey: string): boolean {
  const [overflowing, setOverflowing] = useState(false);
  useEffect(() => {
    void contentKey;
    const element = ref.current;
    if (element === null) return;
    const update = (): void => {
      setOverflowing(element.scrollWidth > element.clientWidth + 1);
    };
    update();
    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(update);
      observer.observe(element);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', update);
    return () => window.removeEventListener('resize', update);
  }, [contentKey, ref]);
  return overflowing;
}

export function CrewDock({
  model,
  visible,
  overflow,
  compact,
  prefs,
  motion,
  connected,
  thanksId,
  selectedId,
  interactions,
  onExpand,
  onCollapsePill,
  mascotTargets,
}: CrewDockProps) {
  const worlds = useCrewWorlds();
  const world = resolveCrewWorld(prefs.world, worlds);
  const summaryLabel = !connected ? 'Reconnecting…' : model.summary.label;
  const stripRef = useRef<HTMLDivElement>(null);
  const stripOverflow = useHorizontalOverflow(stripRef, `${visible.length}:${overflow.length}`);
  const needsIds = model.views.filter((view) => view.state === 'needs-you').map((view) => view.id);
  const rovingIds = [...visible.map((view) => view.id), ...(overflow.length > 0 ? ['__overflow__'] : [])];
  const tabStopId = selectedId !== null && rovingIds.includes(selectedId) ? selectedId : rovingIds[0];

  const openNeeds = (): void => {
    if (needsIds.length > 0) {
      const currentIndex = selectedId !== null ? needsIds.indexOf(selectedId) : -1;
      const next = needsIds[(currentIndex + 1) % needsIds.length];
      if (next !== undefined) interactions.onSelect(next);
      return;
    }
    interactions.onOpenAgentsPanel?.();
  };

  const dock = (
    <div
      data-ui="crew-dock"
      data-world={world.id}
      data-motion={motion}
      data-connection={connected ? 'connected' : 'disconnected'}
      className={cn(
        'crew-dock crew-dock-peek relative flex w-full min-w-0 items-end gap-2 rounded-xl border border-border/70 bg-card/85 px-2.5 pt-2 pb-1.5 shadow-elev-2',
        prefs.position === 'float' && 'shadow-elev-3',
        world.className,
      )}
    >
      {world.renderBackdrop !== undefined ? (
        <div className="crew-dock-backdrop pointer-events-none absolute inset-0 overflow-hidden rounded-xl">
          {world.renderBackdrop({ worldId: world.id, motion, surface: 'dock' })}
        </div>
      ) : null}

      <div className="relative z-10 flex min-w-0 flex-1 items-end gap-2">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-anchor"
          aria-label={`Open Agents panel · ${model.views.length} agent${model.views.length === 1 ? '' : 's'}`}
          title={`Agents · ${model.views.length} agent${model.views.length === 1 ? '' : 's'}`}
          onClick={() => interactions.onOpenAgentsPanel?.()}
          className="mb-1 inline-flex h-auto min-h-0 shrink-0 items-center gap-1 rounded-full border border-border/70 bg-background/70 px-2 py-0.5 text-ui-2xs font-semibold text-foreground/80 hover:bg-muted/40"
        >
          <UsersThree size={11} aria-hidden="true" />
          <span className="hidden @[480px]/thread:inline">Agents</span>
          <span className="text-muted-foreground">{`· ${model.views.length}`}</span>
        </Button>

        <div
          ref={stripRef}
          role="toolbar"
          aria-label="Agents"
          data-ui="crew-creature-strip"
          data-overflow={stripOverflow ? 'true' : undefined}
          onKeyDown={crewRovingKeyDown}
          onFocusCapture={crewRovingFocus}
          className={cn(
            'crew-creature-strip crew-peeking-strip flex min-w-0 flex-1 items-end gap-0.5',
            compact ? 'crew-creature-strip-scroll' : 'flex-wrap',
          )}
        >
          {visible.map((view) => (
            <CrewCreatureControl
              key={view.id}
              view={view}
              peers={visible}
              compact={compact}
              selected={selectedId === view.id}
              motion={motion}
              labels={prefs.labels}
              roleFlair={prefs.roleFlair}
              dimmed={
                view.participant.state === 'completed' ||
                view.participant.state === 'failed' ||
                view.participant.state === 'cancelled'
              }
              thanks={thanksId === view.id}
              connected={connected}
              surface="dock"
              run={model.run}
              stateCount={model.stateCount}
              tabIndex={tabStopId === view.id ? 0 : -1}
              interactions={interactions}
            />
          ))}
          {overflow.length > 0 ? (
            <CrewOverflowControl
              views={overflow}
              compact={compact}
              motion={motion}
              connected={connected}
              run={model.run}
              stateCount={model.stateCount}
              tabIndex={tabStopId === '__overflow__' ? 0 : -1}
              interactions={interactions}
            />
          ) : null}
        </div>
      </div>

      <div className="relative z-10 flex shrink-0 items-center gap-0.5 self-start">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          data-ui="crew-summary-pill"
          aria-label={
            needsIds.length > 0
              ? `Review ${needsIds.length} agent${needsIds.length === 1 ? '' : 's'} that need you`
              : 'Open Agents panel'
          }
          onClick={openNeeds}
          className={cn(
            'inline-flex h-auto min-h-0 max-w-[8rem] min-w-0 items-center gap-1 rounded-full border px-2 py-0.5 text-ui-2xs font-medium hover:bg-muted/40',
            summaryToneClass(model, connected),
          )}
        >
          {model.summary.needsYou > 0 || !connected ? (
            <WarningCircle size={11} className="shrink-0" aria-hidden="true" />
          ) : null}
          <span className="min-w-0 truncate">{summaryLabel}</span>
        </Button>
        {model.budgetCue?.urgent ? (
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-ui="crew-budget-cue"
            title={model.budgetCue.label}
            onClick={() => interactions.onOpenAgentsPanel?.()}
            className="hidden h-auto min-h-0 max-w-[7rem] items-center truncate rounded-full border border-warning/35 bg-warning/10 px-1.5 py-0.5 text-ui-2xs font-medium text-warning-foreground hover:bg-warning/15 @[480px]/thread:inline-flex"
          >
            <span className="truncate">{model.budgetCue.label}</span>
          </Button>
        ) : null}
        <Slot
          id="coordination.crew.dock.actions"
          context={{ model, run: model.run, stateCount: model.stateCount }}
        />
        {onCollapsePill !== undefined ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            data-ui="crew-dock-collapse"
            aria-label="Collapse agents to pill"
            title="Collapse to pill"
            onClick={onCollapsePill}
            className="shrink-0"
          >
            <ArrowsIn size={14} aria-hidden="true" />
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          data-ui="crew-dock-expand"
          aria-label="Expand agent stage"
          title="Expand stage"
          onClick={onExpand}
          className="shrink-0"
        >
          <ArrowsOut size={14} aria-hidden="true" />
        </Button>
        <CrewHideButton className="hidden @[480px]/thread:inline-flex" />
        <CrewCustomizePopover targets={mascotTargets} />
      </div>
    </div>
  );

  return (
    <Overridable
      id="coordination.crew.dock"
      props={{ model, motion, compact, run: model.run, stateCount: model.stateCount }}
      fallback={() => dock}
    />
  );
}

export interface CrewPillProps extends CrewSurfaceCommonProps {
  readonly model: CrewModel;
  readonly views: readonly CrewParticipantView[];
  readonly compact: boolean;
  readonly onExpand: () => void;
  readonly mascotTargets?: readonly CrewMascotTarget[] | undefined;
}

export function CrewPill({
  model,
  views,
  compact,
  prefs,
  motion,
  connected,
  onExpand,
  mascotTargets = [],
}: CrewPillProps) {
  const worlds = useCrewWorlds();
  const world = resolveCrewWorld(prefs.world, worlds);
  const needsYou = connected && model.summary.needsYou > 0;
  const label = !connected ? 'Reconnecting…' : model.summary.pillLabel;
  const pill = (
    <div
      data-ui="crew-pill"
      data-world={world.id}
      data-needs-you={needsYou ? 'true' : undefined}
      data-motion={motion}
      data-connection={connected ? 'connected' : 'disconnected'}
      className={cn('crew-pill inline-flex max-w-full items-center gap-1', world.className)}
    >
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-ui="crew-pill-trigger"
        aria-label={`Expand agents: ${label}`}
        title={`Agents · ${model.views.length} agent${model.views.length === 1 ? '' : 's'}`}
        onClick={onExpand}
        className={cn(
          'crew-pill-trigger h-auto min-h-9 gap-2 rounded-full border-border/70 bg-card/90 px-2.5 py-1 text-ui-xs shadow-elev-2 hover:bg-card',
          needsYou && 'crew-pill-needs border-warning-border bg-warning-soft/70 text-warning',
          compact && 'min-h-10',
        )}
      >
        <CrewMosaic views={views} size={compact ? 26 : 30} motion={motion} />
        <span data-ui="crew-summary-pill" className="truncate font-medium">
          {label}
        </span>
        <ArrowsOut size={12} aria-hidden="true" className="shrink-0 opacity-70" />
      </Button>
      <CrewHideButton className="hidden @[480px]/thread:inline-flex" />
      <CrewCustomizePopover targets={mascotTargets} />
    </div>
  );

  return (
    <Overridable
      id="coordination.crew.pill"
      props={{ model, motion, compact, run: model.run, stateCount: model.stateCount }}
      fallback={() => pill}
    />
  );
}
