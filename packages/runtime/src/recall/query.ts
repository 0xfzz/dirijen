/**
 * Recall query-term extraction, stopwords, and snippet/excerpt helpers.
 */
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
