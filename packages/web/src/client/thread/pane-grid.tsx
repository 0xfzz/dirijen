import type { PaneLayoutNode, PaneLayoutSplitNode, PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import { Fragment, type ReactNode, useSyncExternalStore } from 'react';
import { Group, type Layout, Panel, Separator } from 'react-resizable-panels';
import type { GridSlotEntry } from './pane-slot-cell.tsx';
import { defaultTemplateForCount, findPaneTemplate } from './pane-template-registry.ts';

const H_SEP_CLASS =
  'w-1 shrink-0 bg-border/80 transition-colors hover:bg-ring/70 active:bg-ring data-[separator=active]:bg-ring';
const V_SEP_CLASS =
  'h-1 shrink-0 bg-border/80 transition-colors hover:bg-ring/70 active:bg-ring data-[separator=active]:bg-ring';
const V_SEP_TOUCH_CLASS =
  'flex h-2.5 shrink-0 items-center justify-center bg-border/60 transition-colors active:bg-ring/60 data-[separator=active]:bg-ring/60';

export interface PaneLayoutRendererProps {
  readonly cells: readonly GridSlotEntry[];
  readonly template: PaneTemplateId;
  readonly compact: boolean;
  readonly sizes?: Readonly<Record<string, number>> | undefined;
  readonly resetNonce: number;
  readonly onLayoutUserChange: (layout: Record<string, number>) => void;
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

  const identitySig = cells.map((c) => `${c.slotIndex}:${c.session?.id ?? 'empty'}`).join(',');
  const layoutKeyPrefix = `${compact ? 'mobile' : template}:${identitySig}:${resetNonce}`;
  const rootNode = resolveSplitLayoutNode(cells, template, compact);

  const handleChanged = (next: Layout, meta: { isUserInteraction?: boolean; requestedLayout?: Layout }) => {
    if (meta.isUserInteraction) {
      onLayoutUserChange(meta.requestedLayout ?? next);
    }
  };

  const renderSplit = (node: PaneLayoutSplitNode, depthKey: string, root: boolean): ReactNode => {
    const vertical = node.orientation === 'vertical';
    const sepClass = vertical ? (compact ? V_SEP_TOUCH_CLASS : V_SEP_CLASS) : H_SEP_CLASS;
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
      <Group
        key={`${layoutKeyPrefix}:${depthKey}`}
        id={groupId}
        orientation={node.orientation}
        className={root ? 'min-h-0 flex-1' : 'h-full min-h-0'}
        defaultLayout={resolveGroupLayout(sizes, defaults)}
        onLayoutChanged={handleChanged}
      >
        {activeChildren.map((child, idx) => {
          const minSize = String(child.minSize ?? 18);
          const content =
            child.type === 'slot'
              ? (() => {
                  const cell = cells[child.slotIndex];
                  return cell !== undefined ? renderCell(cell) : null;
                })()
              : renderSplit(child, child.id, false);

          return (
            <Fragment key={child.id}>
              {idx > 0 ? (
                <Separator className={sepClass}>
                  {vertical && compact ? (
                    <span className="h-1 w-9 rounded-full bg-muted-foreground/40" aria-hidden="true" />
                  ) : null}
                </Separator>
              ) : null}
              <Panel id={child.id} minSize={minSize} className="min-h-0 min-w-0">
                {content}
              </Panel>
            </Fragment>
          );
        })}
      </Group>
    );
  };

  if (rootNode.type === 'slot') {
    const singleCell = cells[rootNode.slotIndex] ?? first;
    return <div className="flex min-h-0 flex-1 flex-col">{renderCell(singleCell)}</div>;
  }

  return renderSplit(rootNode, 'root', true);
}
