/**
 * DIRECT — exercises `src/client/files/previewers/registry-types.ts`,
 * `src/client/files/previewers/eml-parser.ts`, and
 * `src/client/files/previewers/archive-reader.ts`.
 *
 * State: `lastCase` selects one of 33 previewer-registry/email/archive
 * scenarios; `caseHolds` records the async-evaluated result in the action.
 * Bounds: fixed FileKind/registry fixtures, literal RFC 5322/MIME messages,
 * hand-built ZIP/TAR byte fixtures (including 5000-entry cap), archive
 * filenames `.zip`/`.tar`/`.rar`/`.tgz`/`.tgz` with DecompressionStream absent.
 * Properties: the adapter registry resolves in registration order with
 * fallback, default specs match each FileKind (audio+video media, text/csv/
 * markdown want text), metadata table has a label/icon for every kind, mtime
 * formatting handles undefined/zero; EML parsing reads first-wins headers,
 * unfolds continuations, decodes RFC2047 B/Q and quoted-printable/base64
 * bodies, defaults subject, builds text/html bodies from multipart alternative
 * nesting, extracts attachment filename/type/size, and falls back on invalid
 * charset; ZIP central-directory parsing extracts names/sizes/dir flag/DOS
 * timestamps, sets truncated when declared entry count exceeds cap, and rejects
 * missing EOCD/out-of-range directory offsets; TAR parsing reads name/prefix/
 * size/mtime/type directory flags, skips GNU longname/PAX entries, advances by
 * data blocks, stops at zero block, and reports stream truncation/cap; archive
 * dispatch lights `.zip`/`.tar` readers and rejects unsupported or missing
 * DecompressionStream gzip cases.
 * Exclusions: the 5,000-entry TAR cap (a 5,001-entry fixture makes the byte
 * array state space unrunnable; covered by `test/archive-reader.test.ts`), the
 * gzip-unavailable dispatch (TLA-ts's realm defines `DecompressionStream` but
 * omits host `Blob`, so the production guard cannot be reached; covered by the
 * same test), browser `DecompressionStream` decompression contents, Invalid
 * ZIP CRC/local headers, TAR checksums/pax extended attribute values, DOM
 * preview rendering, plugin previewer contributions, locale rendering of
 * formatMtime, nested MIME depth > 8 fixtures.
 *
 * @covers packages/web/src/client/files/previewers/registry-types.ts
 * @covers packages/web/src/client/files/previewers/eml-parser.ts
 * @covers packages/web/src/client/files/previewers/archive-reader.ts
 */
/** TLA-ts's JS realm omits host TextDecoder/TextEncoder/atob; provide minimal exact shims. */
const utf8String = (bytes: Uint8Array): string => {
  let out = '';
  let i = 0;
  while (i < bytes.length) {
    const b0 = bytes[i] ?? 0;
    if (b0 < 0x80) {
      out += String.fromCharCode(b0);
      i += 1;
    } else if ((b0 & 0xe0) === 0xc0) {
      const b1 = bytes[i + 1] ?? 0;
      out += String.fromCharCode(((b0 & 0x1f) << 6) | (b1 & 0x3f));
      i += 2;
    } else if ((b0 & 0xf0) === 0xe0) {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      out += String.fromCharCode(((b0 & 0x0f) << 12) | ((b1 & 0x3f) << 6) | (b2 & 0x3f));
      i += 3;
    } else {
      const b1 = bytes[i + 1] ?? 0;
      const b2 = bytes[i + 2] ?? 0;
      const b3 = bytes[i + 3] ?? 0;
      const cp = ((b0 & 0x07) << 18) | ((b1 & 0x3f) << 12) | ((b2 & 0x3f) << 6) | (b3 & 0x3f);
      const offset = cp - 0x10000;
      out += String.fromCharCode(0xd800 + (offset >> 10), 0xdc00 + (offset & 0x3ff));
      i += 4;
    }
  }
  return out;
};

