import type { PaneLayoutNode, PaneTemplateId } from '@dirijen/web-sdk';
import type { Layout } from 'react-resizable-panels';
import type { GridSlotEntry } from '../thread/pane-slot-cell.tsx';
import { defaultTemplateForCount, findPaneTemplate } from '../thread/pane-template-registry.ts';

/** Pure split-layout math for the pane grid; kept out of `thread/` to respect its line budget. */

export function buildSplitDefaults(children: readonly PaneLayoutNode[]): Record<string, number> {
  const equal = Math.round((100 / Math.max(1, children.length)) * 100) / 100;
  const out: Record<string, number> = {};
  for (const child of children) {
    out[child.id] = child.defaultSize ?? equal;
  }
  return out;
}

export function resolveGroupLayout(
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

export function degradeTemplateForNarrow(
  template: PaneTemplateId,
  cellCount: number,
  containerWidth: number,
): PaneTemplateId {
  if (containerWidth <= 0) return template;
  if (template === 'cols-2' && cellCount <= 2 && containerWidth < 560) return 'rows-2';
  if (template === 'cols-3' && cellCount <= 3 && containerWidth < 760) return 'top-2-bottom-1';
  return template;
}

/** Visible simultaneous panes by actual workspace width, not the outer window alone. */
export function narrowPaneCapacity(containerWidth: number): 1 | 2 | 4 {
  if (containerWidth < 768) return 1;
  if (containerWidth < 1100) return 2;
  return 4;
}

export interface NarrowPaneModel {
  readonly capacity: 1 | 2 | 4;
  readonly pageCount: number;
  readonly pageIndex: number;
  readonly cells: readonly GridSlotEntry[];
  readonly effectiveTemplate: PaneTemplateId;
}

/** Pages saved slots without changing their original identities or focus targets. */
export function resolveNarrowPaneModel({
  cells,
  compact,
  containerWidth,
  narrowPage,
  template,
}: {
  readonly cells: readonly GridSlotEntry[];
  readonly compact: boolean;
  readonly containerWidth: number;
  readonly narrowPage: number;
  readonly template: PaneTemplateId;
}): NarrowPaneModel {
  const capacity = compact || containerWidth <= 0 ? 4 : narrowPaneCapacity(containerWidth);
  const pageCount = compact ? 1 : Math.ceil(cells.length / capacity);
  const pageIndex = Math.min(narrowPage, Math.max(0, pageCount - 1));
  const pagedCells =
    !compact && containerWidth > 0 && cells.length > capacity
      ? cells.slice(pageIndex * capacity, pageIndex * capacity + capacity)
      : cells;
  const effectiveTemplate = compact
    ? template
    : containerWidth > 0 && capacity < cells.length
      ? defaultTemplateForCount(pagedCells.length)
      : degradeTemplateForNarrow(template, pagedCells.length, containerWidth);
  return { capacity, pageCount, pageIndex, cells: pagedCells, effectiveTemplate };
}

/** Resolves a page-local template slot to its original saved slot. */
export function narrowPaneCell(
  cells: readonly GridSlotEntry[],
  model: NarrowPaneModel,
  slotIndex: number,
): GridSlotEntry | undefined {
  return cells[model.pageIndex * model.capacity + slotIndex];
}

/**
 * Two compact panes sit side by side only where each gets a readable column; a saved
 * two-row layout stays stacked while there is height for it.
 */
export function compactPanesSideBySide(template: PaneTemplateId, width: number, height: number): boolean {
  return width >= 560 && (template !== 'rows-2' || height < 480);
}

export function resolveSplitLayoutNode(
  cells: readonly GridSlotEntry[],
  template: PaneTemplateId,
  compact: boolean,
  sideBySide = false,
): PaneLayoutNode {
  if (compact) {
    // A compact page holds at most two panes, so it is always one split, whatever the template.
    const pair = cells.length > 1 ? findPaneTemplate(sideBySide ? 'cols-2' : 'rows-2') : undefined;
    return pair?.layout ?? { type: 'slot', id: 'slot-0', slotIndex: 0 };
  }
  const resolved = findPaneTemplate(template);
  if (resolved !== undefined && resolved.slotCount >= cells.length) {
    return resolved.layout;
  }
  const fallback = findPaneTemplate(defaultTemplateForCount(cells.length));
  return fallback?.layout ?? { type: 'slot', id: 'slot-0', slotIndex: 0 };
}
