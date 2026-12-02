/**
 * Markdown AST lexer adapter backed by `marked` (`marked.lexer()`).
 *
 * Emits a typed token tree (`TokensList`) without ever generating HTML strings,
 * preserving the strict React-only / zero-`dangerouslySetInnerHTML` XSS boundary.
 */

import { marked, type Token, type Tokens, type TokensList } from 'marked';

export type MarkdownToken = Token;
export type MarkdownTokens = TokensList;
export type { Tokens as MarkdownTokenShapes };

export interface MarkdownLexer {
  lex(text: string): MarkdownTokens;
}

/** Create a `MarkdownLexer` configured for GFM + soft line breaks. */
export function createMarkedLexer(): MarkdownLexer {
  return {
    lex(text: string): MarkdownTokens {
      return marked.lexer(text, { gfm: true, breaks: true });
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
