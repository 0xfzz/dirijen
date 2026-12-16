import { lexMarkdown, type MarkdownTokens } from '@/lib/engines/markdown.ts';

/**
 * Module-level bounded LRU for the incremental markdown lex.
 *
 * Previously the previous-text token cache lived in a per-component `useRef`
 * in `Markdown`, so virtualized rows lost the tail-splice optimization on
 * unmount and every remount re-lexed from scratch. The cache now outlives
 * components: an exact-text hit returns the retained tokens, and a streamed
 * extension of any retained text re-lexes only the unstable tail.
 *
 * Correctness does not depend on which previous text is picked: the prefix
 * candidate is only used when the new text provably extends it and the tail
 * carries no link-reference definitions (see `incrementalLex`), and every
 * other path falls back to a full `lexMarkdown`, which is itself cached by
 * the engine.
 */

export const MARKDOWN_LEX_CACHE_MAX_ENTRIES = 64;
export const MARKDOWN_LEX_CACHE_MAX_CHARS = 1_000_000;

const LINK_REF_DEF_RE = /^ {0,3}\[[^\]]+\]:/m;

interface LexCacheEntry {
  text: string;
  tokens: MarkdownTokens;
}

/** Insertion-ordered LRU: hits are re-inserted so the front is always oldest. */
const lexCache = new Map<string, MarkdownTokens>();
let lexCacheChars = 0;

function cacheGet(text: string): MarkdownTokens | undefined {
  const hit = lexCache.get(text);
  if (hit === undefined) return undefined;
  lexCache.delete(text);
  lexCache.set(text, hit);
  return hit;
}

function cacheSet(text: string, tokens: MarkdownTokens): void {
  if (text.length > MARKDOWN_LEX_CACHE_MAX_CHARS) return;
  const prev = lexCache.get(text);
  if (prev !== undefined) {
    lexCache.delete(text);
    lexCacheChars -= text.length;
  }
  while (
    (lexCache.size >= MARKDOWN_LEX_CACHE_MAX_ENTRIES ||
      lexCacheChars + text.length > MARKDOWN_LEX_CACHE_MAX_CHARS) &&
    lexCache.size > 0
  ) {
    const oldest = lexCache.keys().next().value;
    if (oldest === undefined) break;
    lexCache.delete(oldest);
    lexCacheChars -= oldest.length;
  }
  lexCache.set(text, tokens);
  lexCacheChars += text.length;
}

/** Number of retained entries (observability + tests). */
export function markdownLexCacheEntries(): number {
  return lexCache.size;
}

/**
 * Lex `text`, reusing the stable prefix of `prev`'s tokens when `text`
 * extends `prev.text`. Pure: the result is equivalent to `lexMarkdown(text)`
 * whenever the tail contains no link reference definitions.
 */
export function incrementalLex(
  prev: { text: string; tokens: MarkdownTokens } | null,
  text: string,
): MarkdownTokens {
  if (prev !== null) {
    if (prev.text === text) return prev.tokens;
    if (text.startsWith(prev.text) && prev.tokens.length >= 3) {
      const stableCount = prev.tokens.length - 2;
      let stableLen = 0;
      for (let i = 0; i < stableCount; i += 1) {
        stableLen += prev.tokens[i]?.raw.length ?? 0;
      }
      if (stableLen > 0 && stableLen < prev.text.length && text.startsWith(prev.text.slice(0, stableLen))) {
        const tail = text.slice(stableLen);
        if (!LINK_REF_DEF_RE.test(tail)) {
          return [...prev.tokens.slice(0, stableCount), ...lexMarkdown(tail)];
        }
      }
    }
  }
  return lexMarkdown(text);
}

/** The retained entry whose text is the longest proper prefix of `text`, if any. */
function longestPrefixEntry(text: string): LexCacheEntry | null {
  let best: LexCacheEntry | null = null;
  for (const [candidateText, tokens] of lexCache) {
    if (candidateText.length === 0 || candidateText.length >= text.length) continue;
    if (best !== null && candidateText.length <= best.text.length) continue;
    if (text.startsWith(candidateText)) best = { text: candidateText, tokens };
  }
  return best;
}

/**
 * Lex `text` through the shared cache: exact hits return the retained token
 * array (stable identity across remounts), streamed extensions re-lex only
 * the unstable tail via the longest retained prefix.
 */
export function lexMarkdownIncremental(text: string): MarkdownTokens {
  const hit = cacheGet(text);
  if (hit !== undefined) return hit;

  const tokens = incrementalLex(longestPrefixEntry(text), text);
  cacheSet(text, tokens);
  return tokens;
}
