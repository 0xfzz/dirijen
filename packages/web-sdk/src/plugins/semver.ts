/**
 * Platform-neutral semver range checks for plugin `apiVersion` manifests.
 *
 * The supported range grammar covers the npm/Bun subset plugins use
 * (`*`, `^`, `~`, comparisons, exact versions, partial versions, whitespace
 * compound clauses, and `||` unions). Unparseable ranges return `null` so the
 * lifecycle keeps its historical permissive behavior instead of depending on
 * Bun's semver runtime (which is unavailable in plain Node/TLA-ts hosts).
 */

export interface SemVer {
  readonly major: number;
  readonly minor: number;
  readonly patch: number;
  readonly prerelease: readonly (string | number)[];
}

interface PartialVersion {
  readonly major: number | null;
  readonly minor: number | null;
  readonly patch: number | null;
  readonly prerelease: readonly (string | number)[];
}

type ComparatorOp = '>=' | '<=' | '>' | '<' | '=';

interface Comparator {
  readonly op: ComparatorOp;
  readonly version: SemVer;
}

function parsePrerelease(raw: string): readonly (string | number)[] | null {
  if (raw === '') return null;
  if (!/^[0-9A-Za-z.-]+$/.test(raw)) return null;
  const parts = raw.split('.');
  if (parts.some((part) => part === '')) return null;
  if (parts.some((part) => /^\d+$/.test(part) && !isValidNumericIdentifier(part))) return null;
  return parts.map((part) => (/^\d+$/.test(part) ? Number(part) : part));
}

function isValidNumericIdentifier(raw: string): boolean {
  if (!/^\d+$/.test(raw)) return false;
  if (raw.length > 1 && raw.startsWith('0')) return false;
  const value = Number(raw);
  // Range expansion increments components; do not accept values that cannot be
  // incremented and compared without losing integer precision.
  return Number.isSafeInteger(value) && value < Number.MAX_SAFE_INTEGER;
}

