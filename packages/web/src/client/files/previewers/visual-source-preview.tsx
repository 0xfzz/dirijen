import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { SegmentedControl } from '@dirijen/web-sdk/ui';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { UnifiedDiffTable } from '@/git/diff-tables.tsx';
import { parseGitPatches } from '@/git/patch-parser.ts';
import { tokenizeCodeLine } from '@/transcript/code-highlight.tsx';
import { Markdown } from '@/transcript/markdown.tsx';
import { CodePreview } from '../code-preview.tsx';
import { ImagePreview } from './image-preview.tsx';
import type { FileRef } from './types.tsx';
import { QuickLookPedestal } from './unsupported-preview.tsx';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export interface VisualOrSourcePreviewProps {
  readonly sessionId?: string | undefined;
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly text: string;
  readonly binary: boolean;
  readonly truncated?: boolean | undefined;
}

interface VisualRendererContext {
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly text: string;
}

type VisualRenderer = (ctx: VisualRendererContext) => ReactNode;

const EMPTY_SELECTED_ROWS = new Set<string>();
const EMPTY_WORD_HIGHLIGHTS: ReadonlyMap<string, { start: number; end: number }> = new Map();
const NOOP = (): void => {};

function HtmlSandboxPreview({
  text,
  title,
  mentionLabel,
}: {
  text: string;
  title: string;
  mentionLabel: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="html-rendered-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <div className="flex shrink-0 items-center justify-end min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <ZoomToolbarControls zoom={zoom} />
      </div>
      <div
        ref={zoom.attachContainer}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain p-3"
      >
        <div style={zoomStyleForScale(zoom.scale)} className="h-full min-h-[420px]">
          <iframe
            title={title}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={text}
            className="h-full w-full rounded-lg border border-border bg-card"
          />
        </div>
      </div>
    </div>
  );
}

