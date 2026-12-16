/**
 * Attachment routing for Pi RPC prompts.
 *
 * Pi's RPC `prompt` command accepts raster images (`images[]`) and plain-text
 * `message` content. Passing non-image files (`.drawio`, `.svg`, `.pdf`, code,
 * logs) inside `images[]` causes Pi's image processor to emit an omitted-image
 * error and hides the file path from the model. Non-image attachments are
 * therefore passed as structured file references in `message` while supported
 * raster images continue riding in `images[]`.
 */
import { open, readFile, stat } from 'node:fs/promises';
import { basename, extname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { AdapterCtx, Attachment } from '@dirijen/protocol/adapter';

export interface PiImageAttachment {
  type: 'image';
  data: string;
  mimeType: string;
}

export interface PiPromptAttachments {
  message: string;
  images: PiImageAttachment[];
}

const SUPPORTED_RASTER_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp']);

const MIME_ALIASES: Readonly<Record<string, string>> = {
  'image/jpg': 'image/jpeg',
};

const RASTER_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
};

const MAX_INLINE_DATA_TEXT_BYTES = 64 * 1024;
const HEADER_SNIFF_BYTES = 32;

function normalizeExplicitMime(raw: string | undefined): string | undefined {
  if (!raw) return undefined;
  const base = raw.split(';', 1)[0]?.trim().toLowerCase() ?? '';
  if (!base || base === 'application/octet-stream') return undefined;
  return base;
}

function canonicalRasterMime(mime: string | undefined): string | undefined {
  if (!mime) return undefined;
  const normalized = (Object.hasOwn(MIME_ALIASES, mime) ? MIME_ALIASES[mime] : undefined) ?? mime;
  return SUPPORTED_RASTER_MIMES.has(normalized) ? normalized : undefined;
}

