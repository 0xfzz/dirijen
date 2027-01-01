import type { PaneLayoutNode, PaneLayoutSplitNode, PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import { defineSurface, IconButton } from '@dirijen/web-sdk/ui';
import { CaretLeft, CaretRight } from '@phosphor-icons/react';
import {
  Fragment,
  lazy,
  type ReactNode,
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { Group, type Layout, type LayoutChangedMeta, Panel, useGroupRef } from 'react-resizable-panels';
import {
  buildSplitDefaults,
  compactPanesSideBySide,
  narrowPaneCell,
  resolveGroupLayout,
  resolveNarrowPaneModel,
  resolveSplitLayoutNode,
} from '../components/pane-layout-math.ts';
import { ResizeHandle } from '../components/resize-handle.tsx';
import { usePaneActions } from './pane-actions-context.tsx';
import type { GridSlotEntry } from './pane-slot-cell.tsx';
import { DEFAULT_PANE_MIN_SIZE } from './pane-template-registry.ts';

const SplitViewEmptyState = lazy(() =>
  import('../components/split-view-empty-state.tsx').then((module) => ({
    default: module.SplitViewEmptyState,
  })),
);

export { narrowPaneCapacity } from '../components/pane-layout-math.ts';

function NarrowPanePager({
  page,
  pageCount,
  onChange,
}: {
  readonly page: number;
  readonly pageCount: number;
  readonly onChange: (page: number) => void;
}) {
  if (pageCount <= 1) return null;
  return (
    <nav
      aria-label="Narrow split pane pages"
      data-ui="narrow-pane-pager"
      className="flex h-11 shrink-0 items-center justify-center gap-2 border-b border-border bg-surface-panel"
    >
      <IconButton
        label="Previous pane group"
        size="icon"
        disabled={page === 0}
        onClick={() => onChange(Math.max(0, page - 1))}
      >
        <CaretLeft size={13} aria-hidden="true" />
      </IconButton>
      <span className="text-ui-xs text-muted-foreground tabular-nums">{`${page + 1}/${pageCount}`}</span>
      <IconButton
        label="Next pane group"
        size="icon"
        disabled={page >= pageCount - 1}
        onClick={() => onChange(Math.min(pageCount - 1, page + 1))}
      >
        <CaretRight size={13} aria-hidden="true" />
      </IconButton>
    </nav>
  );
}

export interface PaneLayoutRendererProps {
  readonly cells: readonly GridSlotEntry[];
  readonly template: PaneTemplateId;
  readonly compact: boolean;
  /** Some slot holds a chat, on this page or another: empty slots are then shown as slots. */
  readonly occupied?: boolean | undefined;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly resetNonce: number;
  readonly onLayoutUserChange: (layout: Record<string, number>) => void;
  readonly onResetSizes?: (() => void) | undefined;
  readonly renderCell: (cell: GridSlotEntry) => ReactNode;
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

export const PaneResizableGrid = defineSurface('pane.grid', PaneResizableGridView);

/**
 * Interprets any declarative `PaneLayoutNode` tree (`PaneTemplateSpec['layout']`)
 * onto `react-resizable-panels`. Isolated behind `PaneLayoutRendererProps` so the
 * split-pane engine can be swapped without modifying `ThreadPane`.
 */
function PaneResizableGridView({
  cells,
  template,
  compact,
  occupied = false,
  sizes,
  resetNonce,
  onLayoutUserChange,
  onResetSizes,
  renderCell,
}: PaneLayoutRendererProps) {
  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const { onCreateNamedPane } = usePaneActions();
  const [slotsRevealed, setSlotsRevealed] = useState(false);
  const [narrowPage, setNarrowPage] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = useState(0);
  const [containerHeight, setContainerHeight] = useState(0);

  // Measured before paint: the first frame must not stack panes it is about to put side by side.
  useLayoutEffect(() => {
    const element = containerRef.current;
    if (element === null) return;
    const update = (): void => {
      setContainerWidth(element.clientWidth);
      setContainerHeight(element.clientHeight);
    };
    update();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const model = resolveNarrowPaneModel({ cells, compact, containerWidth, narrowPage, template });
  const { pageCount, pageIndex, cells: pagedCells, effectiveTemplate } = model;
  const count = pagedCells.length;
  const first = pagedCells[0];
  const pager = <NarrowPanePager page={pageIndex} pageCount={pageCount} onChange={setNarrowPage} />;

  useEffect(() => {
    setNarrowPage((current) => Math.min(current, Math.max(0, pageCount - 1)));
  }, [pageCount]);

  if (count >= 2 && !occupied && !slotsRevealed && pagedCells.every((cell) => cell.session === null)) {
    return (
      <Suspense fallback={null}>
        <SplitViewEmptyState
          onCreateSplitView={onCreateNamedPane}
          onShowSlots={() => setSlotsRevealed(true)}
        />
      </Suspense>
    );
  }
  if (count <= 1 || first === undefined) {
    return (
      <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {pager}
        {first !== undefined ? renderCell(first) : null}
      </div>
    );
  }

  const sideBySide = compact && compactPanesSideBySide(template, containerWidth, containerHeight);
  const compactKey = sideBySide ? 'compact-cols' : 'compact-rows';
  const topologyKeyPrefix = `${compact ? compactKey : effectiveTemplate}:${count}:${effectiveTemplate === template ? 'base' : 'degraded'}:page-${pageIndex}`;
  const rootNode = resolveSplitLayoutNode(pagedCells, effectiveTemplate, compact, sideBySide);

  const renderSplit = (node: PaneLayoutSplitNode, depthKey: string, root: boolean): ReactNode => {
    const activeChildren = node.children.filter((child) =>
      child.type === 'slot' ? narrowPaneCell(cells, model, child.slotIndex) !== undefined : true,
    );

    if (activeChildren.length === 1 && activeChildren[0]?.type === 'slot') {
      const onlyCell = narrowPaneCell(cells, model, activeChildren[0].slotIndex);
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
                const cell = narrowPaneCell(cells, model, child.slotIndex);
                return cell !== undefined ? renderCell(cell) : null;
              })()
            : renderSplit(child, child.id, false)
        }
      />
    );
  };

  if (rootNode.type === 'slot') {
    const singleCell = narrowPaneCell(cells, model, rootNode.slotIndex) ?? first;
    return (
      <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {pager}
        {renderCell(singleCell)}
      </div>
    );
  }

  return (
    <div ref={containerRef} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {pager}
      {renderSplit(rootNode, 'root', true)}
    </div>
  );
}
