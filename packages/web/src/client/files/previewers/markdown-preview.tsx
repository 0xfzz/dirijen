import { useState } from 'react';
import { SegmentedControl } from '@/components/segmented-control.tsx';
import { Markdown } from '@/transcript/markdown.tsx';
import { MENTION_LABEL_ATTRIBUTE } from '../../../shared/prompt-reference.ts';
import { CodePreview } from '../code-preview.tsx';

export function MarkdownPreview({
  text,
  filename,
  mentionLabel,
}: {
  text: string;
  filename: string;
  mentionLabel: string;
}) {
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');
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
        <div
          className="min-h-0 flex-1 overflow-y-auto px-5 py-4"
          {...{ [MENTION_LABEL_ATTRIBUTE]: mentionLabel }}
          data-ui="files-markdown-rendered"
        >
          <Markdown text={text} />
        </div>
      ) : (
        <CodePreview key={filename} text={text} filename={filename} mentionLabel={mentionLabel} />
      )}
    </div>
  );
}
