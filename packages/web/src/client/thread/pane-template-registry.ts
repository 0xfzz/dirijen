import type { PaneTemplateId, PaneTemplateSpec } from '@dirijen/web-sdk';
import { getRegisteredPaneTemplates } from '@dirijen/web-sdk/client';

/**
 * Declarative built-in grid template specifications. Both `PaneTemplatePreview`
 * and `PaneResizableGrid` interpret this table uniformly so new or plugin-provided
 * layouts never require hardcoded conditional branches.
 */
export const DEFAULT_PANE_MIN_SIZE = 18;

export const BUILTIN_PANE_TEMPLATES: readonly PaneTemplateSpec[] = [
  {
    id: 'single',
    label: 'Single pane',
    shortLabel: 'Single',
    slotCount: 1,
    selectableInSetup: false,
    preview: { cols: 1, rows: 1, cells: [{}] },
    layout: { type: 'slot', id: 'slot-0', slotIndex: 0 },
  },
  {
    id: 'cols-2',
    label: '2 columns',
    shortLabel: '2 cols',
    slotCount: 2,
    selectableInSetup: true,
    preview: { cols: 2, rows: 1, cells: [{}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:h2',
      orientation: 'horizontal',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
        { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
      ],
    },
  },
  {
    id: 'rows-2',
    label: '2 rows',
    shortLabel: '2 rows',
    slotCount: 2,
    selectableInSetup: true,
    preview: { cols: 1, rows: 2, cells: [{}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:v2',
      orientation: 'vertical',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
        { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
      ],
    },
  },
  {
    id: 'top-2-bottom-1',
    label: '2 top + 1 bottom',
    shortLabel: '2+1 rows',
    slotCount: 3,
    selectableInSetup: true,
    preview: { cols: 2, rows: 2, cells: [{}, {}, { colSpan: 2 }] },
    layout: {
      type: 'split',
      id: 'pane-group:top-2-bottom-1',
      orientation: 'vertical',
      children: [
        {
          type: 'split',
          id: 'row-top',
          orientation: 'horizontal',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
        { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
      ],
    },
  },
  {
    id: 'top-1-bottom-2',
    label: '1 top + 2 bottom',
    shortLabel: '1+2 rows',
    slotCount: 3,
    selectableInSetup: true,
    preview: { cols: 2, rows: 2, cells: [{ colSpan: 2 }, {}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:top-1-bottom-2',
      orientation: 'vertical',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
        {
          type: 'split',
          id: 'row-bottom',
          orientation: 'horizontal',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
      ],
    },
  },
  {
    id: 'left-2-right-1',
    label: '2 left + 1 right',
    shortLabel: '2+1 cols',
    slotCount: 3,
    selectableInSetup: true,
    preview: { cols: 2, rows: 2, cells: [{}, { rowSpan: 2 }, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:left-2-right-1',
      orientation: 'horizontal',
      children: [
        {
          type: 'split',
          id: 'col-left',
          orientation: 'vertical',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
        { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
      ],
    },
  },
  {
    id: 'left-1-right-2',
    label: '1 left + 2 right',
    shortLabel: '1+2 cols',
    slotCount: 3,
    selectableInSetup: true,
    preview: { cols: 2, rows: 2, cells: [{ rowSpan: 2 }, {}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:left-1-right-2',
      orientation: 'horizontal',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
        {
          type: 'split',
          id: 'col-right',
          orientation: 'vertical',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
      ],
    },
  },
  {
    id: 'cols-3',
    label: '3 columns',
    shortLabel: '3 cols',
    slotCount: 3,
    selectableInSetup: true,
    preview: { cols: 3, rows: 1, cells: [{}, {}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:cols-3',
      orientation: 'horizontal',
      children: [
        { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 33.33, minSize: 15 },
        { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 33.34, minSize: 15 },
        { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 33.33, minSize: 15 },
      ],
    },
  },
  {
    id: 'grid-2x2',
    label: '2 × 2 grid',
    shortLabel: '2×2 grid',
    slotCount: 4,
    selectableInSetup: true,
    preview: { cols: 2, rows: 2, cells: [{}, {}, {}, {}] },
    layout: {
      type: 'split',
      id: 'pane-group:grid-2x2',
      orientation: 'vertical',
      children: [
        {
          type: 'split',
          id: 'row-top',
          orientation: 'horizontal',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-0', slotIndex: 0, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-1', slotIndex: 1, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
        {
          type: 'split',
          id: 'row-bottom',
          orientation: 'horizontal',
          defaultSize: 50,
          minSize: DEFAULT_PANE_MIN_SIZE,
          children: [
            { type: 'slot', id: 'slot-2', slotIndex: 2, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
            { type: 'slot', id: 'slot-3', slotIndex: 3, defaultSize: 50, minSize: DEFAULT_PANE_MIN_SIZE },
          ],
        },
      ],
    },
  },
] as const;

export const PANE_TEMPLATE_LIST: readonly PaneTemplateSpec[] = BUILTIN_PANE_TEMPLATES;

export const PANE_TEMPLATE_BY_ID: Readonly<Record<string, PaneTemplateSpec>> = Object.fromEntries(
  BUILTIN_PANE_TEMPLATES.map((meta) => [meta.id, meta]),
);

/** Returns all currently active pane templates (built-ins merged with plugin overrides/additions). */
export function allPaneTemplates(): readonly PaneTemplateSpec[] {
  const registered = getRegisteredPaneTemplates();
  if (registered.length === 0) return BUILTIN_PANE_TEMPLATES;
  const byId = new Map<string, PaneTemplateSpec>();
  for (const spec of BUILTIN_PANE_TEMPLATES) byId.set(spec.id, spec);
  for (const spec of registered) byId.set(spec.id, spec);
  return [...byId.values()];
}

export function findPaneTemplate(id: PaneTemplateId | undefined): PaneTemplateSpec | undefined {
  if (id === undefined) return undefined;
  const registered = getRegisteredPaneTemplates();
  for (let i = registered.length - 1; i >= 0; i -= 1) {
    if (registered[i]?.id === id) return registered[i];
  }
  return PANE_TEMPLATE_BY_ID[id];
}

export function getPaneTemplateSlotCount(id: PaneTemplateId | undefined, fallbackCount = 2): number {
  return findPaneTemplate(id)?.slotCount ?? fallbackCount;
}

export function defaultTemplateForCount(count: number): PaneTemplateId {
  if (count <= 1) return 'single';
  if (count === 2) return 'cols-2';
  if (count === 3) return 'top-2-bottom-1';
  return 'grid-2x2';
}

export function templateOptionsForCount(count: number): readonly PaneTemplateSpec[] {
  const targetSlots = count <= 1 ? 1 : count === 2 ? 2 : count === 3 ? 3 : 4;
  return allPaneTemplates().filter((item) => item.slotCount === targetSlots);
}

/** Templates selectable when configuring a Workspace Pane (supports 2–4 slot layouts). */
export function setupTemplateOptions(): readonly PaneTemplateSpec[] {
  return allPaneTemplates().filter(
    (item) => (item.selectableInSetup ?? item.slotCount >= 2) && item.slotCount >= 2,
  );
}

const SIDEBAR_BLUEPRINT_IDS: readonly PaneTemplateId[] = ['cols-2', 'left-1-right-2', 'grid-2x2'];

const PANE_BLUEPRINT_LABELS: Readonly<Partial<Record<PaneTemplateId, string>>> = {
  'cols-2': 'Side by side',
  'left-1-right-2': 'Main + 2 stack',
  'grid-2x2': '2×2 grid',
};

/**
 * The `Panes (0)` zero-state teaches layouts by showing them: the canonical
 * split schematics first, filled from any plugin-registered setup templates.
 */
export function sidebarPaneBlueprints(limit = 3): readonly PaneTemplateSpec[] {
  const options = setupTemplateOptions();
  const byId = new Map(options.map((item) => [item.id, item]));
  const preferred = SIDEBAR_BLUEPRINT_IDS.flatMap((id) => {
    const spec = byId.get(id);
    return spec === undefined ? [] : [spec];
  });
  const preferredIds = new Set(preferred.map((item) => item.id));
  const rest = options.filter((item) => !preferredIds.has(item.id));
  return [...preferred, ...rest].slice(0, limit);
}

export function paneBlueprintLabel(spec: PaneTemplateSpec): string {
  return PANE_BLUEPRINT_LABELS[spec.id] ?? spec.label;
}

export function resolveEffectiveTemplate(
  slotOrSessionCount: number,
  requested: PaneTemplateId | undefined,
  compact = false,
): PaneTemplateId {
  if (slotOrSessionCount <= 1) return 'single';
  if (compact && requested === 'rows-2') return 'rows-2';
  const valid = templateOptionsForCount(slotOrSessionCount);
  if (requested !== undefined && valid.some((item) => item.id === requested)) {
    return requested;
  }
  return defaultTemplateForCount(slotOrSessionCount);
}
