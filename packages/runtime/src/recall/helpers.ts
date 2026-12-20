/**
 * Pure query, scope, config, and excerpt helpers for recall.
 */
import type { PromptRecallOption, RecallConfig, RecallScope, ViewPointer } from '@dirijen/protocol';
import type { CompiledTranscript } from '../views/ir.ts';
import { pointerForNode } from '../views/pointers.ts';

export const DEFAULT_RECALL: Required<
  Pick<RecallConfig, 'scope' | 'maxSessions' | 'maxTokens' | 'timeoutMs' | 'redact'>
> = {
  scope: 'cwd',
  maxSessions: 2,
  maxTokens: 1200,
  timeoutMs: 2000,
  redact: true,
};

export function normalizeCwd(cwd: string): string {
  const trimmed = cwd.trim().replace(/\\/g, '/');
  if (trimmed === '' || trimmed === '/') return trimmed || '/';
  return trimmed.replace(/\/+$/g, '');
}

export function siblingOrChild(a: string, b: string): boolean {
  const left = normalizeCwd(a);
  const right = normalizeCwd(b);
  return left === right || right.startsWith(`${left}/`) || left.startsWith(`${right}/`);
}

export function inScope(candidateCwd: string, currentCwd: string, scope: RecallScope): boolean {
  if (scope === 'all') return true;
  if (scope === 'cwd') return normalizeCwd(candidateCwd) === normalizeCwd(currentCwd);
  return siblingOrChild(candidateCwd, currentCwd);
}

export function queryTerms(text: string): string[] {
  const terms = text.match(/[\p{L}\p{N}_]+/gu) ?? [];
  return [...new Set(terms.filter((term) => term.length >= 2).map((term) => term.toLowerCase()))].slice(
    0,
    12,
  );
}

export function substantiveQueryTerms(text: string): string[] {
  return queryTerms(text).filter((term) => !QUERY_STOPWORDS.has(term));
}

const QUERY_STOPWORDS = new Set([
  'a',
  'about',
  'adalah',
  'an',
  'and',
  'apa',
  'apakah',
  'are',
  'as',
  'at',
  'atau',
  'akan',
  'bagaimana',
  'be',
  'belum',
  'bisa',
  'but',
  'by',
  'can',
  'continue',
  'could',
  'dalam',
  'dan',
  'dari',
  'deh',
  'describe',
  'dengan',
  'di',
  'did',
  'do',
  'does',
  'dong',
  'explain',
  'for',
  'from',
  'gimana',
  'had',
  'halo',
  'has',
  'have',
  'hello',
  'hey',
  'hi',
  'how',
  'i',
  'if',
  'in',
  'ini',
  'into',
  'is',
  'it',
  'itu',
  'its',
  'iya',
  'jelaskan',
  'kah',
  'kapan',
  'ke',
  'kenapa',
  'lanjut',
  'lanjutkan',
  'mana',
  'me',
  'mengapa',
  'my',
  'of',
  'ok',
  'okay',
  'on',
  'or',
  'our',
  'overview',
  'pada',
  'please',
  'resume',
  'sama',
  'sedang',
  'sih',
  'siapa',
  'should',
  'so',
  'soal',
  'sudah',
  'summary',
  'summarize',
  'telah',
  'tell',
  'tentang',
  'than',
  'thank',
  'thanks',
  'that',
  'the',
  'their',
  'them',
  'then',
  'there',
  'these',
  'they',
  'this',
  'those',
  'to',
  'tolong',
  'untuk',
  'was',
  'we',
  'were',
  'what',
  'when',
  'where',
  'which',
  'who',
  'why',
  'will',
  'with',
  'would',
  'ya',
  'yang',
  'yes',
  'you',
  'your',
]);

/**
 * Does an explicit mention carry a focused question beyond the referenced
 * session's title? "Revisiting auth test cases what is this" asks for an
 * overview (brief); "why did auth refresh race?" asks for focused matches
 * (adaptive). Title words and common question filler are not extra focus.
 */
export function hasSubstantiveExplicitQuery(query: string | undefined, title: string | undefined): boolean {
  if (query === undefined || query.trim() === '') return false;
  const titleTerms = new Set(queryTerms(title ?? ''));
  return substantiveQueryTerms(query).some((term) => !titleTerms.has(term));
}

export function resolveRecallConfig(
  defaults: RecallConfig | undefined,
  override: PromptRecallOption | undefined,
): RecallConfig {
  const base: RecallConfig = { ...DEFAULT_RECALL, ...(defaults ?? {}) };
  return override !== undefined ? { ...base, ...override } : base;
}

export function escapeUntrusted(text: string): string {
  return text.replace(
    /<(\/?)\s*(dirijen_recalled_sessions|dirijen_recall_instructions|session|instruction)\b/gi,
    '‹$1$2',
  );
}

export function snippetExcerpt(text: string, terms: readonly string[]): string {
  const lower = text.toLowerCase();
  let at = -1;
  let length = 0;
  for (const term of terms) {
    const found = lower.indexOf(term);
    if (found >= 0 && (at === -1 || found < at)) {
      at = found;
      length = term.length;
    }
  }
  const centre = Math.max(at, 0);
  const start = Math.max(0, centre - 80);
  const end = Math.min(text.length, centre + Math.max(length, 80) + 80);
  const collapsed = text.slice(start, end).replace(/\s+/g, ' ').trim().slice(0, 220);
  return `${start > 0 ? '…' : ''}${collapsed}${end < text.length ? '…' : ''}`;
}

export function pointerForSnippet(
  compiled: CompiledTranscript,
  seq: number,
  excerpt: string,
): { pointer?: ViewPointer; blockType?: string; line?: number } {
  const cleaned = excerpt.replace(/^…|…$/g, '').trim();
  const probe = cleaned.slice(0, Math.min(cleaned.length, 40)).toLowerCase();
  if (probe.length > 0) {
    for (const node of compiled.nodes) {
      if (!node.searchable || node.content.length === 0) continue;
      const hitIndex = node.content.findIndex((line) => line.toLowerCase().includes(probe));
      if (hitIndex >= 0 && node.startLine !== undefined) {
        const pointer = pointerForNode(compiled, node);
        return {
          ...(pointer !== undefined ? { pointer } : {}),
          blockType: node.type,
          line: node.startLine + 1 + hitIndex,
        };
      }
    }
  }
  let best: (typeof compiled.nodes)[number] | undefined;
  for (const node of compiled.nodes) {
    if (!node.searchable || node.startLine === undefined) continue;
    if (node.seq !== undefined && node.seq <= seq) {
      if (best === undefined || (best.seq ?? 0) <= node.seq) best = node;
    }
  }
  if (best === undefined) return {};
  const pointer = pointerForNode(compiled, best);
  return {
    ...(pointer !== undefined ? { pointer } : {}),
    blockType: best.type,
    ...(best.startLine !== undefined ? { line: best.startLine + 1 } : {}),
  };
}
