import { Warning } from '@phosphor-icons/react';
import { useState } from 'react';
import { SegmentedControl } from '@/components/segmented-control.tsx';
import { Button } from '@/components/ui/button.tsx';
import { Markdown } from '@/transcript/markdown.tsx';
import { MENTION_LABEL_ATTRIBUTE } from '../../../shared/prompt-reference.ts';
import { CodePreview } from '../code-preview.tsx';
import { LARGE_MARKDOWN_CHAR_THRESHOLD } from '../code-preview-perf.ts';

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

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3 py-1.5">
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
        <span className="hidden compact:inline text-ui-2xs text-muted-foreground">
          {mode === 'rendered' ? 'Highlight text to mention' : 'Select lines or drag line numbers to mention'}
        </span>
      </div>
      {mode === 'rendered' ? (
        isLargeMarkdown && !confirmLargeRender ? (
          <div
            data-ui="files-markdown-large-guard"
            className="flex min-h-0 flex-1 items-center justify-center p-6"
          >
            <div className="max-w-sm rounded-lg border border-border bg-card p-5 text-center shadow-xs">
              <div className="mx-auto mb-3 flex size-9 items-center justify-center rounded-md bg-status-warning-soft text-warning">
                <Warning size={18} aria-hidden="true" />
              </div>
              <p className="text-ui-md font-medium text-foreground">Large Markdown document</p>
              <p className="mt-1 text-ui-xs text-muted-foreground">
                This file is {Math.round(text.length / 1024).toLocaleString()} KiB. Opened in virtualized
                Source mode to avoid slowing down the browser.
              </p>
              <div className="mt-4 flex items-center justify-center gap-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setMode('source')}>
                  View source
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  onClick={() => setConfirmLargeRender(true)}
                >
                  Render anyway
                </Button>
              </div>
            </div>
          </div>
        ) : (
          <div
            className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
            {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
            data-ui="files-markdown-rendered"
          >
            <Markdown text={text} />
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
