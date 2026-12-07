import { isVisualSourceFilename } from '@dirijen/web-sdk';
import type { ReactNode } from 'react';
import { CodePreview } from '../code-preview.tsx';
import { CsvPreview } from './csv-preview.tsx';
import { FlyfishPreview } from './flyfish-preview.tsx';
import { MarkdownPreview } from './markdown-preview.tsx';
import { MediaPreview } from './media-preview.tsx';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  type FilePreviewAdapter,
  type FilePreviewRegistry,
  unsupportedFilePreviewSpec,
} from './types.tsx';
import { UnsupportedPreview } from './unsupported-preview.tsx';
import { VisualOrSourcePreview } from './visual-source-preview.tsx';

function renderWithTruncationBanner(truncated: boolean, children: ReactNode): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {truncated ? (
        <div className="shrink-0 border-b border-border bg-warning-soft px-3 py-1 text-ui-2xs text-foreground">
          File is large; showing the first 2 MiB.
        </div>
      ) : null}
      {children}
    </div>
  );
}

export const universalFilePreviewAdapter: FilePreviewAdapter = {
  ...unsupportedFilePreviewSpec,
  render: ({ sessionId, file, inlineUrl, downloadUrl, mentionLabel }) => (
    <FlyfishPreview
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
      <FlyfishPreview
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
      <FlyfishPreview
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
        return <UnsupportedPreview file={file} downloadUrl={downloadUrl} note="Binary content." />;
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
        return <UnsupportedPreview file={file} downloadUrl={downloadUrl} note="Binary content." />;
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
        return <UnsupportedPreview file={file} downloadUrl={downloadUrl} note="Binary content." />;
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