const SUPPORTED_ENCODINGS = new Set(['utf-8', 'utf8', 'unicode-1-1-utf-8', 'us-ascii', 'ascii']);
class TextDecoderShim {
  readonly encoding: string;
  constructor(label = 'utf-8', _options?: { fatal?: boolean }) {
    const normalized = label.trim().toLowerCase();
    if (!SUPPORTED_ENCODINGS.has(normalized)) {
      throw new RangeError(`Unsupported encoding: ${label}`);
    }
    this.encoding = normalized;
  }
  decode(bytes: Uint8Array): string {
    return utf8String(bytes);
  }
}
class TextEncoderShim {
  encode(text: string): Uint8Array {
    const normalized = text.replace(/\r\n?/g, '\n');
    const bytes: number[] = [];
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (code < 0x80) bytes.push(code);
      else if (code < 0x800) bytes.push(0xc0 | (code >> 6), 0x80 | (code & 0x3f));
      else bytes.push(0xe0 | (code >> 12), 0x80 | ((code >> 6) & 0x3f), 0x80 | (code & 0x3f));
    }
    void normalized;
    return new Uint8Array(bytes);
  }
}
const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const atobShim = (raw: string): string => {
  const clean = raw.replace(/[=\s]/g, '');
  let bits = 0;
  let acc = 0;
  let out = '';
  for (const char of clean) {
    const idx = B64_ALPHABET.indexOf(char);
    if (idx < 0) throw new Error('Invalid base64');
    acc = (acc << 6) | idx;
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out += String.fromCharCode((acc >> bits) & 0xff);
    }
  }
  return out;
};
(globalThis as unknown as { TextDecoder: typeof TextDecoderShim }).TextDecoder = TextDecoderShim;
(globalThis as unknown as { TextEncoder: typeof TextEncoderShim }).TextEncoder = TextEncoderShim;
(globalThis as unknown as { atob: typeof atobShim }).atob = atobShim;
/** TLA-ts's JS realm omits host Intl locale tables; formatMtime only needs a deterministic non-empty string. */
Date.prototype.toLocaleString = function toLocaleStringShim(this: Date): string {
  return this.toISOString();
};

import type { FileKind } from '@dirijen/web-sdk';
import {
  parseTarEntries,
  parseZipEntries,
  readArchiveEntries,
} from '../src/client/files/previewers/archive-reader.ts';
import { parseEml } from '../src/client/files/previewers/eml-parser.ts';
import {
  createFilePreviewRegistry,
  defaultFilePreviewSpecs,
  FILE_KIND_META,
  formatMtime,
  kindLabel,
  unsupportedFilePreviewSpec,
} from '../src/client/files/previewers/registry-types.ts';

type PreviewCase =
  | 'specs_image'
  | 'specs_media'
  | 'specs_pdf'
  | 'specs_text'
  | 'specs_csv'
  | 'specs_markdown'
  | 'specs_unsupported_fallback'
  | 'registry_order'
  | 'registry_empty_fallback'
  | 'file_kind_meta'
  | 'format_mtime'
  | 'eml_plain'
  | 'eml_defaults'
  | 'eml_folded_header'
  | 'eml_rfc2047_b'
  | 'eml_rfc2047_q'
  | 'eml_quoted_printable'
  | 'eml_base64_body'
  | 'eml_duplicate_header'
  | 'eml_invalid_charset'
  | 'eml_multipart_alternative'
  | 'eml_nested_multipart_attachment'
  | 'eml_attachment_name_param'
  | 'eml_text_attachment_disposition'
  | 'eml_multipart_no_boundary'
  | 'zip_entries'
  | 'zip_truncated'
  | 'zip_no_eocd'
  | 'zip_bad_cd_offset'
  | 'zip_stops_bad_central_sig'
  | 'tar_entries'
  | 'tar_skips_longname_and_pax'
  | 'tar_zero_block'
  | 'tar_stream_truncated'
  | 'archive_dispatch_zip'
  | 'archive_dispatch_tar'
  | 'archive_dispatch_unsupported';

