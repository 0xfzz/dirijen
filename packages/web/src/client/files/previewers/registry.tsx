import type { ReactNode } from 'react';
import { DOCUMENT_PREVIEW_MAX_BYTES } from '../../../shared/file-kind.ts';
import { CodePreview } from '../code-preview.tsx';
import { CsvPreview } from './csv-preview.tsx';
import { ImagePreview } from './image-preview.tsx';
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

function renderWithTruncationBanner(truncated: boolean, children: ReactNode): ReactNode {
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {truncated ? (
        <div className="shrink-0 border-b border-border bg-status-warning-soft px-3 py-1 text-ui-2xs text-foreground">
          File is large; showing the first 2 MiB.
        </div>
      ) : null}
      {children}
    </div>
  );
}

export const unsupportedFilePreviewAdapter: FilePreviewAdapter = {
  ...unsupportedFilePreviewSpec,
  render: ({ file, downloadUrl }) => <UnsupportedPreview file={file} downloadUrl={downloadUrl} />,
};

export const defaultFilePreviewAdapters: readonly FilePreviewAdapter[] = [
  {
    ...defaultFilePreviewSpecs.image,
    render: ({ inlineUrl, file }) => <ImagePreview url={inlineUrl} name={file.name} />,
  },
  {
    ...defaultFilePreviewSpecs.media,
    render: ({ inlineUrl, file }) => (
      <MediaPreview url={inlineUrl} name={file.name} kind={file.fileKind === 'audio' ? 'audio' : 'video'} />
    ),
  },
  {
    ...defaultFilePreviewSpecs.pdf,
    render: ({ file, inlineUrl, downloadUrl }) =>
      file.size !== undefined && file.size > DOCUMENT_PREVIEW_MAX_BYTES ? (
        <UnsupportedPreview
          file={file}
          downloadUrl={downloadUrl}
          note="This PDF is too large to preview inline; download it instead."
        />
      ) : (
        <iframe src={inlineUrl} title={file.name} className="h-full w-full flex-1 border-0 bg-background" />
      ),
  },
  {
    ...defaultFilePreviewSpecs.text,
    render: ({ file, downloadUrl, mentionLabel, textData }) => {
      if (textData === null) return null;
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
  unsupportedFilePreviewAdapter,
);
