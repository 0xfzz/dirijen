/**
 * Shared ratchet-baseline helpers for repository guards.
 *
 * Baselines are flat, sorted lists of `{ rule, file, detail, count }` entries.
 * New files/rules/details/counts fail; reductions and removals are tolerated.
 */

import { readFile } from 'node:fs/promises';

export interface RatchetFinding {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly line: number;
}

export interface RatchetBaselineEntry {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly count: number;
}

export interface RatchetFailure {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  readonly count: number;
  readonly allowed: number;
  readonly lines: readonly number[];
}

export interface RatchetComparison {
  readonly failures: readonly RatchetFailure[];
  readonly findingCount: number;
  readonly baselineEntries: number;
  readonly reducedEntries: number;
}

function entryKey(rule: string, file: string, detail: string): string {
  return `${rule}\u0000${file}\u0000${detail}`;
}

interface Bucket {
  readonly rule: string;
  readonly file: string;
  readonly detail: string;
  count: number;
  lines: number[];
}

export function baselineEntriesFromFindings(findings: readonly RatchetFinding[]): RatchetBaselineEntry[] {
  const buckets = new Map<string, Bucket>();
  for (const finding of findings) {
    const key = entryKey(finding.rule, finding.file, finding.detail);
    const existing = buckets.get(key);
    if (existing === undefined) {
      buckets.set(key, {
        rule: finding.rule,
        file: finding.file,
        detail: finding.detail,
        count: 1,
        lines: [finding.line],
      });
    } else {
      existing.count += 1;
      existing.lines.push(finding.line);
    }
  }
  return [...buckets.values()]
    .map((bucket) => ({
      rule: bucket.rule,
      file: bucket.file,
      detail: bucket.detail,
      count: bucket.count,
    }))
    .sort(
      (a, b) =>
        a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.detail.localeCompare(b.detail),
    );
}

export function compareRatchetBaseline(
  findings: readonly RatchetFinding[],
  baseline: readonly RatchetBaselineEntry[],
): RatchetComparison {
  const allowed = new Map<string, number>();
  for (const entry of baseline) {
    const key = entryKey(entry.rule, entry.file, entry.detail);
    allowed.set(key, (allowed.get(key) ?? 0) + Math.max(0, entry.count));
  }
  const current = new Map<string, Bucket>();
  for (const finding of findings) {
    const key = entryKey(finding.rule, finding.file, finding.detail);
    const existing = current.get(key);
    if (existing === undefined) {
      current.set(key, {
        rule: finding.rule,
        file: finding.file,
        detail: finding.detail,
        count: 1,
        lines: [finding.line],
      });
    } else {
      existing.count += 1;
      existing.lines.push(finding.line);
    }
  }
  const failures: RatchetFailure[] = [];
  for (const [key, bucket] of current) {
    const limit = allowed.get(key) ?? 0;
    if (bucket.count > limit) {
      failures.push({
        rule: bucket.rule,
        file: bucket.file,
        detail: bucket.detail,
        count: bucket.count,
        allowed: limit,
        lines: [...bucket.lines].sort((a, b) => a - b),
      });
    }
  }
  failures.sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) || a.file.localeCompare(b.file) || a.detail.localeCompare(b.detail),
  );
  let reducedEntries = 0;
  for (const [key, limit] of allowed) {
    if ((current.get(key)?.count ?? 0) < limit) reducedEntries += 1;
  }
  return {
    failures,
    findingCount: findings.length,
    baselineEntries: allowed.size,
    reducedEntries,
  };
}

export function serializeRatchetBaseline(entries: readonly RatchetBaselineEntry[], note: string): string {
  const sorted = [...entries].sort(
    (a, b) =>
      a.rule.localeCompare(b.rule) ||
      a.file.localeCompare(b.file) ||
      a.detail.localeCompare(b.detail) ||
      a.count - b.count,
  );
  return `${JSON.stringify(
    {
      version: 1,
      note,
      allowed: sorted,
    },
    null,
    2,
  )}\n`;
}

export function loadRatchetBaselineData(raw: unknown): RatchetBaselineEntry[] {
  if (typeof raw !== 'object' || raw === null) throw new Error('baseline must be a JSON object');
  const allowed = (raw as { allowed?: unknown }).allowed;
  if (!Array.isArray(allowed)) return [];
  const entries: RatchetBaselineEntry[] = [];
  for (const item of allowed) {
    if (typeof item !== 'object' || item === null) continue;
    const record = item as Record<string, unknown>;
    if (
      typeof record['rule'] === 'string' &&
      typeof record['file'] === 'string' &&
      typeof record['detail'] === 'string' &&
      typeof record['count'] === 'number' &&
      Number.isFinite(record['count']) &&
      record['count'] > 0
    ) {
      entries.push({
        rule: record['rule'],
        file: record['file'],
        detail: record['detail'],
        count: record['count'],
      });
    }
  }
  return entries;
}

/** Load a ratchet baseline JSON file; a missing file starts from an empty baseline. */
export async function loadRatchetBaselineFile(path: string): Promise<RatchetBaselineEntry[]> {
  try {
    return loadRatchetBaselineData(JSON.parse(await readFile(path, 'utf8')) as unknown);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return [];
    throw error;
  }
}
