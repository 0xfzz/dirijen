/**
 * MODELED — mirrors the Pi prompt attachment routing and formatting rules in
 * `packages/adapter-pi/src/pi-attachments.ts` (`normalizeExplicitMime`,
 * `canonicalRasterMime`, `sniffRasterImageMime`, `tryDecodeUtf8Text`,
 * `escapeXmlAttribute`, `renderPiFileBlock`, `preparePiPromptAttachments`),
 * with byte limits from `src/descriptor.ts`. The module imports
 * `node:path`/`node:url` and reads via `AdapterCtx.fs`, whose Node built-ins
 * TLA-ts cannot load, so the pure routing rules are replicated over fixture
 * attachment bytes/files and a virtual filesystem.
 *
 * State: `scenario` selects one representative attachment fixture.
 * Bounds: literal scenario enum; at most three attachments per fixture (the
 * mixed fixture uses three; all other fixtures use one).
 * No constraints or symmetry reductions.
 * Properties: empty/undefined attachments preserve the prompt and emit no
 * images; data-URI base64 raster images keep their original payload as image
 * data while non-base64/non-raster data URIs render inline `<file>` blocks with
 * name/mediaType/byte count and only include a body for valid non-NUL UTF-8
 * text within the 64 KiB limit; explicit media type overrides extension then
 * sniffing, octet-stream/empty media types are ignored, and `image/jpg` maps to
 * `image/jpeg`; disk raster files go to `images[]` with canonical MIME while
 * non-raster files become path file blocks without inline body content;
 * relative and `file://` URIs resolve before display, unnamed files use the
 * basename, XML attributes are newline-collapsed and escaped, blank attributes
 * are omitted, prompt plus file blocks are assembled with the exact wrapper
 * and order, and empty/whitespace prompts with files emit only the block.
 * Exclusions: actual base64/percent-decoding and UTF-8 decoding (fixture bytes
 * and validity/text are supplied), filesystem open/read/stat, debug logging,
 * `fileURLToPath` normalization beyond simple `file:///` paths, `path.resolve`
 * normalization beyond simple relative segments (fixtures use `letter.txt` and
 * `/workspace/letter.txt`), Windows path semantics.
 *
 * @covers packages/adapter-pi/src/pi-attachments.ts packages/adapter-pi/src/descriptor.ts
 */
type Scenario =
  | 'no_attachments_undefined'
  | 'no_attachments_empty'
  | 'data_b64_explicit_png'
  | 'data_b64_jpg_alias'
  | 'data_b64_octet_falls_name_ext'
  | 'data_b64_no_mime_sniff_png'
  | 'data_b64_explicit_overrides_ext'
  | 'data_b64_uppercase_trim_mime'
  | 'data_b64_svg_unsupported'
  | 'data_b64_empty_payload_png'
  | 'data_b64_defaults'
  | 'data_b64_invalid_utf8'
  | 'data_b64_nul_bytes'
  | 'data_b64_too_large'
  | 'data_b64_exact_limit'
  | 'data_b64_xml_escaped_name'
  | 'data_nonb64_png_not_image'
  | 'data_nonb64_percent_text'
  | 'disk_png_ext'
  | 'disk_jpg_ext'
  | 'disk_explicit_png_on_txt'
  | 'disk_sniff_png_bin'
  | 'disk_svg_explicit'
  | 'disk_no_name_basename'
  | 'disk_relative_uri'
  | 'disk_file_uri'
  | 'disk_blank_media_type'
  | 'disk_blank_name'
  | 'render_skips_blank_attrs'
  | 'render_body_empty'
  | 'render_body_multiline'
  | 'prompt_blank_with_file'
  | 'prompt_whitespace_with_file'
  | 'prompt_with_file'
  | 'images_only_multiple'
  | 'mixed_files_image'
  | 'helpers_mime_rules'
  | 'helpers_sniff_rules';

let scenario: Scenario = 'no_attachments_undefined';

export const chooseAttachmentsScenario = (next: Scenario) => {
  scenario = next;
};

interface VirtualFile {
  bytes: number[];
  byteLength: number;
  base64: string;
  statSize: number;
  validUtf8: boolean;
  decodedText: string;
}

