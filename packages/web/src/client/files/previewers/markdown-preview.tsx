import { MENTION_LABEL_ATTRIBUTE } from '@dirijen/web-sdk';
import { Button, EmptyState, PanelHeaderBar, SegmentedControl } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { Warning } from '@phosphor-icons/react';
import { useRef, useState } from 'react';
import { Markdown } from '@/transcript/markdown.tsx';
import { CodePreview } from '../code-preview.tsx';
import { LARGE_MARKDOWN_CHAR_THRESHOLD } from '../code-preview-perf.ts';
import { useZoomScale, ZoomToolbarControls, zoomStyleForScale } from './zoom.tsx';

export function MarkdownPreview({
  text,
  filename,
  mentionLabel,
  truncated = false,
}: {
  text: string;
  filename: string;
  mentionLabel: string;
  truncated?: boolean | undefined;
}) {
  const isLargeMarkdown = text.length > LARGE_MARKDOWN_CHAR_THRESHOLD;
  const [mode, setMode] = useState<'rendered' | 'source'>(() => (isLargeMarkdown ? 'source' : 'rendered'));
  const [confirmLargeRender, setConfirmLargeRender] = useState(false);
  const renderedRef = useRef<HTMLDivElement>(null);
  const zoom = useZoomScale({
    enabled: mode === 'rendered' && (!isLargeMarkdown || confirmLargeRender),
    containerRef: renderedRef,
    minScale: 0.75,
    maxScale: 2.5,
    step: 0.25,
  });

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <PanelHeaderBar justify="between" wrap>
        <SegmentedControl
          size="xs"
          aria-label="Markdown view mode"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'rendered', label: 'Rendered' },
            { value: 'source', label: 'Source' },
          ]}
        />
        <div className="flex items-center gap-2">
          <span className="hidden @[480px]/inspector:inline text-ui-xs text-muted-foreground">
            {mode === 'rendered'
              ? 'Highlight text to mention'
              : 'Select lines or drag line numbers to mention'}
          </span>
          {mode === 'rendered' ? <ZoomToolbarControls zoom={zoom} /> : null}
        </div>
      </PanelHeaderBar>
      {mode === 'rendered' ? (
        isLargeMarkdown && !confirmLargeRender ? (
          <div
            data-ui="files-markdown-large-guard"
            className="flex min-h-0 flex-1 items-center justify-center p-6"
          >
            <EmptyState
              icon={<Warning size={20} aria-hidden="true" />}
              title="Large Markdown document"
              hint={`This file is ${formatFileSize(text.length, { empty: '—', preciseKb: true }) ?? '—'}. Opened in virtualized Source mode to avoid slowing down the browser.`}
              action={
                <div className="flex flex-wrap items-center justify-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    responsiveTouch
                    onClick={() => setMode('source')}
                  >
                    View source
                  </Button>
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    responsiveTouch
                    onClick={() => setConfirmLargeRender(true)}
                  >
                    Render anyway
                  </Button>
                </div>
              }
            />
          </div>
        ) : (
          <div
            ref={zoom.attachContainer}
            data-no-swipe="true"
            className="min-h-0 flex-1 overflow-auto overscroll-x-contain px-5 py-4"
            {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
            data-ui="files-markdown-rendered"
          >
            <div style={zoomStyleForScale(zoom.scale)} className="min-w-0">
              <Markdown text={text} />
            </div>
          </div>
        )
      ) : (
        <CodePreview
          key={filename}
          text={text}
          filename={filename}
          mentionLabel={mentionLabel}
          truncated={truncated}
        />
      )}
    </div>
  );
}
