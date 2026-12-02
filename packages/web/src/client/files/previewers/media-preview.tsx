import { useState } from 'react';
import { EmptyState } from '@/components/empty-state.tsx';

export function MediaPreview({ url, name, kind }: { url: string; name: string; kind: 'audio' | 'video' }) {
  const [errored, setErrored] = useState(false);
  if (errored) {
    return (
      <div className="flex min-h-0 flex-1 items-center justify-center p-6">
        <EmptyState
          size="compact"
          surface="card"
          title="Media could not be loaded"
          hint="Use Download above to save and play this file."
        />
      </div>
    );
  }
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-6">
      {kind === 'audio' ? (
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-card">
          <div className="mb-3 truncate text-ui-sm font-medium text-foreground">{name}</div>
          <audio
            src={url}
            controls
            preload="metadata"
            aria-label={name}
            onError={() => setErrored(true)}
            className="w-full"
          >
            <track kind="captions" />
          </audio>
        </div>
      ) : (
        <video
          src={url}
          controls
          preload="metadata"
          aria-label={name}
          onError={() => setErrored(true)}
          className="max-h-full max-w-full rounded-lg border border-border bg-background shadow-card"
        >
          <track kind="captions" />
        </video>
      )}
    </div>
  );
}
