import { SegmentedControl } from '@dirijen/web-sdk/ui';
import { useState } from 'react';
import { CodePreview } from '../code-preview.tsx';
import { FlyfishPreview } from './flyfish-preview.tsx';
import type { FileRef } from './types.tsx';

export interface VisualOrSourcePreviewProps {
  readonly sessionId?: string | undefined;
  readonly file: FileRef;
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly text: string;
  readonly binary: boolean;
  readonly truncated: boolean;
}

/**
 * Dual-mode preview for source files that also have a rich visual representation
 * (`.svg`, `.html`, `.diff`, `.patch`, `.ipynb`, `.mmd`, `.drawio`, `.excalidraw`, `.puml`).
 */
export function VisualOrSourcePreview({
  sessionId,
  file,
  url,
  downloadUrl,
  mentionLabel,
  text,
  binary,
  truncated,
}: VisualOrSourcePreviewProps) {
  const [mode, setMode] = useState<'rendered' | 'source'>('rendered');

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/70 bg-muted/30 px-3 py-1.5">
        <SegmentedControl
          size="xs"
          aria-label="Preview view mode"
          value={mode}
          onValueChange={setMode}
          options={[
            { value: 'rendered', label: 'Rendered' },
            { value: 'source', label: 'Source' },
          ]}
        />
        <span className="hidden compact:inline text-ui-2xs text-muted-foreground">
          {mode === 'rendered'
            ? 'Zoom or highlight text to mention'
            : 'Select lines or drag line numbers to mention'}
        </span>
      </div>
      {mode === 'rendered' || binary ? (
        <FlyfishPreview
          sessionId={sessionId}
          file={file}
          url={url}
          downloadUrl={downloadUrl}
          mentionLabel={mentionLabel}
        />
      ) : (
        <CodePreview
          key={file.path}
          text={text}
          filename={file.name}
          mentionLabel={mentionLabel}
          truncated={truncated}
        />
      )}
    </div>
  );
}