function startsWithBytes(buf: Uint8Array, prefix: readonly number[], offset = 0): boolean {
  if (buf.byteLength < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i += 1) {
    if (buf[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function startsWithAscii(buf: Uint8Array, text: string, offset = 0): boolean {
  if (buf.byteLength < offset + text.length) return false;
  for (let i = 0; i < text.length; i += 1) {
    if (buf[offset + i] !== text.charCodeAt(i)) return false;
  }
  return true;
}

function sniffRasterImageMime(bytes: Uint8Array): string | undefined {
  if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    return 'image/png';
  }
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    return 'image/jpeg';
  }
  if (startsWithAscii(bytes, 'GIF87a') || startsWithAscii(bytes, 'GIF89a')) {
    return 'image/gif';
  }
  if (startsWithAscii(bytes, 'RIFF') && startsWithAscii(bytes, 'WEBP', 8)) {
    return 'image/webp';
  }
  if (startsWithAscii(bytes, 'BM')) {
    return 'image/bmp';
  }
  return undefined;
}

async function readHeaderBytes(filePath: string): Promise<Uint8Array> {
  const handle = await open(filePath, 'r');
  try {
    const buf = new Uint8Array(HEADER_SNIFF_BYTES);
    const { bytesRead } = await handle.read(buf, 0, HEADER_SNIFF_BYTES, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

function resolveDiskPath(cwd: string, uri: string): string {
  if (uri.startsWith('file://')) return fileURLToPath(uri);
  return isAbsolute(uri) ? uri : resolve(cwd, uri);
}

function escapeXmlAttr(value: string): string {
  return value
    .replace(/[\r\n]+/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function tryDecodeUtf8Text(bytes: Uint8Array): string | undefined {
  if (bytes.byteLength > MAX_INLINE_DATA_TEXT_BYTES || bytes.includes(0)) return undefined;
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
}

function formatDataAttachmentTag(
  name: string,
  mediaType: string,
  bytes: Uint8Array,
  inlineText: string | undefined,
): string {
  const attrs = `name="${escapeXmlAttr(name)}" mediaType="${escapeXmlAttr(mediaType)}" bytes="${bytes.byteLength}"`;
  if (inlineText !== undefined) {
    return `<file ${attrs}>\n${inlineText}\n</file>`;
  }
  return `<file ${attrs} />`;
}

export async function preparePiPromptAttachments(
  ctx: AdapterCtx,
  cwd: string,
  prompt: string,
  attachments: readonly Attachment[] | undefined,
): Promise<PiPromptAttachments> {
  if (!attachments || attachments.length === 0) {
    return { message: prompt, images: [] };
  }

  const images: PiImageAttachment[] = [];
  const fileEntries: string[] = [];

  for (const attachment of attachments) {
    const dataMatch = /^data:([^;,]+)?(;base64)?,(.*)$/is.exec(attachment.uri);
    if (dataMatch) {
      const explicitMime = normalizeExplicitMime(attachment.mediaType) ?? normalizeExplicitMime(dataMatch[1]);
      const nameExt = attachment.name ? extname(attachment.name).toLowerCase() : undefined;
      const extMime =
        nameExt !== undefined && Object.hasOwn(RASTER_MIME_BY_EXT, nameExt)
          ? RASTER_MIME_BY_EXT[nameExt]
          : undefined;
      const isBase64 = dataMatch[2]?.toLowerCase() === ';base64';
      const payload = dataMatch[3] ?? '';
      const rawBytes = isBase64
        ? Uint8Array.from(Buffer.from(payload, 'base64'))
        : new TextEncoder().encode(decodeURIComponent(payload));
      const candidateMime = explicitMime ?? extMime ?? sniffRasterImageMime(rawBytes);
      const rasterMime = canonicalRasterMime(candidateMime);

      if (rasterMime && isBase64) {
        images.push({ type: 'image', mimeType: rasterMime, data: payload });
        continue;
      }

      const displayName = attachment.name?.trim() || 'inline-attachment';
      const displayMime = attachment.mediaType?.trim() || dataMatch[1]?.trim() || 'application/octet-stream';
      const inlineText = tryDecodeUtf8Text(rawBytes);
      fileEntries.push(formatDataAttachmentTag(displayName, displayMime, rawBytes, inlineText));
      continue;
    }

    const filePath = resolveDiskPath(cwd, attachment.uri);
    const explicitMime = normalizeExplicitMime(attachment.mediaType);
    const pathExt = extname(filePath).toLowerCase();
    const extMime = Object.hasOwn(RASTER_MIME_BY_EXT, pathExt) ? RASTER_MIME_BY_EXT[pathExt] : undefined;
    const sniffedMime =
      explicitMime === undefined && extMime === undefined
        ? sniffRasterImageMime(await readHeaderBytes(filePath))
        : undefined;
    const candidateMime = explicitMime ?? extMime ?? sniffedMime;
    const rasterMime = canonicalRasterMime(candidateMime);

    if (rasterMime) {
      const bytes = await readFile(filePath);
      ctx.log.debug({
        msg: 'encoded pi image attachment',
        path: filePath,
        mimeType: rasterMime,
        bytes: bytes.length,
      });
      images.push({ type: 'image', data: bytes.toString('base64'), mimeType: rasterMime });
      continue;
    }

    const info = await stat(filePath);
    const displayName = attachment.name?.trim() || basename(filePath);
    const displayMime = attachment.mediaType?.trim() || 'application/octet-stream';
    ctx.log.debug({
      msg: 'attached non-image file path to pi prompt',
      path: filePath,
      mimeType: displayMime,
      bytes: info.size,
    });
    fileEntries.push(
      `<file name="${escapeXmlAttr(displayName)}" path="${escapeXmlAttr(filePath)}" mediaType="${escapeXmlAttr(displayMime)}" bytes="${info.size}" />`,
    );
  }

  if (fileEntries.length === 0) {
    return { message: prompt, images };
  }

  const block = `<attached_files note="Inspect attached files at their path using file tools when needed.">\n${fileEntries.join('\n')}\n</attached_files>`;
  const message = prompt.trim() === '' ? block : `${prompt}\n\n${block}`;
  return { message, images };
}
