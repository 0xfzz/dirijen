import { errorMessage, MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Alert, AlertDescription, Badge, SearchInput } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { FileArchive, File as FileIcon, Folder, SpinnerGap } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MAX_ARCHIVE_FETCH_BYTES, type ParsedArchive, readArchiveEntries } from './archive-reader.ts';

import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export interface ArchivePreviewProps {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
}

/**
 * Lightweight, light-DOM archive contents viewer for `.zip`, `.tar`, `.tar.gz`, `.tgz`, and `.gz`.
 */
export function ArchivePreview({ file, url, downloadUrl, mentionLabel }: ArchivePreviewProps) {
  const [archive, setArchive] = useState<ParsedArchive | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  useEffect(() => {
    const controller = new AbortController();
    setArchive(null);
    setError(null);

    if (file.size !== undefined && file.size > MAX_ARCHIVE_FETCH_BYTES) {
      setError(
        `Archive exceeds ${formatFileSize(MAX_ARCHIVE_FETCH_BYTES, { empty: '—', preciseKb: true }) ?? '—'} inline inspection limit.`,
      );
      return () => controller.abort();
    }

    void fetch(url, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const buf = await res.arrayBuffer();
        const parsed = await readArchiveEntries(file.name, new Uint8Array(buf));
        if (!controller.signal.aborted) {
          setArchive(parsed);
        }
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(errorMessage(err, 'Failed to inspect archive.'));
      });

    return () => controller.abort();
  }, [file.name, file.size, url]);

  const filteredEntries = useMemo(() => {
    if (!archive) return [];
    const trimmed = query.trim().toLowerCase();
    if (trimmed === '') return archive.entries;
    return archive.entries.filter((entry) => entry.path.toLowerCase().includes(trimmed));
  }, [archive, query]);

  if (error !== null) {
    return (
      <QuickLookPedestal file={file} downloadUrl={downloadUrl} mentionLabel={mentionLabel} note={error} />
    );
  }

  if (archive === null) {
    return (
      <div
        className="flex min-h-0 flex-1 items-center justify-center gap-2 p-6 text-ui-sm text-muted-foreground"
        data-ui="archive-preview-loading"
      >
        <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
        <span>Inspecting archive contents…</span>
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="archive-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <FileArchive size={15} className="shrink-0 text-muted-foreground" aria-hidden="true" />
        <Badge variant="secondary" size="xs" mono className="uppercase tracking-wider">
          {archive.format}
        </Badge>
        <Badge variant="outline" size="xs" className="tabular-nums">
          {filteredEntries.length}
          {filteredEntries.length !== archive.entries.length ? ` / ${archive.entries.length}` : ''} entries
        </Badge>
        <SearchInput
          value={query}
          onValueChange={setQuery}
          placeholder="Filter entries…"
          aria-label="Filter archive entries"
          clearLabel="Clear entry filter"
          className="h-7 w-40 max-w-full text-ui-xs touch-or-compact:h-9 touch-or-compact:text-ui-xl @[28rem]/inspector:w-52"
        />
        <ZoomToolbarControls zoom={zoom} className="ml-auto" />
      </div>

      {archive.truncated ? (
        <Alert variant="warning" size="strip">
          <AlertDescription className="text-ui-2xs">
            Archive listing truncated for safety (showing initial entries).
          </AlertDescription>
        </Alert>
      ) : null}

      <div
        ref={zoom.attachContainer}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain p-3"
      >
        <div style={zoomStyleForScale(zoom.scale)} className="min-w-0">
          {filteredEntries.length === 0 ? (
            <div className="py-8 text-center text-ui-sm text-muted-foreground">
              No matching archive entries.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-border bg-card">
              <table className="w-full border-collapse text-left text-ui-xs">
                <thead className="sticky top-0 z-10 border-b border-border bg-muted text-ui-2xs uppercase tracking-wider text-muted-foreground">
                  <tr>
                    <th className="px-3 py-2 font-medium">Entry</th>
                    <th className="px-3 py-2 text-right font-medium">Size</th>
                    <th className="hidden px-3 py-2 text-right font-medium @[28rem]/inspector:table-cell">
                      Compressed
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {filteredEntries.map((entry) => (
                    <tr
                      key={`${entry.path}:${entry.size}:${entry.isDirectory ? 'd' : 'f'}`}
                      className="hover:bg-muted/30"
                    >
                      <td className="max-w-50 px-3 py-1.5 font-mono text-ui-xs text-foreground @[28rem]/inspector:max-w-none">
                        <div className="flex items-center gap-2 truncate">
                          {entry.isDirectory ? (
                            <Folder size={13} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                          ) : (
                            <FileIcon
                              size={13}
                              className="shrink-0 text-muted-foreground"
                              aria-hidden="true"
                            />
                          )}
                          <span className="truncate">{entry.path}</span>
                        </div>
                      </td>
                      <td className="whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted-foreground">
                        {entry.isDirectory
                          ? '—'
                          : (formatFileSize(entry.size, { empty: '—', preciseKb: true }) ?? '—')}
                      </td>
                      <td className="hidden whitespace-nowrap px-3 py-1.5 text-right tabular-nums text-muted-foreground @[28rem]/inspector:table-cell">
                        {entry.compressedSize !== null && !entry.isDirectory
                          ? (formatFileSize(entry.compressedSize, { empty: '—', preciseKb: true }) ?? '—')
                          : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
