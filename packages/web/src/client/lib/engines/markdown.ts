/**
 * Markdown AST lexer adapter backed by `marked` (`marked.lexer()`).
 *
 * Maps `marked` tokens to a minimal engine-agnostic discriminated union so
 * consumers (`transcript/markdown.tsx`) never depend on `marked` AST types,
 * preserving the strict React-only / zero-`dangerouslySetInnerHTML` XSS boundary.
 */

import { marked, type Token, type Tokens } from 'marked';

export interface MarkdownTableCell {
  readonly tokens: readonly MarkdownToken[];
}

export interface MarkdownListItem {
  readonly task: boolean;
  readonly checked: boolean;
  readonly tokens: readonly MarkdownToken[];
}

export type MarkdownToken =
  | { readonly type: 'space'; readonly raw: string }
  | { readonly type: 'def'; readonly raw: string }
  | { readonly type: 'hr'; readonly raw: string }
  | { readonly type: 'br'; readonly raw: string }
  | { readonly type: 'html'; readonly raw: string }
  | { readonly type: 'image'; readonly raw: string }
  | { readonly type: 'code'; readonly raw: string; readonly lang: string; readonly text: string }
  | { readonly type: 'codespan'; readonly raw: string; readonly text: string }
  | { readonly type: 'escape'; readonly raw: string; readonly text: string }
  | { readonly type: 'checkbox'; readonly raw: string; readonly checked: boolean }
  | {
      readonly type: 'text';
      readonly raw: string;
      readonly text: string;
      readonly tokens?: readonly MarkdownToken[];
    }
  | {
      readonly type: 'heading';
      readonly raw: string;
      readonly depth: number;
      readonly text: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'paragraph';
      readonly raw: string;
      readonly text: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'blockquote';
      readonly raw: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'strong';
      readonly raw: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'em';
      readonly raw: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'del';
      readonly raw: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'link';
      readonly raw: string;
      readonly href: string;
      readonly text: string;
      readonly tokens: readonly MarkdownToken[];
    }
  | {
      readonly type: 'table';
      readonly raw: string;
      readonly header: readonly MarkdownTableCell[];
      readonly rows: readonly (readonly MarkdownTableCell[])[];
    }
  | {
      readonly type: 'list';
      readonly raw: string;
      readonly ordered: boolean;
      readonly start?: number;
      readonly items: readonly MarkdownListItem[];
    }
  | {
      readonly type: 'generic';
      readonly raw: string;
      readonly tokens?: readonly MarkdownToken[];
    };

export type MarkdownTokens = readonly MarkdownToken[];

export interface MarkdownLexer {
  lex(text: string): MarkdownTokens;
}

function mapTokens(tokens: readonly Token[] | undefined): readonly MarkdownToken[] {
  if (!tokens || tokens.length === 0) return [];
  return tokens.map(mapToken);
}

function mapToken(token: Token): MarkdownToken {
  switch (token.type) {
    case 'space':
    case 'def':
    case 'hr':
    case 'br':
    case 'html':
    case 'image':
      return { type: token.type, raw: token.raw };
    case 'code': {
      const t = token as Tokens.Code;
      return { type: 'code', raw: t.raw, lang: t.lang ?? '', text: t.text };
    }
    case 'codespan':
      return { type: 'codespan', raw: token.raw, text: (token as Tokens.Codespan).text };
    case 'escape':
      return { type: 'escape', raw: token.raw, text: (token as Tokens.Escape).text };
    case 'checkbox':
      return { type: 'checkbox', raw: token.raw, checked: (token as Tokens.Checkbox).checked };
    case 'text': {
      const t = token as Tokens.Text;
      return t.tokens && t.tokens.length > 0
        ? { type: 'text', raw: t.raw, text: t.text, tokens: mapTokens(t.tokens) }
        : { type: 'text', raw: t.raw, text: t.text };
    }
    case 'heading': {
      const t = token as Tokens.Heading;
      return { type: 'heading', raw: t.raw, depth: t.depth, text: t.text, tokens: mapTokens(t.tokens) };
    }
    case 'paragraph': {
      const t = token as Tokens.Paragraph;
      return { type: 'paragraph', raw: t.raw, text: t.text, tokens: mapTokens(t.tokens) };
    }
    case 'blockquote':
      return { type: 'blockquote', raw: token.raw, tokens: mapTokens((token as Tokens.Blockquote).tokens) };
    case 'strong':
      return { type: 'strong', raw: token.raw, tokens: mapTokens((token as Tokens.Strong).tokens) };
    case 'em':
      return { type: 'em', raw: token.raw, tokens: mapTokens((token as Tokens.Em).tokens) };
    case 'del':
      return { type: 'del', raw: token.raw, tokens: mapTokens((token as Tokens.Del).tokens) };
    case 'link': {
      const t = token as Tokens.Link;
      return { type: 'link', raw: t.raw, href: t.href, text: t.text, tokens: mapTokens(t.tokens) };
    }
    case 'table': {
      const t = token as Tokens.Table;
      return {
        type: 'table',
        raw: t.raw,
        header: t.header.map((cell) => ({ tokens: mapTokens(cell.tokens) })),
        rows: t.rows.map((row) => row.map((cell) => ({ tokens: mapTokens(cell.tokens) }))),
      };
    }
    case 'list': {
      const t = token as Tokens.List;
      return {
        type: 'list',
        raw: t.raw,
        ordered: t.ordered,
        ...(typeof t.start === 'number' ? { start: t.start } : {}),
        items: t.items.map((item) => ({
          task: item.task,
          checked: Boolean(item.checked),
          tokens: mapTokens(item.tokens),
        })),
      };
    }
    default: {
      const generic = token as Tokens.Generic;
      return Array.isArray(generic.tokens) && generic.tokens.length > 0
        ? { type: 'generic', raw: token.raw, tokens: mapTokens(generic.tokens) }
        : { type: 'generic', raw: token.raw };
    }
  }
}

