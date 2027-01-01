/**
 * Consistency rules for a dirijen-plan document: what its status, version, tasks
 * and finding IDs claim must agree. Pure text in, findings out.
 */

const STATUSES = ['draft', 'in-review', 'approved', 'executing', 'done'];
const FINDING_ID = /\b(UI|B|U|F)-(\d+)\b/g;
/** `UI-01`–`UI-05`, `B-01` to `B-03`, `F-02..F-04` */
const ID_RANGE = /\b(UI|B|U|F)-(\d+)`?\s*(?:–|—|-|to|\.\.|…)\s*`?\1-(\d+)\b/g;

function withoutFences(markdown: string): string[] {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker !== undefined && fence === null) fence = marker;
    else if (marker !== undefined && fence !== null && line.trim().startsWith(fence)) fence = null;
    else if (fence === null) kept.push(line);
  }
  return kept;
}

function section(lines: readonly string[], heading: string): string[] {
  const start = lines.findIndex((line) => line.trim() === `## ${heading}`);
  if (start < 0) return [];
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => line.startsWith('## '));
  return end < 0 ? rest : rest.slice(0, end);
}

function coveredIds(rows: readonly string[]): Set<string> {
  const text = rows.join('\n');
  const ids = new Set([...text.matchAll(FINDING_ID)].map((match) => match[0]));
  for (const [, prefix = '', from = '', to = ''] of text.matchAll(ID_RANGE)) {
    for (let n = Number(from); n <= Number(to); n++) {
      ids.add(`${prefix}-${String(n).padStart(from.length, '0')}`);
    }
  }
  return ids;
}

/** Empty for a consistent plan, and for documents without a review card. */
export function planStateFindings(markdown: string): string[] {
  const lines = withoutFences(markdown);
  if (!lines.some((line) => line.trim() === '## Review card')) return [];

  const findings: string[] = [];
  const closing = lines.indexOf('---', 1);
  const frontmatter = lines[0] === '---' && closing > 0 ? lines.slice(1, closing) : [];
  const field = (name: string): string =>
    frontmatter
      .find((line) => line.startsWith(`${name}:`))
      ?.slice(name.length + 1)
      .replace(/\s+#.*$/, '')
      .trim() ?? '';

  const status = field('status');
  if (!STATUSES.includes(status)) findings.push(`status "${status}" is not one of ${STATUSES.join(', ')}`);

  const latest = section(lines, 'Changelog')
    .map((line) => /^\|\s*`?(v\d+)`?\s*\|/.exec(line)?.[1])
    .find((version) => version !== undefined);
  if (latest !== field('version')) {
    findings.push(`version "${field('version')}" does not match the newest changelog row "${latest ?? 'none'}"`);
  }

  const taskRows = lines.filter((line) => /^\|\s*`?T-\d+/.test(line));
  const defined = lines
    .map((line) => /^\|\s*`?((?:UI|B|U|F)-\d+)/.exec(line)?.[1])
    .filter((id) => id !== undefined);
  const covered = coveredIds(taskRows);
  const missing = [...new Set(defined)].filter((id) => !covered.has(id));
  if (missing.length > 0) findings.push(`no task covers ${missing.join(', ')}`);

  if (status === 'done') {
    const open = taskRows.filter((row) => /\[[ ~]\]/.test(row)).map((row) => /T-\d+/.exec(row)?.[0]);
    if (open.length > 0) findings.push(`done, but still open: ${open.join(', ')}`);
    // The reader ticks "You check"; only the automated part must be finished.
    const checks = section(lines, 'Checks');
    const manual = checks.findIndex((line) => line.startsWith('**You check'));
    const automated = manual < 0 ? checks : checks.slice(0, manual);
    const unticked = automated.filter((line) => /^\s*- \[ \]/.test(line));
    if (unticked.length > 0) {
      findings.push(
        `done, but ${unticked.length} automated check(s) unticked; use "- [-] … (reason)" if one cannot pass`,
      );
    }
  }
  return findings;
}