function PatchRenderedPreview({ text, mentionLabel }: { text: string; mentionLabel: string }) {
  const files = useMemo(() => parseGitPatches(text), [text]);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="patch-rendered-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <span className="text-ui-2xs text-muted-foreground">{files.length} changed file(s)</span>
        <ZoomToolbarControls zoom={zoom} />
      </div>
      <div
        ref={zoom.attachContainer}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain p-3"
      >
        <div style={zoomStyleForScale(zoom.scale)} className="space-y-4">
          {files.length === 0 ? (
            <div className="py-6 text-center text-ui-sm text-muted-foreground">No patch hunks found.</div>
          ) : (
            files.map((patchFile) => {
              const rows = patchFile.hunks.flatMap((h) => h.rows);
              return (
                <div
                  key={`${patchFile.prevName ?? ''}:${patchFile.name}`}
                  className="overflow-hidden rounded-lg border border-border bg-card"
                >
                  <div className="border-b border-border bg-muted/40 px-3 py-1.5 font-mono text-ui-xs font-medium text-foreground">
                    {patchFile.name}
                  </div>
                  <div className="overflow-x-auto">
                    <UnifiedDiffTable
                      rows={rows}
                      selectedRows={EMPTY_SELECTED_ROWS}
                      wordHighlightByKey={EMPTY_WORD_HIGHLIGHTS}
                      language="diff"
                      wrap={false}
                      onRowPress={NOOP}
                      onRowEnter={NOOP}
                      onRowClick={NOOP}
                    />
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}

interface NotebookOutput {
  readonly text?: string | readonly string[] | undefined;
  readonly data?: Readonly<Record<string, string | readonly string[]>> | undefined;
}

interface NotebookCell {
  readonly cell_type?: string | undefined;
  readonly source?: string | readonly string[] | undefined;
  readonly outputs?: readonly NotebookOutput[] | undefined;
}

function joinNotebookField(value: string | readonly string[] | undefined): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.join('');
  return '';
}

function NotebookPreview({ text, mentionLabel }: { text: string; mentionLabel: string }) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const zoom = useZoomScale({ containerRef });

  const parsed = useMemo(() => {
    try {
      const json = JSON.parse(text) as { cells?: readonly NotebookCell[] };
      if (!Array.isArray(json.cells)) return null;
      return json.cells.map((cell, idx) => ({
        cell,
        key: `cell-${idx + 1}-${cell.cell_type ?? 'code'}`,
        labelNumber: idx + 1,
      }));
    } catch {
      return null;
    }
  }, [text]);

  if (parsed === null) {
    return (
      <div className="p-4 text-ui-sm text-muted-foreground">
        Invalid notebook JSON. Switch to Source mode to inspect raw contents.
      </div>
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col overflow-hidden bg-background"
      data-ui="notebook-rendered-preview"
      {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
    >
      <div className="flex shrink-0 items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        <span className="text-ui-2xs text-muted-foreground">{parsed.length} cell(s)</span>
        <ZoomToolbarControls zoom={zoom} />
      </div>
      <div
        ref={zoom.attachContainer}
        data-no-swipe="true"
        className="min-h-0 flex-1 overflow-auto overscroll-x-contain p-3 compact:p-4"
      >
        <div style={zoomStyleForScale(zoom.scale)} className="mx-auto max-w-4xl space-y-3">
          {parsed.map(({ cell, key, labelNumber }) => {
            const source = joinNotebookField(cell.source);
            const cellType = cell.cell_type ?? 'code';
            const lines = source.split('\n').map((line, n) => ({ line, key: `${key}-l${n}` }));
            const outputs: readonly { readonly out: NotebookOutput; readonly key: string }[] = Array.isArray(
              cell.outputs,
            )
              ? cell.outputs.map((out: NotebookOutput, n: number) => ({ out, key: `${key}-o${n}` }))
              : [];
            return (
              <div key={key} className="rounded-lg border border-border bg-card p-3">
                <div className="mb-1.5 text-ui-2xs font-medium uppercase tracking-wider text-muted-foreground">
                  {cellType} [{labelNumber}]
                </div>
                {cellType === 'markdown' ? (
                  <Markdown text={source} />
                ) : (
                  <pre className="overflow-x-auto rounded bg-muted/40 p-2.5 font-mono text-ui-xs leading-5">
                    {lines.map((entry) => (
                      <div key={entry.key}>
                        {entry.line === '' ? ' ' : tokenizeCodeLine(entry.line, 'python')}
                      </div>
                    ))}
                  </pre>
                )}
                {outputs.length > 0 ? (
                  <div className="mt-2 space-y-2 border-t border-border/70 pt-2">
                    {outputs.map(({ out, key: outKey }) => {
                      const png = joinNotebookField(out.data?.['image/png']);
                      if (png !== '') {
                        return (
                          <img
                            key={outKey}
                            src={`data:image/png;base64,${png.trim()}`}
                            alt={`Cell ${labelNumber} output`}
                            className="max-h-96 max-w-full rounded border border-border bg-card"
                          />
                        );
                      }
                      const outText =
                        joinNotebookField(out.text) || joinNotebookField(out.data?.['text/plain']);
                      if (outText === '') return null;
                      return (
                        <pre key={outKey} className="overflow-x-auto text-ui-xs text-muted-foreground">
                          {outText}
                        </pre>
                      );
                    })}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

const VISUAL_RENDERERS: Readonly<Record<string, VisualRenderer>> = {
  '.svg': ({ file, url, downloadUrl, mentionLabel }) => (
    <ImagePreview
      file={file}
      url={url}
      name={file.name}
      downloadUrl={downloadUrl}
      mentionLabel={mentionLabel}
    />
  ),
  '.html': ({ file, text, mentionLabel }) => (
    <HtmlSandboxPreview text={text} title={file.name} mentionLabel={mentionLabel} />
  ),
  '.htm': ({ file, text, mentionLabel }) => (
    <HtmlSandboxPreview text={text} title={file.name} mentionLabel={mentionLabel} />
  ),
  '.diff': ({ text, mentionLabel }) => <PatchRenderedPreview text={text} mentionLabel={mentionLabel} />,
  '.patch': ({ text, mentionLabel }) => <PatchRenderedPreview text={text} mentionLabel={mentionLabel} />,
  '.ipynb': ({ text, mentionLabel }) => <NotebookPreview text={text} mentionLabel={mentionLabel} />,
};

function fileExtension(name: string): string {
  const dot = name.lastIndexOf('.');
  return dot >= 0 ? name.slice(dot).toLowerCase() : '';
}

/**
 * Dual-mode preview for visual source files (`.svg`, `.html`, `.diff`, `.ipynb`,
 * `.mmd`, etc.) with `Rendered` / `Source` toggle.
 */
export function VisualOrSourcePreview({
  file,
  url,
  downloadUrl,
  mentionLabel,
  text,
  binary,
  truncated = false,
}: VisualOrSourcePreviewProps) {
  const ext = fileExtension(file.name);
  const visualRenderer = VISUAL_RENDERERS[ext];
  const hasRenderedView = visualRenderer !== undefined;
  const [mode, setMode] = useState<'rendered' | 'source'>(() => (hasRenderedView ? 'rendered' : 'source'));

  if (binary) {
    return (
      <QuickLookPedestal
        file={file}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
        note="Binary content."
      />
    );
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden" data-ui="visual-source-preview">
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 min-h-9 border-b border-border bg-background/95 px-3 py-1.5">
        {hasRenderedView ? (
          <SegmentedControl
            size="xs"
            aria-label="Visual source mode"
            value={mode}
            onValueChange={setMode}
            options={[
              { value: 'rendered', label: 'Rendered' },
              { value: 'source', label: 'Source' },
            ]}
          />
        ) : (
          <span className="text-ui-2xs text-muted-foreground">Source view</span>
        )}
      </div>
      {mode === 'rendered' && visualRenderer ? (
        visualRenderer({ file, url, downloadUrl, mentionLabel, text })
      ) : (
        <CodePreview
          key={`${file.path}-source`}
          text={text}
          filename={file.name}
          mentionLabel={mentionLabel}
          truncated={truncated}
        />
      )}
    </div>
  );
}
