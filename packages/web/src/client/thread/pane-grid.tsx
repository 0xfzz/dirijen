import type { PaneLayoutNode, PaneLayoutSplitNode, PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import { Fragment, type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Group, type Layout, type LayoutChangedMeta, Panel, useGroupRef } from 'react-resizable-panels';
import { ResizeHandle } from '../components/resize-handle.tsx';
import type { GridSlotEntry } from './pane-slot-cell.tsx';
import {
  DEFAULT_PANE_MIN_SIZE,
  defaultTemplateForCount,
  findPaneTemplate,
} from './pane-template-registry.ts';

export interface PaneLayoutRendererProps {
  readonly cells: readonly GridSlotEntry[];
  readonly template: PaneTemplateId;
  readonly compact: boolean;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly resetNonce: number;
  readonly onLayoutUserChange: (layout: Record<string, number>) => void;
  readonly onResetSizes?: (() => void) | undefined;
  readonly renderCell: (cell: GridSlotEntry) => ReactNode;
}

function buildSplitDefaults(children: readonly PaneLayoutNode[]): Record<string, number> {
  const equal = Math.round((100 / Math.max(1, children.length)) * 100) / 100;
  const out: Record<string, number> = {};
  for (const child of children) {
    out[child.id] = child.defaultSize ?? equal;
  }
  return out;
}

function resolveGroupLayout(
  saved: Readonly<Record<string, number>> | undefined,
  defaults: Record<string, number>,
): Layout {
  if (!saved) return defaults;
  const keys = Object.keys(defaults);
  let sum = 0;
  const candidate: Record<string, number> = {};
  for (const key of keys) {
    const val = saved[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < 10) {
      return defaults;
    }
    candidate[key] = val;
    sum += val;
  }
  if (sum <= 0) return defaults;
  const out: Record<string, number> = {};
  let running = 0;
  for (let i = 0; i < keys.length; i += 1) {
    const k = keys[i];
    if (k === undefined) continue;
    if (i === keys.length - 1) {
      out[k] = Math.round((100 - running) * 100) / 100;
    } else {
      const normalized = Math.round(((candidate[k] ?? 0) / sum) * 10000) / 100;
      out[k] = normalized;
      running += normalized;
    }
  }
  return out;
}

function degradeTemplateForNarrow(
  template: PaneTemplateId,
  cellCount: number,
  containerWidth: number,
): PaneTemplateId {
  if (containerWidth <= 0) return template;
  if (template === 'cols-2' && cellCount <= 2 && containerWidth < 560) return 'rows-2';
  if (template === 'cols-3' && cellCount <= 3 && containerWidth < 760) return 'top-2-bottom-1';
  return template;
}

function resolveSplitLayoutNode(
  cells: readonly GridSlotEntry[],
  template: PaneTemplateId,
  compact: boolean,
): PaneLayoutNode {
  if (compact) {
    // Mobile supports vertical 2-row stacking (`rows-2`); multi-column templates fall back
    // to a single full-height focused pane per page so narrow screens never get crushed columns.
    if (template === 'rows-2' && cells.length > 1) {
      const rows = findPaneTemplate('rows-2');
      if (rows !== undefined) return rows.layout;
    }
    return { type: 'slot', id: 'slot-0', slotIndex: 0 };
  }
  const resolved = findPaneTemplate(template);
  if (resolved !== undefined && resolved.slotCount >= cells.length) {
    return resolved.layout;
  }
  const fallback = findPaneTemplate(defaultTemplateForCount(cells.length));
  return fallback?.layout ?? { type: 'slot', id: 'slot-0', slotIndex: 0 };
}

function SplitGroup({
  node,
  activeChildren,
  groupId,
  root,
  compact,
  sizes,
  defaults,
  resetNonce,
  onLayoutUserChange,
  onResetSizes,
  renderChildContent,
}: {
  readonly node: PaneLayoutSplitNode;
  readonly activeChildren: readonly PaneLayoutNode[];
  readonly groupId: string;
  readonly root: boolean;
  readonly compact: boolean;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly defaults: Record<string, number>;
  readonly resetNonce: number;
  readonly onLayoutUserChange: (layout: Record<string, number>) => void;
  readonly onResetSizes?: (() => void) | undefined;
  readonly renderChildContent: (child: PaneLayoutNode) => ReactNode;
}) {
  const groupRef = useGroupRef();
  const prevResetNonceRef = useRef(resetNonce);
  const vertical = node.orientation === 'vertical';
  const hasCustomSizes = sizes !== undefined && Object.keys(sizes).length > 0;

  useEffect(() => {
    if (prevResetNonceRef.current === resetNonce) return;
    prevResetNonceRef.current = resetNonce;
    try {
      groupRef.current?.setLayout(defaults);
    } catch {
      // Ignore if group unmounted before reset effect settled.
    }
  }, [defaults, groupRef, resetNonce]);

  const handleChanged = (next: Layout, meta: LayoutChangedMeta) => {
    if (meta.isUserInteraction) {
      onLayoutUserChange(meta.requestedLayout ?? next);
    }
  };

  const adjustSiblingPair = (separatorIndex: number, deltaPct: number): boolean => {
    const api = groupRef.current;
    const prevChild = activeChildren[separatorIndex - 1];
    const nextChild = activeChildren[separatorIndex];
    if (!api || prevChild === undefined || nextChild === undefined) return false;
    const current = api.getLayout();
    const curPrev = current[prevChild.id] ?? defaults[prevChild.id] ?? 50;
    const curNext = current[nextChild.id] ?? defaults[nextChild.id] ?? 50;
    const pairTotal = curPrev + curNext;
    const prevMin = prevChild.minSize ?? DEFAULT_PANE_MIN_SIZE;
    const nextMin = nextChild.minSize ?? DEFAULT_PANE_MIN_SIZE;
    const nextPrev = Math.max(
      prevMin,
      Math.min(pairTotal - nextMin, Math.round((curPrev + deltaPct) * 100) / 100),
    );
    const nextRight = Math.round((pairTotal - nextPrev) * 100) / 100;
    if (Math.abs(nextPrev - curPrev) < 0.01) return true;
    const updated: Layout = {
      ...current,
      [prevChild.id]: nextPrev,
      [nextChild.id]: nextRight,
    };
    api.setLayout(updated);
    onLayoutUserChange(updated);
    return true;
  };

  return (
    <Group
      groupRef={groupRef}
      id={groupId}
      orientation={node.orientation}
      className={root ? 'min-h-0 flex-1' : 'h-full min-h-0'}
      defaultLayout={resolveGroupLayout(sizes, defaults)}
      onLayoutChanged={handleChanged}
    >
      {activeChildren.map((child, idx) => {
        const minSize = String(child.minSize ?? DEFAULT_PANE_MIN_SIZE);
        const previous = idx > 0 ? activeChildren[idx - 1] : undefined;
        const before =
          previous?.type === 'slot'
            ? `slot ${previous.slotIndex + 1}`
            : (previous?.id ?? (vertical ? 'upper pane' : 'left pane'));
        const after =
          child.type === 'slot'
            ? `slot ${child.slotIndex + 1}`
            : (child.id ?? (vertical ? 'lower pane' : 'right pane'));
        return (
          <Fragment key={child.id}>
            {idx > 0 ? (
              <ResizeHandle
                vertical={vertical}
                compact={compact}
                hasCustomSizes={hasCustomSizes}
                ariaLabel={`Resize ${vertical ? 'rows' : 'columns'} between ${before} and ${after}`}
                onResetSizes={onResetSizes}
                onKeyboardStep={(deltaPct) => adjustSiblingPair(idx, deltaPct)}
              />
            ) : null}
            <Panel id={child.id} minSize={minSize} className="min-h-0 min-w-0">
              {renderChildContent(child)}
            </Panel>
          </Fragment>
        );
      })}
    </Group>
  );
}

/**
 * Interprets any declarative `PaneLayoutNode` tree (`PaneTemplateSpec['layout']`)
 * onto `react-resizable-panels`. Isolated behind `PaneLayoutRendererProps` so the
 * split-pane engine can be swapped without modifying `ThreadPane`.
 */
export function PaneResizableGrid({
  cells,
  template,
  compact,
  sizes,
  resetNonce,
  onLayoutUserChange,
  onResetSizes,
  renderCell,
}: PaneLayoutRendererProps) {
  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);

  useEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const update = (): void => {
      setContainerWidth((previous) => (previous === element.clientWidth ? previous : element.clientWidth));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const count = cells.length;
  const first = cells[0];
  const effectiveTemplate = compact ? template : degradeTemplateForNarrow(template, count, containerWidth);
  if (count <= 1 || first === undefined) {
    return (
      <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {first !== undefined ? renderCell(first) : null}
      </div>
    );
  }

  const topologyKeyPrefix = `${compact ? (template === 'rows-2' ? 'mobile-rows-2' : 'mobile') : effectiveTemplate}:${count}:${effectiveTemplate === template ? 'base' : 'degraded'}`;
  const rootNode = resolveSplitLayoutNode(cells, effectiveTemplate, compact);

  const renderSplit = (node: PaneLayoutSplitNode, depthKey: string, root: boolean): ReactNode => {
    const activeChildren = node.children.filter((child) =>
      child.type === 'slot' ? cells[child.slotIndex] !== undefined : true,
    );

    if (activeChildren.length === 1 && activeChildren[0]?.type === 'slot') {
      const onlyCell = cells[activeChildren[0].slotIndex];
      return onlyCell ? renderCell(onlyCell) : null;
    }

    const defaults = buildSplitDefaults(activeChildren);
    const groupId = root ? node.id : `${node.id}:${depthKey}`;

    return (
      <SplitGroup
        key={`${topologyKeyPrefix}:${depthKey}`}
        node={node}
        activeChildren={activeChildren}
        groupId={groupId}
        root={root}
        compact={compact}
        sizes={sizes}
        defaults={defaults}
        resetNonce={resetNonce}
        onLayoutUserChange={onLayoutUserChange}
        onResetSizes={onResetSizes}
        renderChildContent={(child) =>
          child.type === 'slot'
            ? (() => {
                const cell = cells[child.slotIndex];
                return cell !== undefined ? renderCell(cell) : null;
              })()
            : renderSplit(child, child.id, false)
        }
      />
    );
  };

  if (rootNode.type === 'slot') {
    const singleCell = cells[rootNode.slotIndex] ?? first;
    return (
      <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {renderCell(singleCell)}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {renderSplit(rootNode, 'root', true)}
    </div>
  );
}
