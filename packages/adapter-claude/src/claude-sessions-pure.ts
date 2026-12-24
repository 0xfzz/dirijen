/**
 * Pure Claude session-head parsing.
 *
 * Kept free of `@dirijen/exec`/filesystem imports so the rules can be exercised
 * directly by `formal/sessions.tla.ts`; `claude-sessions.ts` re-exports and
 * delegates here (behavior unchanged).
 */
const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function extractTextBlocks(blocks: unknown, separator = '\n'): string | undefined {
  if (typeof blocks === 'string') return blocks.length > 0 ? blocks : undefined;
  if (!Array.isArray(blocks)) return undefined;
  const parts: string[] = [];
  for (const item of blocks) {
    if (!isRecord(item)) continue;
    if (item['type'] === 'text' && typeof item['text'] === 'string' && item['text'] !== '') {
      parts.push(item['text']);
    }
  }
  return parts.length > 0 ? parts.join(separator) : undefined;
}

function truncateText(
  text: string,
  maxLen: number,
  opts: { ellipsis?: string; preferPrefixWhenTight?: boolean } = {},
): string {
  if (maxLen <= 0) return '';
  if (text.length <= maxLen) return text;
  const suffix = opts.ellipsis ?? '…';
  if (maxLen <= suffix.length) {
    return opts.preferPrefixWhenTight === true ? text.slice(0, maxLen) : suffix.slice(0, maxLen);
  }
  return `${text.slice(0, maxLen - suffix.length)}${suffix}`;
}

function truncateSessionTitle(text: string | undefined, maxLen = 80): string | undefined {
  const normalized = (text ?? '').trim().replace(/\s+/g, ' ');
  if (normalized === '') return undefined;
  return truncateText(normalized, maxLen, { ellipsis: '...', preferPrefixWhenTight: true });
}

export const encodeProjectDir = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');

/**
 * A user message's text: either a plain string, or `text` blocks of an
 * array. Both shapes are real and the array is the common one — measured over 40
 * transcripts, user content was a block array 2,936 times against 43 plain strings.
 * Tool results share that array, so they are skipped rather than becoming titles.
 */
function userText(content: unknown): string | undefined {
  const text = extractTextBlocks(content);
  return text && text.trim() !== '' ? text : undefined;
}

/**
 * What the head of a transcript says about itself: its title, and the directory it
 * was held in.
 *
 * One pass, because both answers are on the same lines and re-reading a file to
 * ask a second question about it would double the disk traffic of a listing that
 * already touches every file the harness owns.
 */
export function describeHead(text: string): { title?: string; cwd?: string } {
  let summary: string | undefined;
  let prompt: string | undefined;
  let cwd: string | undefined;
  for (const raw of text.split('\n')) {
    if (!raw.trim()) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      continue;
    }
    if (!isRecord(parsed)) continue;
    if (parsed['type'] === 'summary' && typeof parsed['summary'] === 'string') summary = parsed['summary'];
    if (
      prompt === undefined &&
      parsed['type'] === 'last-prompt' &&
      typeof parsed['lastPrompt'] === 'string'
    ) {
      prompt = parsed['lastPrompt'];
    }
    if (prompt === undefined && parsed['type'] === 'user' && isRecord(parsed['message'])) {
      prompt = userText(parsed['message']['content']);
    }
    // The transcript records the directory it ran in (`cwd`, on 248 of one file's
    // lines), which is the only trustworthy source for it: the project DIRECTORY
    // NAME is lossy (every non-alphanumeric becomes '-'), so it cannot be decoded
    // back and must never be guessed from.
    if (cwd === undefined && typeof parsed['cwd'] === 'string' && parsed['cwd'].trim() !== '') {
      cwd = parsed['cwd'];
    }
  }
  const capped = truncateSessionTitle(summary ?? prompt);
  return { ...(capped === undefined ? {} : { title: capped }), ...(cwd === undefined ? {} : { cwd }) };
}

/**
 * The text that names a session.
 *
 * Measured on 40 real transcripts (474 sit on this machine), and BOTH sources this
 * originally read had almost stopped firing: `type:"summary"` appears zero times,
 * and user `message.content` was a block array in 2,936 cases against 43 strings.
 * The line that is actually there is `type:"last-prompt"` (1,121 times across those
 * 40 files), whose `lastPrompt` is the first thing the user asked for — the best
 * available answer to "which session was this?".
 */
export function titleOf(text: string): string | undefined {
  return describeHead(text).title;
}

/** Explicit scope wins; otherwise each session reports the directory it ran in. */
export function sessionCwdScope(
  optsCwd: string | undefined,
  describedCwd: string | undefined,
): string | undefined {
  return optsCwd ?? describedCwd;
}

/** The transcript file's id (without `.jsonl`) is its native id. */
export function nativeIdFromTranscriptFile(file: string): string | undefined {
  return file.endsWith('.jsonl') ? file.slice(0, -'.jsonl'.length) : undefined;
}