let lastCase: PreviewCase | 'none' = 'none';
let caseHolds = true;

const fileRef = (name: string, fileKind: FileKind) => ({ path: name, name, fileKind }) as never;

const spec = (
  id: string,
  supports: (file: { readonly fileKind: FileKind }) => boolean,
  wantsText: boolean,
) => ({
  id,
  wantsText,
  supports,
});

// ---------- byte fixture builders ----------
const writeAscii = (bytes: Uint8Array, start: number, text: string): void => {
  for (let i = 0; i < text.length; i += 1) bytes[start + i] = text.charCodeAt(i) & 0xff;
};
const writeU16 = (bytes: Uint8Array, offset: number, value: number): void => {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
};
const writeU32 = (bytes: Uint8Array, offset: number, value: number): void => {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
};

interface ZipFixtureEntry {
  readonly name: string;
  readonly size: number;
  readonly compressedSize: number;
  readonly modTime: number;
  readonly modDate: number;
}

const buildZip = (entries: readonly ZipFixtureEntry[], declaredCount = entries.length): Uint8Array => {
  const names = entries.map((entry) => entry.name);
  const totalCdBytes = entries.reduce((sum, _entry, i) => sum + 46 + (names[i]?.length ?? 0), 0);
  const bytes = new Uint8Array(totalCdBytes + 22);
  let cursor = 0;
  for (const entry of entries) {
    writeU32(bytes, cursor, 0x02014b50);
    writeU16(bytes, cursor + 12, entry.modTime);
    writeU16(bytes, cursor + 14, entry.modDate);
    writeU32(bytes, cursor + 20, entry.compressedSize);
    writeU32(bytes, cursor + 24, entry.size);
    writeU16(bytes, cursor + 28, entry.name.length);
    writeU16(bytes, cursor + 30, 0);
    writeU16(bytes, cursor + 32, 0);
    writeAscii(bytes, cursor + 46, entry.name);
    cursor += 46 + entry.name.length;
  }
  writeU32(bytes, cursor, 0x06054b50);
  writeU16(bytes, cursor + 10, declaredCount);
  writeU32(bytes, cursor + 16, 0);
  return bytes;
};

const tarHeader = (
  bytes: Uint8Array,
  offset: number,
  name: string,
  size: number,
  mtime: number,
  typeFlag: string,
  prefix = '',
): void => {
  writeAscii(bytes, offset, name);
  const sizeOctal = size.toString(8).padStart(11, '0');
  writeAscii(bytes, offset + 124, sizeOctal);
  const mtimeOctal = mtime.toString(8).padStart(11, '0');
  writeAscii(bytes, offset + 136, mtimeOctal);
  bytes[offset + 156] = typeFlag.charCodeAt(0);
  if (prefix !== '') writeAscii(bytes, offset + 345, prefix);
};

interface TarFixtureEntry {
  readonly name: string;
  readonly size: number;
  readonly mtime: number;
  readonly typeFlag: string;
  readonly prefix?: string;
}

const buildTar = (entries: readonly TarFixtureEntry[], trainZero = true): Uint8Array => {
  const blocks: number[] = [];
  for (const entry of entries) {
    blocks.push(1);
    const dataBlocks = Math.ceil(entry.size / 512);
    for (let i = 0; i < dataBlocks; i += 1) blocks.push(1);
  }
  if (trainZero) blocks.push(1);
  const bytes = new Uint8Array(blocks.length * 512);
  let offset = 0;
  for (const entry of entries) {
    tarHeader(bytes, offset, entry.name, entry.size, entry.mtime, entry.typeFlag, entry.prefix ?? '');
    offset += 512;
    const dataBlocks = Math.ceil(entry.size / 512);
    offset += dataBlocks * 512;
  }
  return bytes;
};

