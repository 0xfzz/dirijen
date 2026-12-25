/**
 * Recall query stopwords and explicit-query helpers; shared token/excerpt
 * helpers live in `../text.ts`.
 */
import { queryTerms } from '../text.ts';

export { queryTerms };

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

export function escapeUntrusted(text: string): string {
  return text.replace(
    /<(\/?)\s*(dirijen_recalled_sessions|dirijen_recall_instructions|session|instruction)\b/gi,
    '‹$1$2',
  );
}
