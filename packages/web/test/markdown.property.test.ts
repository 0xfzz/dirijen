/**
 * Markdown lexer-cache invariants:
 *  - Incremental equivalence: `incrementalLex(prev, prev+suffix)` equals a
 *    full `lexMarkdown(prev+suffix)` when the suffix carries no
 *    link-reference definitions (the documented precondition).
 *  - XSS inertness at the lex layer: raw HTML becomes `html` tokens carrying
 *    only `{type, raw}` — inert data the renderer emits strictly as React
 *    text (see `transcript/markdown.tsx`), never as markup. (Asserting the
 *    lexer drops `<script>` entirely would contradict the marked-based
 *    engine; the shape invariant is the enforceable lex-level claim.)
 */

import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as fc from 'fast-check';
import { lexMarkdown, type MarkdownTokens } from '../src/client/lib/engines/markdown.ts';
import { incrementalLex } from '../src/client/transcript/markdown-cache.ts';
import { fcParams } from './setup-fc.ts';

const wordArb = fc.constantFrom('alpha', 'beta', 'gamma', 'delta', 'omega', 'kappa');

const prevArb = fc
  .array(fc.array(wordArb, { minLength: 2, maxLength: 5 }), { minLength: 2, maxLength: 4 })
  .map((paragraphs) => paragraphs.map((words) => words.join(' ')).join('\n\n'));

const suffixArb = fc
  .tuple(fc.boolean(), fc.array(wordArb, { minLength: 1, maxLength: 5 }))
  .map(([newParagraph, words]) => `${newParagraph ? '\n\n' : ' '}${words.join(' ')}`);

test('property: incremental lex equals full lex for word-only extensions', async () => {
  await fc.assert(
    fc.property(prevArb, suffixArb, (prev, suffix) => {
      const prevTokens: MarkdownTokens = lexMarkdown(prev);
      const text = prev + suffix;
      assert.deepEqual(incrementalLex({ text: prev, tokens: prevTokens }, text), lexMarkdown(text));
    }),
    { ...fcParams, numRuns: 100 },
  );
});

function assertHtmlTokensInert(value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach(assertHtmlTokensInert);
    return;
  }
  if (typeof value !== 'object' || value === null) return;
  const record = value as Record<string, unknown>;
  if (record['type'] === 'html') {
    assert.deepEqual(Object.keys(record).sort(), ['raw', 'type'], 'html token is inert {type, raw} data');
  }
  Object.values(record).forEach(assertHtmlTokensInert);
}

const payloadArb = fc.constantFrom(
  '<script>alert(1)</script>',
  '<img src=x onerror="alert(1)">',
  '<svg onload=alert(1)>',
  '<iframe src="javascript:alert(1)"></iframe>',
);

test('property: raw HTML payloads lex to inert html tokens only', async () => {
  await fc.assert(
    fc.property(
      fc.string({ unit: 'binary' }),
      payloadArb,
      fc.string({ unit: 'binary' }),
      (left, payload, right) => {
        const tokens = lexMarkdown(`${left}\n\n${payload}\n\n${right}`);
        assertHtmlTokensInert(tokens);
      },
    ),
    fcParams,
  );
});
