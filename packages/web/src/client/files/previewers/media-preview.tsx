import { useState } from 'react';
import { FlyfishPreview } from './flyfish-preview.tsx';
import type { FileRef } from './types.tsx';

const FLYFISH_FIRST_MEDIA_EXTS = new Set(['.m3u8', '.mid', '.midi', '.avi', '.mkv', '.opus', '.weba']);

function isFlyfishFirstMedia(name: string): boolean {
  const dot = name.lastIndexOf('.');
  if (dot <= 0) return false;
  return FLYFISH_FIRST_MEDIA_EXTS.has(name.slice(dot).toLowerCase());
}

export function MediaPreview({
  sessionId,
  file,
  url,
  downloadUrl,
  mentionLabel,
  kind,
}: {
  sessionId?: string | undefined;
  file: FileRef;
  url: string;
  downloadUrl: string;
  mentionLabel: string;
  kind: 'audio' | 'video';
}) {
  const [errored, setErrored] = useState(false);

  // Streamable formats like HLS/MIDI/MKV/AVI or codecs rejected by native <audio>/<video>
  // automatically delegate to @file-viewer's media/HLS/MIDI renderer.
  if (errored || isFlyfishFirstMedia(file.name)) {
    return (
      <FlyfishPreview
        sessionId={sessionId}
        file={file}
        url={url}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
      />
    );
  }

  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-muted/20 p-4 compact:p-6">
      {kind === 'audio' ? (
        <div className="w-full max-w-md rounded-xl border border-border bg-card p-4 shadow-elev-1">
          <div className="mb-3 truncate text-ui-sm font-medium text-foreground">{file.name}</div>
          <audio
            src={url}
            controls
            preload="metadata"
            aria-label={file.name}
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
          aria-label={file.name}
          onError={() => setErrored(true)}
          className="max-h-full max-w-full rounded-lg border border-border bg-background shadow-elev-1"
        >
          <track kind="captions" />
        </video>
      )}
    </div>
  );
}
