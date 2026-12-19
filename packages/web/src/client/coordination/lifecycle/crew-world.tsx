/**
 * Surface B — expanded interactive agent stage: spatial coordinator/agent
 * choreography, glowing handoff arcs, micro-bubbles, and scene skins.
 */

import type { CrewStageParticipantSummary } from '@dirijen/web-sdk/client';
import { type AgentAvatarLook, Button, cn, Overridable, Slot, SvgCanvas } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { ArrowsIn, Palette, WarningCircle } from '@phosphor-icons/react';
import { type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { useParticipantHover } from '../../lib/participant-hover-store.ts';
import { CrewCreatureControl, CrewOverflowControl } from './crew-creature-control.tsx';
import { CrewCustomizePopover, CrewHideButton, type CrewMascotTarget } from './crew-customizer.tsx';
import { crewRovingFocus, crewRovingKeyDown } from './crew-roving.ts';
import type { CrewSurfaceCommonProps } from './crew-shared.ts';
import type { CrewHandoffArc, CrewModel, CrewParticipantView } from './model.ts';
import { patchCrewPreferences } from './preferences.ts';
import { resolveCrewWorld, useCrewWorlds } from './worlds.ts';

export interface CrewWorldProps extends CrewSurfaceCommonProps {
  readonly model: CrewModel;
  readonly visible: readonly CrewParticipantView[];
  readonly overflow: readonly CrewParticipantView[];
  readonly onMinimize: () => void;
  readonly inSheet?: boolean | undefined;
  readonly narrow?: boolean | undefined;
  readonly mascotTargets: readonly CrewMascotTarget[];
}

interface StagePosition {
  readonly x: number;
  readonly y: number;
}

interface StageSize {
  readonly width: number;
  readonly height: number;
}

function useStageSize(ref: RefObject<HTMLDivElement | null>): StageSize {
  const [size, setSize] = useState<StageSize>({ width: 480, height: 200 });
  useEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const update = (): void => {
      const rect = element.getBoundingClientRect();
      const width = Math.round(rect.width);
      const height = Math.round(rect.height);
      if (width <= 0 || height <= 0) return;
      setSize((previous) =>
        previous.width === width && previous.height === height ? previous : { width, height },
      );
    };
    update();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update);
      return () => window.removeEventListener('resize', update);
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

function layoutStagePositions(
  views: readonly CrewParticipantView[],
  preset: 'studio' | 'orbit' | 'campfire',
): Map<string, StagePosition> {
  const positions = new Map<string, StagePosition>();
  if (views.length === 0) return positions;
  const coordinator = views.find((view) => view.isCoordinator) ?? views[0];
  if (coordinator === undefined) return positions;
  const workers = views.filter((view) => view.id !== coordinator.id);

  if (preset === 'campfire') {
    positions.set(coordinator.id, { x: 50, y: 68 });
    const settled = workers.filter(
      (view) =>
        view.state === 'completed' ||
        view.state === 'failed' ||
        view.participant.state === 'completed' ||
        view.participant.state === 'failed' ||
        view.participant.state === 'cancelled',
    );
    const active = workers.filter((view) => !settled.includes(view));
    active.forEach((view, index) => {
      if (active.length === 1) {
        positions.set(view.id, { x: 50, y: 34 });
        return;
      }
      const ratio = index / (active.length - 1);
      const angle = (-68 + ratio * 136) * (Math.PI / 180);
      positions.set(view.id, {
        x: 50 + Math.sin(angle) * 42,
        y: 58 - Math.cos(angle) * 26,
      });
    });
    settled.forEach((view, index) => {
      const ratio = settled.length === 1 ? 0.5 : index / (settled.length - 1);
      positions.set(view.id, { x: 14 + ratio * 72, y: 26 + (index % 2 === 0 ? 0 : 5) });
    });
    return positions;
  }

  if (preset === 'orbit') {
    positions.set(coordinator.id, { x: 12, y: 60 });
    workers.forEach((view, index) => {
      const ratio = workers.length === 1 ? 0.55 : index / (workers.length - 1);
      const x = 28 + ratio * 60;
      const y = 58 - Math.sin(ratio * Math.PI) * 24 + (index % 2 === 0 ? -3 : 3);
      positions.set(view.id, { x, y: Math.max(22, Math.min(76, y)) });
    });
    return positions;
  }

  positions.set(coordinator.id, { x: 14, y: 54 });
  workers.forEach((view, index) => {
    if (workers.length === 1) {
      positions.set(view.id, { x: 58, y: 50 });
      return;
    }
    const ratio = index / (workers.length - 1);
    const x = 34 + ratio * 52;
    const y = 50 + (index % 2 === 0 ? 13 : -13) + (index >= 3 ? (index % 2 === 0 ? 4 : -4) : 0);
    positions.set(view.id, { x, y });
  });
  return positions;
}

function pointFor(position: StagePosition, size: StageSize): { x: number; y: number } {
  return {
    x: (position.x / 100) * size.width,
    y: (position.y / 100) * size.height,
  };
}

function arcGeometry(
  from: StagePosition,
  to: StagePosition,
  size: StageSize,
): {
  readonly d: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly labelX: number;
  readonly labelY: number;
} {
  const start = pointFor(from, size);
  const end = pointFor(to, size);
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const distance = Math.hypot(dx, dy) || 1;
  const lift = Math.min(46, Math.max(18, distance * 0.22));
  const cx = (start.x + end.x) / 2;
  const cy = Math.max(12, (start.y + end.y) / 2 - lift);
  return {
    d: `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`,
    fromX: start.x,
    fromY: start.y,
    toX: end.x,
    toY: end.y,
    labelX: start.x * 0.25 + cx * 0.5 + end.x * 0.25,
    labelY: Math.max(14, start.y * 0.25 + cy * 0.5 + end.y * 0.25),
  };
}

function directionLook(from: StagePosition, to: StagePosition): AgentAvatarLook {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return {
    x: Math.max(-1, Math.min(1, dx / 36)),
    y: Math.max(-1, Math.min(1, dy / 24)),
  };
}

function stageSubtitle(view: CrewParticipantView): string {
  if (view.state === 'completed') return 'Done';
  if (view.state === 'failed') return view.stateLabel;
  return `${view.stateLabel} · ${view.elapsedLabel}`;
}

function CrewArcPath({
  arc,
  from,
  to,
  size,
  style,
  motion,
  hovered,
  dimmed,
  onHover,
}: {
  readonly arc: CrewHandoffArc;
  readonly from: StagePosition;
  readonly to: StagePosition;
  readonly size: StageSize;
  readonly style: string;
  readonly motion: CrewSurfaceCommonProps['motion'];
  readonly hovered: boolean;
  readonly dimmed: boolean;
  readonly onHover: (arcId: string | null) => void;
}) {
  const geometry = arcGeometry(from, to, size);
  return (
    <g
      data-ui="crew-arc"
      data-arc-kind={arc.kind}
      data-arc-style={style}
      data-arc-hovered={hovered ? 'true' : undefined}
      data-focus-dimmed={dimmed ? 'true' : undefined}
      data-direction={`${arc.fromId}->${arc.toId}`}
      className={cn('crew-arc-svg', arc.kind === 'report' && 'crew-arc-report')}
    >
      <path className="crew-arc-line-svg" d={geometry.d} fill="none" vectorEffect="non-scaling-stroke" />
      {motion !== 'still' ? (
        <circle className="crew-arc-spark-svg" r="3">
          <animateMotion
            dur={motion === 'calm' ? '2200ms' : '1200ms'}
            repeatCount="indefinite"
            path={geometry.d}
          />
        </circle>
      ) : null}
      <path
        className="crew-arc-hit"
        d={geometry.d}
        fill="none"
        stroke="transparent"
        strokeWidth={14}
        vectorEffect="non-scaling-stroke"
        onPointerEnter={() => onHover(arc.id)}
        onPointerLeave={() => onHover(null)}
      />
    </g>
  );
}

export function CrewWorld({
  model,
  visible,
  overflow,
  prefs,
  motion,
  now,
  connected,
  thanksId,
  selectedId,
  interactions,
  onMinimize,
  inSheet = false,
  narrow = false,
  mascotTargets,
}: CrewWorldProps) {
  const worlds = useCrewWorlds();
  const world = resolveCrewWorld(prefs.world, worlds);
  const hovered = useParticipantHover();
  const [hoveredArcId, setHoveredArcId] = useState<string | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const stageSize = useStageSize(stageRef);

  const stageViews = visible;
  const arcs: readonly CrewHandoffArc[] = model.arcs;
  const layoutPreset = world.layoutPreset ?? 'studio';
  const stageSummaries = useMemo<readonly CrewStageParticipantSummary[]>(
    () =>
      stageViews.map((view) => ({
        id: view.id,
        name: view.name,
        role: view.role,
        kind: view.isCoordinator ? 'coordinator' : view.participant.parentId === null ? 'peer' : 'subagent',
        state: view.participant.state,
        parentId: view.participant.parentId,
        depth: view.participant.depth,
        hasWorkspace: view.participant.workspace !== null,
      })),
    [stageViews],
  );
  const defaultPositions = useMemo(
    () => layoutStagePositions(stageViews, layoutPreset),
    [layoutPreset, stageViews],
  );
  const positions = useMemo(() => {
    let next = defaultPositions;
    if (world.layout !== undefined) {
      const resolved = world.layout({
        worldId: world.id,
        participants: stageSummaries,
        run: model.run,
      });
      next = new Map<string, StagePosition>(defaultPositions);
      for (const view of stageViews) {
        const coords = resolved[view.id];
        if (coords === undefined) continue;
        next.set(view.id, { x: coords.x, y: coords.y });
      }
    }
    const narrowBounds = narrow || stageSize.width < 420;
    const minX = narrowBounds ? 18 : 12;
    const maxX = narrowBounds ? 82 : 88;
    const anyBubble = !narrow || selectedId !== null || hovered !== null || thanksId !== null;
    const minY = anyBubble ? 26 : 22;
    const maxY = 82;
    const clamped = new Map<string, StagePosition>();
    for (const [id, pos] of next) {
      clamped.set(id, {
        x: Math.max(minX, Math.min(maxX, pos.x)),
        y: Math.max(minY, Math.min(maxY, pos.y)),
      });
    }
    return clamped;
  }, [
    defaultPositions,
    model.run,
    narrow,
    hovered,
    selectedId,
    stageSize.width,
    stageSummaries,
    stageViews,
    thanksId,
    world,
  ]);
  const positionRecord = useMemo(() => {
    const map: Record<string, StagePosition> = {};
    for (const [id, pos] of positions) map[id] = pos;
    return map;
  }, [positions]);
  const activeArcIds = new Set(arcs.flatMap((arc) => [arc.fromId, arc.toId]));
  const visibleIds = new Set(stageViews.map((view) => view.id));
  const renderedArcs = arcs.filter((arc) => visibleIds.has(arc.fromId) && visibleIds.has(arc.toId));
  const hoveredArc = renderedArcs.find((arc) => arc.id === hoveredArcId);
  const coordinatorView = stageViews.find((view) => view.isCoordinator);
  const baseTitle = model.settled ? 'Done' : (model.runLabel ?? 'Active run');
  const title = `${baseTitle} · ${model.views.length} agent${model.views.length === 1 ? '' : 's'}`;
  const arcStyle = world.arcStyle ?? 'beam';
  const needsIds = model.views.filter((view) => view.state === 'needs-you').map((view) => view.id);

  const openNeeds = (): void => {
    if (needsIds.length > 0) {
      const currentIndex = selectedId !== null ? needsIds.indexOf(selectedId) : -1;
      const next = needsIds[(currentIndex + 1) % needsIds.length];
      if (next !== undefined) interactions.onSelect(next);
      return;
    }
    interactions.onOpenAgentsPanel?.();
  };

  const cycleScene = (): void => {
    if (worlds.length <= 1) return;
    const currentIndex = worlds.findIndex((candidate) => candidate.id === world.id);
    const next = worlds[(currentIndex + 1) % worlds.length];
    if (next !== undefined) patchCrewPreferences({ world: next.id });
  };

  const handoffLooks = new Map<string, AgentAvatarLook>();
  if (hoveredArc !== undefined) {
    const from = positions.get(hoveredArc.fromId);
    const to = positions.get(hoveredArc.toId);
    if (from !== undefined && to !== undefined) {
      handoffLooks.set(hoveredArc.fromId, directionLook(from, to));
      handoffLooks.set(hoveredArc.toId, directionLook(to, from));
    }
  }
  for (const arc of renderedArcs) {
    if (hoveredArc !== undefined && arc.id === hoveredArc.id) continue;
    const from = positions.get(arc.fromId);
    const to = positions.get(arc.toId);
    if (from === undefined || to === undefined) continue;
    if (!handoffLooks.has(arc.fromId)) handoffLooks.set(arc.fromId, directionLook(from, to));
    if (!handoffLooks.has(arc.toId)) handoffLooks.set(arc.toId, directionLook(to, from));
  }

  const focusCandidate = hovered?.id ?? selectedId;
  const focusId =
    focusCandidate !== null && focusCandidate !== undefined && visibleIds.has(focusCandidate)
      ? focusCandidate
      : null;
  const connectedIds = new Set<string>();
  if (focusId !== null) {
    connectedIds.add(focusId);
    for (const view of stageViews) {
      if (view.participant.parentId === focusId) connectedIds.add(view.id);
      if (
        view.id === focusId &&
        view.participant.parentId !== null &&
        visibleIds.has(view.participant.parentId)
      ) {
        connectedIds.add(view.participant.parentId);
      }
    }
    for (const arc of renderedArcs) {
      if (arc.fromId === focusId) connectedIds.add(arc.toId);
      if (arc.toId === focusId) connectedIds.add(arc.fromId);
    }
    for (const edge of model.dependencyEdges) {
      if (edge.fromId === focusId) connectedIds.add(edge.toId);
      if (edge.toId === focusId) connectedIds.add(edge.fromId);
    }
  }

  const hoveredArcGeometry =
    hoveredArc !== undefined
      ? (() => {
          const from = positions.get(hoveredArc.fromId);
          const to = positions.get(hoveredArc.toId);
          if (from === undefined || to === undefined) return null;
          return arcGeometry(from, to, stageSize);
        })()
      : null;

  const relationLines = stageViews.flatMap((view) => {
    if (view.isCoordinator) return [];
    const explicitParentId = view.participant.parentId;
    const parentId =
      explicitParentId !== null &&
      explicitParentId !== undefined &&
      positions.has(explicitParentId) &&
      explicitParentId !== view.id
        ? explicitParentId
        : coordinatorView?.id;
    if (parentId === undefined || parentId === view.id) return [];
    const parentPosition = positions.get(parentId);
    const childPosition = positions.get(view.id);
    if (parentPosition === undefined || childPosition === undefined) return [];
    const parent = pointFor(parentPosition, stageSize);
    const child = pointFor(childPosition, stageSize);
    const active =
      selectedId === view.id ||
      hovered?.id === view.id ||
      thanksId === view.id ||
      hovered?.id === parentId ||
      selectedId === parentId;
    const dimmed = focusId !== null && focusId !== parentId && focusId !== view.id;
    return [
      <line
        key={`relation:${parentId}:${view.id}`}
        data-ui="crew-relation"
        data-active={active ? 'true' : undefined}
        data-focus-dimmed={dimmed ? 'true' : undefined}
        className="crew-relation"
        x1={parent.x}
        y1={parent.y}
        x2={child.x}
        y2={child.y}
      />,
    ];
  });

  const rovingIds = [...stageViews.map((view) => view.id), ...(overflow.length > 0 ? ['__overflow__'] : [])];
  const tabStopId = selectedId !== null && rovingIds.includes(selectedId) ? selectedId : rovingIds[0];

  const stage = (
    <div
      data-ui="crew-world"
      data-world={world.id}
      data-motion={motion}
      data-narrow={narrow ? 'true' : undefined}
      data-connection={connected ? 'connected' : 'disconnected'}
      className={cn(
        'crew-world relative w-full min-w-0 rounded-xl border border-border/70 bg-card/85 shadow-elev-2',
        inSheet ? 'rounded-none border-x-0 shadow-none' : '',
        world.className,
      )}
    >
      <div className="relative z-10 flex flex-nowrap items-center justify-between gap-2 border-b border-border/50 px-3 py-1.5">
        <div className="flex min-w-0 flex-1 flex-nowrap items-center gap-2 overflow-hidden">
          <span className="min-w-0 truncate text-ui-xs font-semibold text-foreground">{title}</span>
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
              'inline-flex h-auto min-h-0 max-w-[8rem] min-w-0 shrink items-center gap-1 rounded-full border px-1.5 py-0.5 text-ui-2xs hover:bg-muted/40',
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
              size="xs"
              data-ui="crew-phase-pill"
              title={model.phaseLabel}
              onClick={() => interactions.onOpenAgentsPanel?.()}
              className="hidden h-auto min-h-0 max-w-[11rem] shrink-0 items-center rounded-full border border-border/70 bg-muted/40 px-1.5 py-0.5 text-ui-2xs text-muted-foreground hover:bg-muted/60 @[520px]/thread:inline-flex"
            >
              <span className="min-w-0 truncate">{model.phaseLabel}</span>
            </Button>
          ) : null}
          {model.budgetCue !== null ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              data-ui="crew-budget-cue"
              title={model.budgetCue.label}
              onClick={() => interactions.onOpenAgentsPanel?.()}
              className={cn(
                'hidden h-auto min-h-0 max-w-[9rem] shrink-0 items-center rounded-full border px-1.5 py-0.5 text-ui-2xs hover:bg-muted/50 @[520px]/thread:inline-flex',
                model.budgetCue.urgent
                  ? 'border-warning-border bg-warning-soft text-warning'
                  : 'border-border/70 bg-muted/40 text-muted-foreground',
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
            onClick={cycleScene}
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
            className="h-7 gap-1 px-1.5 text-ui-2xs"
          >
            <ArrowsIn size={12} aria-hidden="true" />
            <span className="hidden @[520px]/thread:inline">Minimize</span>
          </Button>
          <CrewCustomizePopover targets={mascotTargets} />
        </div>
      </div>

      <section
        ref={stageRef}
        aria-label="Agent stage"
        data-ui="crew-stage"
        onKeyDown={crewRovingKeyDown}
        onFocusCapture={crewRovingFocus}
        className={cn('crew-stage relative w-full', inSheet ? 'h-[15rem]' : 'h-[12.5rem]')}
      >
        <div className="crew-stage-backdrop pointer-events-none absolute inset-0" aria-hidden="true">
          {world.renderBackdrop !== undefined
            ? world.renderBackdrop({ worldId: world.id, motion, surface: 'world' })
            : null}
        </div>

        <SvgCanvas
          data-ui="crew-stage-lines"
          className="pointer-events-none absolute inset-0 z-0 h-full w-full overflow-visible"
          viewBox={`0 0 ${stageSize.width} ${stageSize.height}`}
          aria-hidden="true"
        >
          <g className="crew-relation-layer">{relationLines}</g>
          <g className="crew-dependency-layer">
            {model.dependencyEdges.map((edge) => {
              const fromPos = positions.get(edge.fromId);
              const toPos = positions.get(edge.toId);
              if (fromPos === undefined || toPos === undefined) return null;
              const fromPt = pointFor(fromPos, stageSize);
              const toPt = pointFor(toPos, stageSize);
              const midX = (fromPt.x + toPt.x) / 2;
              const midY = Math.max(12, (fromPt.y + toPt.y) / 2 - 14);
              const active =
                selectedId === edge.fromId ||
                selectedId === edge.toId ||
                hovered?.id === edge.fromId ||
                hovered?.id === edge.toId;
              const dimmed = focusId !== null && focusId !== edge.fromId && focusId !== edge.toId;
              return (
                <path
                  key={edge.id}
                  data-ui="crew-dependency-edge"
                  data-kind={edge.kind}
                  data-satisfied={edge.satisfied ? 'true' : undefined}
                  data-active={active ? 'true' : undefined}
                  data-focus-dimmed={dimmed ? 'true' : undefined}
                  className="crew-dependency-edge"
                  d={`M ${fromPt.x} ${fromPt.y} Q ${midX} ${midY} ${toPt.x} ${toPt.y}`}
                  fill="none"
                />
              );
            })}
          </g>
          <g className="crew-channel-layer">
            {motion !== 'still'
              ? model.channelPulses
                  .filter((pulse) => pulse.active)
                  .map((pulse) => {
                    const pos = positions.get(pulse.speakerId);
                    if (pos === undefined) return null;
                    const pt = pointFor(pos, stageSize);
                    return (
                      <g key={pulse.id} data-ui="crew-channel-pulse" data-room={pulse.roomLabel}>
                        <circle className="crew-channel-ripple" cx={pt.x} cy={pt.y} r={18} fill="none" />
                        <circle
                          className="crew-channel-ripple crew-channel-ripple-outer"
                          cx={pt.x}
                          cy={pt.y}
                          r={28}
                          fill="none"
                        />
                      </g>
                    );
                  })
              : null}
          </g>
          <g className="crew-arc-layer">
            {renderedArcs.map((arc) => {
              const from = positions.get(arc.fromId);
              const to = positions.get(arc.toId);
              if (from === undefined || to === undefined) return null;
              const dimmed = focusId !== null && focusId !== arc.fromId && focusId !== arc.toId;
              return (
                <CrewArcPath
                  key={`${arc.id}:${arc.fromId}:${arc.toId}`}
                  arc={arc}
                  from={from}
                  to={to}
                  size={stageSize}
                  style={arcStyle}
                  motion={motion}
                  hovered={hoveredArc?.id === arc.id}
                  dimmed={dimmed}
                  onHover={setHoveredArcId}
                />
              );
            })}
          </g>
        </SvgCanvas>

        {hoveredArc !== undefined && hoveredArcGeometry !== null ? (
          <div
            data-ui="crew-arc-label"
            className="pointer-events-none absolute z-30 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-border bg-popover px-2 py-0.5 text-ui-2xs font-medium text-popover-foreground shadow-elev-2"
            style={{ left: hoveredArcGeometry.labelX, top: hoveredArcGeometry.labelY }}
          >
            <span>{hoveredArc.label}</span>
            <span className="text-muted-foreground">{formatRelativeTime(hoveredArc.at, now)}</span>
          </div>
        ) : null}

        {world.renderStageLayer !== undefined ? (
          <div className="crew-stage-plugin-layer pointer-events-none absolute inset-0 z-[5]">
            {world.renderStageLayer({
              worldId: world.id,
              motion,
              participants: stageSummaries,
              positions: positionRecord,
              run: model.run,
              phaseLabel: model.phaseLabel,
            })}
          </div>
        ) : null}

        {stageViews.map((view) => {
          const position = positions.get(view.id) ?? { x: 50, y: 50 };
          const isSettled = view.state === 'completed' || view.state === 'failed';
          const inHandoff = activeArcIds.has(view.id);
          const edge = position.x < 25 ? 'left' : position.x > 75 ? 'right' : 'center';
          const focusDimmed = focusId !== null && !connectedIds.has(view.id);
          const focusLifted = focusId !== null && connectedIds.has(view.id);
          return (
            <div
              key={view.id}
              data-ui="crew-stage-node"
              data-participant-id={view.id}
              data-role={view.isCoordinator ? 'coordinator' : 'worker'}
              data-settled={isSettled ? 'true' : undefined}
              data-in-handoff={inHandoff ? 'true' : undefined}
              data-edge={edge}
              data-arc-endpoint={
                hoveredArc !== undefined && (hoveredArc.fromId === view.id || hoveredArc.toId === view.id)
                  ? 'true'
                  : undefined
              }
              data-focus-dimmed={focusDimmed ? 'true' : undefined}
              data-focus-lifted={focusLifted ? 'true' : undefined}
              className="crew-stage-node absolute z-10 -translate-x-1/2 -translate-y-1/2"
              style={{ left: `${position.x}%`, top: `${position.y}%` }}
            >
              <CrewCreatureControl
                view={view}
                peers={stageViews}
                compact={inSheet}
                selected={selectedId === view.id}
                motion={motion}
                labels={prefs.labels}
                roleFlair={prefs.roleFlair}
                showBubble={
                  !narrow || selectedId === view.id || hovered?.id === view.id || thanksId === view.id
                }
                subtitle={stageSubtitle(view)}
                dimmed={isSettled}
                thanks={thanksId === view.id}
                connected={connected}
                handoffLook={handoffLooks.get(view.id)}
                surface="world"
                run={model.run}
                stateCount={model.stateCount}
                tabIndex={tabStopId === view.id ? 0 : -1}
                interactions={interactions}
              />
            </div>
          );
        })}

        {overflow.length > 0 ? (
          <div className="absolute right-2 bottom-2 z-20">
            <CrewOverflowControl
              views={overflow}
              compact={inSheet}
              motion={motion}
              connected={connected}
              run={model.run}
              stateCount={model.stateCount}
              tabIndex={tabStopId === '__overflow__' ? 0 : -1}
              interactions={interactions}
            />
          </div>
        ) : null}
      </section>
    </div>
  );

  return (
    <Overridable
      id="coordination.crew.world"
      props={{ model, world, motion, inSheet, run: model.run, stateCount: model.stateCount }}
      fallback={() => stage}
    />
  );
}