const evaluate = async (id: PreviewCase): Promise<boolean> => {
  if (id === 'specs_image') {
    const adapter = createFilePreviewRegistry(
      [defaultFilePreviewSpecs.image],
      unsupportedFilePreviewSpec,
    ).resolve(fileRef('a.png', 'image'));
    return adapter.id === 'image' && defaultFilePreviewSpecs.image.wantsText === false;
  }
  if (id === 'specs_media') {
    const registry = createFilePreviewRegistry([defaultFilePreviewSpecs.media], unsupportedFilePreviewSpec);
    return (
      defaultFilePreviewSpecs.media.supports(fileRef('a.mp3', 'audio')) &&
      defaultFilePreviewSpecs.media.supports(fileRef('a.mp4', 'video')) &&
      !defaultFilePreviewSpecs.media.supports(fileRef('a.txt', 'text')) &&
      registry.resolve(fileRef('a.mp3', 'audio')).id === 'media'
    );
  }
  if (id === 'specs_pdf') {
    return (
      defaultFilePreviewSpecs.pdf.supports(fileRef('a.pdf', 'pdf')) &&
      !defaultFilePreviewSpecs.pdf.supports(fileRef('a.txt', 'text'))
    );
  }
  if (id === 'specs_text') {
    return (
      defaultFilePreviewSpecs.text.supports(fileRef('a.ts', 'text')) && defaultFilePreviewSpecs.text.wantsText
    );
  }
  if (id === 'specs_csv') {
    return (
      defaultFilePreviewSpecs.csv.supports(fileRef('a.csv', 'csv')) && defaultFilePreviewSpecs.csv.wantsText
    );
  }
  if (id === 'specs_markdown') {
    return (
      defaultFilePreviewSpecs.markdown.supports(fileRef('a.md', 'markdown')) &&
      defaultFilePreviewSpecs.markdown.wantsText
    );
  }
  if (id === 'specs_unsupported_fallback') {
    const registry = createFilePreviewRegistry(
      [
        defaultFilePreviewSpecs.image,
        defaultFilePreviewSpecs.media,
        defaultFilePreviewSpecs.pdf,
        defaultFilePreviewSpecs.text,
        defaultFilePreviewSpecs.csv,
        defaultFilePreviewSpecs.markdown,
      ],
      unsupportedFilePreviewSpec,
    );
    const kinds: readonly FileKind[] = ['document', 'spreadsheet', 'presentation', 'archive', 'binary'];
    return (
      kinds.every((kind) => registry.resolve(fileRef('x', kind)).id === 'unsupported') &&
      unsupportedFilePreviewSpec.supports(fileRef('anything', 'binary'))
    );
  }
  if (id === 'registry_order') {
    const first = spec('first', () => true, false);
    const second = spec('second', () => true, true);
    const registry = createFilePreviewRegistry([first, second], unsupportedFilePreviewSpec);
    return registry.resolve(fileRef('a', 'text')).id === 'first' && registry.adapters.length === 2;
  }
  if (id === 'registry_empty_fallback') {
    const registry = createFilePreviewRegistry([], unsupportedFilePreviewSpec);
    return registry.resolve(fileRef('a', 'image')).id === 'unsupported';
  }
  if (id === 'file_kind_meta') {
    const kinds: readonly FileKind[] = [
      'text',
      'markdown',
      'image',
      'pdf',
      'audio',
      'video',
      'document',
      'spreadsheet',
      'presentation',
      'csv',
      'archive',
      'binary',
    ];
    const icons = new Set([
      'code',
      'text',
      'image',
      'pdf',
      'audio',
      'video',
      'document',
      'spreadsheet',
      'presentation',
      'csv',
      'archive',
    ]);
    if (kinds.length !== Object.keys(FILE_KIND_META).length) return false;
    for (const kind of kinds) {
      const meta = FILE_KIND_META[kind];
      if (meta.label.trim() === '' || !icons.has(meta.icon)) return false;
    }
    return (
      kindLabel('text') === 'Source' &&
      kindLabel('binary') === 'Binary' &&
      kindLabel('csv') === 'CSV' &&
      kindLabel('bogus' as FileKind) === 'Binary'
    );
  }
  if (id === 'format_mtime') {
    return (
      formatMtime(undefined) === '' && formatMtime(0) === '' && formatMtime(1_700_000_000_000).length > 0
    );
  }
  if (id === 'eml_plain') {
    const email = parseEml('Subject: Hello\r\nFrom: a@b\r\nTo: c@d\r\nCc: e@f\r\nDate: Mon\r\n\r\nBody line');
    return (
      email.subject === 'Hello' &&
      email.from === 'a@b' &&
      email.to === 'c@d' &&
      email.cc === 'e@f' &&
      email.date === 'Mon' &&
      email.textBody === 'Body line' &&
      email.htmlBody === null &&
      email.attachments.length === 0
    );
  }
  if (id === 'eml_defaults') {
    const email = parseEml('');
    return (
      email.subject === '(No subject)' &&
      email.from === '' &&
      email.to === '' &&
      email.cc === '' &&
      email.date === '' &&
      email.textBody === '' &&
      email.htmlBody === null
    );
  }
  if (id === 'eml_folded_header') {
    const email = parseEml('Subject: Hello\r\n world\r\nFrom: a@b\r\n\r\nBody');
    return email.subject === 'Hello world' && email.from === 'a@b' && email.textBody === 'Body';
  }
  if (id === 'eml_rfc2047_b') {
    const email = parseEml('Subject: =?UTF-8?B?SGVsbG8=?=\r\n\r\nBody');
    return email.subject === 'Hello';
  }
  if (id === 'eml_rfc2047_q') {
    const email = parseEml('Subject: =?utf-8?Q?Caf=C3=A9?=\r\n\r\nBody');
    return email.subject === 'Café';
  }
  if (id === 'eml_quoted_printable') {
    const email = parseEml(
      'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: quoted-printable\r\n\r\nCaf=C3=A9 line=\r\ncontinued',
    );
    return email.textBody === 'Café linecontinued';
  }
  if (id === 'eml_base64_body') {
    const email = parseEml(
      'Content-Type: text/plain; charset=utf-8\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVsbG8=',
    );
    return email.textBody === 'Hello';
  }
  if (id === 'eml_duplicate_header') {
    const email = parseEml('SUBJECT: First\r\nsubject: Second\r\nFrom: a\r\n\r\nBody');
    return email.subject === 'First' && email.from === 'a';
  }
  if (id === 'eml_invalid_charset') {
    const email = parseEml(
      'Content-Type: text/plain; charset="bogus-charset"\r\nContent-Transfer-Encoding: base64\r\n\r\nSGVsbG8=',
    );
    return email.textBody === 'Hello';
  }
  if (id === 'eml_multipart_alternative') {
    const raw = [
      'Subject: Alt',
      'Content-Type: multipart/alternative; boundary="b"',
      '',
      '--b',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Plain text',
      '--b',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<p>HTML</p>',
      '--b--',
      '',
    ].join('\r\n');
    const email = parseEml(raw);
    return email.subject === 'Alt' && email.textBody === 'Plain text' && email.htmlBody === '<p>HTML</p>';
  }
  if (id === 'eml_nested_multipart_attachment') {
    const raw = [
      'Subject: Mixed',
      'Content-Type: multipart/mixed; boundary="outer"',
      '',
      '--outer',
      'Content-Type: text/plain; charset=utf-8',
      '',
      'Plain body',
      '--outer',
      'Content-Type: multipart/alternative; boundary="inner"',
      '',
      '--inner',
      'Content-Type: text/html; charset=utf-8',
      '',
      '<b>Hi</b>',
      '--inner--',
      '--outer',
      'Content-Type: application/pdf; name="report.pdf"',
      'Content-Disposition: attachment; filename="report.pdf"',
      'Content-Transfer-Encoding: base64',
      '',
      'SGVsbG8h',
      '--outer--',
      '',
    ].join('\r\n');
    const email = parseEml(raw);
    return (
      email.textBody === 'Plain body' &&
      email.htmlBody === '<b>Hi</b>' &&
      email.attachments.length === 1 &&
      email.attachments[0]?.filename === 'report.pdf' &&
      email.attachments[0]?.contentType === 'application/pdf' &&
      email.attachments[0]?.size === 6
    );
  }
  if (id === 'eml_attachment_name_param') {
    const email = parseEml('Content-Type: application/octet-stream; name="data.bin"\r\n\r\nABCD');
    return (
      email.attachments.length === 1 &&
      email.attachments[0]?.filename === 'data.bin' &&
      email.attachments[0]?.contentType === 'application/octet-stream' &&
      email.attachments[0]?.size === 4 &&
      email.textBody === null
    );
  }
  if (id === 'eml_text_attachment_disposition') {
    const email = parseEml(
      'Content-Type: text/plain\r\nContent-Disposition: attachment; filename="a.txt"\r\n\r\nhello',
    );
    return (
      email.attachments.length === 1 && email.attachments[0]?.filename === 'a.txt' && email.textBody === null
    );
  }
  if (id === 'eml_multipart_no_boundary') {
    const email = parseEml('Content-Type: multipart/mixed\r\n\r\nhello');
    return email.textBody === null && email.htmlBody === null && email.attachments.length === 0;
  }
  if (id === 'zip_entries') {
    const bytes = buildZip([
      {
        name: 'dir/',
        size: 0,
        compressedSize: 0,
        modTime: (12 << 11) | (30 << 5) | 20,
        modDate: ((2024 - 1980) << 9) | (1 << 5) | 15,
      },
      { name: 'src/a.ts', size: 100, compressedSize: 50, modTime: 0, modDate: 0 },
    ]);
    const archive = parseZipEntries(bytes);
    const expectedDate = new Date(Date.UTC(2024, 0, 15, 12, 30, 40)).toISOString();
    return (
      archive.format === 'zip' &&
      archive.truncated === false &&
      archive.entries.length === 2 &&
      archive.entries[0]?.path === 'dir/' &&
      archive.entries[0]?.isDirectory === true &&
      archive.entries[0]?.modifiedAt === expectedDate &&
      archive.entries[1]?.path === 'src/a.ts' &&
      archive.entries[1]?.size === 100 &&
      archive.entries[1]?.compressedSize === 50 &&
      archive.entries[1]?.isDirectory === false &&
      archive.entries[1]?.modifiedAt === null
    );
  }
  if (id === 'zip_truncated') {
    const bytes = buildZip([{ name: 'one.txt', size: 1, compressedSize: 1, modTime: 0, modDate: 0 }], 5001);
    const archive = parseZipEntries(bytes);
    return archive.entries.length === 1 && archive.truncated === true;
  }
  if (id === 'zip_no_eocd') {
    try {
      parseZipEntries(new Uint8Array(22));
      return false;
    } catch (error) {
      return String(error).includes('End of Central Directory');
    }
  }
  if (id === 'zip_bad_cd_offset') {
    const bytes = buildZip([{ name: 'one.txt', size: 1, compressedSize: 1, modTime: 0, modDate: 0 }]);
    writeU32(bytes, bytes.length - 22 + 16, bytes.length + 10);
    try {
      parseZipEntries(bytes);
      return false;
    } catch (error) {
      return String(error).includes('Central Directory offset out of range');
    }
  }
  if (id === 'zip_stops_bad_central_sig') {
    const bytes = buildZip([
      { name: 'one.txt', size: 1, compressedSize: 1, modTime: 0, modDate: 0 },
      { name: 'two.txt', size: 1, compressedSize: 1, modTime: 0, modDate: 0 },
    ]);
    const firstSize = 46 + 'one.txt'.length;
    writeU32(bytes, firstSize, 0);
    const archive = parseZipEntries(bytes);
    return archive.entries.length === 1 && archive.entries[0]?.path === 'one.txt';
  }
  if (id === 'tar_entries') {
    const mtime = 1_700_000_000;
    const bytes = buildTar([
      { name: 'file.txt', size: 0, mtime, typeFlag: '0' },
      { name: 'sub/', size: 0, mtime: 0, typeFlag: '5', prefix: 'dir' },
    ]);
    const archive = parseTarEntries(bytes, 'tar');
    return (
      archive.format === 'tar' &&
      archive.truncated === false &&
      archive.entries.length === 2 &&
      archive.entries[0]?.path === 'file.txt' &&
      archive.entries[0]?.size === 0 &&
      archive.entries[0]?.isDirectory === false &&
      archive.entries[0]?.modifiedAt === new Date(mtime * 1000).toISOString() &&
      archive.entries[1]?.path === 'dir/sub/' &&
      archive.entries[1]?.isDirectory === true &&
      archive.entries[1]?.modifiedAt === null
    );
  }
  if (id === 'tar_skips_longname_and_pax') {
    const bytes = buildTar([
      { name: 'longname-meta', size: 4, mtime: 0, typeFlag: 'L' },
      { name: 'pax-meta', size: 4, mtime: 0, typeFlag: 'x' },
      { name: 'real.txt', size: 513, mtime: 0, typeFlag: '0' },
      { name: 'after.txt', size: 0, mtime: 0, typeFlag: '0' },
    ]);
    const archive = parseTarEntries(bytes, 'tar');
    return (
      archive.entries.length === 2 &&
      archive.entries[0]?.path === 'real.txt' &&
      archive.entries[0]?.size === 513 &&
      archive.entries[1]?.path === 'after.txt'
    );
  }
  if (id === 'tar_zero_block') {
    const bytes = buildTar([
      { name: 'before.txt', size: 0, mtime: 0, typeFlag: '0' },
      { name: 'after-zero.txt', size: 0, mtime: 0, typeFlag: '0' },
    ]);
    // Zero out the second header block so a single zero block ends the archive.
    for (let i = 512; i < 1024; i += 1) bytes[i] = 0;
    const archive = parseTarEntries(bytes, 'tar');
    return archive.entries.length === 1 && archive.entries[0]?.path === 'before.txt';
  }
  if (id === 'tar_stream_truncated') {
    const bytes = buildTar([{ name: 'a.txt', size: 0, mtime: 0, typeFlag: '0' }]);
    const archive = parseTarEntries(bytes, 'tar.gz', true);
    return archive.format === 'tar.gz' && archive.truncated === true && archive.entries.length === 1;
  }
  if (id === 'archive_dispatch_zip') {
    const bytes = buildZip([{ name: 'x.txt', size: 0, compressedSize: 0, modTime: 0, modDate: 0 }]);
    const archive = await readArchiveEntries('DATA.ZIP', bytes);
    return archive.format === 'zip' && archive.entries.length === 1;
  }
  if (id === 'archive_dispatch_tar') {
    const bytes = buildTar([{ name: 'x.txt', size: 0, mtime: 0, typeFlag: '0' }]);
    const archive = await readArchiveEntries('DATA.TAR', bytes);
    return archive.format === 'tar' && archive.entries.length === 1;
  }
  if (id === 'archive_dispatch_unsupported') {
    try {
      await readArchiveEntries('x.rar', new Uint8Array(0));
      return false;
    } catch (error) {
      return String(error).includes('Unsupported archive format');
    }
  }
  return false;
};

export const checkPreviewCase = async (id: PreviewCase) => {
  if (lastCase !== 'none') return;
  lastCase = id;
  caseHolds = await evaluate(id);
};

export const previewCasesHold = () => lastCase === 'none' || caseHolds;