interface FixtureAttachment {
  uri: string;
  name?: string;
  mediaType?: string;
  data?: VirtualFile;
  file?: VirtualFile;
}

const vf = (
  bytes: number[],
  byteLength: number,
  base64: string,
  statSize: number,
  validUtf8: boolean,
  decodedText: string,
): VirtualFile => ({ bytes, byteLength, base64, statSize, validUtf8, decodedText });

const PNG_HEADER = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

const normalizeExplicitMimeMirror = (raw: string | undefined): string | undefined => {
  if (!raw) return undefined;
  const parts = raw.split(';');
  const first = parts[0];
  const base = first === undefined ? '' : first.trim().toLowerCase();
  if (!base || base === 'application/octet-stream') return undefined;
  return base;
};

const isSupportedRasterMimeMirror = (mime: string): boolean =>
  mime === 'image/png' ||
  mime === 'image/jpeg' ||
  mime === 'image/webp' ||
  mime === 'image/gif' ||
  mime === 'image/bmp';

const canonicalRasterMimeMirror = (mime: string | undefined): string | undefined => {
  if (!mime) return undefined;
  const normalized = mime === 'image/jpg' ? 'image/jpeg' : mime;
  return isSupportedRasterMimeMirror(normalized) ? normalized : undefined;
};

const extMimeForMirror = (ext: string): string | undefined => {
  if (ext === '.png') return 'image/png';
  if (ext === '.jpg' || ext === '.jpeg') return 'image/jpeg';
  if (ext === '.webp') return 'image/webp';
  if (ext === '.gif') return 'image/gif';
  if (ext === '.bmp') return 'image/bmp';
  return undefined;
};

const startsWithBytesMirror = (buf: number[], prefix: number[], offset = 0): boolean => {
  if (buf.length < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[offset + i] !== prefix[i]) return false;
  }
  return true;
};

