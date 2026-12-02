import { ArrowSquareOut } from '@phosphor-icons/react';
import { EmptyState } from '@/components/empty-state.tsx';
import { Button } from '@/components/ui/button.tsx';
import { type FileRef, fileKindIcon } from './types.tsx';

export function UnsupportedPreview({
  file,
  downloadUrl,
  note,
}: {
  file: FileRef;
  downloadUrl: string;
  note?: string;
}) {
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center p-6">
      <EmptyState
        size="compact"
        surface="card"
        icon={fileKindIcon(file.fileKind, 20)}
        title={file.name}
        hint={note ?? 'Inline preview is not available for this file type.'}
        action={
          <Button asChild variant="outline" size="sm" className="gap-1.5">
            <a href={downloadUrl} download={file.name}>
              <ArrowSquareOut size={13} aria-hidden="true" />
              <span>Download file</span>
            </a>
          </Button>
        }
      />
    </div>
  );
}
