// Persistence for the wide-screen shell split: one percentage per panel id.
// Adapted from the reference UI's `core/client/shell-layout.ts` — the schema,
// tolerances and best-effort semantics are unchanged; only the storage key is
// ours.
//
// The stored schema is versioned JSON; reads tolerate a denied store, corrupt
// JSON, a wrong version and out-of-range numbers, and writes are best-effort.
// A missing entry means "use the panel's default size", so an unknown id is
// harmless — the resizable group ignores it.

import { createBrowserStorage, type KeyValueStorage, readJsonStorage, writeJsonStorage } from './storage.ts';
import { SHELL_LAYOUT_STORAGE_KEY } from './storage-keys.ts';

export { SHELL_LAYOUT_STORAGE_KEY } from './storage-keys.ts';

const SCHEMA_VERSION = 1;

export type StorageLike = KeyValueStorage;

/** Panel id → percentage of the group (0..100). */
export type ShellLayout = Readonly<Record<string, number>>;

function isSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100;
}

/**
 * The stored split, or `null` when nothing usable was saved: never written,
 * corrupt, wrong version, or any size outside 0..100. A partially corrupt
 * record is rejected whole — a half-applied split is worse than the defaults.
 */
export function loadShellLayout(storage: StorageLike): ShellLayout | null {
  const parsed = readJsonStorage(storage, SHELL_LAYOUT_STORAGE_KEY);
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  if (record['version'] !== SCHEMA_VERSION) return null;
  const sizes = record['sizes'];
  if (typeof sizes !== 'object' || sizes === null || Array.isArray(sizes)) return null;
  const entries = Object.entries(sizes as Record<string, unknown>);
  if (entries.length === 0) return null;
  const layout: Record<string, number> = {};
  for (const [id, size] of entries) {
    if (id === '' || !isSize(size)) return null;
    layout[id] = size;
  }
  return layout;
}

/** Best-effort write; a full or denied store leaves the defaults in place. */
export function saveShellLayout(storage: StorageLike, layout: ShellLayout): void {
  const sizes: Record<string, number> = {};
  for (const [id, size] of Object.entries(layout)) {
    if (id !== '' && isSize(size)) sizes[id] = size;
  }
  if (Object.keys(sizes).length === 0) return;
  writeJsonStorage(storage, SHELL_LAYOUT_STORAGE_KEY, { version: SCHEMA_VERSION, sizes });
}

/** `localStorage` when the browser exposes it, else an in-memory stand-in. */
export function browserStorage(): StorageLike {
  return createBrowserStorage();
}
