import assert from 'node:assert/strict';
import { test } from 'node:test';
import { isValidElement, type ReactNode, type RefObject } from 'react';
import { builtinUniversalViewerEngine } from '../src/client/files/previewers/builtin-viewer.tsx';
import type {
  UniversalViewerEngine,
  UniversalViewerRenderProps,
} from '../src/client/files/previewers/universal-viewer-port.ts';

const containerRef: RefObject<HTMLDivElement | null> = { current: null };

function renderProps(filename: string, path: string): UniversalViewerRenderProps {
  return {
    url: '/api/sessions/ses_1/files/inline?path=nested%2Fphoto.png',
    downloadUrl: '/api/sessions/ses_1/files/download?path=nested%2Fphoto.png&download=1',
    filename,
    path,
    mentionLabel: `root/${path}`,
    size: 4096,
    theme: 'dark',
    compact: false,
    containerRef,
    onStateChange: () => {},
  };
}

interface ElementProps {
  readonly url: string;
  readonly downloadUrl: string;
  readonly mentionLabel: string;
  readonly file: {
    readonly name: string;
    readonly path: string;
    readonly fileKind: string;
    readonly size?: number;
  };
}

function forwardedProps(node: ReactNode): ElementProps {
  assert.ok(isValidElement(node));
  return (node as { readonly props: ElementProps }).props;
}

test('builtin universal viewer preserves download URL, mention label, and real path', async () => {
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('photo.png'), true);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('report.pdf'), true);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('archive.zip'), true);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('message.eml'), true);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('payload.bin'), true);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('notes.txt'), false);
  assert.equal(await builtinUniversalViewerEngine.supportsFilename('notes.customext'), false);

  const png = renderProps('photo.png', 'nested/photo.png');
  const image = forwardedProps(builtinUniversalViewerEngine.render(png));
  assert.equal(image.url, png.url);
  assert.equal(image.downloadUrl, png.downloadUrl);
  assert.equal(image.mentionLabel, 'root/nested/photo.png');
  assert.equal(image.file.path, 'nested/photo.png');
  assert.equal(image.file.name, 'photo.png');
  assert.equal(image.file.fileKind, 'image');

  const pdf = renderProps('report.pdf', 'nested/report.pdf');
  const pdfElement = forwardedProps(builtinUniversalViewerEngine.render(pdf));
  assert.equal(pdfElement.downloadUrl, pdf.downloadUrl);
  assert.equal(pdfElement.mentionLabel, 'root/nested/report.pdf');
  assert.equal(pdfElement.file.path, 'nested/report.pdf');
  assert.equal(pdfElement.file.fileKind, 'pdf');

  const eml = renderProps('message.eml', 'mail/message.eml');
  const emlElement = forwardedProps(builtinUniversalViewerEngine.render(eml));
  assert.equal(emlElement.mentionLabel, 'root/mail/message.eml');
  assert.equal(emlElement.file.fileKind, 'document');

  const binary = renderProps('payload.bin', 'bin/payload.bin');
  const binaryElement = forwardedProps(builtinUniversalViewerEngine.render(binary));
  assert.equal(binaryElement.downloadUrl, binary.downloadUrl);
  assert.equal(binaryElement.file.path, 'bin/payload.bin');
  assert.equal(binaryElement.file.fileKind, 'binary');
});

test('universal viewer engine port round-trips the extended payload through any adapter', () => {
  const captured: { props: UniversalViewerRenderProps | null } = { props: null };
  const engine: UniversalViewerEngine = {
    id: 'fake',
    supportsFilename: async () => true,
    render(props) {
      captured.props = props;
      return null;
    },
  };
  const props = renderProps('report.pdf', 'nested/report.pdf');
  assert.equal(engine.render(props), null);
  assert.equal(captured.props, props);
  assert.equal(captured.props?.downloadUrl, props.downloadUrl);
  assert.equal(captured.props?.mentionLabel, props.mentionLabel);
  assert.equal(captured.props?.path, 'nested/report.pdf');
});
