/**
 * Model helpers for TS adapter specs.
 *
 * A model list is a plain function over the list command's stdout, so there is
 * nothing to parse and nothing stringly-typed:
 *
 *   list: { args: ['models'], parse: (stdout) => stdout.split('\n').map((l) => ({ id: l.trim() })) }
 */
import type { Model } from '@dirijen/protocol/adapter';

/** Dedupe by id, keeping the first occurrence's name. */
export const uniqueModels = (models: Model[]): Model[] => {
  const seen = new Map<string, Model>();
  for (const model of models) if (!seen.has(model.id)) seen.set(model.id, model);
  return [...seen.values()];
};
