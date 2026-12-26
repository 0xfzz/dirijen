/**
 * DIRECT — exercises pure view-compiler helpers in
 * `packages/runtime/src/views/tokenizer.ts` (`sanitizeText`, `tokenize`,
 * `countTokens`, `truncateTokens`, `emitDict`, `hashText`).
 *
 * State: `lastCase` selects one of 19 representative inputs; each action
 * evaluates the relevant production helper and records category booleans
 * (`sanitizeOk`, `tokenOk`, `truncateOk`, `dictOk`, `hashOk`) because regex
 * helpers mutate internal match state and TLA-ts requires those calls in
 * actions.
 * Bounds: fixed literal fixtures.
 * Properties: sanitization removes CR/ANSI/control bytes and is idempotent;
 * tokenization preserves input text and counts only non-whitespace tokens
 * (including multi-line chunk word counts); truncation respects token limits,
 * appends pointers only when truncated, and keeps full text under limit;
 * emitDict formats nesting/arrays/multiline strings deterministically; hashes
 * are deterministic 8-char hex and distinguish the modeled fixtures.
 * Exclusions: Bun/Node locale or Unicode edge cases, precompile cache facade,
 * lower/IR rendering.
 */
import {
  countTokens,
  emitDict,
  hashText,
  sanitizeText,
  tokenize,
  truncateTokens,
} from '../src/views/tokenizer.ts';

type CaseId =
  | 'sanitize_cr'
  | 'sanitize_ansi'
  | 'sanitize_ctrl'
  | 'sanitize_plain'
  | 'token_words'
  | 'token_spaces'
  | 'token_punct'
  | 'token_empty'
  | 'token_multiline'
  | 'truncate_none'
  | 'truncate_zero'
  | 'truncate_under'
  | 'truncate_over'
  | 'truncate_ref'
  | 'dict_scalar'
  | 'dict_nested'
  | 'dict_array'
  | 'dict_multiline'
  | 'hash_case';

const TEXT_CASES: Record<CaseId, string> = {
  sanitize_cr: 'a\r\nb',
  sanitize_ansi: '\u001b[31mred\u001b[0m',
  sanitize_ctrl: 'a\u0001b\u007fc',
  sanitize_plain: 'plain text',
  token_words: 'hello world',
  token_spaces: 'hello   world',
  token_punct: 'a1!b',
  token_empty: '',
  token_multiline: 'one\ntwo three',
  truncate_none: 'a b c d',
  truncate_zero: 'a b c d',
  truncate_under: 'a b',
  truncate_over: 'a b c d',
  truncate_ref: 'a b c d',
  dict_scalar: '',
  dict_nested: '',
  dict_array: '',
  dict_multiline: '',
  hash_case: 'hash fixture',
};

let lastCase: CaseId | 'none' = 'none';
let sanitizeOk = true;
let tokenOk = true;
let truncateOk = true;
let dictOk = true;
let hashOk = true;

const sanitizePasses = (id: CaseId): boolean => {
  const input = TEXT_CASES[id];
  const output = sanitizeText(input);
  if (
    output.includes('\r') ||
    output.includes('\u001b') ||
    output.includes('\u0001') ||
    output.includes('\u007f')
  ) {
    return false;
  }
  if (id === 'sanitize_cr' && output !== 'a\nb') return false;
  if (id === 'sanitize_ansi' && output !== 'red') return false;
  if (id === 'sanitize_ctrl' && output !== 'abc') return false;
  if (id === 'sanitize_plain' && output !== input) return false;
  return sanitizeText(output) === output;
};

const tokenizePasses = (id: CaseId): boolean => {
  const input = TEXT_CASES[id];
  const tokens = tokenize(input);
  let joined = '';
  for (const token of tokens) joined += token;
  if (joined !== input) return false;
  if (id === 'token_words' && countTokens(input) !== 2) return false;
  if (id === 'token_spaces' && countTokens(input) !== 2) return false;
  if (id === 'token_punct' && countTokens(input) !== 4) return false;
  if (id === 'token_empty' && countTokens(input) !== 0) return false;
  if (id === 'token_multiline' && countTokens(input) !== 3) return false;
  return true;
};

const truncatePasses = (id: CaseId): boolean => {
  const input = TEXT_CASES[id];
  if (id === 'truncate_none') return truncateTokens(input, undefined) === input;
  if (id === 'truncate_zero') return truncateTokens(input, 0) === input;
  if (id === 'truncate_under') return truncateTokens(input, 3) === input;
  if (id === 'truncate_over') {
    const out = truncateTokens(input, 2);
    if (out === input) return false;
    if (!out.endsWith('...(truncated)')) return false;
    return countTokens(out.slice(0, out.indexOf('...(truncated)'))) <= 2;
  }
  const out = truncateTokens(input, 2, 's1:L1-L2');
  return out.endsWith('...(truncated from s1:L1-L2)') && out !== input;
};

const dictPasses = (id: CaseId): boolean => {
  if (id === 'dict_scalar') return emitDict(null) === 'None' && emitDict(undefined) === '';
  if (id === 'dict_nested') return emitDict({ a: { b: 'c' } }) === 'a:\n  b: c';
  if (id === 'dict_array') return emitDict({ a: [1, 2] }) === 'a:\n  - 1\n  - 2';
  return emitDict({ a: 'x\ny' }) === 'a: |\n  x\n  y';
};

const hashPasses = (): boolean => {
  const first = hashText('hash fixture');
  const second = hashText('hash fixture');
  const other = hashText('other fixture');
  if (first !== second || first === other || first.length !== 8) return false;
  for (let i = 0; i < first.length; i += 1) {
    const code = first.charCodeAt(i);
    if (!((code >= 48 && code <= 57) || (code >= 97 && code <= 102))) return false;
  }
  return true;
};

export const checkViewCase = (id: CaseId) => {
  lastCase = id;
  sanitizeOk =
    id === 'sanitize_cr' || id === 'sanitize_ansi' || id === 'sanitize_ctrl' || id === 'sanitize_plain'
      ? sanitizePasses(id)
      : true;
  tokenOk =
    id === 'token_words' ||
    id === 'token_spaces' ||
    id === 'token_punct' ||
    id === 'token_empty' ||
    id === 'token_multiline'
      ? tokenizePasses(id)
      : true;
  truncateOk =
    id === 'truncate_none' ||
    id === 'truncate_zero' ||
    id === 'truncate_under' ||
    id === 'truncate_over' ||
    id === 'truncate_ref'
      ? truncatePasses(id)
      : true;
  dictOk =
    id === 'dict_scalar' || id === 'dict_nested' || id === 'dict_array' || id === 'dict_multiline'
      ? dictPasses(id)
      : true;
  hashOk = id === 'hash_case' ? hashPasses() : true;
};

export const sanitizationCasesHold = () => lastCase === 'none' || sanitizeOk;
export const tokenizationCasesHold = () => lastCase === 'none' || tokenOk;
export const truncationCasesHold = () => lastCase === 'none' || truncateOk;
export const dictCasesHold = () => lastCase === 'none' || dictOk;
export const hashCasesHold = () => lastCase === 'none' || hashOk;
