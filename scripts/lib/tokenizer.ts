/**
 * Lightweight, dependency-free JS/TS/JSX tokenizer for guard scripts.
 *
 * Comments and formatting are discarded so normalized token streams can be
 * compared for duplication and imports can be read without comment false
 * positives. String literals are canonicalized by decoded value; template,
 * regex, number, identifier, and punctuation tokens keep stable normalized
 * text.
 */

export type TokenKind = 'identifier' | 'number' | 'string' | 'template' | 'regex' | 'punct';

export interface SourceToken {
  readonly kind: TokenKind;
  /** Normalized text used for equality and duplicate comparison. */
  readonly text: string;
  /** Decoded contents for `string` tokens. */
  readonly value?: string;
  readonly line: number;
}

const MULTI_PUNCT = [
  '>>>=',
  '===',
  '!==',
  '>>>',
  '**=',
  '&&=',
  '||=',
  '??=',
  '<<=',
  '>>=',
  '=>',
  '...',
  '==',
  '!=',
  '<=',
  '>=',
  '&&',
  '||',
  '??',
  '?.',
  '++',
  '--',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '**',
  '<<',
  '>>',
] as const;

const REGEX_PREFIX_PUNCT = new Set([
  '(',
  '[',
  '{',
  ',',
  ';',
  ':',
  '=',
  '!',
  '?',
  '&',
  '|',
  '+',
  '-',
  '*',
  '%',
  '~',
  '^',
  '<',
  '>',
  '=>',
  '&&',
  '||',
  '??',
  '==',
  '===',
  '!=',
  '!==',
  '<=',
  '>=',
  '+=',
  '-=',
  '*=',
  '/=',
  '%=',
  '&=',
  '|=',
  '^=',
  '**',
  '<<',
  '>>',
  '>>>',
]);

const REGEX_PREFIX_KEYWORDS = new Set([
  'return',
  'case',
  'throw',
  'else',
  'do',
  'typeof',
  'void',
  'delete',
  'in',
  'of',
  'yield',
  'await',
  'new',
  'instanceof',
  'default',
]);

function isIdentifierStart(ch: string): boolean {
  return /[A-Za-z_$]/.test(ch) || (ch.length > 0 && ch.charCodeAt(0) >= 128);
}

function isIdentifierPart(ch: string): boolean {
  return /[A-Za-z0-9_$]/.test(ch) || (ch.length > 0 && ch.charCodeAt(0) >= 128);
}

function decodeEscape(source: string, index: number): { value: string; next: number } {
  const ch = source[index];
  if (ch === undefined) return { value: '', next: index };
  switch (ch) {
    case 'n':
      return { value: '\n', next: index + 1 };
    case 'r':
      return { value: '\r', next: index + 1 };
    case 't':
      return { value: '\t', next: index + 1 };
    case 'b':
      return { value: '\b', next: index + 1 };
    case 'f':
      return { value: '\f', next: index + 1 };
    case 'v':
      return { value: '\v', next: index + 1 };
    case '0':
      return { value: '\0', next: index + 1 };
    case 'x': {
      const hex = source.slice(index + 1, index + 3);
      if (/^[0-9a-fA-F]{2}$/.test(hex)) {
        return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 3 };
      }
      return { value: 'x', next: index + 1 };
    }
    case 'u': {
      if (source[index + 1] === '{') {
        const close = source.indexOf('}', index + 2);
        if (close !== -1) {
          const hex = source.slice(index + 2, close);
          if (/^[0-9a-fA-F]+$/.test(hex)) {
            return { value: String.fromCodePoint(Number.parseInt(hex, 16)), next: close + 1 };
          }
        }
        return { value: 'u', next: index + 1 };
      }
      const hex = source.slice(index + 1, index + 5);
      if (/^[0-9a-fA-F]{4}$/.test(hex)) {
        return { value: String.fromCharCode(Number.parseInt(hex, 16)), next: index + 5 };
      }
      return { value: 'u', next: index + 1 };
    }
    case '\n':
      return { value: '', next: index + 1 };
    case '\r':
      return { value: '', next: source[index + 1] === '\n' ? index + 2 : index + 1 };
    default:
      return { value: ch, next: index + 1 };
  }
}

function canStartRegex(previous: SourceToken | undefined): boolean {
  if (previous === undefined) return true;
  if (previous.kind === 'identifier') return REGEX_PREFIX_KEYWORDS.has(previous.text);
  if (previous.kind === 'punct') return REGEX_PREFIX_PUNCT.has(previous.text);
  return false;
}

