import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Button } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { ArrowSquareOut, Binary, SpinnerGap } from '@phosphor-icons/react';
import { useMemo, useRef } from 'react';
import { LINE_HEIGHT_PX, VIRTUALIZE_LINE_THRESHOLD } from '../code-preview-perf.ts';
import { useVirtualCodeWindow } from '../use-virtual-code-window.ts';

import { type FileFetchPort, useFileFetchPort } from './fetch-port.tsx';
import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { usePreviewRequest } from './use-preview-request.ts';
import { useZoomScale, ZoomToolbarControls } from './zoom.tsx';

const HEX_PREFIX_LIMIT_BYTES = 64 * 1024;
const BYTES_PER_ROW = 16;

interface HexRow {
  readonly offsetHex: string;
  readonly hexBytes: string;
  readonly ascii: string;
}

function formatHexRows(bytes: Uint8Array): readonly HexRow[] {
  const rows: HexRow[] = [];
  for (let offset = 0; offset < bytes.length; offset += BYTES_PER_ROW) {
    const slice = bytes.subarray(offset, offset + BYTES_PER_ROW);
    const hexParts: string[] = [];
    let ascii = '';
    for (let i = 0; i < BYTES_PER_ROW; i += 1) {
      if (i < slice.length) {
        const b = slice[i] ?? 0;
        hexParts.push(b.toString(16).padStart(2, '0'));
        ascii += b >= 0x20 && b <= 0x7e ? String.fromCharCode(b) : '.';
      } else {
        hexParts.push('  ');
      }
      if (i === 7) hexParts.push('');
    }
    rows.push({
      offsetHex: offset.toString(16).padStart(8, '0'),
      hexBytes: hexParts.join(' '),
      ascii,
    });
  }
  return rows;
}

export interface BinaryHexPreviewProps {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly fetchPort?: FileFetchPort | undefined;
}

/**
 * Bounded, virtualized 16-byte hex/ASCII inspector for arbitrary binary files.
 */
export function BinaryHexPreview({
  file,
  url,
  downloadUrl,
  mentionLabel,
  fetchPort: explicitFetchPort,
}: BinaryHexPreviewProps) {
  const fetchPort = useFileFetchPort(explicitFetchPort);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  const { data: loaded, error } = usePreviewRequest<{
    readonly bytes: Uint8Array;
    readonly truncated: boolean;
  }>({
    deps: [fetchPort, file.size, url],
    errorFallback: 'Failed to read binary prefix.',
    load: async (signal) => {
      const res = await fetchPort.load({
        url,
        headers: { Range: `bytes=0-${HEX_PREFIX_LIMIT_BYTES - 1}` },
        signal,
      });
      if (!res.ok && res.status !== 206) throw new Error(`HTTP ${res.status}`);
      const buf = await res.arrayBuffer();
      const raw = new Uint8Array(buf);
      const clipped = raw.length > HEX_PREFIX_LIMIT_BYTES ? raw.subarray(0, HEX_PREFIX_LIMIT_BYTES) : raw;
      const hasMore =
        raw.length > HEX_PREFIX_LIMIT_BYTES ||
        (file.size !== undefined && file.size > HEX_PREFIX_LIMIT_BYTES) ||
        res.status === 206;
      return { bytes: clipped, truncated: hasMore };
    },
  });
  const bytes = loaded?.bytes ?? null;
  const truncated = loaded?.truncated ?? false;

  const rows = useMemo(() => (bytes ? formatHexRows(bytes) : []), [bytes]);
  const lineHeightPx = Math.max(14, Math.round(LINE_HEIGHT_PX * zoom.scale));
  const codeFontSizePx = Math.max(9, Math.round(12 * zoom.scale));
  const useVirtual = rows.length >= VIRTUALIZE_LINE_THRESHOLD;
  const { virtualWindow, handleScroll } = useVirtualCodeWindow({
    containerRef,
    lineCount: rows.length,
    lineHeightPx,
    useVirtual,
    useWrappedChunk: false,
  });

  if (error !== null) {
    return (
      <QuickLookPedestal file={file} downloadUrl={downloadUrl} mentionLabel={mentionLabel} note={error} />
    );
  }

  if (bytes === null) {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-ui-sm text-muted-foreground"
        data-ui="binary-preview-loading"
      >
        <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
        <span>Reading binary header…</span>
      </div>
    );
  }

  const visibleRows = virtualWindow ? rows.slice(virtualWindow.startIndex, virtualWindow.endIndex) : rows;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="binary-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <Binary size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className="text-ui-xs font-medium text-muted-foreground">
          Hex · {formatFileSize(bytes.byteLength, { empty: '—', preciseKb: true }) ?? '—'}
          {file.size !== undefined && file.size > bytes.byteLength
            ? ` / ${formatFileSize(file.size, { empty: '—', preciseKb: true }) ?? '—'}`
            : ''}
        </span>
        <Button asChild variant="ghost" size="xs" className="gap-1">
          <a href={downloadUrl} download={file.name}>
            <ArrowSquareOut size={12} aria-hidden="true" />
            <span>Download</span>
          </a>
        </Button>
        <ZoomToolbarControls zoom={zoom} className="ml-auto" />
      </div>

      {truncated ? (
        <Alert variant="warning" size="strip">
          <AlertDescription className="text-ui-xs">
            {`Showing first ${formatFileSize(HEX_PREFIX_LIMIT_BYTES, { empty: '—', preciseKb: true }) ?? '—'} of binary file.`}
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        ref={zoom.attachContainer}
        data-no-swipe="true"
        onScroll={handleScroll}
        style={
          zoom.scale !== 1 ? { fontSize: `${codeFontSizePx}px`, lineHeight: `${lineHeightPx}px` } : undefined
        }
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain bg-card/30 p-3 type-code select-text"
      >
        <div className="min-w-max">
          {virtualWindow && virtualWindow.topSpacerPx > 0 ? (
            <div style={{ height: virtualWindow.topSpacerPx }} aria-hidden="true" />
          ) : null}
          {visibleRows.map((row) => (
            <div
              key={row.offsetHex}
              style={{ height: lineHeightPx, lineHeight: `${lineHeightPx}px` }}
              className="flex items-center gap-4 whitespace-pre hover:bg-muted/40"
            >
              <span className="text-muted-foreground">{row.offsetHex}</span>
              <span className="text-foreground">{row.hexBytes}</span>
              <span className="border-l border-border pl-3 text-muted-foreground">{row.ascii}</span>
            </div>
          ))}
          {virtualWindow && virtualWindow.bottomSpacerPx > 0 ? (
            <div style={{ height: virtualWindow.bottomSpacerPx }} aria-hidden="true" />
          ) : null}
        </div>
      </div>
    </div>
  );
}
