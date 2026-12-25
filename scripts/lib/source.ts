/**
 * Shared source-text helpers for repository guard scripts.
 *
 * Comment stripping preserves newlines so line numbers in guard findings stay
 * accurate. CSS mode only needs block comments stripped.
 */

export interface StripCommentsOptions {
  /** Replace string/template contents with spaces (same length/newlines). */
  readonly maskStrings?: boolean;
  /** Also strip CSS block comments instead of JS/TS comments. */
  readonly css?: boolean;
}

export function stripSourceComments(source: string, options: StripCommentsOptions = {}): string {
  if (options.css === true) {
    return source.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '));
  }

  const maskStrings = options.maskStrings === true;
  let out = '';
  let state: 'normal' | 'line' | 'block' | 'single' | 'double' | 'template' = 'normal';
  let i = 0;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (state === 'normal') {
      if (ch === '/' && next === '/') {
        state = 'line';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === '/' && next === '*') {
        state = 'block';
        out += '  ';
        i += 2;
        continue;
      }
      if (ch === "'" || ch === '"' || ch === '`') {
        state = ch === "'" ? 'single' : ch === '"' ? 'double' : 'template';
        out += maskStrings ? ' ' : ch;
        i += 1;
        continue;
      }
      out += ch;
      i += 1;
      continue;
    }
    if (state === 'line') {
      if (ch === '\n') {
        state = 'normal';
        out += '\n';
      } else {
        out += ' ';
      }
      i += 1;
      continue;
    }
    if (state === 'block') {
      if (ch === '*' && next === '/') {
        state = 'normal';
        out += '  ';
        i += 2;
        continue;
      }
      out += ch === '\n' ? '\n' : ' ';
      i += 1;
      continue;
    }
    const quote = state === 'single' ? "'" : state === 'double' ? '"' : '`';
    if (ch === '\\') {
      const escaped = source[i + 1];
      if (maskStrings) {
        out += ' ';
        if (escaped !== undefined) {
          out += escaped === '\n' ? '\n' : ' ';
          i += 2;
          continue;
        }
      } else {
        out += ch;
        if (escaped !== undefined) {
          out += escaped;
          i += 2;
          continue;
        }
      }
      i += 1;
      continue;
    }
    if (ch === quote) {
      state = 'normal';
      out += maskStrings ? ' ' : ch;
      i += 1;
      continue;
    }
    out += maskStrings ? (ch === '\n' ? '\n' : ' ') : ch;
    i += 1;
  }
  return out;
}

/** 1-based line number for a character index in `source`. */
export function lineNumberAt(source: string, index: number): number {
  let line = 1;
  const limit = Math.min(index, source.length);
  for (let i = 0; i < limit; i += 1) {
    if (source[i] === '\n') line += 1;
  }
  return line;
}
