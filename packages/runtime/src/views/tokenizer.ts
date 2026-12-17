/**
 * Deterministic text helpers for the view compiler: sanitization, the token
 * estimator/truncation (letters, digits and symbols; whitespace is preserved
 * but not counted), and a readable nested-input emitter.
 */

const ANSI_RE = new RegExp(`${String.fromCharCode(0x1b)}(?:[@-Z\\\\-_]|\\[[0-?]*[ -/]*[@-~])`, 'g');
const CTRL_RE = new RegExp(
  `[${String.fromCharCode(0x00)}-${String.fromCharCode(0x08)}${String.fromCharCode(0x0b)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-${String.fromCharCode(0x9f)}]`,
  'g',
);

export function sanitizeText(text: string): string {
  if (!text) return text;
  let out = text;
  if (out.includes('\r')) out = out.replace(/\r/g, '');
  if (out.includes(String.fromCharCode(0x1b))) out = out.replace(ANSI_RE, '');
  return out.replace(CTRL_RE, '');
}

const TOKEN_RE = /[a-zA-Z]+|[0-9]+|[^\sa-zA-Z0-9]|\s+/g;

export function tokenize(text: string): string[] {
  return text.match(TOKEN_RE) ?? [];
}

export function countTokens(text: string): number {
  let count = 0;
  for (const token of tokenize(text)) if (token.trim() !== '') count += 1;
  return count;
}

/** Truncate by counted tokens and append a pointer to the full range. */
export function truncateTokens(text: string, limit: number | undefined, ref = ''): string {
  if (!limit || !text) return text;
  const tokens = tokenize(text);
  let count = 0;
  let cut = tokens.length;
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token.trim() !== '') {
      count += 1;
      if (count > limit) {
        cut = index;
        break;
      }
    }
  }
  if (cut >= tokens.length) return text;
  return `${tokens.slice(0, cut).join('')}${ref ? `...(truncated from ${ref})` : '...(truncated)'}`;
}

function scalar(value: unknown): string {
  if (value === null) return 'None';
  if (value === undefined) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

/**
 * Readable indented representation of a tool input/value. Nested objects indent
 * by two spaces, arrays use `-` entries, and multiline strings use YAML-like
 * `|` blocks so line coordinates stay stable.
 */
export function emitDict(value: unknown, indent = 0): string {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return scalar(value);
  const record = value as Record<string, unknown>;
  const parts: string[] = [];
  const prefix = ' '.repeat(indent);
  for (const [key, entry] of Object.entries(record)) {
    if (entry !== null && typeof entry === 'object' && !Array.isArray(entry)) {
      parts.push(`${prefix}${key}:`);
      parts.push(emitDict(entry, indent + 2));
    } else if (Array.isArray(entry)) {
      parts.push(`${prefix}${key}:`);
      for (const item of entry) {
        if (item !== null && typeof item === 'object' && !Array.isArray(item)) {
          parts.push(`${prefix}  -`);
          parts.push(emitDict(item, indent + 4));
        } else {
          parts.push(`${prefix}  - ${scalar(item)}`);
        }
      }
    } else {
      const text = scalar(entry);
      if (text.includes('\n')) {
        parts.push(`${prefix}${key}: |`);
        const linePrefix = ' '.repeat(indent + 2);
        for (const line of text.split('\n')) parts.push(line ? `${linePrefix}${line}` : '');
      } else {
        parts.push(`${prefix}${key}: ${text}`);
      }
    }
  }
  return parts.join('\n');
}

/** Portable non-cryptographic hash used for digest ids and change detection. */
export function hashText(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
