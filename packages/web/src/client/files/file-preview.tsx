import type { SessionFilesTextData } from '@dirijen/web-sdk';
import { buildPromptReference, referencePath } from '@dirijen/web-sdk';
import {
  Alert,
  AlertDescription,
  Badge,
  Button,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  Overridable,
  Slot,
  useToast,
} from '@dirijen/web-sdk/ui';
import { copyToClipboard } from '@dirijen/web-sdk/ui/format';
import {
  ArrowLeft,
  ArrowSquareOut,
  At,
  CaretDown,
  Check,
  Clock,
  Copy,
  SpinnerGap,
} from '@phosphor-icons/react';
import { useEffect, useState } from 'react';
import { mentionInComposer } from '@/lib/composer-mention.ts';
import { DisplayTarget } from '../display/adapter.tsx';
import { useFilesApi } from '../hooks/app-context.tsx';
import { useFilePreviewRegistry } from './previewers/registry.tsx';
import {
  type FilePreviewRegistry,
  type FileRef,
  fileKindIcon,
  formatBytes,
  formatMtime,
  kindLabel,
} from './previewers/types.tsx';

export { type FileRef, fileKindIcon } from './previewers/types.tsx';

interface FilePreviewProps {
  sessionId: string;
  root: string;
  file: FileRef;
  showBack?: boolean;
  registry?: FilePreviewRegistry;
  onBack: () => void;
}

export function FilePreview({
  sessionId,
  root,
  file,
  showBack = true,
  registry: overrideRegistry,
  onBack,
}: FilePreviewProps) {
  const registry = useFilePreviewRegistry(overrideRegistry);
  const client = useFilesApi();
  const toast = useToast();
  const mentionLabel = referencePath(root, file.path);
  const [textData, setTextData] = useState<SessionFilesTextData | null>(null);
  const [textError, setTextError] = useState<string | null>(null);
  const [copiedPath, setCopiedPath] = useState(false);

  const adapter = registry.resolve(file);
  const wantsText = adapter.wantsText;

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
          setTextError(error instanceof Error ? error.message : 'Unable to read file');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [client, file.path, sessionId, wantsText]);

  const inlineUrl = client.sessionFileDownloadUrl(sessionId, file.path, false);
  const downloadUrl = client.sessionFileDownloadUrl(sessionId, file.path, true);
  const size = textData !== null ? textData.size : file.size;
  const mtime = textData !== null ? textData.mtimeMs : file.mtimeMs;

  const copyPath = (): void => {
    void copyToClipboard(file.path).then((ok) => {
      if (!ok) return;
      setCopiedPath(true);
      setTimeout(() => setCopiedPath(false), 1500);
    });
  };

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
      <Overridable
        id="file.preview.header"
        props={{ sessionId, file, inlineUrl, downloadUrl, mentionLabel, showBack, onBack }}
        fallback={() => (
          <div className="flex shrink-0 items-center gap-2 border-b border-border bg-card/60 px-3 py-2">
            {showBack ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Back to files"
                onClick={onBack}
                className="shrink-0"
              >
                <ArrowLeft size={15} aria-hidden="true" />
              </Button>
            ) : null}
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-border/60 bg-muted/60 text-muted-foreground">
              {fileKindIcon(file.fileKind, 14)}
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-ui-sm font-semibold text-foreground" title={file.path}>
                  {file.name}
                </span>
                <Badge variant="secondary" size="sm" className="shrink-0">
                  {kindLabel(file.fileKind)}
                </Badge>
              </div>
              <div className="flex items-center gap-2 font-mono text-ui-2xs text-muted-foreground">
                {file.path !== file.name ? (
                  <span className="truncate" title={file.path}>
                    {file.path}
                  </span>
                ) : null}
                <span className="shrink-0 tabular-nums">{formatBytes(size)}</span>
                {mtime ? (
                  <span className="hidden wide:inline-flex shrink-0 items-center gap-1">
                    <Clock size={10} aria-hidden="true" />
                    {formatMtime(mtime)}
                  </span>
                ) : null}
              </div>
            </div>
            <div className="flex shrink-0 items-center gap-1">
              <Slot
                id="file.preview.actions"
                context={{ sessionId, file, inlineUrl, downloadUrl, mentionLabel }}
                className="flex shrink-0 items-center gap-1"
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    aria-label="File actions"
                    data-ui="file-preview-actions"
                    className="shrink-0 gap-1"
                  >
                    <span>Actions</span>
                    <CaretDown size={11} aria-hidden="true" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem data-ui="file-preview-mention" onSelect={mentionWholeFile}>
                    <At size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    <span>Mention in prompt</span>
                  </DropdownMenuItem>
                  <DropdownMenuItem onSelect={copyPath}>
                    {copiedPath ? (
                      <Check size={14} className="shrink-0 text-positive" aria-hidden="true" />
                    ) : (
                      <Copy size={14} className="shrink-0 text-muted-foreground" aria-hidden="true" />
                    )}
                    <span>{copiedPath ? 'Path copied' : 'Copy path'}</span>
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem asChild>
                    <a href={downloadUrl} download={file.name} aria-label={`Download ${file.name}`}>
                      <ArrowSquareOut
                        size={14}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden="true"
                      />
                      <span>Download file</span>
                    </a>
                  </DropdownMenuItem>
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          </div>
        )}
      />

      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        {wantsText && textData === null && textError === null ? (
          <div className="flex flex-1 items-center justify-center gap-2 text-ui-sm text-muted-foreground">
            <SpinnerGap size={16} className="animate-spin" aria-hidden="true" />
            <span>Loading file…</span>
          </div>
        ) : wantsText && textError !== null ? (
          <div className="p-4">
            <Alert variant="destructive">
              <AlertDescription>{textError}</AlertDescription>
            </Alert>
          </div>
        ) : (
          <DisplayTarget
            className="flex-1"
            input={{
              id: `file:${file.path}`,
              domain: 'file.preview',
              kind: file.fileKind,
              surface: 'file-preview',
              payload: { ctx: previewContext, registry },
              context: { compact: false },
            }}
            fallback={adapter.render(previewContext)}
          />
        )}
      </div>
    </div>
  );
}