function skipTemplate(source: string, start: number): { end: number; lineDelta: number } {
  let i = start + 1;
  let lineDelta = 0;
  let depth = 0;
  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (ch === '\n') lineDelta += 1;
    if (ch === '\\') {
      if (next === '\n') lineDelta += 1;
      i += next === undefined ? 1 : 2;
      continue;
    }
    if (depth === 0) {
      if (ch === '`') return { end: i + 1, lineDelta };
      if (ch === '$' && next === '{') {
        depth = 1;
        i += 2;
        continue;
      }
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i += 1;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (c === '\n') lineDelta += 1;
        if (c === '\\') {
          if (source[i + 1] === '\n') lineDelta += 1;
          i += source[i + 1] === undefined ? 1 : 2;
          continue;
        }
        i += 1;
        if (c === quote) break;
      }
      continue;
    }
    if (ch === '`') {
      const nested = skipTemplate(source, i);
      lineDelta += nested.lineDelta;
      i = nested.end;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') lineDelta += 1;
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      i += 1;
      if (depth === 0) continue;
      continue;
    }
    i += 1;
  }
  return { end: source.length, lineDelta };
}

export function tokenize(source: string): SourceToken[] {
  const tokens: SourceToken[] = [];
  let i = 0;
  let line = 1;

  if (source.startsWith('#!')) {
    while (i < source.length && source[i] !== '\n') i += 1;
  }

  const push = (kind: TokenKind, text: string, tokenLine: number, value?: string): void => {
    if (value === undefined) tokens.push({ kind, text, line: tokenLine });
    else tokens.push({ kind, text, value, line: tokenLine });
  };

  while (i < source.length) {
    const ch = source[i] ?? '';
    const next = source[i + 1] ?? '';
    if (ch === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (/\s/.test(ch)) {
      i += 1;
      continue;
    }
    if (ch === '/' && next === '/') {
      i += 2;
      while (i < source.length && source[i] !== '\n') i += 1;
      continue;
    }
    if (ch === '/' && next === '*') {
      i += 2;
      while (i < source.length && !(source[i] === '*' && source[i + 1] === '/')) {
        if (source[i] === '\n') line += 1;
        i += 1;
      }
      i = Math.min(source.length, i + 2);
      continue;
    }
    if (isIdentifierStart(ch)) {
      const start = i;
      i += 1;
      while (i < source.length && isIdentifierPart(source[i] ?? '')) i += 1;
      push('identifier', source.slice(start, i), line);
      continue;
    }
    if (/[0-9]/.test(ch) || (ch === '.' && /[0-9]/.test(next))) {
      const start = i;
      i += 1;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (/[0-9A-Za-z_.]/.test(c)) {
          i += 1;
        } else if ((c === '+' || c === '-') && /[eE]/.test(source[i - 1] ?? '')) {
          i += 1;
        } else {
          break;
        }
      }
      push('number', source.slice(start, i).replace(/_/g, ''), line);
      continue;
    }
    if (ch === "'" || ch === '"') {
      const quote = ch;
      const tokenLine = line;
      let value = '';
      i += 1;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (c === '\n') break;
        if (c === '\\') {
          const decoded = decodeEscape(source, i + 1);
          value += decoded.value;
          const skipped = source.slice(i + 1, decoded.next);
          for (const escapedChar of skipped) if (escapedChar === '\n') line += 1;
          i = decoded.next;
          continue;
        }
        i += 1;
        if (c === quote) break;
        value += c;
      }
      push('string', `S:${JSON.stringify(value)}`, tokenLine, value);
      continue;
    }
    if (ch === '`') {
      const tokenLine = line;
      const result = skipTemplate(source, i);
      const raw = source.slice(i, result.end);
      line += result.lineDelta;
      i = result.end;
      push('template', `T:${raw.replace(/\s+/g, ' ')}`, tokenLine);
      continue;
    }
    if (ch === '/' && canStartRegex(tokens[tokens.length - 1])) {
      const tokenLine = line;
      const start = i;
      i += 1;
      let inClass = false;
      while (i < source.length) {
        const c = source[i] ?? '';
        if (c === '\n') line += 1;
        if (c === '\\') {
          i += 2;
          continue;
        }
        if (c === '[') inClass = true;
        else if (c === ']') inClass = false;
        else if (c === '/' && !inClass) {
          i += 1;
          break;
        }
        i += 1;
      }
      while (i < source.length && /[a-z]/i.test(source[i] ?? '')) i += 1;
      push('regex', `R:${source.slice(start, i).replace(/\s+/g, '')}`, tokenLine);
      continue;
    }
    let matched = '';
    for (const candidate of MULTI_PUNCT) {
      if (source.startsWith(candidate, i)) {
        matched = candidate;
        break;
      }
    }
    if (matched !== '') {
      push('punct', matched, line);
      i += matched.length;
      continue;
    }
    push('punct', ch, line);
    i += 1;
  }
  return tokens;
}
