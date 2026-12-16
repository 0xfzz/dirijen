/**
 * Zero-dependency RFC 5322 / MIME `.eml` parser for inline email inspection.
 */

export interface EmailAttachment {
  readonly filename: string;
  readonly contentType: string;
  readonly size: number;
}

export interface ParsedEmail {
  readonly subject: string;
  readonly from: string;
  readonly to: string;
  readonly cc: string;
  readonly date: string;
  readonly textBody: string | null;
  readonly htmlBody: string | null;
  readonly attachments: readonly EmailAttachment[];
}

export const MAX_EMAIL_FETCH_BYTES = 16 * 1024 * 1024;

function decodeTextBytes(bytes: Uint8Array, charset = 'utf-8'): string {
  try {
    return new TextDecoder(charset.trim() || 'utf-8', { fatal: false }).decode(bytes);
  } catch {
    return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  }
}

function decodeBase64Bytes(raw: string): Uint8Array {
  const cleaned = raw.replace(/\s+/g, '');
  if (cleaned === '') return new Uint8Array(0);
  try {
    const bin = atob(cleaned);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      bytes[i] = bin.charCodeAt(i);
    }
    return bytes;
  } catch {
    return new TextEncoder().encode(raw);
  }
}

function decodeQuotedPrintableBytes(raw: string, isHeaderQ = false): Uint8Array {
  const normalized = isHeaderQ ? raw.replace(/_/g, ' ') : raw.replace(/=\r?\n/g, '');
  const out: number[] = [];
  for (let i = 0; i < normalized.length; i += 1) {
    const ch = normalized[i];
    if (ch === '=' && i + 2 < normalized.length) {
      const hex = normalized.slice(i + 1, i + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        out.push(Number.parseInt(hex, 16));
        i += 2;
        continue;
      }
    }
    out.push(normalized.charCodeAt(i) & 0xff);
  }
  return new Uint8Array(out);
}

function decodeRfc2047(value: string): string {
  return value.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (_match, charset: string, enc: string, data: string) => {
      const bytes =
        enc.toUpperCase() === 'B' ? decodeBase64Bytes(data) : decodeQuotedPrintableBytes(data, true);
      return decodeTextBytes(bytes, charset);
    },
  );
}

function splitHeadersAndBody(raw: string): { headerBlock: string; body: string } {
  const crlfIdx = raw.indexOf('\r\n\r\n');
  const lfIdx = raw.indexOf('\n\n');
  if (crlfIdx >= 0 && (lfIdx < 0 || crlfIdx < lfIdx)) {
    return { headerBlock: raw.slice(0, crlfIdx), body: raw.slice(crlfIdx + 4) };
  }
  if (lfIdx >= 0) {
    return { headerBlock: raw.slice(0, lfIdx), body: raw.slice(lfIdx + 2) };
  }
  return { headerBlock: raw, body: '' };
}

function parseHeaders(headerBlock: string): Map<string, string> {
  const unfolded = headerBlock.replace(/\r?\n[ \t]+/g, ' ');
  const map = new Map<string, string>();
  for (const line of unfolded.split(/\r?\n/)) {
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = decodeRfc2047(line.slice(colon + 1).trim());
    if (!map.has(key)) {
      map.set(key, val);
    }
  }
  return map;
}

function extractParam(headerValue: string, paramName: string): string | null {
  const re = new RegExp(`(?:^|;)\\s*${paramName}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, 'i');
  const match = re.exec(headerValue);
  if (!match) return null;
  return (match[1] ?? match[2] ?? '').trim() || null;
}

function decodePartBody(body: string, transferEncoding: string, charset: string): string {
  const enc = transferEncoding.trim().toLowerCase();
  if (enc === 'base64') {
    return decodeTextBytes(decodeBase64Bytes(body), charset);
  }
  if (enc === 'quoted-printable') {
    return decodeTextBytes(decodeQuotedPrintableBytes(body, false), charset);
  }
  return body;
}

function collectMimeParts(
  rawPart: string,
  state: {
    textParts: string[];
    htmlParts: string[];
    attachments: EmailAttachment[];
  },
  depth = 0,
): void {
  if (depth > 8) return;
  const { headerBlock, body } = splitHeadersAndBody(rawPart);
  const headers = parseHeaders(headerBlock);
  const contentTypeRaw = headers.get('content-type') ?? 'text/plain; charset=utf-8';
  const contentType = contentTypeRaw.split(';')[0]?.trim().toLowerCase() || 'text/plain';
  const charset = extractParam(contentTypeRaw, 'charset') ?? 'utf-8';
  const transferEncoding = headers.get('content-transfer-encoding') ?? '';
  const disposition = headers.get('content-disposition') ?? '';
  const filename = extractParam(disposition, 'filename') ?? extractParam(contentTypeRaw, 'name');

  if (contentType.startsWith('multipart/')) {
    const boundary = extractParam(contentTypeRaw, 'boundary');
    if (boundary) {
      const marker = `--${boundary}`;
      const segments = body.split(marker);
      for (let i = 1; i < segments.length; i += 1) {
        const segment = segments[i] ?? '';
        if (segment.startsWith('--')) break;
        const trimmed = segment.replace(/^\r?\n/, '').replace(/\r?\n$/, '');
        if (trimmed !== '') {
          collectMimeParts(trimmed, state, depth + 1);
        }
      }
      return;
    }
  }

  if (
    disposition.toLowerCase().startsWith('attachment') ||
    (filename !== null && !contentType.startsWith('text/'))
  ) {
    const approxSize =
      transferEncoding.trim().toLowerCase() === 'base64'
        ? Math.floor((body.replace(/\s+/g, '').length * 3) / 4)
        : body.length;
    state.attachments.push({
      filename: decodeRfc2047(filename ?? 'attachment'),
      contentType,
      size: approxSize,
    });
    return;
  }

  const decoded = decodePartBody(body, transferEncoding, charset);
  if (contentType === 'text/html') {
    state.htmlParts.push(decoded);
  } else if (contentType.startsWith('text/')) {
    state.textParts.push(decoded);
  }
}

export function parseEml(raw: string): ParsedEmail {
  const { headerBlock } = splitHeadersAndBody(raw);
  const headers = parseHeaders(headerBlock);
  const state = {
    textParts: [] as string[],
    htmlParts: [] as string[],
    attachments: [] as EmailAttachment[],
  };
  collectMimeParts(raw, state);

  return {
    subject: headers.get('subject') ?? '(No subject)',
    from: headers.get('from') ?? '',
    to: headers.get('to') ?? '',
    cc: headers.get('cc') ?? '',
    date: headers.get('date') ?? '',
    textBody: state.textParts.length > 0 ? state.textParts.join('\n\n') : null,
    htmlBody: state.htmlParts.length > 0 ? state.htmlParts.join('\n') : null,
    attachments: state.attachments,
  };
}
