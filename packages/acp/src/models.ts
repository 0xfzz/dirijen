/** Reading models out of an ACP handshake. */

import { uniqueModels } from '@dirijen/adapter-utils';
import type { Model } from '@dirijen/protocol/adapter';
import type { ModelSessionSpec } from './spec.ts';

/**
 * Read what a handshake says about models: the offered list and the model the
 * harness is actually on. Pure, so it is directly testable.
 */
export function modelsFromHandshakeSpec(
  spec: ModelSessionSpec | undefined,
  result: unknown,
): { available: Model[]; current?: string } {
  if (!spec) return { available: [] };

  const rawCurrent = spec.current?.(result);
  const current = typeof rawCurrent === 'string' && rawCurrent.trim() !== '' ? rawCurrent : undefined;

  const raw = spec.list?.(result);
  if (!Array.isArray(raw)) return { available: [], ...(current !== undefined ? { current } : {}) };

  const available: Model[] = [];
  for (const element of raw) {
    const id = spec.id(element);
    if (typeof id !== 'string' || id.trim() === '') continue;
    const name = spec.name?.(element);
    available.push({
      id,
      ...(typeof name === 'string' && name !== '' ? { name } : {}),
      ...(id === current ? { default: true } : {}),
    });
  }
  return { available: uniqueModels(available), ...(current !== undefined ? { current } : {}) };
}
