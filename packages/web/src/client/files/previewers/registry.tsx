import { isVisualSourceFilename, TEXT_PREVIEW_MAX_BYTES } from '@dirijen/web-sdk';
import { type FilePreviewContributionSpec, filePreviewerExtensionPoint } from '@dirijen/web-sdk/client';
import { renderWithPluginSdk, useExtensionContributions } from '@dirijen/web-sdk/client/plugins/react';
import { Alert, AlertDescription, PluginErrorBoundary } from '@dirijen/web-sdk/ui';
import { formatFileSize } from '@dirijen/web-sdk/ui/format';
import { type ReactNode, useMemo } from 'react';
import { CodePreview } from '../code-preview.tsx';
import { CsvPreview } from './csv-preview.tsx';
import { MarkdownPreview } from './markdown-preview.tsx';
import { MediaPreview } from './media-preview.tsx';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  type FilePreviewAdapter,
  type FilePreviewRegistry,
  unsupportedFilePreviewSpec,
} from './types.tsx';
import { UniversalPreview } from './universal-preview.tsx';
import { UnsupportedPreview } from './unsupported-preview.tsx';
import { VisualOrSourcePreview } from './visual-source-preview.tsx';

function renderWithTruncationBanner(truncated: boolean, children: ReactNode): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {truncated ? (
        <Alert variant="warning" size="strip">
          <AlertDescription className="text-ui-xs">
            {`File is large; showing the first ${formatFileSize(TEXT_PREVIEW_MAX_BYTES, { empty: '—' }) ?? '—'}.`}
          </AlertDescription>
        </Alert>
      ) : null}
      {children}
    </div>
  );
}

export const universalFilePreviewAdapter: FilePreviewAdapter = {
  ...unsupportedFilePreviewSpec,
  render: ({ sessionId, file, inlineUrl, downloadUrl, mentionLabel }) => (
    <UniversalPreview
      key={file.path}
      sessionId={sessionId}
      file={file}
      url={inlineUrl}
      downloadUrl={downloadUrl}
      mentionLabel={mentionLabel}
    />
  ),
};

export const unsupportedFilePreviewAdapter = universalFilePreviewAdapter;

export const defaultFilePreviewAdapters: readonly FilePreviewAdapter[] = [
  {
    ...defaultFilePreviewSpecs.image,
    render: ({ sessionId, file, inlineUrl, downloadUrl, mentionLabel }) => (
      <UniversalPreview
        key={file.path}
        sessionId={sessionId}
        file={file}
        url={inlineUrl}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
      />
    ),
  },
  {
    ...defaultFilePreviewSpecs.media,
    render: ({ sessionId, inlineUrl, downloadUrl, mentionLabel, file }) => (
      <MediaPreview
        key={file.path}
        sessionId={sessionId}
        file={file}
        url={inlineUrl}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
        kind={file.fileKind === 'audio' ? 'audio' : 'video'}
      />
    ),
  },
  {
    ...defaultFilePreviewSpecs.pdf,
    render: ({ sessionId, file, inlineUrl, downloadUrl, mentionLabel }) => (
      <UniversalPreview
        key={file.path}
        sessionId={sessionId}
        file={file}
        url={inlineUrl}
        downloadUrl={downloadUrl}
        mentionLabel={mentionLabel}
      />
    ),
  },
  {
    ...defaultFilePreviewSpecs.text,
    render: ({ sessionId, file, inlineUrl, downloadUrl, mentionLabel, textData }) => {
      if (textData === null) return null;
      if (isVisualSourceFilename(file.name)) {
        return renderWithTruncationBanner(
          textData.truncated,
          <VisualOrSourcePreview
            key={file.path}
            sessionId={sessionId}
            file={file}
            url={inlineUrl}
            downloadUrl={downloadUrl}
            mentionLabel={mentionLabel}
            text={textData.text}
            binary={textData.binary}
            truncated={textData.truncated}
          />,
        );
      }
      if (textData.binary) {
        return (
          <UnsupportedPreview
            file={file}
            downloadUrl={downloadUrl}
            mentionLabel={mentionLabel}
            note="Binary content."
          />
        );
      }
      return renderWithTruncationBanner(
        textData.truncated,
        <CodePreview
          key={file.path}
          text={textData.text}
          filename={file.name}
          mentionLabel={mentionLabel}
          truncated={textData.truncated}
        />,
      );
    },
  },
  {
    ...defaultFilePreviewSpecs.csv,
    render: ({ file, downloadUrl, mentionLabel, textData }) => {
      if (textData === null) return null;
      if (textData.binary) {
        return (
          <UnsupportedPreview
            file={file}
            downloadUrl={downloadUrl}
            mentionLabel={mentionLabel}
            note="Binary content."
          />
        );
      }
      return renderWithTruncationBanner(
        textData.truncated,
        <CsvPreview key={file.path} text={textData.text} filename={file.name} mentionLabel={mentionLabel} />,
      );
    },
  },
  {
    ...defaultFilePreviewSpecs.markdown,
    render: ({ file, downloadUrl, mentionLabel, textData }) => {
      if (textData === null) return null;
      if (textData.binary) {
        return (
          <UnsupportedPreview
            file={file}
            downloadUrl={downloadUrl}
            mentionLabel={mentionLabel}
            note="Binary content."
          />
        );
      }
      return renderWithTruncationBanner(
        textData.truncated,
        <MarkdownPreview
          key={file.path}
          text={textData.text}
          filename={file.name}
          mentionLabel={mentionLabel}
          truncated={textData.truncated}
        />,
      );
    },
  },
];

export const defaultFilePreviewRegistry: FilePreviewRegistry = createFilePreviewRegistry(
  defaultFilePreviewAdapters,
  universalFilePreviewAdapter,
);

let builtinFilePreviewersRegistered = false;
function ensureBuiltinFilePreviewers(): void {
  if (builtinFilePreviewersRegistered) return;
  builtinFilePreviewersRegistered = true;
  defaultFilePreviewAdapters.forEach((adapter, index) => {
    filePreviewerExtensionPoint.contribute({
      id: adapter.id,
      pluginId: 'host',
      layer: 'builtin',
      priority: 0,
      order: index * 10,
      spec: adapter as FilePreviewContributionSpec,
    });
  });
}

ensureBuiltinFilePreviewers();

/** Reactive file preview registry combining self-hosted built-ins and plugin previewers. */
export function useFilePreviewRegistry(overrideRegistry?: FilePreviewRegistry): FilePreviewRegistry {
  const contributions = useExtensionContributions(filePreviewerExtensionPoint);
  return useMemo(() => {
    if (overrideRegistry !== undefined) return overrideRegistry;
    const adapters: FilePreviewAdapter[] = contributions.map((contribution) => {
      if (contribution.layer === 'builtin') return contribution.spec as FilePreviewAdapter;
      const spec = contribution.spec;
      return {
        id: spec.id,
        wantsText: spec.wantsText,
        supports: (file) => spec.supports(file),
        render: (ctx) => (
          <PluginErrorBoundary
            pluginId={contribution.pluginId}
            resetKey={`${contribution.pluginId}:${spec.id}:${ctx.file.path}`}
          >
            {renderWithPluginSdk(contribution.sdk, spec.render(ctx))}
          </PluginErrorBoundary>
        ),
      };
    });
    return createFilePreviewRegistry(adapters, universalFilePreviewAdapter);
  }, [contributions, overrideRegistry]);
}
