export function normalizeLimit(value: number | undefined, fallback: number, min = 1): number {
  if (value === undefined || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.floor(value));
}

export function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

export function deriveDirectoriesFromFiles(
  files: readonly string[],
  isIndexableDirRel: (rel: string) => boolean,
): string[] {
  const dirs = new Set<string>();
  for (const rel of files) {
    const parts = rel.replace(/\\/g, '/').split('/');
    for (let index = 1; index < parts.length; index += 1) {
      const candidate = parts.slice(0, index).join('/');
      if (isIndexableDirRel(candidate)) dirs.add(candidate);
    }
  }
  return [...dirs].sort(compareText);
}