const startsWithAsciiMirror = (buf: number[], text: string, offset = 0): boolean => {
  if (buf.length < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
};

const sniffRasterImageMimeMirror = (bytes: number[]): string | undefined => {
  if (startsWithBytesMirror(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWithBytesMirror(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWithAsciiMirror(bytes, 'GIF87a') || startsWithAsciiMirror(bytes, 'GIF89a')) {
    return 'image/gif';
  }
  if (startsWithAsciiMirror(bytes, 'RIFF') && startsWithAsciiMirror(bytes, 'WEBP', 8)) {
    return 'image/webp';
  }
  if (startsWithAsciiMirror(bytes, 'BM')) return 'image/bmp';
  return undefined;
};

const tryDecodeUtf8TextMirror = (file: VirtualFile): string | undefined => {
  if (file.byteLength > 64 * 1024 || file.bytes.includes(0) || !file.validUtf8) return undefined;
  return file.decodedText;
};

const escapeXmlAttributeMirror = (value: string): string =>
  value
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

const objectEntriesMirror = (attributes: Record<string, string | number>): Array<[string, string | number]> =>
  Object.entries(attributes) as Array<[string, string | number]>;

const renderPiFileBlockMirror = (attributes: Record<string, string | number>, body?: string): string => {
  const parts: string[] = [];
  for (const [key, value] of objectEntriesMirror(attributes)) {
    if (String(value).trim() === '') continue;
    parts.push(` ${key}="${escapeXmlAttributeMirror(String(value))}"`);
  }
  const attrs = parts.join('');
  return body === undefined ? `<file${attrs} />` : `<file${attrs}>\n${body}\n</file>`;
};

const basenameMirror = (path: string): string => {
  let end = path.length;
  while (end > 1 && path.charAt(end - 1) === '/') end -= 1;
  const trimmed = path.slice(0, end);
  const slash = trimmed.lastIndexOf('/');
  return slash === -1 ? trimmed : trimmed.slice(slash + 1);
};

const extnameMirror = (path: string): string => {
  const base = basenameMirror(path);
  const dot = base.lastIndexOf('.');
  if (dot <= 0) return '';
  return base.slice(dot);
};

const resolveDiskPathMirror = (cwd: string, uri: string): string => {
  if (uri.startsWith('file://')) return uri.slice('file://'.length);
  if (uri.startsWith('/')) return uri;
  const base = cwd.endsWith('/') ? cwd.slice(0, -1) : cwd;
  return `${base}/${uri}`;
};

interface PreparedMirror {
  message: string;
  images: Array<{ type: 'image'; data: string; mimeType: string }>;
}

const preparePiPromptAttachmentsMirror = (
  cwd: string,
  prompt: string,
  attachments: FixtureAttachment[] | undefined,
): PreparedMirror => {
  if (!attachments || attachments.length === 0) return { message: prompt, images: [] };

  const images: Array<{ type: 'image'; data: string; mimeType: string }> = [];
  const fileBlocks: string[] = [];

  for (const attachment of attachments) {
    const dataMatch = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(attachment.uri);
    if (dataMatch) {
      const explicitMime =
        normalizeExplicitMimeMirror(attachment.mediaType) ?? normalizeExplicitMimeMirror(dataMatch[1]);
      const nameExt = attachment.name ? extnameMirror(attachment.name).toLowerCase() : undefined;
      const extMime = nameExt === undefined ? undefined : extMimeForMirror(nameExt);
      const isBase64 = dataMatch[2]?.toLowerCase() === ';base64';
      const payload = dataMatch[3] ?? '';
      const data = attachment.data ?? vf([], 0, '', 0, true, '');
      const candidateMime = explicitMime ?? extMime ?? sniffRasterImageMimeMirror(data.bytes);
      const rasterMime = canonicalRasterMimeMirror(candidateMime);

      if (rasterMime && isBase64) {
        images.push({ type: 'image', data: payload, mimeType: rasterMime });
        continue;
      }

      const trimmedName = attachment.name?.trim();
      const displayName = (trimmedName === undefined ? '' : trimmedName) || 'inline-attachment';
      const trimmedMedia = attachment.mediaType?.trim();
      const dataMedia = dataMatch[1]?.trim();
      const displayMime =
        (trimmedMedia === undefined ? '' : trimmedMedia) ||
        (dataMedia === undefined ? '' : dataMedia) ||
        'application/octet-stream';
      const inlineText = tryDecodeUtf8TextMirror(data);
      fileBlocks.push(
        renderPiFileBlockMirror(
          { name: displayName, mediaType: displayMime, bytes: data.byteLength },
          inlineText,
        ),
      );
      continue;
    }

    const filePath = resolveDiskPathMirror(cwd, attachment.uri);
    const explicitMime = normalizeExplicitMimeMirror(attachment.mediaType);
    const pathExt = extnameMirror(filePath).toLowerCase();
    const extMime = extMimeForMirror(pathExt);
    const file = attachment.file ?? vf([], 0, '', 0, true, '');
    const sniffedMime =
      explicitMime === undefined && extMime === undefined
        ? sniffRasterImageMimeMirror(file.bytes)
        : undefined;
    const candidateMime = explicitMime ?? extMime ?? sniffedMime;
    const rasterMime = canonicalRasterMimeMirror(candidateMime);

    if (rasterMime) {
      images.push({ type: 'image', data: file.base64, mimeType: rasterMime });
      continue;
    }

    const trimmedName = attachment.name?.trim();
    const displayName = (trimmedName === undefined ? '' : trimmedName) || basenameMirror(filePath);
    const trimmedMedia = attachment.mediaType?.trim();
    const displayMime = (trimmedMedia === undefined ? '' : trimmedMedia) || 'application/octet-stream';
    fileBlocks.push(
      renderPiFileBlockMirror({
        name: displayName,
        path: filePath,
        mediaType: displayMime,
        bytes: file.statSize,
      }),
    );
  }

  if (fileBlocks.length === 0) return { message: prompt, images };
  const block = `<dirijen_attached_files note="Inspect attached files at their path using file tools when needed.">\n${fileBlocks.join('\n')}\n</dirijen_attached_files>`;
  const message = prompt.trim() === '' ? block : `${prompt}\n\n${block}`;
  return { message, images };
};

const BLOCK_OPEN =
  '<dirijen_attached_files note="Inspect attached files at their path using file tools when needed.">';

const wrapBlock = (lines: string[]): string =>
  `${BLOCK_OPEN}\n${lines.join('\n')}\n</dirijen_attached_files>`;

const FILE_SVG_INLINE = `<file name="icon.svg" mediaType="image/svg+xml" bytes="5">\n<svg>\n</file>`;
const SVG_FILE = vf([60, 115, 118, 103, 62], 5, 'PHN2Zz4=', 5, true, '<svg>');

export const attachmentRulesHold = () => {
  if (scenario === 'no_attachments_undefined') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'hello', undefined);
    return out.message === 'hello' && out.images.length === 0;
  }
  if (scenario === 'no_attachments_empty') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '  ', []);
    return out.message === '  ' && out.images.length === 0;
  }
  if (scenario === 'data_b64_explicit_png') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'see image', [
      {
        uri: 'data:image/png;base64,iVBORw0KGgo=',
        name: 'shot.png',
        mediaType: 'image/png',
        data: vf(PNG_HEADER, 12, '', 12, true, ''),
      },
    ]);
    return (
      out.message === 'see image' &&
      JSON.stringify(out.images) ===
        JSON.stringify([{ type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' }])
    );
  }
  if (scenario === 'data_b64_jpg_alias') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'jpg', [
      {
        uri: 'data:;base64,YWJj',
        name: 'photo.jpg',
        mediaType: 'image/jpg',
        data: vf([0xff, 0xd8, 0xff], 3, '', 3, false, ''),
      },
    ]);
    return (
      out.message === 'jpg' &&
      out.images.length === 1 &&
      out.images[0]?.mimeType === 'image/jpeg' &&
      out.images[0]?.data === 'YWJj'
    );
  }
  if (scenario === 'data_b64_octet_falls_name_ext') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'p', [
      {
        uri: 'data:application/octet-stream;base64,AAAA',
        name: 'diagram.png',
        mediaType: 'application/octet-stream',
        data: vf([1, 2], 2, '', 2, false, ''),
      },
    ]);
    return (
      out.message === 'p' &&
      out.images.length === 1 &&
      out.images[0]?.mimeType === 'image/png' &&
      out.images[0]?.data === 'AAAA'
    );
  }
  if (scenario === 'data_b64_no_mime_sniff_png') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'p', [
      {
        uri: 'data:;base64,AAAA',
        data: vf(PNG_HEADER, PNG_HEADER.length, '', PNG_HEADER.length, false, ''),
      },
    ]);
    return (
      out.message === 'p' &&
      out.images.length === 1 &&
      out.images[0]?.mimeType === 'image/png' &&
      out.images[0]?.data === 'AAAA'
    );
  }
  if (scenario === 'data_b64_explicit_overrides_ext') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'p', [
      {
        uri: 'data:image/png;base64,AAAA',
        name: 'photo.png',
        mediaType: 'image/jpeg',
        data: vf([1], 1, '', 1, false, ''),
      },
    ]);
    return out.images.length === 1 && out.images[0]?.mimeType === 'image/jpeg';
  }
  if (scenario === 'data_b64_uppercase_trim_mime') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'p', [
      {
        uri: 'data:IMAGE/PNG;BASE64,AAAA',
        mediaType: ' Image/WebP ; charset=x ',
        data: vf([1], 1, '', 1, false, ''),
      },
    ]);
    return out.images.length === 1 && out.images[0]?.mimeType === 'image/webp';
  }
  if (scenario === 'data_b64_svg_unsupported') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'icon', [
      {
        uri: 'data:image/svg+xml;base64,PHN2Zz4=',
        name: 'icon.svg',
        mediaType: 'image/svg+xml',
        data: SVG_FILE,
      },
    ]);
    const expected = `icon\n\n${wrapBlock([FILE_SVG_INLINE])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_empty_payload_png') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'p', [
      {
        uri: 'data:image/png;base64,',
        name: 'empty.png',
        data: vf([], 0, '', 0, true, ''),
      },
    ]);
    return (
      out.message === 'p' &&
      out.images.length === 1 &&
      out.images[0]?.data === '' &&
      out.images[0]?.mimeType === 'image/png'
    );
  }
  if (scenario === 'data_b64_defaults') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'n', [
      {
        uri: 'data:;base64,aGVsbG8=',
        data: vf([104, 105], 2, '', 2, true, 'hi'),
      },
    ]);
    const expected = `n\n\n${wrapBlock([
      '<file name="inline-attachment" mediaType="application/octet-stream" bytes="2">\nhi\n</file>',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_invalid_utf8') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'bad', [
      {
        uri: 'data:text/plain;base64,/w==',
        name: 'bad.txt',
        data: vf([255], 1, '', 1, false, ''),
      },
    ]);
    const expected = `bad\n\n${wrapBlock(['<file name="bad.txt" mediaType="text/plain" bytes="1" />'])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_nul_bytes') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'nul', [
      {
        uri: 'data:text/plain;base64,aGkA',
        name: 'nul.txt',
        data: vf([104, 105, 0], 3, '', 3, true, 'hi'),
      },
    ]);
    const expected = `nul\n\n${wrapBlock(['<file name="nul.txt" mediaType="text/plain" bytes="3" />'])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_too_large') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'big', [
      {
        uri: 'data:text/plain;base64,QQ==',
        name: 'big.txt',
        data: vf([65], 65537, '', 65537, true, 'A'),
      },
    ]);
    const expected = `big\n\n${wrapBlock(['<file name="big.txt" mediaType="text/plain" bytes="65537" />'])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_exact_limit') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'lim', [
      {
        uri: 'data:text/plain;base64,QQ==',
        name: 'lim.txt',
        data: vf([65], 65536, '', 65536, true, 'A'),
      },
    ]);
    const expected = `lim\n\n${wrapBlock([
      '<file name="lim.txt" mediaType="text/plain" bytes="65536">\nA\n</file>',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_b64_xml_escaped_name') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'x', [
      {
        uri: 'data:text/plain;base64,QQ==',
        name: 'a&"<>\r\nname.txt',
        mediaType: 'text/plain',
        data: vf([65], 1, '', 1, true, 'A'),
      },
    ]);
    const expected = `x\n\n${wrapBlock([
      '<file name="a&amp;&quot;&lt;&gt; name.txt" mediaType="text/plain" bytes="1">\nA\n</file>',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_nonb64_png_not_image') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'raw', [
      {
        uri: 'data:image/png,hello',
        name: 'raw.png',
        data: vf([104, 105], 2, '', 2, true, 'hi'),
      },
    ]);
    const expected = `raw\n\n${wrapBlock([
      '<file name="raw.png" mediaType="image/png" bytes="2">\nhi\n</file>',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'data_nonb64_percent_text') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '', [
      {
        uri: 'data:text/plain,hello%20note',
        name: 'note.txt',
        data: vf([104, 105], 2, '', 2, true, 'hello note'),
      },
    ]);
    const expected = wrapBlock([
      '<file name="note.txt" mediaType="text/plain" bytes="2">\nhello note\n</file>',
    ]);
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_png_ext') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'disk', [
      {
        uri: '/files/pic.png',
        file: vf([1, 2, 3], 3, 'AQID', 3, false, ''),
      },
    ]);
    return (
      out.message === 'disk' &&
      out.images.length === 1 &&
      out.images[0]?.data === 'AQID' &&
      out.images[0]?.mimeType === 'image/png'
    );
  }
  if (scenario === 'disk_jpg_ext') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'disk', [
      {
        uri: '/files/pic.jpeg',
        file: vf([1], 1, 'AQ==', 1, false, ''),
      },
    ]);
    return out.images.length === 1 && out.images[0]?.mimeType === 'image/jpeg';
  }
  if (scenario === 'disk_explicit_png_on_txt') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'disk', [
      {
        uri: '/files/notes.txt',
        mediaType: 'IMAGE/PNG; charset=binary',
        file: vf([1], 1, 'AQ==', 1, false, ''),
      },
    ]);
    return out.images.length === 1 && out.images[0]?.mimeType === 'image/png';
  }
  if (scenario === 'disk_sniff_png_bin') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'disk', [
      {
        uri: '/files/shot.bin',
        mediaType: 'application/octet-stream',
        file: vf(PNG_HEADER, PNG_HEADER.length, 'iVBORw==', PNG_HEADER.length, false, ''),
      },
    ]);
    return out.images.length === 1 && out.images[0]?.mimeType === 'image/png';
  }
  if (scenario === 'disk_svg_explicit') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'draw', [
      {
        uri: '/workspace/icon.svg',
        name: 'icon.svg',
        mediaType: 'image/svg+xml',
        file: vf([60], 42, '', 42, true, '<svg/>'),
      },
    ]);
    const expected = `draw\n\n${wrapBlock([
      '<file name="icon.svg" path="/workspace/icon.svg" mediaType="image/svg+xml" bytes="42" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_no_name_basename') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'draw', [
      {
        uri: '/workspace/flow.drawio',
        file: vf([1], 3, '', 3, true, '<x>'),
      },
    ]);
    const expected = `draw\n\n${wrapBlock([
      '<file name="flow.drawio" path="/workspace/flow.drawio" mediaType="application/octet-stream" bytes="3" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_relative_uri') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'rel', [
      {
        uri: 'letter.txt',
        mediaType: 'text/plain',
        file: vf([1], 5, '', 5, true, 'hello'),
      },
    ]);
    const expected = `rel\n\n${wrapBlock([
      '<file name="letter.txt" path="/workspace/letter.txt" mediaType="text/plain" bytes="5" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_file_uri') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'uri', [
      {
        uri: 'file:///workspace/letter.txt',
        mediaType: 'text/plain',
        file: vf([1], 7, '', 7, true, 'hello'),
      },
    ]);
    const expected = `uri\n\n${wrapBlock([
      '<file name="letter.txt" path="/workspace/letter.txt" mediaType="text/plain" bytes="7" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_blank_media_type') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'blank', [
      {
        uri: '/workspace/a.txt',
        mediaType: '   ',
        file: vf([1], 1, '', 1, true, 'x'),
      },
    ]);
    const expected = `blank\n\n${wrapBlock([
      '<file name="a.txt" path="/workspace/a.txt" mediaType="application/octet-stream" bytes="1" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'disk_blank_name') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'blank', [
      {
        uri: '/workspace/a.txt',
        name: '   ',
        file: vf([1], 1, '', 1, true, 'x'),
      },
    ]);
    const expected = `blank\n\n${wrapBlock([
      '<file name="a.txt" path="/workspace/a.txt" mediaType="application/octet-stream" bytes="1" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'render_skips_blank_attrs') {
    const rendered = renderPiFileBlockMirror({
      name: '',
      mediaType: '   ',
      zero: 0,
      special: 'a&"<>\r\nb',
    });
    return rendered === '<file zero="0" special="a&amp;&quot;&lt;&gt; b" />';
  }
  if (scenario === 'render_body_empty') {
    return renderPiFileBlockMirror({ name: 'a' }, '') === '<file name="a">\n\n</file>';
  }
  if (scenario === 'render_body_multiline') {
    return (
      renderPiFileBlockMirror({ name: 'a', n: 1 }, 'line1\n<raw>') ===
      '<file name="a" n="1">\nline1\n<raw>\n</file>'
    );
  }
  if (scenario === 'prompt_blank_with_file') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '', [
      {
        uri: '/workspace/a.txt',
        file: vf([1], 1, '', 1, true, 'x'),
      },
    ]);
    const expected = wrapBlock([
      '<file name="a.txt" path="/workspace/a.txt" mediaType="application/octet-stream" bytes="1" />',
    ]);
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'prompt_whitespace_with_file') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '   ', [
      {
        uri: '/workspace/a.txt',
        file: vf([1], 1, '', 1, true, 'x'),
      },
    ]);
    const expected = wrapBlock([
      '<file name="a.txt" path="/workspace/a.txt" mediaType="application/octet-stream" bytes="1" />',
    ]);
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'prompt_with_file') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '  keep  ', [
      {
        uri: '/workspace/a.txt',
        file: vf([1], 1, '', 1, true, 'x'),
      },
    ]);
    const expected = `  keep  \n\n${wrapBlock([
      '<file name="a.txt" path="/workspace/a.txt" mediaType="application/octet-stream" bytes="1" />',
    ])}`;
    return out.message === expected && out.images.length === 0;
  }
  if (scenario === 'images_only_multiple') {
    const out = preparePiPromptAttachmentsMirror('/workspace', '  p  ', [
      {
        uri: 'data:image/png;base64,AA==',
        data: vf(PNG_HEADER, 8, '', 8, false, ''),
      },
      {
        uri: 'data:image/gif;base64,BB==',
        data: vf([71, 73, 70, 56, 57, 97], 6, '', 6, false, ''),
      },
    ]);
    return (
      out.message === '  p  ' &&
      out.images.length === 2 &&
      out.images[0]?.data === 'AA==' &&
      out.images[0]?.mimeType === 'image/png' &&
      out.images[1]?.data === 'BB==' &&
      out.images[1]?.mimeType === 'image/gif'
    );
  }
  if (scenario === 'mixed_files_image') {
    const out = preparePiPromptAttachmentsMirror('/workspace', 'compare', [
      {
        uri: '/workspace/flow.drawio',
        name: 'flow.drawio',
        mediaType: 'text/plain',
        file: vf([1], 9, '', 9, true, '<mx/>'),
      },
      {
        uri: 'data:image/png;base64,AA==',
        data: vf(PNG_HEADER, 8, '', 8, false, ''),
      },
      {
        uri: 'data:text/plain;base64,aGk=',
        name: 'note.txt',
        data: vf([104, 105], 2, '', 2, true, 'hi'),
      },
    ]);
    const expected = `compare\n\n${wrapBlock([
      '<file name="flow.drawio" path="/workspace/flow.drawio" mediaType="text/plain" bytes="9" />',
      '<file name="note.txt" mediaType="text/plain" bytes="2">\nhi\n</file>',
    ])}`;
    return (
      out.message === expected &&
      out.images.length === 1 &&
      out.images[0]?.mimeType === 'image/png' &&
      out.images[0]?.data === 'AA=='
    );
  }
  if (scenario === 'helpers_mime_rules') {
    return (
      normalizeExplicitMimeMirror(undefined) === undefined &&
      normalizeExplicitMimeMirror('') === undefined &&
      normalizeExplicitMimeMirror('   ') === undefined &&
      normalizeExplicitMimeMirror('application/octet-stream') === undefined &&
      normalizeExplicitMimeMirror(' Application/Octet-Stream ; x=y ') === undefined &&
      normalizeExplicitMimeMirror(' Image/PNG ; charset=x ') === 'image/png' &&
      normalizeExplicitMimeMirror('text/plain') === 'text/plain' &&
      canonicalRasterMimeMirror(undefined) === undefined &&
      canonicalRasterMimeMirror('image/jpg') === 'image/jpeg' &&
      canonicalRasterMimeMirror('image/jpeg') === 'image/jpeg' &&
      canonicalRasterMimeMirror('image/svg+xml') === undefined &&
      canonicalRasterMimeMirror('application/octet-stream') === undefined
    );
  }
  if (scenario === 'helpers_sniff_rules') {
    return (
      sniffRasterImageMimeMirror(PNG_HEADER) === 'image/png' &&
      sniffRasterImageMimeMirror([0xff, 0xd8, 0xff]) === 'image/jpeg' &&
      sniffRasterImageMimeMirror([0xff, 0xd8]) === undefined &&
      sniffRasterImageMimeMirror([71, 73, 70, 56, 55, 97]) === 'image/gif' &&
      sniffRasterImageMimeMirror([71, 73, 70, 56, 57, 97]) === 'image/gif' &&
      sniffRasterImageMimeMirror([71, 73, 70, 56, 56, 97]) === undefined &&
      sniffRasterImageMimeMirror([82, 73, 70, 70, 0, 0, 0, 0, 87, 69, 66, 80]) === 'image/webp' &&
      sniffRasterImageMimeMirror([82, 73, 70, 70, 0, 0, 0, 0, 65, 86, 73, 32]) === undefined &&
      sniffRasterImageMimeMirror([66, 77]) === 'image/bmp' &&
      sniffRasterImageMimeMirror([60, 115, 118, 103]) === undefined &&
      sniffRasterImageMimeMirror([0x89, 0x50]) === undefined
    );
  }
  return false;
};
