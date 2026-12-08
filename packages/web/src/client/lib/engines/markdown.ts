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

/** Create a `MarkdownLexer` configured for GFM + soft line breaks. */
export function createMarkedLexer(): MarkdownLexer {
  return {
    lex(text: string): MarkdownTokens {
      return mapTokens(marked.lexer(text, { gfm: true, breaks: true }));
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
