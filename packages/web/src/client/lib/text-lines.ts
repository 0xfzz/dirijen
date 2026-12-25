/**
 * Canonical line splitting for source previews, diff parsers, and transcript
 * tool output. Keeps CRLF/CR normalization in one place so callers agree on
 * blank-line and trailing-newline handling.
 */

/** Normalize CRLF and lone CR line endings to `\n`. */
export function normalizeLineEndings(text: string): string {
  return text.includes('\r') ? text.replace(/\r\n?/g, '\n') : text;
}

/**
 * Split text for display/line-numbered surfaces: `''` is one empty line and a
 * single trailing newline does not create an extra blank row.
 */
export function splitTextLines(text: string): string[] {
  const normalized = normalizeLineEndings(text);
  const lines = normalized.split('\n');
  if (lines.length > 1 && lines[lines.length - 1] === '') lines.pop();
  return lines;
}

/** Split raw file content into line arrays, preserving a trailing empty line. */
export function splitRawLines(text: string): string[] {
  return normalizeLineEndings(text).split('\n');
}

/**
 * Split patch/diff payloads: empty input has no lines (unlike display lines,
 * which keep one empty row), and a trailing newline is not an extra line.
 */
export function splitDiffLines(text: string): string[] {
  if (text === '') return [];
  return splitTextLines(text);
}