const DOC_CACHE_MAX_ENTRIES = 128;
const DOC_CACHE_MAX_CHARS = 2_000_000;
const BLOCK_CACHE_MAX_ENTRIES = 512;
const BLOCK_CACHE_MAX_CHARS = 1_000_000;
const CHUNK_SPLIT_MIN_CHARS = 1_500;
const LINK_REF_DEF_RE = /^[ \t]{0,3}\[[^\]]+\]:\s/m;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})/;
const CONTINUATION_START_RE =
  /^(?:[ \t]{2,}|[ \t]{0,3}(?:[-*+]|\d{1,9}[.)])[ \t]|[ \t]{0,3}>|\||[ \t]{0,3}(?:=+|-+)[ \t]*$)/;

class BoundedTokenCache {
  private readonly map = new Map<string, MarkdownTokens>();
  private readonly maxEntries: number;
  private readonly maxTotalChars: number;
  private totalChars = 0;

  constructor(maxEntries: number, maxTotalChars: number) {
    this.maxEntries = maxEntries;
    this.maxTotalChars = maxTotalChars;
  }

  get(key: string): MarkdownTokens | undefined {
    const hit = this.map.get(key);
    if (hit === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, hit);
    return hit;
  }

  set(key: string, value: MarkdownTokens): void {
    if (key.length > this.maxTotalChars) return;
    const prev = this.map.get(key);
    if (prev !== undefined) {
      this.totalChars -= key.length;
      this.map.delete(key);
    }
    while (
      (this.map.size >= this.maxEntries || this.totalChars + key.length > this.maxTotalChars) &&
      this.map.size > 0
    ) {
      const oldestKey = this.map.keys().next().value;
      if (oldestKey === undefined) break;
      this.map.delete(oldestKey);
      this.totalChars -= oldestKey.length;
    }
    this.map.set(key, value);
    this.totalChars += key.length;
  }
}

/**
 * Split long markdown documents at top-level blank-line boundaries outside code
 * fences while keeping multi-paragraph lists/blockquotes/tables merged. Turning
 * a monolithic document into bounded sections keeps `marked.lexer` O(n) linear
 * and lets streaming deltas re-lex only the active trailing section.
 */
function splitMarkdownSections(text: string): string[] {
  const lines = text.split('\n');
  const rawBlocks: string[] = [];
  let fenceChar = '';
  let fenceLen = 0;
  let blockStart = 0;
  let blankPending = false;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const seq = fenceMatch[1] ?? '';
      const ch = seq[0] ?? '';
      if (fenceChar === '') {
        fenceChar = ch;
        fenceLen = seq.length;
      } else if (ch === fenceChar && seq.length >= fenceLen && line.trim() === seq) {
        fenceChar = '';
        fenceLen = 0;
      }
    }

    if (fenceChar === '' && line.trim() === '') {
      blankPending = true;
      continue;
    }

    if (blankPending && fenceChar === '' && !CONTINUATION_START_RE.test(line) && i > blockStart) {
      rawBlocks.push(lines.slice(blockStart, i).join('\n'));
      blockStart = i;
    }
    blankPending = false;
  }

  if (blockStart < lines.length) {
    rawBlocks.push(lines.slice(blockStart).join('\n'));
  }

  return rawBlocks;
}

/** Create a `MarkdownLexer` configured for GFM + soft line breaks with LRU & section caching. */
export function createMarkedLexer(): MarkdownLexer {
  const docCache = new BoundedTokenCache(DOC_CACHE_MAX_ENTRIES, DOC_CACHE_MAX_CHARS);
  const blockCache = new BoundedTokenCache(BLOCK_CACHE_MAX_ENTRIES, BLOCK_CACHE_MAX_CHARS);
  const lexOptions = { gfm: true, breaks: true } as const;

  const lexSingle = (chunk: string): MarkdownTokens => {
    const hit = blockCache.get(chunk);
    if (hit !== undefined) return hit;
    const parsed = mapTokens(marked.lexer(chunk, lexOptions));
    blockCache.set(chunk, parsed);
    return parsed;
  };

  return {
    lex(text: string): MarkdownTokens {
      if (text === '') return [];
      const docHit = docCache.get(text);
      if (docHit !== undefined) return docHit;

      let result: MarkdownTokens;
      if (text.length < CHUNK_SPLIT_MIN_CHARS || LINK_REF_DEF_RE.test(text)) {
        result = mapTokens(marked.lexer(text, lexOptions));
      } else {
        const sections = splitMarkdownSections(text);
        if (sections.length <= 1) {
          result = mapTokens(marked.lexer(text, lexOptions));
        } else {
          const out: MarkdownToken[] = [];
          for (const section of sections) {
            const tokens = lexSingle(section);
            for (const token of tokens) out.push(token);
          }
          result = out;
        }
      }

      docCache.set(text, result);
      return result;
    },
  };
}

export const markdownLexer: MarkdownLexer = createMarkedLexer();

export function lexMarkdown(text: string): MarkdownTokens {
  return markdownLexer.lex(text);
}

/** Validate external web links; rejects `javascript:`, `data:`, and non-http(s) URIs. */
export function isSafeHttpUrl(url: string): boolean {
  return /^https?:\/\/[^\s<>]+$/i.test(url);
}

/** Match workspace/local `file://` URIs rendered as non-navigable copyable file chips. */
export function isFileUrl(url: string): boolean {
  return /^file:\/\/[^\s<>]+$/i.test(url);
}
