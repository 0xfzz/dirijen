/** Keep persisted/badge reference data in sync with a hook-rewritten recipe id. */
export function reconcileRecipeReferences(
  references: readonly Record<string, unknown>[] | undefined,
  recipeId: string,
): readonly Record<string, unknown>[] | undefined {
  if (references === undefined) return undefined;
  let changed = false;
  const next = references.map((raw) => {
    if (raw['kind'] !== 'recipe') return raw;
    const data = raw['data'];
    if (typeof data !== 'object' || data === null || Array.isArray(data)) return raw;
    const record = data as Record<string, unknown>;
    if (record['recipeId'] === recipeId) return raw;
    changed = true;
    return { ...raw, data: { ...record, recipeId } };
  });
  return changed ? next : references;
}
