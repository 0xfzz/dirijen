/**
 * Surface B — expanded interactive agent stage: spatial coordinator/agent
 * choreography, glowing handoff arcs, micro-bubbles, and scene skins.
 */

import type { CrewStageParticipantSummary } from '@dirijen/web-sdk/client';
import { type AgentAvatarLook, cn, Overridable } from '@dirijen/web-sdk/ui';
import { formatRelativeTime } from '@dirijen/web-sdk/ui/format';
import { useMemo, useRef, useState } from 'react';
import { useParticipantHover } from '../../lib/participant-hover-store.ts';
import { CrewCreatureControl, CrewOverflowControl } from './crew-creature-control.tsx';
import type { CrewMascotTarget } from './crew-customizer.tsx';
import { crewRovingFocus, crewRovingKeyDown } from './crew-roving.ts';
import type { CrewSurfaceCommonProps } from './crew-shared.ts';
import {
  arcGeometry,
  directionLook,
  layoutStagePositions,
  type StagePosition,
  stageSubtitle,
  useStageSize,
} from './crew-stage/geometry.ts';
import { nextNeedsParticipantId } from './crew-stage/needs.ts';
import { StageLines } from './crew-stage/stage-lines.tsx';
import { CrewWorldHeader } from './crew-stage/world-header.tsx';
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
  const anyBubble = !narrow || selectedId !== null || hovered !== null || thanksId !== null;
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
  }, [anyBubble, defaultPositions, model.run, narrow, stageSize.width, stageSummaries, stageViews, world]);
  const positionRecord = useMemo(() => {
    const map: Record<string, StagePosition> = {};
    for (const [id, pos] of positions) map[id] = pos;
    return map;
  }, [positions]);
  const activeArcIds = new Set(arcs.flatMap((arc) => [arc.fromId, arc.toId]));
  const visibleIds = new Set(stageViews.map((view) => view.id));
  const renderedArcs = arcs.filter((arc) => visibleIds.has(arc.fromId) && visibleIds.has(arc.toId));
  const hoveredArc = renderedArcs.find((arc) => arc.id === hoveredArcId);
  const arcStyle = world.arcStyle ?? 'beam';
  const needsIds = model.views.filter((view) => view.state === 'needs-you').map((view) => view.id);

  const openNeeds = (): void => {
    const next = nextNeedsParticipantId(needsIds, selectedId);
    if (next !== null) {
      interactions.onSelect(next);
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
        'crew-world relative w-full min-w-0 rounded-xl border border-border bg-card/85 shadow-elev-2',
        inSheet ? 'rounded-none border-x-0 shadow-none' : '',
        world.className,
      )}
    >
      <CrewWorldHeader
        model={model}
        world={world}
        needsIds={needsIds}
        connected={connected}
        mascotTargets={mascotTargets}
        interactions={interactions}
        onOpenNeeds={openNeeds}
        onCycleScene={cycleScene}
        onMinimize={onMinimize}
      />

      <section
        ref={stageRef}
        aria-label="Agent stage"
        data-ui="crew-stage"
        onKeyDown={crewRovingKeyDown}
        onFocusCapture={crewRovingFocus}
        className={cn('crew-stage relative w-full', inSheet ? 'h-60' : 'h-50')}
      >
        <div className="crew-stage-backdrop pointer-events-none absolute inset-0" aria-hidden="true">
          {world.renderBackdrop !== undefined
            ? world.renderBackdrop({ worldId: world.id, motion, surface: 'world' })
            : null}
        </div>

        <StageLines
          arcs={renderedArcs}
          arcStyle={arcStyle}
          focusId={focusId}
          hoveredArcId={hoveredArcId}
          hoveredId={hovered?.id ?? null}
          model={model}
          motion={motion}
          onHoverArc={setHoveredArcId}
          positions={positions}
          selectedId={selectedId}
          stageSize={stageSize}
          stageViews={stageViews}
          thanksId={thanksId}
        />

        {hoveredArc !== undefined && hoveredArcGeometry !== null ? (
          <div
            data-ui="crew-arc-label"
            className="pointer-events-none absolute z-30 inline-flex -translate-x-1/2 -translate-y-1/2 items-center gap-1 rounded-full border border-border bg-popover px-2 py-0.5 text-ui-xs font-medium text-popover-foreground shadow-elev-2"
            style={{ left: hoveredArcGeometry.labelX, top: hoveredArcGeometry.labelY }}
          >
            <span>{hoveredArc.label}</span>
            <span className="text-muted-foreground">{formatRelativeTime(hoveredArc.at, now)}</span>
          </div>
        ) : null}

        {world.renderStageLayer !== undefined ? (
          <div className="crew-stage-plugin-layer pointer-events-none absolute inset-0 z-5">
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
