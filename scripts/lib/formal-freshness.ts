/**
 * A hand-written model keeps passing after the code it copies has changed. So
 * each one records a fingerprint of the files it names; a changed fingerprint
 * means someone has to compare the two again.
 */
import { createHash } from 'node:crypto';

export type Fingerprints = Readonly<Record<string, string>>;
export type FreshnessBaseline = Readonly<Record<string, Fingerprints>>;

export interface ModelSources {
  readonly model: string;
  /** Runs production code itself, so it cannot drift from it. */
  readonly direct: boolean;
  /** Each named file, with its fingerprint, or `null` when it does not exist. */
  readonly cited: Readonly<Record<string, string | null>>;
}

export interface FreshnessFinding {
  readonly model: string;
  readonly problem: string;
}

const transpilers = {
  ts: new Bun.Transpiler({ loader: 'ts', minifyWhitespace: true }),
  tsx: new Bun.Transpiler({ loader: 'tsx', minifyWhitespace: true }),
};

/** A hash of what the file does: comments, types, and spacing do not change it. */
export function fingerprint(path: string, source: string): string {
  const code = /\.tsx?$/.test(path)
    ? transpilers[path.endsWith('.tsx') ? 'tsx' : 'ts'].transformSync(source)
    : source.replace(/\s+/g, ' ');
  return createHash('sha256').update(code).digest('hex').slice(0, 12);
}

const copyFindings = (entry: ModelSources, recorded: Fingerprints | undefined): string[] => {
  const cited = Object.entries(entry.cited);
  if (cited.length === 0) return ['copies code but names no source file in its comments'];
  if (recorded === undefined) return ['is a new hand-written copy that no one has recorded as reviewed'];
  const changed = cited.filter(([path, hash]) => hash !== null && recorded[path] !== hash);
  const dropped = Object.keys(recorded).filter((path) => !(path in entry.cited));
  return [
    ...changed.map(([path]) => `copies ${path}, which changed since the last review`),
    ...dropped.map((path) => `no longer names ${path}; record the review again`),
  ];
};

/** Every model that names a missing file, and every copy that needs another look. */
export function freshnessFindings(
  models: readonly ModelSources[],
  baseline: FreshnessBaseline,
): FreshnessFinding[] {
  const findings = models.flatMap((entry) => {
    const missing = Object.entries(entry.cited)
      .filter(([, hash]) => hash === null)
      .map(([path]) => `names ${path}, which does not exist`);
    const stale = entry.direct ? [] : copyFindings(entry, baseline[entry.model]);
    return [...missing, ...stale].map((problem) => ({ model: entry.model, problem }));
  });
  const copies = new Set(models.filter((entry) => !entry.direct).map((entry) => entry.model));
  for (const model of Object.keys(baseline)) {
    if (!copies.has(model)) findings.push({ model, problem: 'is recorded but is not a copy any more' });
  }
  return findings;
}

/** The baseline after `accepted` models have been reviewed; others keep their record. */
export function recordReviews(
  models: readonly ModelSources[],
  baseline: FreshnessBaseline,
  accepted: ReadonlySet<string>,
): FreshnessBaseline {
  const next: Record<string, Fingerprints> = {};
  for (const { model, direct, cited } of [...models].sort((a, b) => a.model.localeCompare(b.model))) {
    if (direct) continue;
    const current = Object.fromEntries(
      Object.entries(cited).flatMap(([path, hash]) => (hash === null ? [] : [[path, hash] as const])),
    );
    const record = accepted.has(model) ? current : baseline[model];
    if (record !== undefined) next[model] = record;
  }
  return next;
}
