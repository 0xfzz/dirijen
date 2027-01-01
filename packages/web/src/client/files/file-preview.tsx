import type { SessionFilesTextData } from '@dirijen/web-sdk';
import { buildPromptReference, referencePath } from '@dirijen/web-sdk';
import { describeError } from '@dirijen/web-sdk/client';
import { useCompactViewport } from '@dirijen/web-sdk/client/hooks/use-compact-viewport';
import { Alert, AlertDescription, Button, defineSurface, LoadingState, useToast } from '@dirijen/web-sdk/ui';
import { useEffect, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { useCopyFeedback } from '@/lib/use-copy-feedback.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useFilesApi } from '../hooks/app-context.tsx';
import { FilePreviewHeaderSurface } from './file-preview-header.tsx';
import { useFilePreviewRegistry } from './previewers/registry.tsx';
import type { FilePreviewRegistry, FileRef } from './previewers/types.tsx';

export { type FileRef, fileKindIcon } from './previewers/types.tsx';

interface FilePreviewProps {
  sessionId: string;
  root: string;
  file: FileRef;
  showBack?: boolean;
  showRailToggle?: boolean | undefined;
  railCollapsed?: boolean | undefined;
  onToggleRail?: (() => void) | undefined;
  dirtyStatus?: string | undefined;
  onViewGitDiff?: (() => void) | undefined;
  registry?: FilePreviewRegistry;
  onBack: () => void;
}

export const FilePreview = defineSurface('files.preview', FilePreviewView);

function FilePreviewView({
  sessionId,
  root,
  file,
  showBack = true,
  showRailToggle = false,
  railCollapsed = false,
  onToggleRail,
  dirtyStatus,
  onViewGitDiff,
  registry: overrideRegistry,
  onBack,
}: FilePreviewProps) {
  const compact = useCompactViewport();
  const registry = useFilePreviewRegistry(overrideRegistry);
  const client = useFilesApi();
  const toast = useToast();
  const mentionLabel = referencePath(root, file.path);
  const [textData, setTextData] = useState<SessionFilesTextData | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [readNonce, setReadNonce] = useState(0);
  const { copied: copiedPath, copy: copyText } = useCopyFeedback();

  const adapter = registry.resolve(file);
  const wantsText = adapter.wantsText;

  // biome-ignore lint/correctness/useExhaustiveDependencies: readNonce re-runs the file read after Retry
  useEffect(() => {
    if (!wantsText) {
      setTextData(null);
      setTextError(null);
      return;
    }
    let cancelled = false;
    setTextData(null);
    setTextError(null);
    void client
      .sessionFileRead(sessionId, file.path)
      .then((res) => {
        if (!cancelled) setTextData(res);
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setTextError(describeError(error, 'Unable to read file'));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, file.path, readNonce, sessionId, wantsText]);

  const inlineUrl = client.sessionFileDownloadUrl(sessionId, file.path, false);
  const downloadUrl = client.sessionFileDownloadUrl(sessionId, file.path, true);
  const size = textData !== null ? textData.size : file.size;
  const mtime = textData !== null ? textData.mtimeMs : file.mtimeMs;

  const copyPath = (): void => copyText(file.path);

  const previewContext = { sessionId, file, inlineUrl, downloadUrl, mentionLabel, textData };

  const mentionWholeFile = (): void => {
    const ref = buildPromptReference({
      kind: 'file',
      label: mentionLabel,
      name: file.name,
      token: `@${file.path}`,
    });
    if (ref === null) return;
    mentionInComposer(ref);
    toast.push(`Added ${file.name} to prompt`, 'info');
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background" data-ui="files-preview">
      <FilePreviewHeaderSurface
        sessionId={sessionId}
        file={file}
        inlineUrl={inlineUrl}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
        showBack={showBack}
        onBack={onBack}
        showRailToggle={showRailToggle}
        railCollapsed={railCollapsed}
        onToggleRail={onToggleRail}
        size={size}
        mtime={mtime}
        compact={compact}
        dirtyStatus={dirtyStatus}
        onViewGitDiff={onViewGitDiff}
        copiedPath={copiedPath}
        onCopyPath={copyPath}
        onMention={mentionWholeFile}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {wantsText && textData === null && textError === null ? (
          <LoadingState label="Loading file…" size="bare" />
        ) : wantsText && textError !== null ? (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertDescription className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words">{textError}</span>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => setReadNonce((value) => value + 1)}
                >
                  Retry
                </Button>
              </AlertDescription>
            </Alert>
          </div>
        ) : (
          <DisplayTarget
            className="flex-1"
            compact={compact}
            input={{
              id: `file:${file.path}`,
              domain: 'file.preview',
              kind: file.fileKind,
              surface: 'file-preview',
              payload: { ctx: previewContext, registry },
              context: { compact },
            }}
            fallback={adapter.render(previewContext)}
          />
        )}
      </div>
    </div>
  );
}
