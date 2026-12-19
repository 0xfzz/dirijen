import { buildPromptReference } from '@dirijen/web-sdk';
import { Button, EmptyState, useToast } from '@dirijen/web-sdk/ui';
import { ArrowSquareOut, At } from '@phosphor-icons/react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { type FileRef, fileKindIcon, kindLabel } from './types.tsx';

interface QuickLookPedestalProps {
  readonly file: FileRef;
  readonly downloadUrl: string;
  readonly mentionLabel?: string | undefined;
  readonly note?: string | undefined;
}

/**
 * macOS Quick Look pedestal (Archetype E): a real selected file gets its
 * document sheet — kind emblem, metadata line, Download, and `@ Mention`.
 */
export function QuickLookPedestal({ file, downloadUrl, mentionLabel, note }: QuickLookPedestalProps) {
  const toast = useToast();
  const metadata = [kindLabel(file.fileKind), file.path !== file.name ? file.path : undefined]
    .filter((part) => part !== undefined && part !== '')
    .join(' · ');
  const mentionFile = (): void => {
    const ref = buildPromptReference({
      kind: 'file',
      label: mentionLabel ?? file.path,
      name: file.name,
      token: `@${file.path}`,
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${file.name} to prompt`, 'info');
  };

  const hintText = [metadata, note].filter((part) => part !== undefined && part !== '').join(' — ');
  return (
    <EmptyState
      variant="sheet"
      icon={fileKindIcon(file.fileKind, 32)}
      title={file.name}
      titleMono
      {...(hintText !== '' ? { hint: hintText } : {})}
      action={
        <div className="flex flex-wrap items-center justify-center gap-2">
          <Button asChild variant="secondary" size="sm" className="min-h-9 gap-1.5 touch-or-compact:min-h-11">
            <a href={downloadUrl} download={file.name}>
              <ArrowSquareOut size={13} aria-hidden="true" />
              <span>Download</span>
            </a>
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={mentionFile}
            className="min-h-9 gap-1.5 touch-or-compact:min-h-11"
          >
            <At size={13} aria-hidden="true" />
            <span>Mention file</span>
          </Button>
        </div>
      }
    />
  );
}

export function UnsupportedPreview({
  file,
  downloadUrl,
  mentionLabel,
  note,
}: {
  file: FileRef;
  downloadUrl: string;
  mentionLabel?: string | undefined;
  note?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <QuickLookPedestal
        file={file}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
        note={note ?? 'Inline preview is not available for this file type.'}
      />
    </div>
  );
}
