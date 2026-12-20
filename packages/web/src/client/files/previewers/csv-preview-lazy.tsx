import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Alert, AlertDescription, SegmentedControl } from '@dirijen/web-sdk/ui';
import { useMemo, useRef, useState } from 'react';
import { parseCsvRows } from '@/lib/engines/csv.ts';
import { CodePreview } from '../code-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export default function CsvPreview({
  text,
  filename,
  mentionLabel,
}: {
  text: string;
  filename: string;
  mentionLabel: string;
}) {
  const [mode, setMode] = useState<'table' | 'source'>('table');
  const tableContainerRef = useRef<HTMLDivElement>(null);
  const zoom = useZoomScale({
    enabled: mode === 'table',
    containerRef: tableContainerRef,
    minScale: 0.5,
    maxScale: 2.5,
    step: 0.25,
  });
  const delimiter: ',' | '\t' = filename.toLowerCase().endsWith('.tsv') ? '\t' : ',';
  const table = useMemo(() => {
    const allRows = parseCsvRows(text, { delimiter, maxRows: 501 });
    const truncated = allRows.length > 500;
    const rawRows = truncated ? allRows.slice(0, 500) : allRows;
    const rawHeader = rawRows[0] ?? [];
    const headerCols = rawHeader.map((label, pos) => ({ key: `h-${pos + 1}`, label }));
    const dataRows = rawRows.slice(1).map((cells, rPos) => ({
      rowNumber: rPos + 1,
      key: `r-${rPos + 1}`,
      cells: headerCols.map((col, cPos) => ({
        key: `c-${rPos + 1}-${col.key}`,
        value: cells[cPos] ?? '',
      })),
    }));
    return { headerCols, dataRows, truncated };
  }, [text, delimiter]);

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <SegmentedControl
          size="xs"
          aria-label="CSV view mode"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'table', label: 'Table' },
            { value: 'source', label: 'Source' },
          ]}
        />
        <div className="flex items-center gap-2">
          <span className="font-mono text-ui-2xs text-muted-foreground tabular-nums">
            {table.dataRows.length} rows · {table.headerCols.length} cols
          </span>
          {mode === 'table' ? <ZoomToolbarControls zoom={zoom} /> : null}
        </div>
      </div>
      {mode === 'source' ? (
        <CodePreview key={filename} text={text} filename={filename} mentionLabel={mentionLabel} />
      ) : (
        <>
          {table.truncated ? (
            <Alert variant="warning" size="strip">
              <AlertDescription className="text-ui-2xs">
                Showing first 500 rows — switch to Source to inspect the full file.
              </AlertDescription>
            </Alert>
          ) : null}
          <div
            ref={zoom.attachContainer}
            data-no-swipe="true"
            className="min-h-0 flex-1 overflow-auto overscroll-x-contain bg-background"
            {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
          >
            <div style={zoomStyleForScale(zoom.scale)} className="min-w-max">
              <table className="w-full border-collapse text-left font-mono text-ui-xs">
                <thead className="sticky top-0 z-10 bg-muted">
                  <tr className="border-b border-border">
                    <th className="w-10 border-r border-border px-2 py-1.5 text-right text-ui-2xs font-medium text-muted-foreground">
                      #
                    </th>
                    {table.headerCols.map((col) => (
                      <th
                        key={col.key}
                        className="border-r border-border-subtle px-3 py-1.5 font-semibold text-foreground"
                      >
                        {col.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-border-subtle">
                  {table.dataRows.map((row) => (
                    <tr key={row.key} className="hover:bg-accent/30">
                      <td className="border-r border-border-subtle px-2 py-1 text-right text-ui-2xs tabular-nums text-muted-foreground">
                        {row.rowNumber}
                      </td>
                      {row.cells.map((cell) => (
                        <td
                          key={cell.key}
                          className="max-w-72 truncate border-r border-border-subtle px-3 py-1 text-foreground"
                        >
                          {cell.value}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
