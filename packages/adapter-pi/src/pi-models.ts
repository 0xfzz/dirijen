/**
 * Pi model catalog formatting, resolution, and RPC listing.
 */

import { isRecord, num, str, uniqueModels } from '@dirijen/adapter-utils';
import type { AdapterCtx, Model } from '@dirijen/protocol/adapter';
import { startPiRpc } from './rpc.ts';

export interface PiModelRef {
  id: string;
  name?: string;
  provider?: string;
  rawId: string;
  contextWindow?: number;
}

export function formatModelRef(raw: unknown): PiModelRef | null {
  if (!isRecord(raw)) return null;
  const rawId = str(raw['id']);
  if (!rawId) return null;
  const provider = str(raw['provider']);
  const name = str(raw['name']);
  const contextWindow = num(raw['contextWindow']);
  const id = provider && !rawId.includes('/') ? `${provider}/${rawId}` : rawId;
  return {
    id,
    rawId,
    ...(provider ? { provider } : {}),
    ...(name ? { name } : {}),
    ...(contextWindow !== undefined && contextWindow > 0 ? { contextWindow } : {}),
  };
}

export function resolveModelTarget(
  requested: string,
  catalog: readonly PiModelRef[],
): { provider: string; modelId: string } | null {
  const byFormatted = catalog.find((m) => m.id === requested);
  if (byFormatted?.provider) return { provider: byFormatted.provider, modelId: byFormatted.rawId };

  const slash = requested.indexOf('/');
  if (slash > 0 && slash < requested.length - 1) {
    return { provider: requested.slice(0, slash), modelId: requested.slice(slash + 1) };
  }

  const byRawId = catalog.find((m) => m.rawId === requested);
  if (byRawId?.provider) return { provider: byRawId.provider, modelId: byRawId.rawId };
  return null;
}

export async function listPiModels(
  ctx: AdapterCtx,
  baseArgv: readonly string[],
  env?: Record<string, string>,
): Promise<Model[]> {
  const argv = [...baseArgv, '--no-session'];
  const rpc = startPiRpc(ctx, argv, {
    cwd: ctx.cwd(),
    ...(env === undefined ? {} : { env }),
  });
  try {
    const raw = await rpc.request('get_available_models');
    const data = isRecord(raw) ? raw : {};
    const rows = Array.isArray(data['models']) ? data['models'] : [];
    const models: Model[] = [];
    for (const row of rows) {
      const ref = formatModelRef(row);
      if (!ref) continue;
      models.push({
        id: ref.id,
        ...(ref.name ? { name: ref.name } : {}),
        ...(ref.contextWindow ? { contextWindow: ref.contextWindow } : {}),
      });
    }
    return uniqueModels(models);
  } finally {
    await rpc.close();
  }
}
