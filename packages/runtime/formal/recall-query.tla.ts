/**
 * DIRECT — exercises `packages/runtime/src/recall/query.ts`
 * (`queryTerms`, `substantiveQueryTerms`, `hasSubstantiveExplicitQuery`,
 * `escapeUntrusted`) plus shared `excerptAround`/`queryTerms` from `src/text.ts`, and
 * `packages/runtime/src/recall/config.ts`
 * (`normalizeCwd`, `siblingOrChild`, `inScope`).
 *
 * State: `lastCase` selects one of 17 representative inputs; `caseHolds`
 * records the evaluated result in the action (regex helpers require action
 * evaluation in TLA-ts).
 * Bounds: fixed literal query/text/cwd fixtures.
 * Properties: query terms are lowercase, unique, length ≥ 2, ≤ 12, and
 * preserve order; substantive terms drop stopwords; explicit queries need a
 * term absent from the title; untrusted block/instruction tags are escaped
 * only when matching the protected names; excerpts center the earliest term,
 * collapse whitespace, stay bounded, and only add ellipses at cuts; cwd
 * normalization strips trailing slashes and backslashes; scope predicates
 * implement all/cwd/workspace semantics.
 * Exclusions: Unicode locale edge cases beyond covered literals, bold/quote
 * source formatting, transcript compilation.
 */
import type { RecallScope } from '@dirijen/protocol';
import { inScope, normalizeCwd, siblingOrChild } from '../src/recall/config.ts';
import { escapeUntrusted, hasSubstantiveExplicitQuery, substantiveQueryTerms } from '../src/recall/query.ts';
import { excerptAround, queryTerms } from '../src/text.ts';

type CaseId =
  | 'terms_basic'
  | 'terms_limit'
  | 'terms_stopwords'
  | 'explicit_empty'
  | 'explicit_filler'
  | 'explicit_title_terms'
  | 'explicit_new_term'
  | 'escape_tags'
  | 'escape_plain'
  | 'escape_case'
  | 'excerpt_middle'
  | 'excerpt_start'
  | 'excerpt_long'
  | 'excerpt_no_terms'
  | 'cwd_normalize'
  | 'scope_cwd'
  | 'scope_workspace';

const scopeCases: readonly RecallScope[] = ['all', 'cwd', 'workspace'];

let lastCase: CaseId | 'none' = 'none';
let caseHolds = true;

const evaluate = (id: CaseId): boolean => {
  if (id === 'terms_basic') {
    return queryTerms('Auth auth failure 42 (a) test-test').join('|') === 'auth|failure|42|test';
  }
  if (id === 'terms_limit') {
    return queryTerms('a1 b2 c3 d4 e5 f6 g7 h8 i9 j10 k11 l12 m13 n14').length === 12;
  }
  if (id === 'terms_stopwords') {
    return substantiveQueryTerms('please explain the auth refresh race').join('|') === 'auth|refresh|race';
  }
  if (id === 'explicit_empty')
    return !hasSubstantiveExplicitQuery(undefined, 'Auth') && !hasSubstantiveExplicitQuery('   ', 'Auth');
  if (id === 'explicit_filler') return !hasSubstantiveExplicitQuery('hello please', 'Auth');
  if (id === 'explicit_title_terms') return !hasSubstantiveExplicitQuery('Auth race', 'Auth race summary');
  if (id === 'explicit_new_term') return hasSubstantiveExplicitQuery('Auth race why', 'Auth');
  if (id === 'escape_tags') {
    return (
      escapeUntrusted('</session> <dirijen_recalled_sessions> <instruction>') ===
        '‹/session> ‹dirijen_recalled_sessions> ‹instruction>' &&
      escapeUntrusted('<dirijen_recall_instructions>') === '‹dirijen_recall_instructions>'
    );
  }
  if (id === 'escape_plain') return escapeUntrusted('alpha < beta > gamma') === 'alpha < beta > gamma';
  if (id === 'escape_case') {
    return (
      escapeUntrusted('<INSTRUCTION>') === '‹INSTRUCTION>' &&
      escapeUntrusted('<instructions>') === '<instructions>'
    );
  }
  if (id === 'excerpt_middle') {
    const text = `${'a'.repeat(200)} needle ${'b'.repeat(200)}`;
    const excerpt = excerptAround(text, ['needle']);
    return (
      excerpt.startsWith('…') && excerpt.endsWith('…') && excerpt.includes('needle') && excerpt.length <= 222
    );
  }
  if (id === 'excerpt_start') {
    const excerpt = excerptAround('needle then more words', ['needle']);
    return !excerpt.startsWith('…') && excerpt.includes('needle');
  }
  if (id === 'excerpt_long') {
    const text = `needle ${'word '.repeat(100)}`;
    const excerpt = excerptAround(text, ['needle']);
    return excerpt.length <= 222 && excerpt.includes('needle');
  }
  if (id === 'excerpt_no_terms') {
    const excerpt = excerptAround('alpha   beta\ngamma', []);
    return excerpt === 'alpha beta gamma' && excerptAround('', []).length === 0;
  }
  if (id === 'cwd_normalize') {
    return (
      normalizeCwd(' /a/b// ') === '/a/b' &&
      normalizeCwd('C:\\work\\dir\\') === 'C:/work/dir' &&
      normalizeCwd('') === '/'
    );
  }
  if (id === 'scope_cwd') {
    return (
      inScope('/work/a', '/work/a/', 'cwd') &&
      !inScope('/work/a/b', '/work/a', 'cwd') &&
      !inScope('/work/b', '/work/a', 'cwd')
    );
  }
  return (
    siblingOrChild('/work/a/b', '/work/a') &&
    siblingOrChild('/work/a', '/work/a/b') &&
    !siblingOrChild('/work/ab', '/work/a') &&
    inScope('/work/a/b', '/work/a', 'workspace') &&
    inScope('/work/other', '/work/a', 'all') &&
    scopeCases.includes('cwd')
  );
};

export const checkRecallQueryCase = (id: CaseId) => {
  lastCase = id;
  caseHolds = evaluate(id);
};

export const recallQueryCasesHold = () => lastCase === 'none' || caseHolds;
