import type { PaneTemplateId } from '@dirijen/web-sdk';
import { getPaneTemplatesSnapshot, subscribePaneTemplates } from '@dirijen/web-sdk/client';
import { cn } from '@dirijen/web-sdk/ui/utils';
import { useSyncExternalStore } from 'react';
import { findPaneTemplate } from './pane-template-registry.ts';

/**
 * Data-driven miniature layout schematic interpreted directly from each
 * template's `PaneTemplatePreviewSpec`, supporting both built-in and
 * plugin-registered pane templates without conditional branches.
 */
export function PaneTemplatePreview({
  template,
  size = 'sm',
  className,
}: {
  readonly template: PaneTemplateId;
  readonly size?: 'sm' | 'md';
  readonly className?: string;
}) {
  useSyncExternalStore(subscribePaneTemplates, getPaneTemplatesSnapshot, getPaneTemplatesSnapshot);
  const spec = findPaneTemplate(template) ?? findPaneTemplate('grid-2x2');
  const preview = spec?.preview ?? { cols: 2, rows: 2, cells: [{}, {}, {}, {}] };
  const frameClass = size === 'md' ? 'h-7 w-10 gap-0.5 p-0.5' : 'h-4 w-5 gap-px p-px';

  const cells = preview.cells.map((cell, n) => ({
    key: `${String(spec?.id ?? template)}-${cell.colSpan ?? 1}x${cell.rowSpan ?? 1}-${n}`,
    colSpan: cell.colSpan,
    rowSpan: cell.rowSpan,
  }));

  return (
    <span
      aria-hidden="true"
      style={{
        gridTemplateColumns: `repeat(${preview.cols}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${preview.rows}, minmax(0, 1fr))`,
      }}
      className={cn('inline-grid rounded-xs border border-current/35', frameClass, className)}
    >
      {cells.map((cell) => (
        <span
          key={cell.key}
          style={{
            ...(cell.colSpan ? { gridColumn: `span ${cell.colSpan} / span ${cell.colSpan}` } : {}),
            ...(cell.rowSpan ? { gridRow: `span ${cell.rowSpan} / span ${cell.rowSpan}` } : {}),
          }}
          className="rounded-[1.5px] bg-current opacity-65"
        />
      ))}
    </span>
  );
}
