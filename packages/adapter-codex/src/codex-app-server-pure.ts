/**
 * Pure Codex app-server list normalizers.
 *
 * Kept free of `@dirijen/exec`/transport imports so the rules can be exercised
 * directly by `formal/app-server.tla.ts`; `app-server.ts` delegates here.
 */
import type { Model, NativeSessionInfo } from '@dirijen/protocol/adapter';

const str = (value: unknown): string | undefined =>
  typeof value === 'string' && value !== '' ? value : undefined;

const num = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) ? value : undefined;

const obj = (value: unknown): Record<string, unknown> | undefined =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

/** `thread/list` response -> native sessions (newest state carried by the server). */
export function threadsFromThreadList(page: unknown, cwd?: string): NativeSessionInfo[] {
  const data = obj(page)?.['data'];
  const rows = Array.isArray(data) ? data : [];
  return rows
    .map((raw) => obj(raw) ?? {})
    .filter((row) => (cwd === undefined ? true : str(row['cwd']) === cwd))
    .map((row) => {
      const updated = num(row['updatedAt']);
      const title = str(row['name']) ?? str(row['preview']);
      return {
        nativeId: str(row['id']) ?? '',
        ...(title === undefined ? {} : { title }),
        ...(str(row['cwd']) === undefined ? {} : { cwd: str(row['cwd']) as string }),
        ...(updated === undefined ? {} : { updatedAt: updated * 1000 }),
      };
    })
    .filter((info) => info.nativeId !== '');
}

/** `model/list` response -> model catalogue (hidden rows filtered, ids non-empty). */
export function modelsFromModelList(page: unknown): Model[] {
  const data = obj(page)?.['data'];
  return (Array.isArray(data) ? data : [])
    .map((raw) => obj(raw) ?? {})
    .filter((row) => row['hidden'] !== true)
    .map((row) => ({ id: str(row['model']) ?? str(row['id']) ?? '', name: str(row['displayName']) }))
    .filter((model) => model.id !== '')
    .map((model) => (model.name === undefined ? { id: model.id } : { id: model.id, name: model.name }));
}
