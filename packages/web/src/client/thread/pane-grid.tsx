import type { PaneLayoutNode, PaneLayoutSplitNode, PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@dirijen/web-sdk/ui';
import { ArrowsCounterClockwise } from '@phosphor-icons/react';
import {
  Fragment,
  type KeyboardEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Group, type Layout, Panel, Separator, useGroupRef } from 'react-resizable-panels';
import type { GridSlotEntry } from './pane-slot-cell.tsx';
import { defaultTemplateForCount, findPaneTemplate } from './pane-template-registry.ts';

const H_SEP_CLASS =
  'group/sep relative flex w-px shrink-0 cursor-col-resize items-center justify-center bg-border transition-colors hover:bg-brand/70 active:bg-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand before:absolute before:inset-y-0 before:-inset-x-1.5 before:z-10 before:content-[""]';
const V_SEP_CLASS =
  'group/sep relative flex h-px shrink-0 cursor-row-resize items-center justify-center bg-border transition-colors hover:bg-brand/70 active:bg-brand focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand before:absolute before:inset-x-0 before:-inset-y-1.5 before:z-10 before:content-[""]';
const V_SEP_TOUCH_CLASS =
  'group/sep relative flex h-5 shrink-0 cursor-row-resize items-center justify-center border-y border-border/50 bg-muted/30 transition-colors active:bg-brand/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand/80 data-[separator=active]:bg-brand/20';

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

function resolveSplitLayoutNode(
  cells: readonly GridSlotEntry[],
  template: PaneTemplateId,
  compact: boolean,
): PaneLayoutNode {
  if (compact) {
    // Mobile stacks up to 2 visible panes vertically with a touch-friendly divider.
    return (
      findPaneTemplate('rows-2')?.layout ?? {
        type: 'split',
        id: 'pane-group:v2',
        orientation: 'vertical',
        children: [
          { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: 18 },
          { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: 18 },
        ],
      }
    );
  }
  const resolved = findPaneTemplate(template);
  if (resolved !== undefined && resolved.slotCount >= cells.length) {
    return resolved.layout;
  }
  const fallback = findPaneTemplate(defaultTemplateForCount(cells.length));
  return fallback?.layout ?? { type: 'slot', id: 'slot-0', slotIndex: 0 };
}

function PaneSeparator({
  vertical,
  compact,
  hasCustomSizes,
  onResetSizes,
  onKeyboardStep,
}: {
  readonly vertical: boolean;
  readonly compact: boolean;
  readonly hasCustomSizes: boolean;
  readonly onResetSizes?: (() => void) | undefined;
  readonly onKeyboardStep: (deltaPct: number) => boolean;
}) {
  const lastTapRef = useRef<{ time: number; x: number; y: number } | null>(null);
  const [menuOpen, setMenuOpen] = useState(false);

  const sepClass = vertical ? (compact ? V_SEP_TOUCH_CLASS : V_SEP_CLASS) : H_SEP_CLASS;

  const handleKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'Home' && onResetSizes !== undefined) {
      event.preventDefault();
      onResetSizes();
      return;
    }
    const step = event.shiftKey ? 10 : 2;
    let delta = 0;
    if (!vertical) {
      if (event.key === 'ArrowLeft') delta = -step;
      else if (event.key === 'ArrowRight') delta = step;
    } else {
      if (event.key === 'ArrowUp') delta = -step;
      else if (event.key === 'ArrowDown') delta = step;
    }
    if (delta !== 0 && onKeyboardStep(delta)) {
      event.preventDefault();
    }
  };

  return (
    <Separator
      disableDoubleClick
      aria-label={vertical ? 'Resize panes vertically' : 'Resize panes horizontally'}
      data-ui="pane-separator"
      title={
        onResetSizes !== undefined
          ? 'Drag or use arrow keys (Shift for 10%) to resize · Double-click to reset'
          : 'Drag or use arrow keys to resize'
      }
      onKeyDown={handleKeyDown}
      onDoubleClick={
        onResetSizes !== undefined
          ? (event) => {
              event.preventDefault();
              onResetSizes();
            }
          : undefined
      }
      onPointerUp={(event) => {
        if (event.pointerType === 'mouse' || onResetSizes === undefined) return;
        const now = Date.now();
        const prev = lastTapRef.current;
        if (
          prev !== null &&
          now - prev.time < 320 &&
          Math.hypot(event.clientX - prev.x, event.clientY - prev.y) < 12
        ) {
          lastTapRef.current = null;
          onResetSizes();
        } else {
          lastTapRef.current = { time: now, x: event.clientX, y: event.clientY };
        }
      }}
      onContextMenu={
        onResetSizes !== undefined
          ? (event) => {
              event.preventDefault();
              setMenuOpen(true);
            }
          : undefined
      }
      className={sepClass}
    >
      <span
        aria-hidden="true"
        className={
          vertical
            ? compact
              ? 'pointer-events-none z-20 h-1 w-9 rounded-full bg-muted-foreground/40 transition-all group-data-[separator=active]/sep:w-12 group-data-[separator=active]/sep:bg-brand'
              : 'pointer-events-none z-20 h-0.5 w-8 rounded-full bg-brand opacity-0 transition-opacity group-hover/sep:opacity-100 group-focus-visible/sep:opacity-100 group-data-[separator=active]/sep:opacity-100'
            : 'pointer-events-none z-20 h-8 w-0.5 rounded-full bg-brand opacity-0 transition-opacity group-hover/sep:opacity-100 group-focus-visible/sep:opacity-100 group-data-[separator=active]/sep:opacity-100'
        }
      />
      {onResetSizes !== undefined ? (
        <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
          <DropdownMenuTrigger asChild>
            <span aria-hidden="true" className="pointer-events-none absolute inset-0" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="center">
            <DropdownMenuItem disabled={!hasCustomSizes} onSelect={onResetSizes}>
              <ArrowsCounterClockwise
                size={13}
                className="shrink-0 text-muted-foreground"
                aria-hidden="true"
              />
              <span>{hasCustomSizes ? 'Reset split sizes' : 'Default split sizes'}</span>
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </Separator>
  );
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

  const handleChanged = (next: Layout, meta: { isUserInteraction?: boolean; requestedLayout?: Layout }) => {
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
    const prevMin = prevChild.minSize ?? 18;
    const nextMin = nextChild.minSize ?? 18;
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
        const minSize = String(child.minSize ?? 18);
        return (
          <Fragment key={child.id}>
            {idx > 0 ? (
              <PaneSeparator
                vertical={vertical}
                compact={compact}
                hasCustomSizes={hasCustomSizes}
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

  const count = cells.length;
  const first = cells[0];
  if (count <= 1 || first === undefined) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">{first !== undefined ? renderCell(first) : null}</div>
    );
  }

  const topologyKeyPrefix = `${compact ? 'mobile' : template}:${count}`;
  const rootNode = resolveSplitLayoutNode(cells, template, compact);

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
    return <div className="flex min-h-0 flex-1 flex-col">{renderCell(singleCell)}</div>;
  }

  return renderSplit(rootNode, 'root', true);
}
