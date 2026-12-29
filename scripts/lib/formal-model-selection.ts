import { isAbsolute, relative, resolve } from 'node:path';

function withinRoot(candidate: string, model: string): boolean {
  const root = candidate.replaceAll('\\', '/');
  const normalizedModel = model.replaceAll('\\', '/');
  return normalizedModel === root || normalizedModel.startsWith(`${root}/`);
}

/** Select exact files/directories, rejecting every unknown or outside-root selector. */
export function selectFormalModels(
  models: readonly string[],
  requestedPaths: readonly string[],
  root: string,
): readonly string[] {
  if (requestedPaths.length === 0) return [...models];
  const candidates = requestedPaths.map((requested) => resolve(root, requested));
  for (const candidate of candidates) {
    const path = relative(root, candidate);
    if (path.startsWith('..') || isAbsolute(path)) {
      throw new Error(`formal selector is outside the repository: ${path}`);
    }
  }
  const selected = models.filter((model) => candidates.some((candidate) => withinRoot(candidate, model)));
  if (selected.length === 0) {
    throw new Error(`formal selectors matched no models: ${requestedPaths.join(', ')}`);
  }
  if (new Set(selected).size !== selected.length) {
    throw new Error('formal selector returned a model more than once');
  }
  return selected;
}
