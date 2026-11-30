import type { Model } from '../../../shared/api.ts';

/** Case-insensitive substring filter matching either model display name or raw id. */
export function filterModels(models: readonly Model[], query: string): Model[] {
  const needle = query.trim().toLowerCase();
  if (needle === '') return [...models];
  return models.filter(
    (model) =>
      model.id.toLowerCase().includes(needle) || (model.name?.toLowerCase().includes(needle) ?? false),
  );
}

/** Display label for a model id when the catalogue may supply a friendlier name. */
export function modelDisplayName(models: readonly Model[], id: string): string {
  const match = models.find((model) => model.id === id);
  return match?.name ?? id;
}
