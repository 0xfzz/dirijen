import type { AgentAvatarLook } from '@dirijen/web-sdk/ui';
import { type RefObject, useEffect, useState } from 'react';
import type { CrewParticipantView } from '../model.ts';

export interface StagePosition {
  readonly x: number;
  readonly y: number;
}

export interface StageSize {
  readonly width: number;
  readonly height: number;
}

export function useStageSize(ref: RefObject<HTMLDivElement | null>): StageSize {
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

export function layoutStagePositions(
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

export function pointFor(position: StagePosition, size: StageSize): { x: number; y: number } {
  return {
    x: (position.x / 100) * size.width,
    y: (position.y / 100) * size.height,
  };
}

export interface ArcGeometry {
  readonly d: string;
  readonly fromX: number;
  readonly fromY: number;
  readonly toX: number;
  readonly toY: number;
  readonly labelX: number;
  readonly labelY: number;
}

export function arcGeometry(from: StagePosition, to: StagePosition, size: StageSize): ArcGeometry {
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

export function directionLook(from: StagePosition, to: StagePosition): AgentAvatarLook {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  return {
    x: Math.max(-1, Math.min(1, dx / 36)),
    y: Math.max(-1, Math.min(1, dy / 24)),
  };
}

export function stageSubtitle(view: CrewParticipantView): string {
  if (view.state === 'completed') return 'Done';
  if (view.state === 'failed') return view.stateLabel;
  return `${view.stateLabel} · ${view.elapsedLabel}`;
}
