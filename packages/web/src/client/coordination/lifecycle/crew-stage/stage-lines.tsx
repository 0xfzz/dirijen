import { cn, SvgCanvas } from '@dirijen/web-sdk/ui';
import type { CrewSurfaceCommonProps } from '../crew-shared.ts';
import type { CrewHandoffArc, CrewModel, CrewParticipantView } from '../model.ts';
import { arcGeometry, pointFor, type StagePosition, type StageSize } from './geometry.ts';

function CrewArcPath({
  arc,
  from,
  to,
  size,
  arcStyle,
  motion,
  hovered,
  dimmed,
  onHover,
}: {
  readonly arc: CrewHandoffArc;
  readonly from: StagePosition;
  readonly to: StagePosition;
  readonly size: StageSize;
  readonly arcStyle: string;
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
      data-arc-style={arcStyle}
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

export function StageLines({
  arcs,
  arcStyle,
  focusId,
  hoveredArcId,
  hoveredId,
  model,
  motion,
  onHoverArc,
  positions,
  selectedId,
  stageSize,
  stageViews,
  thanksId,
}: {
  readonly arcs: readonly CrewHandoffArc[];
  readonly arcStyle: string;
  readonly focusId: string | null;
  readonly hoveredArcId: string | null;
  readonly hoveredId: string | null;
  readonly model: CrewModel;
  readonly motion: CrewSurfaceCommonProps['motion'];
  readonly onHoverArc: (arcId: string | null) => void;
  readonly positions: ReadonlyMap<string, StagePosition>;
  readonly selectedId: string | null;
  readonly stageSize: StageSize;
  readonly stageViews: readonly CrewParticipantView[];
  readonly thanksId: string | null;
}) {
  const coordinatorId = stageViews.find((view) => view.isCoordinator)?.id;

  const relationLines = stageViews.flatMap((view) => {
    if (view.isCoordinator) return [];
    const explicitParentId = view.participant.parentId;
    const parentId =
      explicitParentId !== null &&
      explicitParentId !== undefined &&
      positions.has(explicitParentId) &&
      explicitParentId !== view.id
        ? explicitParentId
        : coordinatorId;
    if (parentId === undefined || parentId === view.id) return [];
    const parentPosition = positions.get(parentId);
    const childPosition = positions.get(view.id);
    if (parentPosition === undefined || childPosition === undefined) return [];
    const parent = pointFor(parentPosition, stageSize);
    const child = pointFor(childPosition, stageSize);
    const active =
      selectedId === view.id ||
      hoveredId === view.id ||
      thanksId === view.id ||
      hoveredId === parentId ||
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

  return (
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
            hoveredId === edge.fromId ||
            hoveredId === edge.toId;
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
        {arcs.map((arc) => {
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
              arcStyle={arcStyle}
              motion={motion}
              hovered={hoveredArcId === arc.id}
              dimmed={dimmed}
              onHover={onHoverArc}
            />
          );
        })}
      </g>
    </SvgCanvas>
  );
}