function parsePartial(input: string): PartialVersion | null {
  const trimmed = input.trim().replace(/^v/i, '');
  if (trimmed === '' || trimmed === '*' || trimmed === 'x' || trimmed === 'X') {
    return { major: null, minor: null, patch: null, prerelease: [] };
  }
  const buildParts = trimmed.split('+');
  if (buildParts.length > 2) return null;
  const build = buildParts[1];
  if (build !== undefined && !/^[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*$/.test(build)) return null;
  const withoutBuild = buildParts[0] ?? '';
  const dash = withoutBuild.indexOf('-');
  const core = dash >= 0 ? withoutBuild.slice(0, dash) : withoutBuild;
  const prerelease = dash >= 0 ? parsePrerelease(withoutBuild.slice(dash + 1)) : [];
  if (prerelease === null) return null;
  const parts = core.split('.');
  if (parts.length < 1 || parts.length > 3) return null;
  const numbers: Array<number | null> = [];
  for (const part of parts) {
    if (part === '*' || part === 'x' || part === 'X') numbers.push(null);
    else if (isValidNumericIdentifier(part)) numbers.push(Number(part));
    else return null;
  }
  while (numbers.length < 3) numbers.push(null);
  let sawWildcard = false;
  for (const value of numbers) {
    if (value === null) sawWildcard = true;
    else if (sawWildcard || !isValidNumericIdentifier(String(value))) return null;
  }
  if (dash >= 0 && numbers.some((value) => value === null)) return null;
  return {
    major: numbers[0] ?? null,
    minor: numbers[1] ?? null,
    patch: numbers[2] ?? null,
    prerelease,
  };
}

function fullVersion(
  major: number,
  minor: number,
  patch: number,
  prerelease: readonly (string | number)[] = [],
): SemVer {
  return { major, minor, patch, prerelease };
}

function toFull(partial: PartialVersion): SemVer {
  return fullVersion(partial.major ?? 0, partial.minor ?? 0, partial.patch ?? 0, partial.prerelease);
}

function expandComparator(op: string, v: PartialVersion): Comparator[] | null {
  if (v.major === null) return [];
  const major = v.major;
  if (op === '^') {
    const lower = toFull(v);
    let upper: SemVer;
    if (major > 0) upper = fullVersion(major + 1, 0, 0);
    else if (v.minor === null) upper = fullVersion(1, 0, 0);
    else if (v.minor > 0) upper = fullVersion(0, v.minor + 1, 0);
    else if (v.patch === null) upper = fullVersion(0, 1, 0);
    else upper = fullVersion(0, 0, v.patch + 1);
    return [
      { op: '>=', version: lower },
      { op: '<', version: upper },
    ];
  }
  if (op === '~') {
    const lower = toFull(v);
    const minor = v.minor;
    const upper = minor === null ? fullVersion(major + 1, 0, 0) : fullVersion(major, minor + 1, 0);
    return [
      { op: '>=', version: lower },
      { op: '<', version: upper },
    ];
  }
  if (op === '' || op === '=') {
    if (v.minor === null) {
      return [
        { op: '>=', version: fullVersion(major, 0, 0) },
        { op: '<', version: fullVersion(major + 1, 0, 0) },
      ];
    }
    const minor = v.minor;
    if (v.patch === null) {
      return [
        { op: '>=', version: fullVersion(major, minor, 0) },
        { op: '<', version: fullVersion(major, minor + 1, 0) },
      ];
    }
    return [{ op: '=', version: toFull(v) }];
  }
  if (op === '>=' || op === '<=' || op === '<' || op === '>') {
    if (op === '>' && v.minor === null) {
      return [{ op: '>=', version: fullVersion(major + 1, 0, 0) }];
    }
    if (op === '>' && v.patch === null) {
      return [{ op: '>=', version: fullVersion(major, (v.minor ?? 0) + 1, 0) }];
    }
    if (op === '<=' && v.minor === null) {
      return [{ op: '<', version: fullVersion(major + 1, 0, 0) }];
    }
    if (op === '<=' && v.patch === null) {
      return [{ op: '<', version: fullVersion(major, (v.minor ?? 0) + 1, 0) }];
    }
    return [{ op, version: toFull(v) }];
  }
  return null;
}

function parseComparatorSet(set: string): Comparator[] | null {
  const trimmed = set.trim();
  if (trimmed === '') return [];
  const hyphen = /^(\S+)\s+-\s+(\S+)$/.exec(trimmed);
  if (hyphen !== null) {
    const left = parsePartial(hyphen[1] ?? '');
    const right = parsePartial(hyphen[2] ?? '');
    if (left === null || right === null || left.major === null) return null;
    const comparators: Comparator[] = [{ op: '>=', version: toFull(left) }];
    if (right.major === null) return comparators;
    if (right.minor === null) {
      comparators.push({ op: '<', version: fullVersion(right.major + 1, 0, 0) });
    } else if (right.patch === null) {
      comparators.push({ op: '<', version: fullVersion(right.major, right.minor + 1, 0) });
    } else {
      comparators.push({ op: '<=', version: toFull(right) });
    }
    return comparators;
  }
  const tokens = trimmed.split(/\s+/);
  const comparators: Comparator[] = [];
  for (let index = 0; index < tokens.length; index += 1) {
    let token = tokens[index] ?? '';
    if (/^(<=|>=|<|>|=|~|\^)$/.test(token)) {
      const next = tokens[index + 1];
      if (next === undefined) return null;
      token = `${token}${next}`;
      index += 1;
    }
    const match = /^(<=|>=|<|>|=|~|\^)?(.*)$/.exec(token);
    if (match === null) return null;
    const op = match[1] ?? '';
    const partial = parsePartial(match[2] ?? '');
    if (partial === null) return null;
    const expanded = expandComparator(op, partial);
    if (expanded === null) return null;
    comparators.push(...expanded);
  }
  return comparators;
}

function compareIdentifiers(a: string | number, b: string | number): number {
  if (typeof a === 'number' && typeof b === 'number') return a - b;
  if (typeof a === 'number') return -1;
  if (typeof b === 'number') return 1;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareVersions(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0;
  if (a.prerelease.length === 0) return 1;
  if (b.prerelease.length === 0) return -1;
  const length = Math.max(a.prerelease.length, b.prerelease.length);
  for (let index = 0; index < length; index += 1) {
    const left = a.prerelease[index];
    const right = b.prerelease[index];
    if (left === undefined) return -1;
    if (right === undefined) return 1;
    const order = compareIdentifiers(left, right);
    if (order !== 0) return order;
  }
  return 0;
}

function matchesComparator(version: SemVer, comparator: Comparator): boolean {
  const order = compareVersions(version, comparator.version);
  switch (comparator.op) {
    case '>=':
      return order >= 0;
    case '<=':
      return order <= 0;
    case '>':
      return order > 0;
    case '<':
      return order < 0;
    case '=':
      return order === 0;
  }
}

function matchesComparatorSet(version: SemVer, comparators: readonly Comparator[]): boolean {
  if (!comparators.every((comparator) => matchesComparator(version, comparator))) return false;
  if (version.prerelease.length === 0) return true;
  // A prerelease is accepted only by a comparator set that explicitly opts into
  // its exact major/minor/patch tuple. This is the npm SemVer inclusion rule.
  return comparators.some(
    (comparator) =>
      comparator.version.prerelease.length > 0 &&
      comparator.version.major === version.major &&
      comparator.version.minor === version.minor &&
      comparator.version.patch === version.patch,
  );
}

/** Whether `range` parses at all. `*` and the empty-set forms are valid; `^^1` or `abc` are not. */
export function isValidSemverRange(range: string): boolean {
  const trimmed = range.trim();
  return trimmed === '*' || trimmed.split('||').every((part) => parseComparatorSet(part) !== null);
}

/**
 * Evaluate `range` against a full numeric `version`. Returns `null` for an
 * invalid version or range so callers can preserve permissive behavior.
 */
export function satisfiesSemverRange(version: string, range: string): boolean | null {
  if (/[\r\n\u2028\u2029]/.test(version) || /[\r\n\u2028\u2029]/.test(range)) return null;
  const versionCore = version.trim().replace(/^v/i, '').split('+')[0]?.split('-')[0] ?? '';
  if (versionCore.split('.').length !== 3) return null;
  const parsedVersion = parsePartial(version);
  if (
    parsedVersion === null ||
    parsedVersion.major === null ||
    parsedVersion.minor === null ||
    parsedVersion.patch === null
  ) {
    return null;
  }
  const versionValue = toFull(parsedVersion);
  const parts = range.split('||');
  if (parts.some((part) => part.trim() === '')) return null;
  const parsedSets: Comparator[][] = [];
  for (const part of parts) {
    const parsed = parseComparatorSet(part);
    if (parsed === null || (parsed.length === 0 && !/^(?:\*|x|X)$/.test(part.trim()))) return null;
    parsedSets.push(parsed);
  }
  return parsedSets.some((set) => matchesComparatorSet(versionValue, set));
}
